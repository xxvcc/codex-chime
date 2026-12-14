const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { sessionClient, sourceEnabled } = require('./sources');

const day = 24 * 60 * 60 * 1000;
const chunkSize = 256 * 1024;
const maxLine = 2 * 1024 * 1024;
const filename = /^rollout-.*-([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\.jsonl$/i;

function parse(value) {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return null; }
}

function isMain(record, threadId) {
    const meta = record?.payload;
    if (record?.type !== 'session_meta' || meta?.id !== threadId) return false;
    if (meta.parent_thread_id || meta.source?.subagent || meta.source === 'subagent' ||
        (meta.agent_path && meta.agent_path !== '/root')) return false;
    if (meta.thread_source === 'implement_todo') return meta.source === 'vscode';
    if (meta.thread_source) return meta.thread_source === 'user';
    return ['vscode', 'cli', 'exec', 'mcp'].includes(meta.source);
}

function newUserText(text) {
    return typeof text === 'string' && !!text.trim() && !text.includes('<send_user_message_question_reply>') &&
        !/^\s*(?:<[^>]+>|# AGENTS\.md instructions\b)/i.test(text);
}

function answer(state, text, record, interact) {
    if (typeof text !== 'string' || !text.trim()) return;
    const { questions } = state;
    const match = text.trim().match(/^<send_user_message_question_reply>([\s\S]+)<\/send_user_message_question_reply>$/);
    if (!match) {
        if (!newUserText(text)) return;
        // A user-role response item can also carry injected context or echo a message.
        // Only an explicit user event establishes a fresh conversation interaction.
        if (record.type === 'event_msg' && record.payload.type === 'user_message') {
            interact('message', record.timestamp, state.turnId);
        }
        state.unknownQuestions = false;
        for (const id of questions.keys()) rememberCall(state, id);
        questions.clear();
        return;
    }
    const replies = parse(match[1]);
    if (!Array.isArray(replies)) return;
    for (const reply of replies) {
        const parts = parse(reply?.questionItemId ?? reply?.question_item_id);
        if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== 'request_user_input_async') continue;
        const [, id, index] = parts;
        const question = questions.get(id);
        if (!question?.async || !Number.isInteger(index) || index < 0 || index >= question.count) continue;
        if (question.answers.has(index)) continue;
        interact('answer', record.timestamp, question.turnId, id);
        question.answers.add(index);
        if (question.answers.size === question.count) {
            rememberCall(state, id);
            questions.delete(id);
        }
    }
}

function isPendingOutput(output) {
    const value = parse(output);
    const parts = Array.isArray(value) ? value : [value];
    return parts.some(part => {
        const result = parse(part?.text ?? part);
        return result?.accepted === true || result?.status === 'pending' || result?.status === 'accepted';
    });
}

// A replayed call after a result must not reopen a question or a shell. Call
// IDs can be reused in another turn. Bound memory for unusually long turns.
function rememberCall(state, id) {
    const calls = state.seenCalls;
    if (calls.has(id)) return false;
    if (calls.size >= 2048) calls.delete(calls.values().next().value);
    calls.add(id);
    return true;
}

// The recent tool list is bounded. An older completed tool can still be
// referenced by a remote hook until this turn ends. Keep only matching data.
function evictTool(state) {
    const oldest = state.tools.values().next().value;
    state.tools.delete(oldest.id);
    if (!state.remote || !oldest.done || oldest.doneAt < Date.now() - day) return;
    const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
    state.resolvedTools ??= [];
    state.resolvedTools.push({
        callHash: digest(oldest.id), toolHash: digest(oldest.name),
        shell: ['shell', 'shell_command', 'exec_command', 'local_shell'].includes(oldest.name),
        at: oldest.at, doneAt: oldest.doneAt
    });
}

function manualApprovals(context) {
    const policy = context.approval_policy;
    if (context.approvals_reviewer != null && context.approvals_reviewer !== 'user') return;
    if (['on-request', 'on-failure', 'untrusted'].includes(policy)) {
        return { shell: true, permissions: true, untrusted: policy === 'untrusted' };
    }
    if (policy?.granular) {
        return {
            shell: policy.granular.sandbox_approval === true,
            permissions: policy.granular.request_permissions === true
        };
    }
}

function requestsAccess(profile) {
    const fsAccess = profile?.file_system;
    if (profile?.network?.enabled === true) return true;
    if ([fsAccess?.read, fsAccess?.write].some(paths =>
        Array.isArray(paths) && paths.some(p => typeof p === 'string' && p.trim()))) return true;
    return Array.isArray(fsAccess?.entries) && fsAccess.entries.some(entry => {
        if (!['read', 'write'].includes(entry?.access)) return false;
        const target = entry.path;
        if (target?.type === 'path') return typeof target.path === 'string' && target.path.trim().length > 0;
        if (target?.type !== 'special') return false;
        const special = target.value;
        if (['project_roots', 'current_working_directory'].includes(special?.kind)) {
            return special.subpath == null || typeof special.subpath === 'string';
        }
        return ['root', 'minimal', 'tmpdir', 'slash_tmp'].includes(special?.kind);
    });
}

// Classify only structured permission requests without retaining arguments.
function approvalKind(state, item, name, shell, timestamp) {
    if (!state.approvals || timestamp < state.startedAt || timestamp < Date.now() - day) return;
    if (state.approvals.untrusted && (shell || name === 'apply_patch')) return 'untrusted';
    if (!shell && name !== 'request_permissions') return;
    const args = parse(item.arguments ?? item.input);
    if (name === 'request_permissions') {
        if (state.approvals.permissions && requestsAccess(args?.permissions)) return 'permissions';
    } else if (state.approvals.shell && (args?.sandbox_permissions === 'require_escalated' ||
        (args?.sandbox_permissions === 'with_additional_permissions' && requestsAccess(args.additional_permissions)))) {
        return 'shell';
    }
}

// Only classify typed terminal errors. A retryable rate limit, quota percentage
// or free-form message does not establish that a usage allowance is exhausted.
const usageLimits = new Set([
    'usage_limit_exceeded', 'session_budget_exceeded', 'api_key_spend_limit_exceeded',
    'project_spend_limit_exceeded', 'organization_spend_limit_exceeded', 'gateway_spend_limit_exceeded'
]);
const connectionErrors = new Set([
    'http_connection_failed', 'response_stream_connection_failed', 'response_stream_disconnected',
    'response_too_many_failed_attempts'
]);

function failureKind(item) {
    const error = item.error || item;
    const info = error.codex_error_info ?? error.codexErrorInfo;
    const tag = typeof info === 'string' ? info : Object.keys(info || {})[0];
    const code = tag?.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());
    if (usageLimits.has(code) || item.reason === 'budget_limited') return 'quota';
    return connectionErrors.has(code) ? 'disconnected' : 'failed';
}

function finish(state, item, timestamp, cancelled) {
    const kind = cancelled && !item.error && item.reason !== 'budget_limited' ? 'cancelled' : failureKind(item);
    state.status = kind === 'cancelled' ? 'cancelled' : 'failed';
    state.terminal = true;
    delete state.resolvedTools;
    state.updatedAt = timestamp;
    state.questions.clear();
    if (state.turnId) return { kind, callId: '', terminal: true };
}

function applyRecord(state, record, modified, interact) {
    const item = record?.payload;
    if (!item || typeof item !== 'object' || !['turn_context', 'response_item', 'event_msg'].includes(record.type)) return;
    const type = record.type === 'turn_context' ? record.type : item.type;
    const turn = item.turn_id ?? item.turnId;
    const turnId = typeof turn === 'string' ? turn : undefined;
    const timestamp = Date.parse(record.timestamp) || (item.started_at * 1000) || modified;
    const questions = state.questions;
    if (record.type === 'event_msg' && type === 'thread_settings_applied') {
        if (item.thread_id && item.thread_id !== state.threadId) return;
        state.threadApprovals = manualApprovals(item.thread_settings ?? {});
        state.approvals = state.threadApprovals;
        return;
    }
    const started = record.type === 'event_msg' && type === 'task_started';
    if (started || type === 'turn_context') {
        if (typeof item.cwd === 'string') state.cwd = item.cwd;
        if (!turnId) return;
        if (turnId !== state.turnId) state.approvals = state.threadApprovals;
        if (type === 'turn_context' && ('approval_policy' in item || 'approvals_reviewer' in item)) {
            state.approvals = manualApprovals(item);
        }
        if (turnId === state.turnId) {
            if (started && !state.terminal) return { kind: 'started', callId: '' };
            return;
        }
        // Async prompts can remain open after task_complete and into the next turn.
        for (const [key, request] of questions) {
            if (!request.async) questions.delete(key);
        }
        state.turnId = turnId;
        state.tools?.clear();
        delete state.resolvedTools;
        state.suspected.clear();
        state.seenCalls.clear();
        state.terminal = false;
        state.status = 'running';
        state.startedAt = timestamp;
        state.updatedAt = timestamp;
        if (started) return { kind: 'started', callId: '' };
        return;
    }
    if (turnId && state.turnId && turnId !== state.turnId) return;
    // Recovery requires new model output in a later turn of this same thread.
    if (state.awaitingResponse && state.status === 'running' && (
        type === 'agent_message' || (type === 'message' && item.role === 'assistant') ||
        (type === 'item_completed' && item.item?.type === 'AgentMessage'))) {
        state.awaitingResponse = false;
        state.updatedAt = timestamp;
        return { kind: 'recovered', callId: '' };
    }
    const id = item.call_id;
    switch (type) {
        case 'turn_aborted':
        case 'task_aborted':
        case 'turn_cancelled':
        case 'task_cancelled':
            if (state.terminal) return;
            return finish(state, item, timestamp, true);
        case 'error':
            if (state.terminal || item.will_retry === true || item.willRetry === true) return;
            if (item.will_retry === false || item.willRetry === false) return finish(state, item, timestamp, false);
            // Legacy standalone errors lack a terminal marker. Show state but wait for confirmation.
            state.status = 'failed';
            questions.clear();
            break;
        case 'turn_failed':
        case 'task_failed':
        case 'task_complete':
        case 'turn_complete':
            if (state.terminal) return;
            if (!state.turnId) state.turnId = turnId;
            if (!state.turnId) return;
            const cancelled = ['cancelled', 'interrupted'].includes(item.status);
            if (type.endsWith('failed') || item.status === 'failed' || item.error || cancelled) {
                return finish(state, item, timestamp, cancelled);
            }
            if (state.status === 'failed') return;
            state.terminal = true;
            delete state.resolvedTools;
            state.awaitingResponse = false;
            state.status = 'completed';
            state.startedAt ??= timestamp - Math.max(0, Number(item.duration_ms) || 0);
            state.updatedAt = timestamp;
            if (!questions.size && !state.unknownQuestions) return { kind: 'complete', callId: '', terminal: true };
            break;
        case 'custom_tool_call':
        case 'function_call': {
            // PermissionRequest can arrive on either side of the tool's log entry.
            // Probe eligibility only scopes a separate UI check. A shell alone
            // carries no evidence that the user is being asked for approval.
            if (record.type !== 'response_item' || typeof id !== 'string' || !id.trim() || !state.turnId ||
                state.terminal || typeof item.name !== 'string' || !rememberCall(state, id)) return;
            const name = item.name.replace(/^functions\./, '');
            const shell = ['shell', 'shell_command', 'exec_command', 'local_shell', 'Bash'].includes(name);
            const policy = name === 'request_permissions' ? 'permissions' : 'shell';
            const probe = state.vscode && state.approvals?.[policy] && id.length <= 256 &&
                timestamp >= state.startedAt && timestamp >= Date.now() - day &&
                (shell || name === 'apply_patch' || name === 'request_permissions');
            if (state.remote || shell || probe) {
                state.tools ??= new Map();
                if (state.tools.size >= 64) evictTool(state);
                const tool = { id, name: item.name, at: timestamp, shell, done: false };
                if (probe) tool.probePolicy = policy;
                state.tools.set(id, tool);
            }
            if (state.interactive && state.suspected.size < 32) {
                const kind = approvalKind(state, item, name, shell, timestamp);
                if (kind) state.suspected.set(id, { at: timestamp, kind });
            }
            if (!/(^|[._])request_user_input(_async)?$/.test(item.name)) return;
            if (questions.has(id) || timestamp < Date.now() - day) return;
            const items = parse(item.arguments ?? item.input)?.questions;
            if (Array.isArray(items) && !items.length) return;
            const count = Array.isArray(items) ? items.length : 1;
            questions.set(id, { async: item.name.endsWith('_async'), count, answers: new Set(), at: timestamp,
                turnId: state.turnId });
            state.updatedAt = timestamp;
            return { kind: 'question', callId: id, toolName: item.name };
        }
        case 'patch_apply_begin':
        case 'exec_command_begin': {
            // Some producers record command start separately from the final output.
            state.suspected.delete(id);
            const tool = state.tools?.get(id);
            if (tool) delete tool.probePolicy;
            return;
        }
        case 'patch_apply_end':
        case 'exec_command_end':
        case 'function_call_output':
        case 'custom_tool_call_output': {
            if (typeof id !== 'string' || !id) return;
            rememberCall(state, id);
            state.suspected.delete(id);
            const tool = state.tools?.get(id);
            if (tool) {
                if (state.remote) {
                    tool.done = true;
                    tool.doneAt ??= timestamp;
                } else state.tools.delete(id);
            }
            const question = questions.get(id);
            if (!question) return;
            if (question.async && isPendingOutput(item.output)) return;
            questions.delete(id);
            break;
        }
        case 'user_message':
            answer(state, item.message, record, interact);
            break;
        case 'message':
            if (item.role !== 'user' || (!questions.size && !state.unknownQuestions)) return;
            for (const part of [item.content].flat()) answer(state, part?.text ?? part, record, interact);
            break;
        default:
            return;
    }
    state.updatedAt = timestamp;
}

function taskFrom(state) {
    const { file, threadId, turnId, cwd, status, startedAt, updatedAt, questions } = state;
    const waiting = [...questions.values()];
    const tools = state.tools ? [...state.tools.values()] : [];
    const suspected = status === 'running' ? [...state.suspected].filter(([, call]) => state.approvals?.[call.kind]) : [];
    const probeIds = status === 'running' && !questions.size && state.approvals
        ? tools.filter(tool => !tool.done && tool.probePolicy && state.approvals[tool.probePolicy]).map(tool => tool.id)
        : [];
    return {
        file, threadId, turnId, cwd, startedAt, updatedAt, ...(state.client && { client: state.client }),
        running: status === 'running', restored: state.restored, lastActivity: state.lastActivity,
        remaining: waiting.reduce((count, q) => count + q.count - q.answers.size, 0),
        waitingSince: waiting.length ? Math.min(...waiting.map(q => q.at)) : null,
        status: questions.size ? 'question' : status, questionIds: [...questions.keys()],
        longCommand: status === 'running' && tools.some(tool => tool.shell && !tool.done),
        // The card has no API for identifying one of several concurrent calls.
        ...(probeIds.length === 1 && {
            approvalProbeKey: createHash('sha256').update(JSON.stringify([threadId, turnId, probeIds[0]])).digest('hex').slice(0, 32)
        }),
        suspectedCount: suspected.length,
        ...(suspected.length && {
            suspectedSince: Math.min(...suspected.map(([, call]) => call.at)),
            suspectedIds: suspected.map(([id]) => id)
        }),
        ...(state.remote ? { tools, resolvedTools: state.resolvedTools,
            logEpoch: state.logEpoch, logOffset: state.logOffset, logModified: state.logModified } : {})
    };
}

// Copies of a rollout can coexist during rotation. A late write to the
// previous turn must not take the project back from the newer one.
function newerTask(candidate, current) {
    if (candidate.turnId !== current.turnId) {
        const start = candidate.startedAt ?? candidate.updatedAt;
        const previousStart = current.startedAt ?? current.updatedAt;
        if (start !== previousStart) return start > previousStart;
    }
    if (candidate.terminal !== current.terminal) return !!candidate.terminal;
    if (candidate.updatedAt !== current.updatedAt) return candidate.updatedAt > current.updatedAt;
    if (candidate.lastActivity !== current.lastActivity) return candidate.lastActivity > current.lastActivity;
    if (candidate.mtime !== current.mtime) return candidate.mtime > current.mtime;
    return candidate.file > current.file;
}

async function read(handle, position, length) {
    const buffer = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
        const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
        if (!bytesRead) throw new Error('Session log changed during the scan');
        offset += bytesRead;
    }
    return buffer;
}

// An in-place truncate and rewrite may pass the old size between two watch events.
async function fingerprint(handle, end) {
    const length = Math.min(256, end);
    const bytes = await read(handle, end - length, length);
    return createHash('sha256').update(bytes).digest('hex');
}

async function readHeader(handle, size) {
    for (let length = 64 * 1024; length <= maxLine; length *= 2) {
        const buffer = await read(handle, 0, Math.min(size, length));
        const end = buffer.indexOf(10);
        if (end !== -1) {
            const record = parse(buffer.toString('utf8', 0, end).replace(/^\uFEFF/, ''));
            return { record, offset: end + 1 };
        }
        if (length >= size) break;
    }
}

// Rebuild the latest state without replaying an entire multi-GB transcript.
// Include earlier turns when a new turn may be answering a pending prompt.
async function snapshotStart(handle, first, size) {
    let offset = size;
    let foundNewPrompt = false;
    while (offset > first && size - offset < 32 * 1024 * 1024) {
        const length = Math.min(chunkSize, offset - first);
        offset -= length;
        const block = await read(handle, offset, length);
        const text = block.toString('utf8');
        if (foundNewPrompt && /"type"\s*:\s*"task_started"/.test(text)) break;
        if (!foundNewPrompt && /"role"\s*:\s*"user"|"type"\s*:\s*"user_message"/.test(text)) {
            // Injected user-role context does not resolve an earlier async prompt.
            foundNewPrompt = text.split('\n').some(line => {
                if (!line.includes('user')) return false;
                const record = parse(line);
                const item = record?.payload;
                if (record?.type === 'event_msg' && item?.type === 'user_message') return newUserText(item.message);
                if (record?.type !== 'response_item' || item?.type !== 'message' || item.role !== 'user') return false;
                return [item.content].flat().some(part => newUserText(part?.text ?? part));
            });
        }
    }
    // Include the first marker even when the chunk starts partway through its line.
    return Math.max(first, offset - 4096);
}

// An oversized tool result may span polls. Only keep its starting byte until
// the newline arrives, then parse the envelope around the omitted output.
async function largeResult(handle, state, start, end) {
    if (!state.tools?.size && !state.suspected.size && !state.questions.size) return;
    const head = (await read(handle, start, 4096)).toString('utf8');
    const output = /(?<!\\)"output"\s*:\s*(["\[])/.exec(head);
    if (!output) return;
    const tail = (await read(handle, end - 4096, 4096)).toString('utf8');
    // JSON.parse validates the remaining metadata, including a trailing call_id.
    const closing = output[1] === '"' ? /(?<!\\)(?:\\\\)*"\s*(?=,|})/.exec(tail) : /\]\s*(?=,|})/.exec(tail);
    if (!closing) return;
    const record = parse(head.slice(0, output.index) + '"output":null' + tail.slice(closing.index + closing[0].length));
    const item = record?.payload;
    if (record?.type !== 'response_item' ||
        !['function_call_output', 'custom_tool_call_output'].includes(item?.type) ||
        state.questions.get(item.call_id)?.async) return;
    if (state.tools?.has(item.call_id) || state.suspected.has(item.call_id) || state.questions.has(item.call_id)) return record;
}

async function readRecords(handle, state, size, modified, interact, observe) {
    let position = state.offset;
    let partial = Buffer.alloc(0);
    while (position < size) {
        const block = await read(handle, position, Math.min(chunkSize, size - position));
        position += block.length;
        const lines = partial.length ? Buffer.concat([partial, block]) : block;
        let start = 0;
        for (let end = lines.indexOf(10); end !== -1; end = lines.indexOf(10, start)) {
            const bytes = lines.subarray(start, end);
            start = end + 1;
            const lineStart = state.oversizedStart ?? state.offset;
            state.offset = position - lines.length + start;
            state.logOffset = state.offset;
            // Never decode a partial UTF-8 character or retain tool output between polls.
            let record;
            if (state.skip || bytes.length > maxLine) {
                if (!state.skip || state.oversizedStart !== undefined) {
                    record = await largeResult(handle, state, lineStart, state.offset - 1);
                }
                delete state.oversizedStart;
                state.skip = false;
            } else record = parse(bytes.toString('utf8'));
            if (record?.payload && ['event_msg', 'response_item', 'turn_context'].includes(record.type)) {
                state.lastActivity = Date.parse(record.timestamp) || modified;
                state.parsed = true;
            }
            const event = applyRecord(state, record, modified, interact);
            if (event) observe({ ...event, ...taskFrom(state) }, record.payload.last_agent_message, record.timestamp);
        }
        partial = lines.subarray(start);
        if (state.skip || partial.length > maxLine) {
            if (!state.skip) state.oversizedStart = state.offset;
            state.skip = true;
            state.offset = position;
            partial = Buffer.alloc(0);
        }
    }
}

function eventKey(event) {
    const key = [event.threadId, event.turnId, event.terminal ? 'terminal' : event.kind, event.callId];
    return createHash('sha256').update(JSON.stringify(key)).digest('base64');
}

function createMonitor({ sessionsDir, resume, remoteProject, sources, onEvent = () => {}, onEvents, onInteraction, onChange = () => {}, onError = () => {},
    onHealth = () => {}, includeSummary = false, includeFailures = false, includeLifecycle = false }) {
    const root = path.resolve(sessionsDir);
    const cursors = new Map();
    const activated = Date.now();
    const started = resume?.since ?? activated;
    const interactionsSeen = new Set();
    const seen = new Map((resume?.keys || []).map(key => [key, started]));
    const uncommitted = new Set();
    let since = started;
    const changes = new Set();
    let disposed = false;
    let watcher;
    let pending;
    let lastSnapshot;
    let lastRead = null;
    let lastParsed = null;
    let previousHealth;
    let sweepFailed = false;
    const unreadable = new Set();
    let queue = Promise.resolve();
    // Keep advancing disabled cursors so re-enabling never replays their backlog.
    // A watcher can also flush a pre-toggle record after the source is enabled.
    const enabledSince = new Map();
    function accepting(client, at) {
        return sourceEnabled(sources, client) && at >= (enabledSince.get(client) ?? 0);
    }

    async function update(file, initial, batch) {
        const threadId = path.basename(file).match(filename)?.[1];
        if (!threadId) return;
        const previous = cursors.get(file);
        const stat = await fs.promises.lstat(file);
        if (!stat.isFile() || stat.mtimeMs < Date.now() - day) {
            cursors.delete(file);
            return;
        }
        const size = stat.size;
        const modified = Math.floor(stat.mtimeMs);
        const same = previous && previous.ino === stat.ino && previous.birth === stat.birthtimeMs;
        if (same && size === previous.size && stat.mtimeMs === previous.mtime) return;

        if (remoteProject && await fs.promises.realpath(file) !== file) return;
        const flags = remoteProject ? fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW : 'r';
        const handle = await fs.promises.open(file, flags);
        lastRead = Date.now();
        const events = [];
        const observed = new Map();
        const interactions = new Map();
        let state;
        let incomplete = false;
        function interact(kind, timestamp, turnId, callId = '') {
            if (!onInteraction || !state.userControlled || typeof timestamp !== 'string') return;
            const recorded = Date.parse(timestamp);
            const now = Date.now();
            // The writer and the file watcher can run on slightly different clocks.
            if (!Number.isFinite(recorded) || recorded < activated || recorded > now + 2000 ||
                (initial && (recorded <= activated || recorded > now))) return;
            const at = Math.min(recorded, now);
            const projectKey = remoteProject?.(state.cwd);
            if (remoteProject && !projectKey) return;
            // A full rescan may replay the same record, even during leader takeover.
            const key = createHash('sha256').update(JSON.stringify([threadId, turnId, kind, callId, recorded])).digest('base64');
            if (interactionsSeen.has(key) || interactions.has(key)) return;
            interactions.set(key, { kind, threadId, turnId, callId, at, ...(remoteProject && { projectKey }) });
        }
        try {
            if (same && size >= previous.size && previous.hash === await fingerprint(handle, previous.size)) {
                // Parsing mutates nested questions, tool records, and call sets.
                // A failed read or close must leave the previous cursor intact.
                state = structuredClone({ ...previous, resolvedTools: undefined });
                if (previous.resolvedTools) {
                    const cutoff = Date.now() - day;
                    state.resolvedTools = previous.resolvedTools.filter(tool => tool.doneAt >= cutoff);
                }
            } else {
                const header = await readHeader(handle, size);
                if (!header) {
                    incomplete = true;
                    return;
                }
                const main = isMain(header.record, threadId);
                state = { file, threadId, main, ino: stat.ino, birth: stat.birthtimeMs,
                    malformed: header.record?.type !== 'session_meta' };
                if (main) {
                    const offset = await snapshotStart(handle, header.offset, size);
                    state.offset = offset;
                    state.skip = offset !== header.offset;
                    // A request from before the bounded snapshot can still be open.
                    // A normal user message establishes a fresh reply boundary.
                    state.unknownQuestions = state.skip;
                    const cwd = header.record.payload.cwd;
                    state.cwd = typeof cwd === 'string' ? cwd : '';
                    state.questions = new Map();
                    state.seenCalls = new Set();
                    state.suspected = new Map();
                    state.interactive = !['exec', 'mcp'].includes(header.record.payload.source);
                    if (!remoteProject) state.client = sessionClient(header.record.payload);
                    state.vscode = remoteProject ? header.record.payload.source === 'vscode' : state.client === 'vscode';
                    state.userControlled = ['vscode', 'cli'].includes(header.record.payload.source) &&
                        header.record.payload.thread_source !== 'implement_todo';
                    if (remoteProject) {
                        state.remote = true;
                        state.logOffset = header.offset;
                        state.logEpoch = createHash('sha256').update(JSON.stringify(
                            [threadId, stat.dev, stat.ino, stat.birthtimeMs]
                        )).digest('hex').slice(0, 32);
                    }
                }
            }
            if (state.main) {
                const priorActivity = state.lastActivity;
                const priorOffset = state.logOffset;
                await readRecords(handle, state, size, modified, interact, (event, lastMessage, timestamp) => {
                    if (!includeLifecycle) {
                        if (event.kind === 'disconnected' || event.kind === 'quota') event.kind = 'failed';
                        if (!['complete', 'failed', 'question'].includes(event.kind)) return;
                    }
                    // A rewritten rollout may describe the same terminal error more generically.
                    const key = eventKey(event);
                    const duplicate = seen.has(key) || observed.has(key);
                    // Undated entries inherit mtime, which can change on every append.
                    observed.set(key, timestamp ? event.updatedAt : Infinity);
                    if (duplicate || event.updatedAt < started || (event.kind === 'failed' && !includeFailures)) return;
                    // A cold sweep can take seconds. Only fresh, explicitly dated
                    // records can distinguish live work from a restored transcript.
                    if (initial && !resume) {
                        const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
                        if (!Number.isFinite(at) || at <= activated || at > Date.now()) return;
                    }
                    if (!accepting(state.client, event.updatedAt)) return;
                    if (event.kind === 'disconnected') state.awaitingResponse = true;
                    if (event.kind === 'complete' && typeof lastMessage === 'string' &&
                        (typeof includeSummary === 'function' ? includeSummary() : includeSummary)) {
                        event.summary = Array.from(lastMessage.trim().slice(0, 200)).slice(0, 100).join('');
                    }
                    events.push(event);
                });
                if (state.remote && state.logOffset !== priorOffset) state.logModified = stat.mtimeMs;
                if ((initial && !events.length) || state.lastActivity < started) state.restored = true;
                else if (state.lastActivity !== priorActivity) state.restored = false;
            }
            state.hash = await fingerprint(handle, size);
            state.size = size;
            state.mtime = stat.mtimeMs;
        } finally {
            await handle.close();
            if (incomplete) cursors.delete(file);
        }
        if (disposed) return;
        cursors.set(file, state);
        if (state.parsed) lastParsed = Date.now();
        for (const [key, at] of observed) {
            seen.set(key, at);
            if (seen.size > 2048) seen.delete(seen.keys().next().value);
        }
        for (const event of events) {
            if (disposed) return;
            if (event.kind === 'question' && !state.questions.has(event.callId)) continue;
            if (remoteProject && !remoteProject(event.cwd)) continue;
            uncommitted.add(eventKey(event));
            batch.push(event);
            onEvent(event);
        }
        for (const [key, interaction] of interactions) {
            if (disposed) return;
            interactionsSeen.add(key);
            if (interactionsSeen.size > 2048) interactionsSeen.delete(interactionsSeen.values().next().value);
            if (accepting(state.client, interaction.at)) onInteraction(interaction);
        }
    }

    function publish() {
        const cutoff = Date.now() - day;
        const latest = new Map();
        for (const state of cursors.values()) {
            if (!sourceEnabled(sources, state.client) || (remoteProject && unreadable.has(state.file))) continue;
            if (!state.turnId || !state.status || (remoteProject && !remoteProject(state.cwd))) continue;
            const previous = latest.get(state.threadId);
            if (!previous || newerTask(state, previous)) latest.set(state.threadId, state);
        }
        // Cursors are immutable once committed. Comparing references includes
        // changes outside the UI's recent 20 without serializing every tool.
        const current = [...latest.values()].filter(state => state.updatedAt >= cutoff ||
            (state.status === 'running' && state.lastActivity >= cutoff));
        if (current.length === lastSnapshot?.length && current.every((state, i) => state === lastSnapshot[i])) return;
        lastSnapshot = current;
        const tasks = current.map(state => {
            const task = taskFrom(state);
            if (state.lastActivity < enabledSince.get(state.client)) task.restored = true;
            return task;
        }).sort((a, b) => b.updatedAt - a.updatedAt);
        let recent = 0;
        const visible = tasks.filter(task => task.status === 'running' || task.status === 'question' || ++recent <= 20);
        if (!disposed) onChange(visible, tasks);
    }

    // Consumers switch to an error state outside scan(). The next successful
    // scan must republish health even when no session has changed.
    function reportError(error) {
        if (disposed) return;
        previousHealth = undefined;
        onError(error);
    }

    function scanFailed(error) {
        sweepFailed = true;
        reportError(error);
    }

    function watch() {
        if (watcher || disposed) return;
        try {
            watcher = fs.watch(root, { recursive: true, persistent: false }, (_, name) => {
                if (name && filename.test(path.basename(name))) {
                    const file = path.resolve(root, name);
                    if (file.startsWith(root + path.sep)) changes.add(file);
                } else if (name) return;
                if (!pending) pending = setTimeout(() => {
                    pending = undefined;
                    refresh(changes.size ? [...changes] : undefined);
                    changes.clear();
                }, 100);
            });
            watcher.on('error', error => {
                watcher?.close();
                watcher = undefined;
                if (error.code !== 'ENOENT') reportError(error);
            });
        } catch (error) {
            if (error.code !== 'ENOENT') reportError(error);
        }
    }

    // On first use Codex creates sessions during the turn. Attach the normal
    // watcher as soon as the directory exists, before the periodic sweep.
    let waitingForRoot = false;
    function rootCreated(stat) {
        if (!stat.isDirectory()) return;
        fs.unwatchFile(root, rootCreated);
        waitingForRoot = false;
        if (!disposed) refresh();
    }

    async function listFiles() {
        watch();
        let entries;
        try {
            entries = await fs.promises.readdir(root, { recursive: true, withFileTypes: true });
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            watcher?.close();
            watcher = undefined;
            if (!waitingForRoot && !disposed) {
                waitingForRoot = true;
                fs.watchFile(root, { persistent: false, interval: 700 }, rootCreated);
                fs.promises.stat(root).then(rootCreated, () => {});
            }
            entries = [];
        }
        const files = new Set(entries.filter(item => item.isFile() && filename.test(item.name))
            .map(item => path.join(item.parentPath ?? item.path, item.name)));
        for (const file of cursors.keys()) if (!files.has(file)) cursors.delete(file);
        return files;
    }

    async function scan(changed, initial) {
        if (disposed) return;
        const scanStart = Date.now();
        const batch = [];
        const files = changed ?? await listFiles();
        // A successful change in a different file cannot clear a read failure.
        if (!changed) {
            sweepFailed = false;
            unreadable.clear();
        }
        for (const file of files) {
            if (disposed) return;
            unreadable.delete(file);
            try { await update(file, initial, batch); } catch (error) {
                if (error.code === 'ENOENT') cursors.delete(file);
                else {
                    unreadable.add(file);
                    onError(error, { partial: true });
                }
            }
        }
        const errorSeen = sweepFailed || unreadable.size > 0;
        const recent = [...cursors.values()];
        const formatFiles = recent.filter(state => state.malformed || (state.main && state.parsed && !state.status)).length;
        const status = errorSeen ? 'error' : !recent.length ? 'waiting' :
            recent.some(state => state.main && state.status) ? 'listening' : formatFiles ? 'format' : 'unverified';
        const health = { status, lastRead, lastParsed, files: recent.length, formatFiles };
        if (remoteProject) {
            health.polling = !watcher;
            if (!sweepFailed && unreadable.size) health.partial = true;
        }
        const fingerprint = JSON.stringify(health);
        if (!disposed && previousHealth !== fingerprint) {
            previousHealth = fingerprint;
            onHealth(health);
        }
        publish();
        // Only a complete scan advances the takeover boundary. Keep a short
        // overlap for records flushed just after we examined their file.
        if (!changed && !errorSeen) since = Math.max(started, scanStart - 2000);
        uncommitted.clear();
        if (!disposed && onEvents) {
            const accepted = batch.filter(event => accepting(event.client, event.updatedAt));
            onEvents(accepted.sort((a, b) => a.updatedAt - b.updatedAt));
        }
    }

    function refresh(changed, initial = false) {
        queue = queue.then(() => scan(changed, initial)).catch(scanFailed);
        return queue;
    }

    // Remote filesystems can hold years of logs. Poll active files and the two
    // newest day folders between full sweeps, including across UTC midnight.
    async function hotFiles() {
        const files = new Set(cursors.keys());
        for (const file of unreadable) files.add(file);
        watch();
        for (const at of [Date.now(), Date.now() - day]) {
            const folder = path.join(root, ...new Date(at).toISOString().slice(0, 10).split('-'));
            try {
                const entries = await fs.promises.readdir(folder);
                for (const name of entries) if (filename.test(name)) files.add(path.join(folder, name));
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
        }
        return files;
    }

    // A periodic rescan repairs missed/coalesced watch events and a missing sessions root.
    let lastSweep = Date.now();
    const timer = setInterval(() => {
        if (remoteProject && !sweepFailed && Date.now() - lastSweep < 300000) {
            queue = queue.then(async () => {
                if (!disposed) await scan(await hotFiles(), false);
            }).catch(scanFailed);
        } else {
            lastSweep = Date.now();
            refresh();
        }
    }, 10000);
    timer.unref();
    return {
        ready: refresh(undefined, true),
        setSources(next) {
            for (const client of ['vscode', 'desktop', 'cli']) {
                if (!sourceEnabled(sources, client) && sourceEnabled(next, client)) enabledSince.set(client, Date.now());
            }
            sources = next;
            publish();
        },
        checkpoint(pending) {
            let boundary = since;
            const scheduled = new Set(uncommitted);
            for (const event of pending) {
                if (!event.updatedAt) continue;
                boundary = Math.min(boundary, event.updatedAt);
                scheduled.add(eventKey(event));
            }
            const keys = [];
            for (const [key, at] of seen) {
                if (at >= boundary && !scheduled.has(key)) keys.push(key);
            }
            return { since: boundary, keys };
        },
        refresh: () => refresh(),
        dispose() {
            disposed = true;
            clearTimeout(pending);
            clearInterval(timer);
            if (waitingForRoot) fs.unwatchFile(root, rootCreated);
            watcher?.close();
        }
    };
}

module.exports = { createMonitor };

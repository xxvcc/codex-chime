const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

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
    if (meta.thread_source) return meta.thread_source === 'user';
    return ['vscode', 'cli', 'exec', 'mcp'].includes(meta.source);
}

function answer(questions, text) {
    if (typeof text !== 'string' || !text.trim()) return;
    const match = text.trim().match(/^<send_user_message_question_reply>([\s\S]+)<\/send_user_message_question_reply>$/);
    if (!match) {
        questions.clear();
        return;
    }
    const replies = parse(match[1]);
    if (!Array.isArray(replies)) return;
    for (const reply of replies) {
        const parts = parse(reply?.questionItemId);
        if (!Array.isArray(parts) || parts[0] !== 'request_user_input_async') continue;
        const [, id, index] = parts;
        const question = questions.get(id);
        if (!question || !Number.isInteger(index) || index < 0 || index >= question.count) continue;
        question.answers.add(index);
        if (question.answers.size === question.count) questions.delete(id);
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
    state.updatedAt = timestamp;
    state.questions.clear();
    if (state.turnId) return { kind, callId: '', terminal: true };
}

function applyRecord(state, record, modified) {
    const item = record?.payload;
    if (!item || !['turn_context', 'response_item', 'event_msg'].includes(record.type)) return;
    const type = record.type === 'turn_context' ? record.type : item.type;
    const turn = item.turn_id ?? item.turnId;
    const turnId = typeof turn === 'string' ? turn : undefined;
    const timestamp = Date.parse(record.timestamp) || (item.started_at * 1000) || modified;
    const questions = state.questions;
    const started = record.type === 'event_msg' && type === 'task_started';
    if (started || type === 'turn_context') {
        if (typeof item.cwd === 'string') state.cwd = item.cwd;
        if (!turnId) return;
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
            state.awaitingResponse = false;
            state.status = 'completed';
            state.startedAt ??= timestamp - Math.max(0, Number(item.duration_ms) || 0);
            state.updatedAt = timestamp;
            if (!questions.size) return { kind: 'complete', callId: '', terminal: true };
            break;
        case 'custom_tool_call':
        case 'function_call': {
            // PermissionRequest can arrive on either side of the tool's log entry.
            // Track local shells and remote identifiers without retaining arguments.
            const shell = ['shell', 'shell_command', 'exec_command', 'local_shell', 'Bash'].includes(item.name);
            if ((state.remote || shell) && typeof id === 'string' && typeof item.name === 'string') {
                state.tools ??= new Map();
                if (state.tools.size >= 64) state.tools.delete(state.tools.keys().next().value);
                state.tools.set(id, { id, name: item.name, at: timestamp, shell, done: false });
            }
            if (typeof id !== 'string' || !id || !state.turnId || typeof item.name !== 'string' ||
                !/(^|[._])request_user_input(_async)?$/.test(item.name)) return;
            if (questions.has(id) || timestamp < Date.now() - day) return;
            const items = parse(item.arguments)?.questions;
            const count = Array.isArray(items) && items.length ? items.length : 1;
            questions.set(id, { async: item.name.endsWith('_async'), count, answers: new Set(), at: timestamp });
            state.updatedAt = timestamp;
            return { kind: 'question', callId: id, toolName: item.name };
        }
        case 'function_call_output':
        case 'custom_tool_call_output': {
            const tool = state.tools?.get(id);
            if (tool) {
                if (state.remote) tool.done = true;
                else state.tools.delete(id);
            }
            const question = questions.get(id);
            if (!question) return;
            const output = parse(item.output);
            if (question.async && (output?.accepted === true || output?.status === 'pending')) return;
            questions.delete(id);
            break;
        }
        case 'user_message':
            answer(questions, item.message);
            break;
        case 'message':
            if (item.role !== 'user' || !questions.size) return;
            for (const part of [item.content].flat()) answer(questions, part?.text ?? part);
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
    return {
        file, threadId, turnId, cwd, startedAt, updatedAt,
        running: status === 'running', restored: state.restored, lastActivity: state.lastActivity,
        remaining: waiting.reduce((count, q) => count + q.count - q.answers.size, 0),
        waitingSince: waiting.length ? Math.min(...waiting.map(q => q.at)) : null,
        status: questions.size ? 'question' : status, questionIds: [...questions.keys()],
        longCommand: status === 'running' && tools.some(tool => tool.shell && !tool.done),
        ...(state.remote ? { tools } : {})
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
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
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
    let foundStart = false;
    let foundNewPrompt = false;
    while (offset > first && size - offset < 32 * 1024 * 1024) {
        const length = Math.min(chunkSize, offset - first);
        offset -= length;
        const block = await read(handle, offset, length);
        const text = block.toString('utf8');
        if (/"type"\s*:\s*"task_started"/.test(text)) {
            foundStart = true;
            if (foundNewPrompt) break;
        }
        if (/"role"\s*:\s*"user"|"type"\s*:\s*"user_message"/.test(text) &&
            !text.includes('<send_user_message_question_reply>')) foundNewPrompt = true;
    }
    // Include the first marker even when the chunk starts partway through its line.
    return Math.max(first, offset - 4096);
}

async function readRecords(handle, state, size, modified, observe) {
    let position = state.offset;
    let partial = Buffer.alloc(0);
    while (position < size) {
        const block = await read(handle, position, Math.min(chunkSize, size - position));
        if (!block.length) break;
        position += block.length;
        const lines = partial.length ? Buffer.concat([partial, block]) : block;
        let start = 0;
        for (let end = lines.indexOf(10); end !== -1; end = lines.indexOf(10, start)) {
            const bytes = lines.subarray(start, end);
            start = end + 1;
            state.offset = position - lines.length + start;
            // Never decode a partial UTF-8 character or retain tool output between polls.
            if (state.skip || bytes.length > maxLine) {
                state.skip = false;
                continue;
            }
            const record = parse(bytes.toString('utf8'));
            if (record?.payload && ['event_msg', 'response_item', 'turn_context'].includes(record.type)) {
                state.lastActivity = Date.parse(record.timestamp) || modified;
                state.parsed = true;
            }
            const event = applyRecord(state, record, modified);
            if (event) observe({ ...event, ...taskFrom(state) }, record.payload.last_agent_message, record.timestamp);
        }
        partial = lines.subarray(start);
        if (state.skip || partial.length > maxLine) {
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

function createMonitor({ sessionsDir, resume, remoteProject, onEvent = () => {}, onEvents, onChange = () => {}, onError = () => {},
    onHealth = () => {}, includeSummary = false, includeFailures = false, includeLifecycle = false }) {
    const root = path.resolve(sessionsDir);
    const cursors = new Map();
    const started = resume?.since ?? Date.now();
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
    let queue = Promise.resolve();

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
        let state;
        try {
            if (same && size >= previous.size && previous.hash === await fingerprint(handle, previous.size)) {
                state = previous;
            } else {
                const header = await readHeader(handle, size);
                if (!header) {
                    cursors.delete(file);
                    return;
                }
                const main = isMain(header.record, threadId);
                state = { file, threadId, main, ino: stat.ino, birth: stat.birthtimeMs,
                    malformed: header.record?.type !== 'session_meta' };
                if (main) {
                    const offset = await snapshotStart(handle, header.offset, size);
                    state.offset = offset;
                    state.skip = offset !== header.offset;
                    const cwd = header.record.payload.cwd;
                    state.cwd = typeof cwd === 'string' ? cwd : '';
                    state.questions = new Map();
                    if (remoteProject) state.remote = true;
                }
            }
            if (state.main) {
                const priorActivity = state.lastActivity;
                await readRecords(handle, state, size, modified, (event, lastMessage, timestamp) => {
                    if (!includeLifecycle) {
                        if (event.kind === 'disconnected' || event.kind === 'quota') event.kind = 'failed';
                        if (!['complete', 'failed', 'question'].includes(event.kind)) return;
                    }
                    // A rewritten rollout may describe the same terminal error more generically.
                    const key = eventKey(event);
                    const duplicate = seen.has(key);
                    // Undated entries inherit mtime, which can change on every append.
                    seen.set(key, timestamp ? event.updatedAt : Infinity);
                    if (seen.size > 2048) seen.delete(seen.keys().next().value);
                    if (duplicate || (initial && !resume) || event.updatedAt < started ||
                        (event.kind === 'failed' && !includeFailures)) return;
                    if (event.kind === 'disconnected') state.awaitingResponse = true;
                    if (event.kind === 'complete' && typeof lastMessage === 'string' &&
                        (typeof includeSummary === 'function' ? includeSummary() : includeSummary)) {
                        event.summary = Array.from(lastMessage.trim().slice(0, 200)).slice(0, 100).join('');
                    }
                    uncommitted.add(key);
                    events.push(event);
                });
                if ((initial && !events.length) || state.lastActivity < started) state.restored = true;
                else if (state.lastActivity !== priorActivity) state.restored = false;
            }
            if (state.parsed) lastParsed = Date.now();
            state.hash = await fingerprint(handle, size);
            state.size = size;
            state.mtime = stat.mtimeMs;
            cursors.set(file, state);
        } finally {
            await handle.close();
        }
        for (const event of events) {
            if (disposed) return;
            if (event.kind === 'question' && !state.questions.has(event.callId)) continue;
            if (remoteProject && !remoteProject(event.cwd)) continue;
            batch.push(event);
            onEvent(event);
        }
    }

    function publish() {
        const cutoff = Date.now() - day;
        const latest = new Map();
        for (const state of cursors.values()) {
            if (!state.turnId || !state.status || (remoteProject && !remoteProject(state.cwd))) continue;
            const previous = latest.get(state.threadId);
            if (!previous || newerTask(state, previous)) latest.set(state.threadId, state);
        }
        const tasks = [...latest.values()].filter(state => state.updatedAt >= cutoff ||
            (state.status === 'running' && state.lastActivity >= cutoff))
            .map(taskFrom).sort((a, b) => b.updatedAt - a.updatedAt);
        let recent = 0;
        const visible = tasks.filter(task => task.status === 'running' || task.status === 'question' || ++recent <= 20);
        const snapshot = JSON.stringify(visible);
        if (!disposed && snapshot !== lastSnapshot) {
            lastSnapshot = snapshot;
            onChange(visible);
        }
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
                if (!disposed && error.code !== 'ENOENT') onError(error);
            });
        } catch (error) {
            if (error.code !== 'ENOENT') onError(error);
        }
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
        let errorSeen = false;
        const batch = [];
        for (const file of changed ?? await listFiles()) {
            if (disposed) return;
            try { await update(file, initial, batch); } catch (error) {
                if (error.code === 'ENOENT') cursors.delete(file);
                else {
                    errorSeen = true;
                    onError(error);
                }
            }
        }
        const recent = [...cursors.values()];
        const formatFiles = recent.filter(state => state.malformed || (state.main && state.parsed && !state.status)).length;
        const status = errorSeen ? 'error' : !recent.length ? 'waiting' :
            recent.some(state => state.main && state.status) ? 'listening' : formatFiles ? 'format' : 'unverified';
        const health = { status, lastRead, lastParsed, files: recent.length, formatFiles };
        if (remoteProject) health.polling = !watcher;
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
        if (!disposed && onEvents) onEvents(batch.sort((a, b) => a.updatedAt - b.updatedAt));
    }

    function refresh(changed, initial = false) {
        queue = queue.then(() => scan(changed, initial)).catch(onError);
        return queue;
    }

    // Remote filesystems can hold years of logs. Poll active files and the two
    // newest day folders between full sweeps, including across UTC midnight.
    async function hotFiles() {
        const files = new Set(cursors.keys());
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
        if (remoteProject && Date.now() - lastSweep < 300000) {
            queue = queue.then(async () => {
                if (!disposed) await scan(await hotFiles(), false);
            }).catch(onError);
        } else {
            lastSweep = Date.now();
            refresh();
        }
    }, 10000);
    timer.unref();
    return {
        ready: refresh(undefined, true),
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
            watcher?.close();
        }
    };
}

module.exports = { createMonitor };

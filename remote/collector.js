'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { version } = require('./package.json');
const { source, privateDirectory, digest, readFile, save, uuid } = require('./storage');
const { hookState, pendingApprovals, requests } = require('./approvals');
const shared = fs.existsSync(path.join(__dirname, 'session-monitor.js')) ? './' : '../';
const { createMonitor } = require(shared + 'session-monitor');
const { createTurnProof } = require(shared + 'turn-origin');

const minute = 60000;
const maxQueued = 2048;

function turnKey(value) {
    if (uuid.test(value)) return value;
    const hash = digest(value);
    return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20)].join('-');
}

function identity(row, projectKey) {
    return {
        threadId: row.threadId, turnId: turnKey(row.turnId), projectKey,
        startedAt: row.startedAt || row.updatedAt, updatedAt: row.updatedAt
    };
}

function eventKey(event) {
    return digest(JSON.stringify([event.threadId, event.turnId, event.terminal ? 'terminal' : event.kind, event.callId]));
}

// The local UI persists acknowledgments across windows. Keep unconfirmed
// events per client and project set so an SSH host restart can retry delivery.
function outbox(directory, clientId, roots) {
    const folder = privateDirectory(path.join(directory, 'outbox'));
    // A session header alone cannot authenticate a turn. Never replay a
    // previous collector's queue, even if the thread and project still match.
    const prefix = digest(JSON.stringify(['turnVerified', clientId, roots.slice().sort()])) + '-';
    const filename = key => path.join(folder, prefix + key + '.json');
    const pending = new Map();
    for (const name of fs.readdirSync(folder)) {
        if (!/^[a-f0-9]{32}-[a-f0-9]{32}\.json$/.test(name)) continue;
        const candidate = path.join(folder, name);
        try {
            if (fs.lstatSync(candidate).mtimeMs < Date.now() - minute) {
                fs.unlinkSync(candidate);
            } else if (name.startsWith(prefix) && pending.size < maxQueued) {
                const item = JSON.parse(readFile(candidate, 1024));
                if (item.turnVerified !== true || !uuid.test(item.threadId) || !uuid.test(item.turnId) ||
                    !roots.includes(item.projectKey) ||
                    !Number.isSafeInteger(item.startedAt) || !Number.isSafeInteger(item.updatedAt) ||
                    !['started', 'complete', 'failed', 'quota', 'disconnected', 'cancelled', 'recovered',
                        'question', 'approval'].includes(item.kind) || typeof item.callId !== 'string' ||
                    item.callId && !/^[a-f0-9-]{32,36}$/.test(item.callId)) continue;
                const event = {
                    ...identity(item, item.projectKey), kind: item.kind, callId: item.callId,
                    terminal: !!item.terminal
                };
                if (candidate === filename(eventKey(event))) pending.set(eventKey(event), event);
            }
        } catch { /* An acknowledged event may have been pruned by another window. */ }
    }

    // Per-event files avoid clobbering a sibling window's unacknowledged batch.
    function remove(key) {
        fs.rmSync(filename(key), { force: true });
        pending.delete(key);
    }

    function enqueue(batch) {
        let overflow = false;
        for (const event of batch) {
            const key = eventKey(event);
            if (pending.has(key)) continue;
            if (pending.size >= maxQueued) {
                remove(pending.keys().next().value);
                overflow = true;
            }
            pending.set(key, event);
            try {
                save(filename(key), JSON.stringify({ ...event, turnVerified: true }), true);
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
            }
        }
        return overflow;
    }
    return { pending, enqueue, remove };
}

function createCollector({ home, folders, clientId, token, enabled, codex, send, executable,
    turnLogs = () => [], turnProof = createTurnProof(turnLogs) }) {
    const { id, roots, directory, project } = source(home, folders);
    const sessionsDir = path.join(home, 'sessions');
    const inbox = privateDirectory(path.join(directory, 'approvals'));
    const queue = outbox(directory, clientId, roots);
    const active = enabled && roots.length > 0;
    const started = Date.now();
    let health = { status: active ? 'starting' : 'off' };
    let issue;
    let approval = 'unknown';
    let approvalManaged = false;
    let hookRevision;
    let approvalTrust;
    let approvalTrustSeq;
    let trustRequest = 0;
    let lastAck = Date.now();
    let allowApprovalProbe = false;
    let rows = [];
    let latestRows = [];
    let lastOversizeAt;
    const visible = new Map();
    const checks = new Map();
    const evidence = event => visible.get(event.threadId) || checks.get(event.threadId);
    let records = [];
    let lastHookAt;
    let tasks;
    let tasksAt;
    let lastSnapshot = '';
    let seq = 0;
    let monitor;
    let stopped = false;
    let inFlight = false;
    let dirty = false;
    let retry = 0;
    let timer;
    let hookWatcher;
    let hookTimer;
    const knownApprovals = new Map();

    function status() {
        const missing = active && !fs.existsSync(sessionsDir);
        const reason = !roots.length ? 'noWorkspace' : issue || (missing ? 'missing' : health.polling ? 'polling' : undefined);
        return { status: health.status, partial: health.partial, reason,
            approval: approval === 'installed' && lastHookAt !== undefined ? 'verified' : approval,
            approvalTrust, approvalTrustSeq, approvalManaged, lastHookAt, lastOversizeAt,
            protocol: 1, vscodeOnly: true, turnVerified: true, sourceId: id, now: Date.now() };
    }

    function notify(delay = 0) {
        if (stopped) return;
        dirty = true;
        if (inFlight || retry && timer) return;
        if (timer && delay) return;
        clearTimeout(timer);
        timer = setTimeout(deliver, delay);
    }

    async function deliver() {
        timer = undefined;
        if (stopped || inFlight) return;
        inFlight = true;
        dirty = false;
        // Filesystem enumeration can return a terminal event before its start
        // after a restart even when both records have the same timestamp.
        // The Windows ACK commits the whole frame. Keep unverified events
        // here so recovery can still request checks for rows outside the UI.
        // A partial scan can safely release the other readable sessions.
        const readable = health.status !== 'error' || health.partial;
        const cutoff = Date.now() - minute;
        const ready = [...queue.pending.values()]
            .filter(item => readable && item.updatedAt >= cutoff && evidence(item)?.projectKey === item.projectKey)
            .sort((a, b) => a.updatedAt - b.updatedAt || Number(b.kind === 'started') - Number(a.kind === 'started') ||
                Number(!!a.terminal) - Number(!!b.terminal));
        const events = ready.slice(0, 32);
        const next = JSON.stringify(tasks);
        const include = tasks && next !== lastSnapshot;
        const frame = { ...status(), seq: ++seq, token, events, moreEvents: ready.length > events.length,
            lastRead: health.lastRead, lastParsed: health.lastParsed };
        // Only send overflow rows needed to recheck this frame's events.
        const extra = new Set();
        for (const event of events) {
            const row = checks.get(event.threadId);
            // A queued event can predate a move to another workspace root.
            if (row?.projectKey === event.projectKey) extra.add(row);
        }
        if (extra.size) frame.checks = [...extra];
        if (include) {
            frame.tasks = tasks;
            frame.tasksAt = tasksAt;
        }
        let timeout;
        try {
            const ack = await Promise.race([send(frame), new Promise(resolve => { timeout = setTimeout(resolve, 7500); })]);
            if (stopped) return;
            if (!ack?.accepted) throw new Error('No acknowledgment');
            lastAck = Date.now();
            if (include) lastSnapshot = next;
            for (const event of events) {
                const key = eventKey(event);
                if (queue.pending.get(key) === event) queue.remove(key);
            }
            for (const [key, event] of queue.pending) {
                if (event.updatedAt < Date.now() - minute) queue.remove(key);
            }
            retry = 0;
        } catch {
            retry = Math.min(12000, retry * 2 || 500);
        } finally {
            clearTimeout(timeout);
            inFlight = false;
            // Rows awaiting a read retry wake on refresh or heartbeat, never
            // in an immediate resend loop with no events.
            if (!stopped && (dirty || retry || frame.moreEvents)) notify(retry);
        }
    }

    function refresh(batch) {
        if (stopped || !active) return;
        // Match the hook inbox lifetime. An SSH window can stay open for
        // weeks, and a completed approval cannot stay in memory indefinitely.
        const cutoff = Date.now() - 86400000;
        for (const [key, at] of knownApprovals) if (at < cutoff) knownApprovals.delete(key);
        // The hook inbox is shared by all clients. Only a matching editor
        // rollout may verify the hook or contribute an approval.
        lastHookAt = undefined;
        if (records.length) {
            const turns = new Map(latestRows.map(row => [row.threadId, digest(row.turnId)]));
            lastHookAt = records.findLast(row => row.turnHash && turns.get(row.threadId) === row.turnHash)?.at;
        }
        const events = [];
        for (const item of batch) {
            if (item.turnVerified !== true) continue;
            const root = project(item.cwd);
            if (!root || !item.turnId || !uuid.test(item.threadId)) continue;
            events.push({
                ...identity(item, root), kind: item.kind,
                callId: item.callId ? digest(item.callId) : '', terminal: !!item.terminal
            });
        }
        const latest = [];
        for (const row of rows) {
            const root = project(row.cwd);
            if (!root || !uuid.test(row.threadId)) continue;
            const approvals = pendingApprovals(row, records);
            const base = identity(row, root);
            for (const request of approvals) {
                if (knownApprovals.has(request.id)) continue;
                knownApprovals.set(request.id, request.at);
                if (knownApprovals.size > maxQueued) knownApprovals.delete(knownApprovals.keys().next().value);
                if (request.at >= started) {
                    events.push({ ...base, updatedAt: request.at, callId: request.id, kind: 'approval' });
                }
            }
            const waitingSince = Math.min(row.waitingSince ?? Infinity, approvals[0]?.at ?? Infinity);
            const { approvalProbeKey } = row;
            latest.push({
                ...base, status: row.status, lastActivity: row.lastActivity || row.updatedAt,
                logEpoch: row.logEpoch, logOffset: row.logOffset, logModified: row.logModified,
                suspectedSince: row.suspectedSince, suspectedCount: row.suspectedCount,
                ...(allowApprovalProbe && typeof approvalProbeKey === 'string' &&
                    /^[a-f0-9]{32}$/.test(approvalProbeKey) && { approvalProbeKey }),
                running: row.running, restored: !!row.restored, remaining: row.remaining,
                questionIds: row.questionIds.slice(-32).map(digest), approvalIds: approvals.slice(-32).map(item => item.id),
                waitingSince: Number.isFinite(waitingSince) ? waitingSince : null
            });
        }
        latest.sort((a, b) => Number(!!b.waitingSince) - Number(!!a.waitingSince) || Number(b.running) - Number(a.running));
        const snapshot = latest.slice(0, 64);
        // The regular snapshot is bounded. Retain enough extra evidence for
        // every queued event, even when it is outside that snapshot.
        checks.clear();
        visible.clear();
        const needed = new Set([...queue.pending.values(), ...events].map(event => event.threadId));
        for (const task of snapshot) {
            visible.set(task.threadId, task);
            needed.delete(task.threadId);
        }
        for (const row of latestRows) {
            if (!needed.size) break;
            if (!needed.has(row.threadId)) continue;
            const root = project(row.cwd);
            if (!root) continue;
            checks.set(row.threadId, {
                ...identity(row, root), status: row.status, logEpoch: row.logEpoch,
                logOffset: row.logOffset, logModified: row.logModified,
                questionIds: row.questionIds.slice(-32).map(digest),
                approvalIds: pendingApprovals(row, records).slice(-32).map(item => item.id)
            });
            needed.delete(row.threadId);
        }
        const serialized = JSON.stringify(snapshot);
        if (serialized !== JSON.stringify(tasks)) {
            tasks = snapshot;
            tasksAt = Date.now();
        }
        // A request can be answered or its conversation moved to another
        // workspace root while the SSH link is down. Missing evidence waits.
        function keep(event) {
            const task = evidence(event);
            if (!task) return true;
            if (task.projectKey !== event.projectKey) return false;
            if (event.kind === 'question') return task.questionIds.includes(event.callId);
            if (event.kind === 'approval') return task.approvalIds.includes(event.callId);
            return true;
        }
        for (const [key, event] of queue.pending) {
            if (!keep(event)) {
                try { queue.remove(key); } catch { issue = 'storage'; }
            }
        }
        try {
            if (queue.enqueue(events.filter(keep)) || latest.length > 64) issue = 'overload';
        } catch { issue = 'storage'; }
        if (events.length || queue.pending.size || serialized !== lastSnapshot) notify(events.length ? 0 : 300);
    }

    async function checkTrust(state) {
        const revision = state.revision;
        if (!revision || !folders.length) return;
        const request = ++trustRequest;
        const result = await state.checkTrust(executable, folders[0]);
        if (stopped || revision !== hookRevision || request !== trustRequest) return;
        approvalTrust = result;
        approvalTrustSeq = request;
        allowApprovalProbe = ['untrusted', 'disabled', 'modified'].includes(result);
        if (tasks) refresh([]);
        notify();
        return result;
    }

    function updateApprovals() {
        let state;
        try {
            state = hookState(directory);
            approval = state.status;
        } catch { approval = 'unknown'; }
        approvalManaged = state?.managed === true;
        if (hookRevision !== state?.revision) {
            trustRequest++;
            hookRevision = state?.revision;
            approvalTrust = undefined;
            approvalTrustSeq = undefined;
            if (hookRevision && executable) void checkTrust(state);
        }
        allowApprovalProbe = state?.installed === false || ['untrusted', 'disabled', 'modified'].includes(approvalTrust);
        if (!active || !state?.installed) {
            records = [];
            lastOversizeAt = undefined;
        }
        if (active) {
            try {
                // Keep enforcing the 24-hour limit after uninstall, without
                // advertising a listener or exposing the retained records.
                records = requests(inbox, !!state?.installed);
                if (!state?.installed) return;
                save(path.join(directory, 'listening'), '');
                const marker = fs.lstatSync(path.join(directory, 'oversized'), { throwIfNoEntry: false });
                lastOversizeAt = marker?.isFile() ? Math.floor(marker.mtimeMs) : undefined;
            } catch { issue = 'storage'; }
        }
    }

    function heartbeat() {
        updateApprovals();
        if (tasks) refresh([]);
        // An idle channel needs only a heartbeat. A changed token starts a
        // fresh collector, which sends the complete scoped snapshot.
        notify();
    }

    updateApprovals();
    if (active) {
        monitor = createMonitor({
            sessionsDir, remoteProject: project, turnProof, includeLifecycle: true, includeFailures: true,
            onChange(value, all = value) {
                rows = value.filter(row => row.turnVerified === true);
                latestRows = all.filter(row => row.turnVerified === true);
            },
            onHealth(value) {
                health = value;
                if (value.status === 'error') issue = 'permission';
                else if (issue === 'permission') issue = undefined;
            },
            onError(error, details) {
                if (details?.partial) return;
                issue = 'permission';
                health = { ...health, status: 'error', partial: false };
                notify();
            },
            onEvents: refresh
        });
        try {
            hookWatcher = fs.watch(inbox, { persistent: false }, () => {
                clearTimeout(hookTimer);
                hookTimer = setTimeout(() => {
                    updateApprovals();
                    if (tasks) refresh([]);
                    notify();
                }, 60);
            });
            hookWatcher.on('error', () => {
                hookWatcher.close();
                issue = 'polling';
            });
        } catch { issue = 'polling'; }
    }
    const interval = active ? setInterval(heartbeat, 12000) : undefined;
    interval?.unref();
    return {
        directory, token, heartbeat,
        connected: () => !stopped && Date.now() - lastAck < 45000,
        checkTrust() {
            updateApprovals();
            return checkTrust(hookState(directory));
        },
        handshake() { return { ...status(), version, roots, codex }; },
        refresh: () => monitor?.refresh(),
        ready: monitor?.ready,
        dispose() {
            stopped = true;
            clearInterval(interval);
            clearTimeout(timer);
            clearTimeout(hookTimer);
            monitor?.dispose();
            hookWatcher?.close();
        }
    };
}

module.exports = { createCollector };

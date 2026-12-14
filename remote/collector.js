'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { version } = require('./package.json');
const { source, privateDirectory, digest, readFile, save, uuid } = require('./storage');
const { hookState, pendingApprovals, requests } = require('./approvals');
const { createMonitor } = require(fs.existsSync(path.join(__dirname, 'session-monitor.js'))
    ? './session-monitor' : '../session-monitor');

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
    const prefix = digest(JSON.stringify([clientId, roots.slice().sort()])) + '-';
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
                if (!uuid.test(item.threadId) || !uuid.test(item.turnId) || !roots.includes(item.projectKey) ||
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
                save(filename(key), JSON.stringify(event), true);
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
            }
        }
        return overflow;
    }
    return { pending, enqueue, remove };
}

function createCollector({ home, folders, clientId, token, enabled, codex, send, executable }) {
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
    let lastAck = Date.now();
    let allowApprovalProbe = false;
    let rows = [];
    let records = [];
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
    const knownApprovals = new Set();
    // Interaction records live only for this connection, including ACK retries.
    const interactions = new Set();

    function status() {
        const missing = active && !fs.existsSync(sessionsDir);
        const reason = !roots.length ? 'noWorkspace' : issue || (missing ? 'missing' : health.polling ? 'polling' : undefined);
        return { status: health.status, reason, approval, approvalTrust, approvalManaged,
            lastHookAt: records.at(-1)?.at, protocol: 1, sourceId: id, now: Date.now() };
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
        const events = [...queue.pending.values()]
            .filter(item => item.updatedAt >= Date.now() - minute)
            .sort((a, b) => a.updatedAt - b.updatedAt || Number(b.kind === 'started') - Number(a.kind === 'started') ||
                Number(!!a.terminal) - Number(!!b.terminal))
            .slice(0, 32);
        const next = JSON.stringify(tasks);
        const include = tasks && next !== lastSnapshot;
        const frame = { ...status(), seq: ++seq, token, events,
            lastRead: health.lastRead, lastParsed: health.lastParsed };
        if (interactions.size) {
            for (const item of interactions) if (item.at < frame.now - minute) interactions.delete(item);
            frame.interactions = [...interactions].slice(0, 32);
        }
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
            for (const item of frame.interactions || []) interactions.delete(item);
            for (const event of events) queue.remove(eventKey(event));
            for (const [key, event] of queue.pending) {
                if (event.updatedAt < Date.now() - minute) queue.remove(key);
            }
            retry = 0;
        } catch {
            retry = Math.min(12000, retry * 2 || 500);
        } finally {
            clearTimeout(timeout);
            inFlight = false;
            if (!stopped && (dirty || retry || queue.pending.size || interactions.size)) notify(retry);
        }
    }

    function refresh(batch) {
        if (stopped || !active) return;
        const events = [];
        for (const item of batch) {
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
                knownApprovals.add(request.id);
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
                running: row.running, restored: !!row.restored, remaining: row.remaining, longCommand: row.longCommand,
                questionIds: row.questionIds.slice(-32).map(digest), approvalIds: approvals.slice(-32).map(item => item.id),
                waitingSince: Number.isFinite(waitingSince) ? waitingSince : null
            });
        }
        latest.sort((a, b) => Number(!!b.waitingSince) - Number(!!a.waitingSince) || Number(b.running) - Number(a.running));
        const snapshot = latest.slice(0, 64);
        const serialized = JSON.stringify(snapshot);
        if (serialized !== JSON.stringify(tasks)) {
            tasks = snapshot;
            tasksAt = Date.now();
        }
        // A request can be answered while the SSH link is down.
        for (const [key, event] of queue.pending) {
            if (event.kind !== 'question' && event.kind !== 'approval') continue;
            const task = tasks.find(item => item.threadId === event.threadId);
            const ids = event.kind === 'question' ? task?.questionIds : task?.approvalIds;
            if (ids && !ids.includes(event.callId)) {
                try { queue.remove(key); } catch { issue = 'storage'; }
            }
        }
        try {
            if (queue.enqueue(events) || latest.length > 64) issue = 'overload';
        } catch { issue = 'storage'; }
        if (events.length || serialized !== lastSnapshot) notify(events.length ? 0 : 300);
    }

    async function checkTrust(state) {
        const revision = state.revision;
        if (!revision || !folders.length) return;
        const result = await state.checkTrust(executable, folders[0]);
        if (stopped || revision !== hookRevision) return;
        approvalTrust = result;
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
            hookRevision = state?.revision;
            approvalTrust = undefined;
            if (hookRevision && executable) void checkTrust(state);
        }
        allowApprovalProbe = state?.installed === false || ['untrusted', 'disabled', 'modified'].includes(approvalTrust);
        if (active && state?.installed) {
            try {
                save(path.join(directory, 'listening'), '');
                records = requests(inbox);
                if (records.length && approval === 'installed') approval = 'verified';
            } catch { issue = 'storage'; }
        } else records = [];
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
            sessionsDir, remoteProject: project, includeLifecycle: true, includeFailures: true,
            onChange(value) { rows = value; },
            onInteraction({ kind, threadId, turnId, callId, at, projectKey }) {
                if (stopped || !roots.includes(projectKey) || !uuid.test(threadId)) return;
                if (interactions.size >= maxQueued) interactions.delete(interactions.values().next().value);
                interactions.add({ kind, threadId, projectKey, at, turnId: turnId ? turnKey(turnId) : undefined,
                    callId: callId ? digest(callId) : '' });
                notify();
            },
            onHealth(value) {
                health = value;
                if (issue === 'permission' && value.status !== 'error') issue = undefined;
            },
            onError() {
                issue = 'permission';
                health = { ...health, status: 'error' };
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

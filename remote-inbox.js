const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { atomic, day, digest, compareSnapshots } = require('./remote-bridge');

function eventKey(event) {
    const type = event.terminal ? 'terminal' : event.kind;
    return digest([event.sourceId, event.threadId, event.turnId, type, event.callId]);
}

function mergeTask(prior, row) {
    if (!prior) return row;
    const order = compareSnapshots(prior, row);
    const latest = order > 0 || (order === 0 && prior.online) ? prior : row;
    const peer = latest === row ? prior : row;
    // A peer with identical progress can keep this task reachable even if the
    // most recent publisher closed. A stale pending list cannot restore it.
    if (!latest.online && peer.online && latest.cwd === peer.cwd &&
        latest.turnId === peer.turnId && latest.status === peer.status &&
        latest.logEpoch === peer.logEpoch && latest.logOffset === peer.logOffset &&
        latest.suspectedCount === peer.suspectedCount && latest.remaining === peer.remaining &&
        isDeepStrictEqual(latest.approvalIds, peer.approvalIds) && isDeepStrictEqual(latest.questionIds, peer.questionIds)) {
        // The host may have enabled the hook without appending a log record.
        // A peer can keep the row reachable, but cannot revive a stale probe.
        return { ...peer, snapshotAt: latest.snapshotAt,
            approvalProbeKey: peer.approvalProbeKey === latest.approvalProbeKey ? peer.approvalProbeKey : undefined };
    }
    return latest;
}

// Each SSH window publishes independently. Only the elected Windows monitor
// reserves events. A short lease can be reclaimed until the player starts.
function remoteInbox(directory) {
    const folder = path.join(directory, 'remote');
    const ledger = path.join(folder, 'claimed.json');
    const backup = path.join(folder, 'claimed.backup.json');
    const owner = randomUUID();
    let last = '';
    const cache = new Map();
    function readSnapshot(file) {
        const stat = fs.statSync(file);
        const cached = cache.get(file);
        if (cached?.stamp === stat.mtimeMs && cached.ino === stat.ino && cached.size === stat.size) return cached.data;
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        cache.set(file, { data, stamp: stat.mtimeMs, ino: stat.ino, size: stat.size });
        return data;
    }

    function loadLedger(names) {
        for (const file of [ledger, backup]) {
            if (!names.has(path.basename(file))) continue;
            try {
                const saved = readSnapshot(file);
                if (!Array.isArray(saved) || !saved.every(item => Array.isArray(item) && item.length === 2 &&
                    /^[a-f0-9]{64}$/.test(item[0]) && Number.isSafeInteger(item[1]))) continue;
                if (file === backup) atomic(ledger, saved);
                return saved;
            } catch { /* Fall back only to a verified complete mirror. */ }
        }
        if (!names.has('claimed.json') && !names.has('claimed.backup.json')) return [];
    }

    // Atomically transition the reservation before giving the child its input.
    // A crash after handoff is ambiguous, so never submit that input again.
    function accept(event) {
        const key = eventKey(event);
        const lease = path.join(folder, key + '.lease');
        if (JSON.parse(fs.readFileSync(lease, 'utf8')).owner !== owner) throw new Error('Remote event lease expired');
        fs.renameSync(lease, path.join(folder, key + '.sent'));
    }

    function reserve(key, at) {
        const file = path.join(folder, key + '.lease');
        try {
            fs.writeFileSync(file, JSON.stringify({ owner, at }), { flag: 'wx' });
            return true;
        } catch (error) {
            if (error.code === 'EEXIST') return false;
            throw error;
        }
    }

    function collect({ names, batches, sent, rows, events, enabled, now, since }) {
        let error;
        const saved = loadLedger(names);
        if (!saved) throw new Error('Unreadable inbox ledger');
        const next = new Map(saved.filter(([, at]) => now - at < day));
        const finished = [];
        const leased = new Set();
        let dirty = sent.length > 0 || next.size !== saved.length;
        for (const name of sent) next.set(name.slice(0, -5), now);
        for (const file of batches) {
            try {
                const batch = readSnapshot(file);
                if (!Number.isSafeInteger(batch.at) || !Array.isArray(batch.events)) {
                    error = 'batch';
                    continue;
                }
                // A newly enabled peer may publish before the leader sees
                // the settings change. Leave its fresh work for the next poll.
                if (Number.isSafeInteger(batch.remoteAlertsSince) && batch.remoteAlertsSince > since &&
                    now - batch.at <= 60000) continue;
                if (!enabled || batch.vscodeOnly !== true || batch.turnVerified !== true || now - batch.at > 60000 ||
                    (batch.remoteAlertsSince ?? 0) !== since) {
                    finished.push(file);
                    continue;
                }
                let deferred = false;
                for (const event of batch.events) {
                    if (!event?.remote || typeof event.threadId !== 'string' || typeof event.kind !== 'string') {
                        error = 'batch';
                        continue;
                    }
                    if (event.client !== 'remote' || event.turnVerified !== true) continue;
                    const key = eventKey(event);
                    if (next.has(key) || leased.has(key)) continue;
                    const row = rows.get(event.threadId);
                    if (!row?.online || (event.snapshotAt !== undefined && compareSnapshots(row, event) < 0)) {
                        deferred = true;
                        continue;
                    }
                    // An older window or collector can leave behind a batch
                    // for a different root. Do not mark the valid root sent.
                    if (event.cwd !== row.cwd) continue;
                    if (!currentEvent(event, row)) {
                        next.set(key, now);
                        dirty = true;
                        continue;
                    }
                    // Keep a batch until a child has taken its input. Another
                    // window can recover this work if the owner disappears.
                    deferred = true;
                    if (reserve(key, now)) {
                        leased.add(key);
                        events.push(event);
                    }
                }
                if (!deferred) finished.push(file);
            } catch (failure) {
                if (failure.code !== 'ENOENT') error = 'batch';
            }
        }
        while (next.size > 8192) next.delete(next.keys().next().value);
        if (dirty) {
            atomic(ledger, [...next]);
            atomic(backup, [...next]);
        }
        for (const name of sent) fs.rmSync(path.join(folder, name), { force: true });
        for (const file of finished) fs.rmSync(file, { force: true });
        return error;
    }

    function scan(enabled, now = Date.now(), since = 0) {
        const rows = new Map();
        const visible = new Set();
        const draining = new Set();
        const windows = [];
        const batches = [];
        const sent = [];
        const names = new Set(fs.existsSync(folder) ? fs.readdirSync(folder) : []);
        let error;
        for (const name of names) {
            const file = path.join(folder, name);
            if (/^[a-f0-9]{64}\.batch$/.test(name)) {
                batches.push(file);
                continue;
            }
            if (/^[a-f0-9]{64}\.sent$/.test(name)) {
                sent.push(name);
                continue;
            }
            try {
                if (/^[a-f0-9]{64}\.lease$/.test(name)) {
                    // A crash during the exclusive write may leave an empty
                    // reservation. It never reached the sent state.
                    let at;
                    try { at = readSnapshot(file).at; } catch { /* Use the file age below. */ }
                    if (!Number.isSafeInteger(at)) at = fs.statSync(file).mtimeMs;
                    if (!enabled || now - at >= 5000) {
                        fs.rmSync(file, { force: true });
                        cache.delete(file);
                    }
                    continue;
                }
                if (!/^[a-f0-9-]{36}\.state$/.test(name)) continue;
                const data = readSnapshot(file);
                if (!Number.isSafeInteger(data.at) || !Array.isArray(data.tasks) || !Array.isArray(data.checks ?? [])) {
                    error = 'state';
                    continue;
                }
                if (now - data.at > day) {
                    fs.rmSync(file, { force: true });
                    cache.delete(file);
                    continue;
                }
                if (!enabled || data.vscodeOnly !== true || data.turnVerified !== true ||
                    (data.remoteAlertsSince ?? 0) !== since) continue;
                let online = data.online === true && now - data.at < 45000;
                if (online) {
                    try { process.kill(data.pid, 0); } catch { online = false; }
                }
                if (online && typeof data.draining === 'string') draining.add(data.draining);
                windows.push([name, data.snapshotId ?? data.at, online, data.draining]);
                for (const [index, task] of [...data.tasks, ...(data.checks || [])].entries()) {
                    if (typeof task?.threadId !== 'string' || !Array.isArray(task.approvalIds) ||
                        !Array.isArray(task.questionIds) || !task.remote) {
                        error = 'state';
                        continue;
                    }
                    if (task.client !== 'remote' || task.turnVerified !== true) continue;
                    if (index < data.tasks.length) visible.add(task.threadId);
                    else if (!(task.expires > now)) continue;
                    const row = { ...task, online, snapshotAt: task.snapshotAt ?? data.at };
                    rows.set(task.threadId, mergeTask(rows.get(task.threadId), row));
                }
            } catch (failure) {
                if (failure.code !== 'ENOENT') error = 'state';
            }
        }
        for (const key of cache.keys()) if (!names.has(path.basename(key))) cache.delete(key);
        const events = [];
        if (batches.length || sent.length) {
            try { error = collect({ names, batches, sent, rows, events, enabled, now, since }) || error; }
            catch { error = 'ledger'; }
        }
        const tasks = [];
        const checks = [];
        for (const row of rows.values()) (visible.has(row.threadId) ? tasks : checks).push(row);
        const stamp = JSON.stringify([windows, checks.length, error]);
        const changed = stamp !== last;
        last = stamp;
        events.sort((a, b) => a.updatedAt - b.updatedAt);
        return { tasks, checks, draining, changed, events, error };
    }
    return { scan, accept };
}

function currentEvent(event, row) {
    // An async question can survive a turn change. Other alerts from an
    // earlier turn go stale while the link is offline.
    if (event.kind === 'question') return row.questionIds.includes(event.callId);
    if (event.turnId !== row.turnId) return false;
    if (event.kind === 'approval') return row.approvalIds.includes(event.callId);
    if (event.kind === 'complete') return row.status === 'completed' && !row.questionIds.length && !row.approvalIds.length;
    return true;
}

function cardActions(directory, handle) {
    const folder = path.join(directory, 'actions');
    const active = new Set();
    return function consume() {
        if (!fs.existsSync(folder)) return;
        for (const name of fs.readdirSync(folder)) {
            if (!/^[\da-f-]{36}\.(json|result)$/i.test(name)) continue;
            const file = path.join(folder, name);
            if (active.has(file)) continue;
            let message;
            try {
                if (Date.now() - fs.statSync(file).mtimeMs > 30000) {
                    fs.rmSync(file, { force: true });
                    continue;
                }
                if (!name.endsWith('.json')) continue;
                message = JSON.parse(fs.readFileSync(file, 'utf8'));
            } catch { continue; }
            active.add(file);
            Promise.resolve().then(() => handle(message)).catch(() => false).then(ok => {
                fs.writeFileSync(file.replace(/\.json$/, '.result'), ok ? 'ok' : 'failed');
                fs.rmSync(file, { force: true });
            }).catch(() => {}).finally(() => active.delete(file));
        }
    };
}

module.exports = { remoteInbox, cardActions };

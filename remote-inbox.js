const fs = require('node:fs');
const path = require('node:path');
const { atomic, day, digest } = require('./remote-bridge');

function eventKey(event) {
    const type = event.terminal ? 'terminal' : event.kind;
    return digest([event.sourceId, event.threadId, event.turnId, type, event.callId]);
}

// Each local SSH window publishes independently. Only the existing elected
// Windows monitor consumes the inbox and writes a playback claim.
function remoteInbox(directory) {
    const folder = path.join(directory, 'remote');
    const ledger = path.join(folder, 'claimed.json');
    let claimed;
    let last = '';
    const cache = new Map();
    function readSnapshot(file) {
        const stat = fs.statSync(file);
        const cached = cache.get(file);
        if (cached?.stamp === stat.mtimeMs && cached.ino === stat.ino) return cached.data;
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        cache.set(file, { data, stamp: stat.mtimeMs, ino: stat.ino });
        return data;
    }

    function scan(enabled, now = Date.now()) {
        const rows = new Map();
        const windows = [];
        const batches = [];
        const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
        for (const name of names) {
            const file = path.join(folder, name);
            if (/^[a-f0-9]{64}\.batch$/.test(name)) {
                batches.push(file);
                continue;
            }
            if (!/^[a-f0-9-]{36}\.state$/.test(name)) continue;
            const data = readSnapshot(file);
            if (now - data.at > day) {
                fs.rmSync(file, { force: true });
                cache.delete(file);
                continue;
            }
            if (!enabled) continue;
            let online = data.online && now - data.at < 45000;
            if (online) {
                try { process.kill(data.pid, 0); } catch { online = false; }
            }
            windows.push([name, data.at, online]);
            for (const task of data.tasks) {
                const prior = rows.get(task.threadId);
                if (prior && (prior.online !== online ? prior.online : prior.seenAt >= data.at)) continue;
                rows.set(task.threadId, { ...task, online, seenAt: data.at });
            }
        }
        for (const key of cache.keys()) if (!names.includes(path.basename(key))) cache.delete(key);
        const stamp = JSON.stringify(windows);
        const changed = stamp !== last;
        const events = [];
        if (batches.length) {
            if (!claimed) {
                const saved = fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger, 'utf8')) : [];
                claimed = new Map(saved);
            }
            const next = new Map([...claimed].filter(([, at]) => now - at < day));
            for (const file of batches) {
                const batch = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (!enabled || now - batch.at > 60000) continue;
                for (const event of batch.events) {
                    const key = eventKey(event);
                    if (next.has(key)) continue;
                    next.set(key, now);
                    const row = rows.get(event.threadId);
                    if (!row?.online) continue;
                    if (event.kind === 'approval' && !row.approvalIds.includes(event.callId)) continue;
                    if (event.kind === 'question' && !row.questionIds.includes(event.callId)) continue;
                    if (event.kind === 'complete' && (row.questionIds.length || row.approvalIds.length)) continue;
                    events.push(event);
                }
            }
            while (next.size > 8192) next.delete(next.keys().next().value);
            atomic(ledger, [...next]);
            claimed = next;
            for (const file of batches) fs.rmSync(file, { force: true });
        }
        last = stamp;
        events.sort((a, b) => a.updatedAt - b.updatedAt);
        return { tasks: [...rows.values()], changed, events };
    }
    return { scan };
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
            if (Date.now() - fs.statSync(file).mtimeMs > 30000) {
                fs.rmSync(file, { force: true });
                continue;
            }
            if (!name.endsWith('.json')) continue;
            const message = JSON.parse(fs.readFileSync(file, 'utf8'));
            active.add(file);
            Promise.resolve().then(() => handle(message)).catch(() => false).then(ok => {
                fs.writeFileSync(file.replace(/\.json$/, '.result'), ok ? 'ok' : 'failed');
                fs.rmSync(file, { force: true });
            }).catch(() => {}).finally(() => active.delete(file));
        }
    };
}

module.exports = { remoteInbox, cardActions, eventKey };

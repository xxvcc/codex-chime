'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const manager = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \[info\] \[extension-app-server-manager\] /;
const submit = 'Reasoning summary turn-start config resolved ';
const item = 'Reasoning summary item completed ';
const maxLag = 1500;
// Without an item ID corroborating the submit, limit the interval during
// which another client could start a turn in the same conversation.
const creationLag = 350;
const rolloutLag = 250;
const tailBytes = 2 * 1024 * 1024;
const lookback = 16 * 1024 * 1024;
const marker = Buffer.from('[info] [extension-app-server-manager] Reasoning summary ');

// A view change, resume or streamed result can happen in any observing
// window. Only the app-server's local submit path opens a candidate.
function parseLog(data, offset, row) {
    const { starts, windowId } = row;
    // Search bytes first. Large bursts of unrelated extension output must
    // not allocate a string and an array entry for every unrelated line.
    let pos = 0;
    while ((pos = data.indexOf(marker, pos)) !== -1) {
        const first = pos - 24; // local timestamp, millisecond precision, trailing space
        pos += marker.length;
        if (first < 0 || (first === 0 ? offset !== 0 : data[first - 1] !== 10)) continue;
        const end = data.indexOf(10, pos);
        if (end === -1) break;
        pos = end + 1;
        if (end - first > tailBytes) continue;
        const line = data.toString('utf8', first, end).replace(/\r$/, '');
        const prefix = manager.exec(line);
        if (!prefix) continue;
        const message = line.slice(prefix[0].length);
        if (message.startsWith(submit)) {
            const fields = message.slice(submit.length);
            if (!/(?:^| )cloudFollowUp=false(?: |$)/.test(fields)) continue;
            const id = fields.match(/(?:^| )conversationId=([^ ]+)(?: |$)/)?.[1];
            if (!uuid.test(id)) continue;
            const at = Date.parse(line.slice(0, 23).replace(' ', 'T'));
            if (!Number.isFinite(at)) continue;
            const key = id.toLowerCase();
            if (!starts.has(key)) starts.set(key, []);
            starts.get(key).push({ at, windowId, position: offset + first, turns: new Set() });
        } else if (message.startsWith(item)) {
            // Match the structured suffix only. Never keep summary text.
            const match = message.match(/ threadId=([\da-f-]{36}) turnId=([\da-f-]{36})$/i);
            const last = match && starts.get(match[1].toLowerCase())?.at(-1);
            if (last && last.turns.size < 2 && uuid.test(match[2]) && Date.parse(line.slice(0, 23).replace(' ', 'T')) >= last.at) {
                last.turns.add(match[2].toLowerCase());
            }
        }
    }
}

function readLog(file, windowId, previous) {
    // Reuse complete log records on append, including when the first new
    // bytes finish a split line. Rotation or a changed boundary forces a
    // bounded rebuild. Keep only evidence, never message or summary text.
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return;
    const revision = [windowId, stat.ino, stat.birthtimeMs, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
    if (revision === previous?.revision) return previous;
    const floor = Math.max(0, stat.size - lookback);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
        const current = fs.fstatSync(fd);
        if (current.ino !== stat.ino || current.size < stat.size) return;
        const read = (start, end) => {
            const data = Buffer.alloc(end - start);
            if (fs.readSync(fd, data, 0, data.length, start) !== data.length) throw new Error('Log changed');
            return data;
        };
        const boundary = size => createHash('sha256').update(read(0, Math.min(256, size)))
            .update(read(Math.max(0, size - 256), size)).digest('hex');
        const append = previous && previous.windowId === windowId && previous.ino === stat.ino &&
            previous.birth === stat.birthtimeMs && previous.size < stat.size && previous.end >= floor &&
            previous.boundary === boundary(previous.size);
        const start = append ? previous.end : floor;
        const row = { revision, windowId, ino: stat.ino, birth: stat.birthtimeMs, size: stat.size,
            boundary: boundary(stat.size), starts: new Map() };
        if (append) {
            for (const [thread, entries] of previous.starts) {
                const recent = entries.filter(entry => entry.position >= floor);
                if (recent.length) row.starts.set(thread, recent);
            }
        }
        const offset = Math.max(0, start - 1);
        const data = read(offset, stat.size);
        row.end = Math.max(start, offset + data.lastIndexOf(10) + 1);
        // An oversized partial line can no longer yield a valid record.
        if (stat.size - row.end > tailBytes) row.end = stat.size;
        parseLog(data, offset, row);
        for (const entries of row.starts.values()) {
            for (const entry of entries) entry.inTail = entry.position >= stat.size - tailBytes;
        }
        return row;
    } finally { fs.closeSync(fd); }
}

function createTurnProof(locations) {
    let cache = new Map();
    const claims = new Map();
    const provisional = new Map();
    let dirty = true;
    function refresh() {
        const next = new Map();
        try {
            for (const { file, windowId } of locations()) {
                try {
                    const row = readLog(file, windowId, cache.get(file));
                    if (row) next.set(file, row);
                } catch { /* A closing window or unreadable log supplies no evidence. */ }
            }
        } catch { next.clear(); }
        cache = next;
        dirty = false;
    }
    function prove(threadId, turnId, startedAt) {
        if (typeof threadId !== 'string' || typeof turnId !== 'string' ||
            !uuid.test(threadId) || !uuid.test(turnId) || !Number.isSafeInteger(startedAt)) return false;
        if (dirty) refresh();
        const thread = threadId.toLowerCase(), turn = turnId.toLowerCase();
        const candidates = [];
        for (const { starts } of cache.values()) {
            for (const start of starts.get(thread) || []) {
                if (start.at <= startedAt && startedAt - start.at <= maxLag) candidates.push(start);
            }
        }
        const exact = candidates.filter(start => start.turns.has(turn));
        if (exact.length > 1 || (!exact.length && candidates.length !== 1)) return false;
        const start = exact[0] || candidates[0];
        if (start.turns.size > 1) return false;
        if (!exact.length) {
            // An early approval may precede the first item. UUIDv7 encodes the
            // actual turn creation time, independently of the rollout timestamp.
            if (!start.inTail || start.turns.size || turn[14] !== '7' || !/[89ab]/.test(turn[19])) return false;
            const created = parseInt(turn.replaceAll('-', '').slice(0, 12), 16);
            if (created < start.at || created - start.at > creationLag ||
                created > startedAt || startedAt - created > rolloutLag) return false;
        }
        // One submit cannot validate two different turns on the same thread.
        const key = thread + '/' + start.at;
        const prior = claims.get(key);
        if (prior && prior.turn !== turn) {
            if (prior.exact) return false;
            if (!exact.length) {
                prior.ambiguous = true;
                return false;
            }
            // An explicit ID supersedes a timing guess, even after another
            // scan already saw the contradiction and invalidated that turn.
            provisional.delete(thread + '/' + prior.turn);
        }
        if (!exact.length && (prior?.ambiguous || prior?.exact)) return false;
        claims.set(key, { turn, exact: !!exact.length });
        if (claims.size > 4096) claims.delete(claims.keys().next().value);
        const id = thread + '/' + turn;
        if (exact.length) provisional.delete(id);
        else {
            provisional.set(id, start.at);
            if (provisional.size > 4096) provisional.delete(provisional.keys().next().value);
        }
        return start.windowId ? { windowId: start.windowId } : true;
    }
    // Let an explicit ID arrive before a timing-only match can emit an
    // alert. The monitor retries even if the rollout itself never grows.
    prove.pending = (threadId, turnId, at) => Date.now() < at + maxLag &&
        provisional.has(threadId.toLowerCase() + '/' + turnId.toLowerCase());
    // A later item can disprove an early UUIDv7 match. A closing window or
    // rotated log cannot by itself disprove a submission we already observed.
    prove.contradicted = (threadId, turnId) => {
        const thread = threadId.toLowerCase(), turn = turnId.toLowerCase();
        const id = thread + '/' + turn;
        const at = provisional.get(id);
        if (at === undefined) return false;
        if (dirty) refresh();
        let matches = 0;
        for (const { starts } of cache.values()) {
            for (const start of starts.get(thread) || []) {
                if (start.at !== at || !start.turns.size) continue;
                if (start.turns.size !== 1 || !start.turns.has(turn) || ++matches > 1) return true;
            }
        }
        if (matches) {
            provisional.delete(id);
            const claim = claims.get(thread + '/' + at);
            if (claim?.turn === turn) claim.exact = true;
        }
        return false;
    };
    // One snapshot per monitor scan, shared by every rollout in that scan.
    prove.refresh = () => { dirty = true; };
    return prove;
}

module.exports = { createTurnProof };

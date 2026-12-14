const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function tail(file, limit) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const size = fs.fstatSync(fd).size;
        const chunk = Buffer.alloc(Math.min(size, limit));
        const length = fs.readSync(fd, chunk, 0, chunk.length, size - chunk.length);
        return chunk.toString('utf8', 0, length);
    } catch { return undefined; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

let titleIndex;
function titles(directory) {
    const file = path.join(path.dirname(directory), 'session_index.jsonl');
    let stat;
    try { stat = fs.statSync(file); } catch { return new Map(); }
    const stamp = [file, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('|');
    if (titleIndex?.stamp === stamp) return titleIndex.names;
    const names = new Map();
    const text = tail(file, 1024 * 1024);
    if (text === undefined) return names;
    for (const line of text.split('\n')) {
        if (!line.includes('thread_name')) continue;
        try {
            const { id, thread_name } = JSON.parse(line);
            if (uuid.test(id) && typeof thread_name === 'string') {
                names.set(id, thread_name.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 80));
            }
        } catch { /* Skip incomplete or truncated index lines. */ }
    }
    titleIndex = { stamp, names };
    return names;
}

// Only use activity markers from this extension host's own log directory.
// A window losing focus can emit active=false even though the tab stays open.
function sidebarHint(text, state = { active: new Set(), selected: '' }) {
    const { active } = state;
    for (const line of text.split('\n')) {
        if (line.includes('Activating Codex extension')) {
            active.clear();
            state.selected = '';
        }
        if (!line.includes('thread_stream_view_activity_changed')) continue;
        const id = line.match(/\bconversationId=([a-f0-9-]{36})\b/i)?.[1]?.toLowerCase();
        const activity = line.match(/\bactive=(true|false)\b/)?.[1];
        if (!activity) continue;
        if (activity === 'false') {
            active.delete(id);
        } else if (uuid.test(id)) {
            active.add(id);
            state.selected = id;
        } else {
            state.selected = '';
            active.clear();
        }
    }
    // Preserve the conflict for card matching without choosing a sidebar route.
    if (active.size > 1) return { sidebar: '', visible: '', multiple: [...active].sort() };
    const visible = [...active][0] || '';
    return { sidebar: visible || state.selected, visible };
}

// A quiet sidebar may emit a single marker for the entire lifetime of a window.
// Follow complete lines so ordinary log traffic cannot displace that marker.
const sidebarScanLimit = 4 * 1024 * 1024;

// On cold start, find the last activation or the oldest activity in a bounded
// lookback. Skip runs of ordinary log lines without parsing them into strings.
function sidebarStart(fd, size) {
    if (size <= sidebarScanLimit) return 0;
    const floor = Math.max(0, size - 32 * 1024 * 1024);
    let start = size - sidebarScanLimit;
    const buffer = Buffer.alloc(512 * 1024);
    for (let end = size; end > floor;) {
        const offset = Math.max(floor, end - buffer.length);
        const count = fs.readSync(fd, buffer, 0, end - offset, offset);
        const block = buffer.subarray(0, count);
        const reset = block.lastIndexOf('Activating Codex extension');
        if (reset !== -1) return offset + reset;
        if (block.includes('thread_stream_view_activity_changed')) start = Math.max(floor, offset - 1);
        if (offset === floor) break;
        end = offset + 64;
    }
    return start;
}

function sidebarBoundary(fd, end) {
    const length = Math.min(256, end);
    const bytes = Buffer.alloc(length);
    const count = fs.readSync(fd, bytes, 0, length, end - length);
    return createHash('sha256').update(bytes.subarray(0, count)).digest('hex');
}

function readSidebar(file, previous) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const { ino, birthtimeMs, size } = fs.fstatSync(fd);
        // A truncate followed by a fast rewrite can keep both the inode and size.
        const append = previous && previous.ino === ino && previous.birthtimeMs === birthtimeMs &&
            size > previous.size && sidebarBoundary(fd, previous.offset) === previous.boundary;
        const state = append ? previous.state : { active: new Set(), selected: '' };
        let offset = append ? previous.offset : sidebarStart(fd, size);
        let skipPartial = append ? previous.skipPartial : offset > 0;
        let reset = !append;
        let hint = append ? previous.hint : { sidebar: '', visible: '' };
        // Limit the initial lookback, but process every complete line in a burst of new records.
        const buffer = Buffer.alloc(Math.min(size - offset, sidebarScanLimit));
        while (offset < size) {
            const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
            if (!count) return undefined;
            const reachedEnd = offset + count === size;
            const chunk = buffer.subarray(0, count);
            const end = chunk.lastIndexOf(10) + 1;
            if (!end) {
                // Retry a split line on the next poll. Skip a single oversized line in chunks.
                if (count < sidebarScanLimit) break;
                skipPartial = true;
                offset += count;
                continue;
            }
            const first = skipPartial ? chunk.indexOf(10) + 1 : 0;
            const text = chunk.toString('utf8', first, end);
            hint = sidebarHint(text, state);
            reset ||= text.includes('Activating Codex extension');
            skipPartial = false;
            offset += end;
            if (reachedEnd) break;
        }
        return { ino, birthtimeMs, size, offset, skipPartial, boundary: sidebarBoundary(fd, offset), state, hint, reset };
    } catch { return undefined; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

function observeSidebar(context, changed) {
    if (!context.logUri?.fsPath) return () => ({});
    const file = path.join(path.dirname(context.logUri.fsPath), 'openai.chatgpt', 'Codex.log');
    let cursor = readSidebar(file);
    let current = cursor?.hint || {};
    const refresh = () => {
        cursor = readSidebar(file, cursor);
        const next = cursor?.hint || {};
        if (current.sidebar !== next.sidebar || current.visible !== next.visible ||
            current.multiple?.join() !== next.multiple?.join() || cursor?.reset) {
            current = next;
            changed(cursor?.reset);
        }
    };
    fs.watchFile(file, { persistent: false, interval: 850 }, refresh);
    context.subscriptions.push({ dispose: () => fs.unwatchFile(file, refresh) });
    return () => current;
}

function sessionPreferences(source) {
    const result = {};
    for (const [id, value] of Object.entries(source || {})) {
        if (!uuid.test(id) || !value) continue;
        const item = {};
        if (typeof value.alias === 'string') item.alias = value.alias.replace(/[\x00-\x1f]/g, '').trim().slice(0, 60);
        if (value.pinned === true) item.pinned = true;
        if (Number.isSafeInteger(value.muteUntil) && value.muteUntil > Date.now()) item.muteUntil = value.muteUntil;
        if (typeof value.mutedTurn === 'string' && value.mutedTurn.length <= 160) item.mutedTurn = value.mutedTurn;
        if (typeof value.dismissed === 'string') item.dismissed = value.dismissed.slice(0, 64);
        if (uuid.test(value.binding?.windowId) && typeof value.binding.project === 'string') {
            item.binding = { windowId: value.binding.windowId, project: value.binding.project };
        }
        if (Object.keys(item).length) result[id] = item;
    }
    return result;
}

module.exports = { titles, observeSidebar, sidebarHint, sessionPreferences };

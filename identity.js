const fs = require('node:fs');
const path = require('node:path');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function tail(file, limit) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
        const size = fs.fstatSync(fd).size;
        const chunk = Buffer.alloc(Math.min(size, limit));
        const length = fs.readSync(fd, chunk, 0, chunk.length, size - chunk.length);
        return chunk.toString('utf8', 0, length);
    } catch { return ''; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

function titles(directory) {
    const names = new Map();
    const file = path.join(path.dirname(directory), 'session_index.jsonl');
    for (const line of tail(file, 1024 * 1024).split('\n')) {
        if (!line.includes('thread_name')) continue;
        try {
            const { id, thread_name } = JSON.parse(line);
            if (uuid.test(id) && typeof thread_name === 'string') {
                names.set(id, thread_name.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 80));
            }
        } catch { /* Skip incomplete or truncated index lines. */ }
    }
    return names;
}

// Only use activity markers from this extension host's own log directory.
// A window losing focus can emit active=false even though the tab stays open.
function sidebarHint(text) {
    const active = new Set();
    let selected = '';
    for (const line of text.split('\n')) {
        if (line.includes('Activating Codex extension')) {
            active.clear();
            selected = '';
        }
        if (!line.includes('thread_stream_view_activity_changed')) continue;
        const id = line.match(/\bconversationId=([a-f0-9-]{36})\b/i)?.[1]?.toLowerCase();
        const state = line.match(/\bactive=(true|false)\b/)?.[1];
        if (!state) continue;
        if (state === 'false') {
            active.delete(id);
        } else if (uuid.test(id)) {
            active.add(id);
            selected = id;
        } else {
            selected = '';
            active.clear();
        }
    }
    // Preserve the conflict for card matching without choosing a sidebar route.
    if (active.size > 1) return { sidebar: '', visible: '', multiple: [...active].sort() };
    const visible = [...active][0] || '';
    return { sidebar: visible || selected, visible };
}

function observeSidebar(context, changed) {
    if (!context.logUri?.fsPath) return () => ({});
    const file = path.join(path.dirname(context.logUri.fsPath), 'openai.chatgpt', 'Codex.log');
    const read = () => sidebarHint(tail(file, 256 * 1024));
    let current = read();
    const refresh = () => {
        const next = read();
        if (current.sidebar !== next.sidebar || current.visible !== next.visible ||
            current.multiple?.join() !== next.multiple?.join()) {
            current = next;
            changed();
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

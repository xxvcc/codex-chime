const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { registrations, routeFor } = require('./workspace');
const { titles } = require('./identity');
const { createHash } = require('node:crypto');

function projectRule(settings, root, cwd) {
    const base = root.toLowerCase() + '\\';
    const local = String(cwd || '').replaceAll('/', '\\').replace(/^\\\\\?\\/, '').toLowerCase() + '\\';
    const location = local.startsWith(base) ? local : base;
    let best;
    for (const project of settings.projects) {
        const folder = project.path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
        if (location.startsWith(folder + '\\') && (!best || folder.length > best.path.length)) best = project;
    }
    return best;
}

const rank = { approval: 0, question: 0, running: 1, completed: 2, failed: 2, cancelled: 2 };

// A task has one row per conversation. A receipt may arrive before the rollout
// is flushed, or survive it when the user turns off monitoring.
function snapshot(directory, live, settings, entries, references) {
    const owners = registrations(directory);
    const names = titles(directory);
    const rows = new Map();
    const routes = {};
    const byThread = new Map();
    const requests = new Map();
    for (const item of live.tasks) {
        const { threadId, startedAt, updatedAt, status } = item;
        const route = routeFor(owners, threadId, item.cwd, threadId, settings.sessions?.[threadId]?.binding);
        rows.set(threadId, { id: threadId, startedAt, updatedAt, status, unread: false });
        routes[threadId] = route;
        byThread.set(threadId, item);
        requests.set(threadId, new Map((item.questionIds || []).map(key => ['question/' + key, item.waitingSince || startedAt])));
    }
    const matched = new Set();
    for (const entry of entries) {
        const ref = references.get(entry.id);
        if (!ref?.route || entry.reason === 'resolved') continue;
        const thread = ref.route.session || entry.id;
        const current = byThread.get(thread);
        const sameTurn = current && ref.turn_id === current.turnId;
        const waiting = entry.pending && (!current || sameTurn || entry.at >= current.startedAt ||
            (entry.event === 'question' && current.questionIds?.includes(ref.tool_use_id)));
        const completion = sameTurn && ((entry.event === 'complete' && current.status === 'completed') ||
            (['failed', 'disconnected', 'quota'].includes(entry.event) && current.status === 'failed') ||
            (entry.event === 'cancelled' && current.status === 'cancelled'));
        if (!waiting && !completion) continue;
        if (waiting && sameTurn && ['completed', 'failed', 'cancelled'].includes(current.status)) continue;
        if (waiting) {
            if (!requests.has(thread)) requests.set(thread, new Map());
            const active = requests.get(thread);
            const key = entry.event + '/' + (ref.tool_use_id || entry.id);
            if (!active.has(key)) active.set(key, entry.at);
        }
        if (matched.has(thread)) continue;
        matched.add(thread);
        const prior = rows.get(thread);
        const status = waiting ? entry.event : current.status;
        const id = entry.id;
        const preference = settings.sessions?.[thread];
        const existing = routes[thread] || routeFor(owners, thread, ref.route.project, id, preference?.binding);
        const valid = owners.some(owner => owner.windowId === ref.route.windowId && owner.roots.includes(ref.route.project));
        const route = valid && existing.source !== 'manual' && entry.trigger !== 'log' ? ref.route : existing;
        delete routes[thread];
        routes[id] = { ...route, id };
        rows.set(thread, {
            id, status, project: entry.project, unread: entry.unread,
            startedAt: prior?.startedAt || entry.at, updatedAt: completion ? current.updatedAt : entry.at
        });
    }
    for (const [thread, row] of rows) {
        const current = byThread.get(thread);
        const route = routes[row.id];
        const preference = settings.sessions?.[thread];
        const profile = projectRule(settings, route.project || '', current?.cwd);
        const projectName = path.win32.basename(route.project || '');
        row.project = profile?.displayName || projectName || row.project || 'Codex';
        row.color = profile?.color || '';
        row.projectKey = createHash('sha256').update((route.project || row.project).toLowerCase()).digest('hex').slice(0, 16);
        row.title = preference?.alias || names.get(thread) || '';
        row.source = route.ambiguous ? 'ambiguous' : route.source || 'session';
        row.bound = !!preference?.binding;
        const pending = requests.get(thread);
        row.pendingCount = pending?.size || 0;
        row.waitingSince = row.pendingCount ? Math.min(...pending.values()) : null;
        row.remaining = current?.remaining || 0;
        row.running = current?.running ?? row.status === 'running';
        row.lastActivity = current?.lastActivity || row.updatedAt;
        row.stale = row.running && !row.pendingCount && (current?.restored === true || (settings.idleMinutes > 0 &&
            Date.now() - row.lastActivity >= settings.idleMinutes * 60000));
        row.pinned = preference?.pinned === true;
        row.round = createHash('sha256').update(String(current?.turnId || references.get(row.id)?.turn_id || row.id)).digest('hex');
        row.hidden = preference?.dismissed === row.round;
    }
    const tasks = [...rows.values()].sort((a, b) => rank[a.status] - rank[b.status] ||
        Number(b.pinned) - Number(a.pinned) || a.waitingSince - b.waitingSince || b.updatedAt - a.updatedAt);
    return { owner: process.pid, monitor: live.monitor, tasks, routes, finishes: live.finishes || [], language: settings.language,
        floating: settings.floating === true && !settings.presentation };
}

function shareTasks(directory) {
    const file = path.join(directory, 'live.json');
    const temporary = file + '.' + process.pid + '.tmp';
    let previous;
    return {
        sync(live, settings, entries, references) {
            if (!live.leader) {
                try {
                    const latest = JSON.parse(fs.readFileSync(file, 'utf8'));
                    process.kill(latest.owner, 0);
                    if (Array.isArray(latest.tasks) && latest.monitor && latest.routes) return latest;
                } catch { /* Waiting for the elected host to publish. */ }
                return { monitor: live.monitor, tasks: [], routes: {} };
            }
            const latest = snapshot(directory, live, settings, entries, references);
            const text = JSON.stringify(latest);
            if (text !== previous) {
                try {
                    fs.mkdirSync(directory, { recursive: true });
                    fs.writeFileSync(temporary, text);
                    fs.renameSync(temporary, file);
                    previous = text;
                } catch {
                    latest.monitor = { ...latest.monitor, status: 'error' };
                }
            }
            return latest;
        },
        dispose() {
            try {
                if (previous && fs.readFileSync(file, 'utf8') === previous) fs.rmSync(file);
                fs.rmSync(temporary, { force: true });
            } catch { /* A new owner replaces stale snapshots. */ }
        }
    };
}

function floatingPanel({ directory, powershell, extensionPath, action }) {
    let child;
    function stop() {
        const current = child;
        child = undefined;
        current?.kill();
    }
    return {
        sync(enabled) {
            if (!enabled) return stop();
            if (child) return;
            const current = spawn(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-File',
                path.join(extensionPath, 'chime-float.ps1'), '-Directory', directory, '-OwnerPid', String(process.pid)],
                { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
            child = current;
            const lines = createInterface({ input: current.stdout });
            lines.on('line', line => {
                if (current !== child) return;
                let message;
                try { message = JSON.parse(line); } catch { return; }
                if (message.action === 'close') action('close');
                else if (['open', 'read', 'dismiss', 'pin', 'bind', 'unbind', 'rename'].includes(message.action)) {
                    action(message.action, message.id);
                }
            });
            current.once('error', () => { /* close handles startup failures too. */ });
            current.once('close', code => {
                lines.close();
                if (current !== child) return;
                child = undefined;
                if (code !== 0) action('error');
            });
        },
        dispose: stop
    };
}

module.exports = { snapshot, shareTasks, floatingPanel, projectRule };

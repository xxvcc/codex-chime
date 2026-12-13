const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { registrations, routeFor } = require('./workspace');

function projectLabel(settings, root, cwd) {
    const base = root.toLowerCase() + '\\';
    const local = String(cwd || '').replaceAll('/', '\\').replace(/^\\\\\?\\/, '').toLowerCase() + '\\';
    const location = local.startsWith(base) ? local : base;
    let best;
    for (const project of settings.projects) {
        const folder = project.path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
        if (location.startsWith(folder + '\\') && (!best || folder.length > best.path.length)) best = project;
    }
    return best?.displayName || path.win32.basename(root) || 'Codex';
}

const rank = { approval: 0, question: 0, running: 1, completed: 2, failed: 2, cancelled: 2 };

// A task has one row per conversation. A receipt may arrive before the rollout
// is flushed, or survive it when the user turns off monitoring.
function snapshot(directory, live, settings, entries, references) {
    const owners = registrations(directory);
    const rows = new Map();
    const routes = {};
    const byThread = new Map();
    for (const item of live.tasks) {
        const { threadId, startedAt, updatedAt, status } = item;
        const route = routeFor(owners, threadId, item.cwd, threadId);
        const project = projectLabel(settings, route.project, item.cwd);
        rows.set(threadId, { id: threadId, startedAt, updatedAt, status, project, unread: false });
        routes[threadId] = route;
        byThread.set(threadId, item);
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
        const completion = sameTurn && entry.event === 'complete' && current.status === 'completed';
        if (matched.has(thread) || (!waiting && !completion)) continue;
        if (waiting && sameTurn && ['completed', 'failed', 'cancelled'].includes(current.status)) continue;
        matched.add(thread);
        const prior = rows.get(thread);
        const status = waiting ? entry.event : 'completed';
        const id = entry.id;
        const route = ref.route.windowId ? ref.route : (routes[thread] || ref.route);
        delete routes[thread];
        routes[id] = { ...route, id };
        rows.set(thread, {
            id, status, project: entry.project || prior?.project || 'Codex', unread: entry.unread,
            startedAt: prior?.startedAt || entry.at, updatedAt: completion ? current.updatedAt : entry.at
        });
    }
    const tasks = [...rows.values()].sort((a, b) => rank[a.status] - rank[b.status] || b.updatedAt - a.updatedAt);
    return { owner: process.pid, monitor: live.monitor, tasks, routes, language: settings.language,
        floating: settings.floating === true };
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
                else if (['open', 'read'].includes(message.action)) action(message.action, message.id);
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

module.exports = { snapshot, shareTasks, floatingPanel };

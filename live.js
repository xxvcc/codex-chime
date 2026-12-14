const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { registrations, routeFor, remoteRoute } = require('./workspace');
const { titles } = require('./identity');
const { receiptClient, sourceEnabled } = require('./sources');
const { createHash } = require('node:crypto');

function projectRule(settings, root, cwd) {
    if (root.startsWith('ssh:')) return settings.projects.find(project => project.path === root);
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
const suspicionDelay = 1500;

// A task has one row per conversation. A receipt may arrive before the rollout
// is flushed, or survive it when the user turns off monitoring.
function snapshot(directory, live, settings, entries, references) {
    const owners = registrations(directory);
    const names = titles(directory);
    const rows = new Map();
    const routes = {};
    const byThread = new Map();
    const requests = new Map();
    const remoteState = {};
    // Short-lived verification for the player is independent of visible history.
    for (const { threadId, turnId, status, online, questionIds, approvalIds } of live.checks || []) {
        remoteState[threadId] = { turnId, status, online, questionIds, approvalIds };
    }
    const approvalCards = {};
    const review = new Map();
    let reviewAt = null;
    function reviewing(thread, since, delay) {
        const due = since + 1000 * delay;
        if (!delay || !since || due <= Date.now()) return false;
        reviewAt = Math.min(reviewAt || due, due);
        review.set(thread, (review.get(thread) || 0) + 1);
        return true;
    }
    for (const item of live.tasks) {
        const { threadId, startedAt, updatedAt, status } = item;
        const client = item.remote ? 'remote' : item.client;
        if (!sourceEnabled(settings.sources, client)) continue;
        const route = item.remote ? remoteRoute(owners, item, threadId)
            : routeFor(owners, threadId, item.cwd, threadId, settings.sessions?.[threadId]?.binding);
        rows.set(threadId, { id: threadId, startedAt, updatedAt, status, unread: false, ...(client && { client }) });
        routes[threadId] = route;
        byThread.set(threadId, item);
        requests.set(threadId, new Map((item.questionIds || []).map(key => ['question/' + key, item.waitingSince || startedAt])));
        if (item.approvalCardId) {
            approvalCards[threadId] = item.approvalCardId;
            const since = item.approvalCardAt || item.lastActivity || startedAt;
            if (!reviewing(threadId, since, settings.approvalDelay)) {
                requests.get(threadId).set('approval/' + item.approvalCardId, since);
            }
        }
        if (item.remote) {
            const { turnId, status, online, questionIds, approvalIds } = item;
            remoteState[threadId] = { turnId, status, online, questionIds,
                approvalIds: item.approvalCardId ? [...approvalIds, item.approvalCardId] : approvalIds };
            for (const key of approvalIds) {
                if (!reviewing(threadId, item.waitingSince, settings.approvalDelay)) {
                    requests.get(threadId).set('approval/' + key, item.waitingSince || startedAt);
                }
            }
        }
    }
    // A split editor can prove an approval belongs to a project without
    // identifying any one conversation. Keep this evidence out of task rows.
    const approvalProjects = {};
    for (const { windowId, project, approvalKey, candidates } of live.approvalProjects || []) {
        const profile = projectRule(settings, project);
        const matches = candidates.every(({ threadId, turnId }) => {
            const task = byThread.get(threadId);
            const route = routes[threadId];
            return task?.turnId === turnId && task.running && (!task.remote || task.online) &&
                route.windowId === windowId && route.project === project &&
                projectRule(settings, project, task.cwd) === profile;
        });
        if (matches) approvalProjects[windowId] = { approvalKey, project, candidates };
    }
    const matched = new Set();
    for (const entry of entries) {
        const ref = references.get(entry.id);
        if (!ref?.route || entry.reason === 'resolved') continue;
        const thread = ref.route.session || entry.id;
        const current = byThread.get(thread);
        const client = rows.get(thread)?.client || receiptClient(entry, ref);
        if (!sourceEnabled(settings.sources, client)) continue;
        if (ref.route.approvalCard && (current?.approvalCardId !== ref.tool_use_id || review.has(thread))) continue;
        const sameTurn = current && ref.turn_id === current.turnId;
        if (ref.route.remote && !current?.remote) continue;
        if (entry.pending && entry.event === 'approval' && !ref.route.remote &&
            reviewing(thread, entry.at, ref.approvalDelay ?? settings.approvalDelay)) continue;
        const waiting = entry.pending && (!current || sameTurn || entry.at >= current.startedAt ||
            (entry.event === 'question' && current.questionIds?.includes(ref.tool_use_id)));
        const completion = sameTurn && ((entry.event === 'complete' && current.status === 'completed') ||
            (['failed', 'disconnected', 'quota'].includes(entry.event) && current.status === 'failed') ||
            (entry.event === 'cancelled' && current.status === 'cancelled'));
        if (!waiting && !completion) continue;
        if (waiting && current?.remote && !requests.get(thread).has(entry.event + '/' + ref.tool_use_id)) continue;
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
        const route = valid && !current?.remote && existing.source !== 'manual' && entry.trigger !== 'log' ? ref.route : existing;
        delete routes[thread];
        routes[id] = { ...route, id };
        rows.set(thread, {
            id, status, project: entry.project, unread: entry.unread, ...(client && { client }),
            startedAt: prior?.startedAt || entry.at, updatedAt: completion ? current.updatedAt : entry.at
        });
    }
    for (const [thread, row] of rows) {
        const current = byThread.get(thread);
        const route = routes[row.id];
        const preference = settings.sessions?.[thread];
        const profile = projectRule(settings, route.project || '', current?.cwd);
        const projectName = path.win32.basename(route.project || '');
        row.project = profile?.displayName || current?.projectName || projectName || row.project || 'Codex';
        if (current?.remote) {
            row.hostLabel = current.hostLabel;
            row.offline = !current.online;
        }
        row.color = profile?.color || '';
        row.projectKey = createHash('sha256').update((route.project || row.project).toLowerCase()).digest('hex').slice(0, 16);
        row.title = preference?.alias || names.get(thread) || '';
        row.source = route.ambiguous ? 'ambiguous' : route.source || 'session';
        row.bound = !!preference?.binding;
        const pending = requests.get(thread);
        row.pendingCount = pending?.size || 0;
        row.reviewing = review.get(thread) || 0;
        if (pending && [...pending.keys()].some(key => key.startsWith('approval/'))) row.status = 'approval';
        row.waitingSince = row.pendingCount ? Math.min(...pending.values()) : null;
        row.remaining = current?.remaining || 0;
        row.running = current?.running ?? row.status === 'running';
        row.lastActivity = current?.lastActivity || row.updatedAt;
        row.longCommand = !!current?.longCommand;
        // The log can only suggest a wait. Never create a notification receipt
        // or count it as an outstanding user request. A real request wins.
        if (row.status === 'running' && row.running && !row.offline && !row.reviewing && !row.pendingCount &&
            !current?.restored && current?.suspectedCount > 0 && current.suspectedSince > 0) {
            const due = current.suspectedSince + suspicionDelay;
            if (due > Date.now()) reviewAt = Math.min(reviewAt || due, due);
            else row.suspected = true;
        }
        row.stale = row.running && !row.pendingCount && !row.reviewing && !row.suspected && !row.offline && (current?.restored === true || (settings.idleMinutes > 0 &&
            Date.now() - row.lastActivity >= settings.idleMinutes * 60000));
        row.pinned = preference?.pinned === true;
        row.round = createHash('sha256').update(String(current?.turnId || references.get(row.id)?.turn_id || row.id)).digest('hex');
        row.muted = preference?.muteUntil > Date.now() || preference?.mutedTurn === row.round;
        row.hidden = preference?.dismissed === row.round;
    }
    const tasks = [...rows.values()].sort((a, b) => rank[a.status] - rank[b.status] ||
        Number(!!b.suspected) - Number(!!a.suspected) ||
        Number(b.pinned) - Number(a.pinned) || a.waitingSince - b.waitingSince || b.updatedAt - a.updatedAt);
    return { owner: process.pid, monitor: live.monitor, tasks, routes, remoteState, approvalCards, approvalProjects,
        reviewAt, finishes: live.finishes || [], language: settings.language,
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
                    if (Array.isArray(latest.tasks) && latest.monitor && latest.routes) {
                        latest.tasks = latest.tasks.filter(row => sourceEnabled(settings?.sources, row.client));
                        return latest;
                    }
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
                else if (['open', 'read', 'dismiss', 'pin', 'bind', 'unbind', 'rename', 'muteTurn', 'mute30', 'unmute'].includes(message.action)) {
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

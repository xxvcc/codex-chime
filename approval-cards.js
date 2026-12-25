const childProcess = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const { taskClient } = require('./sources');
const { virtualId } = require('./remote-bridge');
const { registrations, remoteRoute, routeFor } = require('./workspace');

function workspaceTitle(owner) {
    if (!owner.sourceId || / \[SSH: [^\]]+\]$/i.test(owner.name)) return owner.name;
    const alias = owner.hostLabel?.match(/^SSH · ([\w.-]+)$/)?.[1];
    if (alias) return owner.name + ' [SSH: ' + alias + ']';
}

function eligible(task) {
    return task.running && (!task.remote || task.online) && !task.restored &&
        task.status === 'running' && task.approvalProbeKey && !task.approvalIds?.length;
}

function cardId(task) {
    return virtualId('approval-card', task.threadId, task.turnId, task.approvalProbeKey);
}

// A card identifies a window. A split editor can show more than one
// conversation, even when only one editor group has keyboard focus.
function targets(tasks, owners, localHook, allowProject = false) {
    const windows = new Map();
    const byWindow = new Map(owners.map(owner => [owner.windowId, owner]));
    for (const task of tasks) {
        if (!task.running || (task.remote ? !task.online : localHook)) continue;
        // A desktop or terminal turn can share the same project as a VS Code card.
        if (!taskClient(task)) continue;
        const route = task.remote ? remoteRoute(owners, task, '') : routeFor(owners, task.threadId, task.cwd, '', task.originWindowId);
        const owner = byWindow.get(route.windowId);
        if (route.ambiguous) {
            for (const item of owners) {
                if (item.sourceId !== task.sourceId) continue;
                if (item.sessions?.includes(task.threadId) || item.sidebar === task.threadId ||
                    item.roots.some(root => task.remote ? root === task.cwd : inside(root, task.cwd))) {
                    windows.set(item, null);
                }
            }
            continue;
        }
        if (!owner?.name || windows.get(owner) === null) continue;
        if (!windows.has(owner)) windows.set(owner, []);
        windows.get(owner).push({ task, project: route.project });
    }
    const result = [];
    for (const [owner, running] of windows) {
        if (!running) continue;
        const title = workspaceTitle(owner);
        if (!title) continue;
        const editors = new Set(Array.isArray(owner.visibleSessions) ? owner.visibleSessions : []);
        if (owner.activeSession) editors.add(owner.activeSession);
        const visible = new Set(editors);
        if (owner.visibleSidebar) visible.add(owner.visibleSidebar);
        if (Array.isArray(owner.visibleConversations)) {
            for (const id of owner.visibleConversations) {
                // Conversation logs can retain a finished editor after switching
                // tabs. Keep actual visible tabs and all unresolved conflicts.
                const inactive = editors.size && !editors.has(id) && owner.sessions?.includes(id);
                if (inactive && tasks.some(row => row.threadId === id && row.running === false)) continue;
                visible.add(id);
            }
        }
        const rows = visible.size ? running.filter(row => visible.has(row.task.threadId)) : running;
        if (!rows.length || (visible.size && rows.length !== visible.size) ||
            rows.some(row => !eligible(row.task))) continue;
        const window = { id: owner.windowId, title, editor: editors.size > 0 };
        const { task, project } = rows[0];
        if (rows.length === 1) {
            result.push({ ...window, task, callId: cardId(task) });
            continue;
        }
        // No conversation route or pending task is created for a project-only alert.
        if (!allowProject || owner.roots.length !== 1 || owner.roots[0] !== project ||
            rows.some(row => row.project !== project)) continue;
        const candidates = rows.map(({ task }) => ({
            threadId: task.threadId, turnId: task.turnId, callId: cardId(task)
        }));
        const callIds = candidates.map(row => row.callId).sort();
        const callId = virtualId('approval-project', project, ...callIds);
        result.push({ ...window, callId, callIds, project: {
            windowId: owner.windowId, turnVerified: true, project, name: owner.name, hostLabel: owner.hostLabel,
            sourceId: owner.sourceId, approvalKey: callId, candidates
        } });
    }
    return result;
}

function inside(root, cwd) {
    if (typeof cwd !== 'string' || !cwd) return false;
    const relative = path.win32.relative(root, cwd);
    return relative !== '..' && !relative.startsWith('..\\') && !path.win32.isAbsolute(relative);
}

// The pending request and its window must still match at the second sample.
function confirm(previous, requested, matches, current, prior = new Map(), delay = 0, now = Date.now()) {
    const samples = new Map();
    const active = new Map();
    const ready = [];
    for (const target of current) {
        const { id, callId, task } = target;
        if (!matches.includes(id) || !requested.some(item => item.id === id && item.callId === callId &&
            item.editor === target.editor && item.title === target.title)) continue;
        const sample = JSON.stringify([callId, target.editor, target.title]);
        const first = previous.get(id);
        if (first?.sample !== sample) {
            samples.set(id, { sample, at: now });
            continue;
        }
        samples.set(id, first);
        const key = task?.threadId || callId;
        const existing = prior.get(key);
        const same = existing?.sample === sample && existing.id === id;
        const since = same ? existing.since : now;
        const sent = same && existing.sent;
        // Recheck the card before claiming a deduplication key. A card hidden
        // during review can be shown later for the same pending operation.
        const due = !sent && now >= since + delay * 1000;
        // The confirmation and review delays must not make an old approval
        // appear new when alerts are switched back on during either wait.
        if (due) ready.push({ ...target, updatedAt: first.at });
        active.set(key, { ...target, sample, since, sent: sent || due });
    }
    return { samples, active, ready };
}

function watchCards({ directory, powershell, extensionPath, connection, changed, onProjectApproval }, tasks, notify) {
    let samples = new Map();
    let active = new Map();
    let worker;
    let request;
    let deadline;
    let idle;
    let next = 0;
    let delay = 0;
    let warming = new Set();
    const reported = new Set();
    const editor = Number(process.env.VSCODE_PID || process.ppid);
    function candidates() {
        const rows = tasks();
        if (!rows.some(eligible)) return [];
        const local = connection();
        const hooked = local.approval || (local.issue && local.optional === undefined);
        if (hooked && !rows.some(row => row.remote && eligible(row))) return [];
        const owners = registrations(directory).filter(item => !item.editorPid || item.editorPid === editor);
        return targets(rows, owners, hooked, !!onProjectApproval);
    }
    function stop() {
        clearTimeout(deadline);
        clearTimeout(idle);
        idle = undefined;
        const child = worker;
        worker = request = undefined;
        child?.kill();
        samples.clear();
        active.clear();
        warming.clear();
    }
    function open() {
        const args = ['-NoProfile', '-NonInteractive', '-File',
            path.join(extensionPath, 'chime-approval-card.ps1'), '-EditorProcess', String(editor)];
        const child = childProcess.spawn(powershell, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
        worker = child;
        function failed() {
            if (child !== worker) return;
            const refresh = active.size > 0;
            stop();
            next = Date.now() + 15000;
            if (refresh) changed();
        }
        child.on('error', failed);
        child.on('exit', failed);
        child.stdin.on('error', failed);
        child.stdout.on('error', failed);
        createInterface({ input: child.stdout }).on('line', line => {
            if (child !== worker || !request) return;
            clearTimeout(deadline);
            let matches;
            try { matches = JSON.parse(line); } catch { return failed(); }
            if (!Array.isArray(matches)) return failed();
            const prior = active;
            const result = confirm(samples, request, matches, candidates(), prior, delay);
            samples = result.samples;
            active = result.active;
            request = undefined;
            if (result.ready.length || prior.size !== active.size ||
                [...active].some(([id, card]) => prior.get(id)?.callId !== card.callId)) changed();
            for (const { task, callId, callIds = [callId], project, updatedAt } of result.ready) {
                if (callIds.some(id => reported.has(id))) continue;
                if (project) {
                    if (onProjectApproval(project, updatedAt) === false) continue;
                } else {
                    notify({ ...task, kind: 'approval', card: true, callId, updatedAt });
                }
                // Reopening a tab or splitting its editor changes the evidence,
                // but does not create a new underlying tool call.
                for (const id of callIds) reported.add(id);
                while (reported.size > 1024) reported.delete(reported.values().next().value);
            }
        });
        return child;
    }
    function poll(approvalDelay = 0) {
        delay = approvalDelay;
        if (request || Date.now() < next) return;
        const pending = candidates();
        if (!pending.length) {
            const refresh = active.size > 0;
            samples.clear();
            active.clear();
            warming.clear();
            // Keep the compiled UIA helper idle across brief gaps between calls.
            if (worker && !idle) idle = setTimeout(stop, 5000);
            if (refresh) changed();
            return;
        }
        clearTimeout(idle);
        idle = undefined;
        // A quick command should finish before we start a PowerShell process.
        const ready = pending.some(item => warming.has(item.callId));
        warming = new Set(pending.map(item => item.callId));
        if (!worker && !ready) {
            next = Date.now() + 580;
            return;
        }
        const child = worker || open();
        next = Date.now() + 850;
        request = pending;
        deadline = setTimeout(() => child.kill(), 6000);
        child.stdin.write(JSON.stringify({ windows: pending.map(({ id, title, editor }) => ({ id, title, editor })) }) + '\n');
    }
    function project(task) {
        const card = active.get(task.threadId);
        if (!card?.task || task.turnId !== card.task.turnId || task.approvalProbeKey !== card.task.approvalProbeKey ||
            (!task.remote && connection().approval) ||
            !task.running || (task.remote && !task.online)) return task;
        return { ...task, approvalCardId: card.callId, approvalCardAt: card.since };
    }
    function projects() {
        const groups = [...active.values()].filter(card => card.project);
        if (!groups.length) return [];
        const pending = new Set(tasks().filter(eligible).map(cardId));
        return groups.filter(card => (card.project.sourceId || !connection().approval) &&
            card.callIds.every(id => pending.has(id))).map(card => card.project);
    }
    return { poll, project, projects, stop };
}

module.exports = { watchCards, targets, confirm };

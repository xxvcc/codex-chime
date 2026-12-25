const fs = require('node:fs');
const path = require('node:path');
const { registrations, routeFor, remoteRoute } = require('./workspace');
const { receiptClient, remoteMonitoring, taskClient } = require('./sources');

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

const suspicionDelay = 1500;

function totals(counts, settings) {
    let pendingCount = 0;
    let suspectedCount = 0;
    for (const count of [counts.vscode, remoteMonitoring(settings) && counts.remote]) {
        if (!count) continue;
        pendingCount += count.pending;
        suspectedCount += count.suspected;
    }
    return { pendingCount, suspectedCount };
}

// Merge the log and receipt evidence in memory. The player needs only the
// projects that are busy, exact idle timestamps and pending approval proofs.
function snapshot(directory, live, settings, entries = [], references = new Map()) {
    const owners = registrations(directory);
    const now = Date.now();
    const unavailableProjects = new Set();
    const unavailable = new Set();
    for (const { threadId, cwd } of live.unavailable || []) {
        unavailable.add(threadId);
        // An empty project means we cannot establish which project is idle.
        unavailableProjects.add(routeFor(owners, threadId, cwd, '').project || '');
    }

    const sessions = new Map();
    const remoteState = {};
    const approvalCards = {};
    const approvalProjects = {};
    let reviewAt = null;
    function schedule(at) {
        reviewAt = Math.min(reviewAt ?? at, at);
    }
    function approval(session, id, since, delay) {
        const due = since + 1000 * delay;
        if (delay && since && due > now) {
            session.reviewing = true;
            schedule(due);
        } else session.pending.add('approval/' + id);
    }
    function verifyRemote({ threadId, turnId, online, questionIds, approvalIds, approvalCardId }) {
        remoteState[threadId] = { turnId, online, questionIds,
            approvalIds: approvalCardId ? [...approvalIds, approvalCardId] : approvalIds };
    }
    // Keep short-lived verification for SSH events outside the regular scan.
    const watchRemote = remoteMonitoring(settings);
    if (watchRemote) {
        for (const check of live.checks || []) {
            if (taskClient(check) === 'remote') verifyRemote(check);
        }
    }
    for (const item of live.tasks) {
        const { threadId, cwd } = item;
        const client = taskClient(item);
        if (!client || (item.remote && !watchRemote)) continue;
        const route = item.remote ? remoteRoute(owners, item, '') : routeFor(owners, threadId, cwd, '', item.originWindowId);
        const pending = new Set((item.questionIds || []).map(id => 'question/' + id));
        const session = { item, route, client, pending };
        sessions.set(threadId, session);
        if (item.approvalCardId) {
            approvalCards[threadId] = item.approvalCardId;
            approval(session, item.approvalCardId, item.approvalCardAt || item.lastActivity || item.startedAt,
                settings.approvalDelay);
        }
        if (item.remote) {
            verifyRemote(item);
            if (item.online) {
                for (const id of item.approvalIds) approval(session, id, item.waitingSince, settings.approvalDelay);
            }
        }
    }

    // Only allow a project-level card if all of its candidates still share a
    // window, project and notification policy.
    for (const { windowId, project, approvalKey, candidates } of live.approvalProjects || []) {
        const profile = projectRule(settings, project);
        const matches = candidates.every(({ threadId, turnId }) => {
            const { item, route } = sessions.get(threadId) || {};
            return item?.turnId === turnId && item.running && (!item.remote || item.online) &&
                route.windowId === windowId && route.project === project &&
                projectRule(settings, project, item.cwd) === profile;
        });
        if (matches) approvalProjects[windowId] = { approvalKey, project, candidates };
    }

    // Hooks may arrive before the rollout or outlive the watcher. SSH requests
    // and UI cards already have authoritative evidence above.
    for (const entry of entries) {
        if (!entry.pending || entry.reason === 'resolved') continue;
        const ref = references.get(entry.id);
        if (ref?.turnVerified !== true || !ref.route || ref.route.remote || ref.route.approvalCard) continue;
        const thread = ref.route.session || entry.id;
        let session = sessions.get(thread);
        const item = session?.item;
        const client = receiptClient(entry, ref);
        if (session && session.client !== client) continue;
        if (client !== 'vscode') continue;
        if (entry.event === 'question' && ref.turn_id && item?.closedQuestions?.get(ref.tool_use_id) === ref.turn_id) continue;
        if (item && ref.turn_id === item.turnId) {
            if (['completed', 'failed', 'cancelled'].includes(item.status)) continue;
        } else if (item && entry.at < item.startedAt &&
            !(entry.event === 'question' && item.questionIds?.includes(ref.tool_use_id))) continue;

        if (!session) {
            const route = routeFor(owners, thread, ref.route.project, '');
            session = { route, client, pending: new Set() };
            sessions.set(thread, session);
        }
        // A native Hook knows which window resumed an older conversation.
        // Only trust the newest pending receipt with a still-registered root.
        if (!session.receiptProject && entry.trigger !== 'log' && ref.route.windowId &&
            owners.some(owner => !owner.sourceId && owner.windowId === ref.route.windowId &&
                owner.roots.includes(ref.route.project))) session.receiptProject = ref.route.project;
        const id = ref.tool_use_id || entry.id;
        if (entry.event === 'approval') approval(session, id, entry.at, ref.approvalDelay ?? settings.approvalDelay);
        else if (entry.event === 'question') session.pending.add('question/' + id);
    }

    const counts = {};
    const busy = new Set();
    const stalled = {};
    for (const [thread, { item, route, client, pending, reviewing, receiptProject }] of sessions) {
        const running = item?.running ?? item?.status === 'running';
        const offline = item?.remote && !item.online;
        const observed = running && !offline && !item.restored && !unavailable.has(thread);
        let suspected = false;
        if (observed && !reviewing && !pending.size && item.suspectedCount > 0 && item.suspectedSince > 0) {
            const due = item.suspectedSince + suspicionDelay;
            if (due > now) schedule(due);
            else suspected = true;
        }
        // An offline project is not known to be idle, but its last pending
        // list is not a live count. A fresh snapshot can reinstate it.
        if (!offline && (pending.size || suspected)) {
            const count = counts[client] ??= { pending: 0, suspected: 0 };
            count.pending += pending.size;
            if (suspected) count.suspected++;
        }
        if (offline || pending.size || reviewing || suspected) {
            const project = receiptProject || route.project;
            if (project) busy.add(project);
            continue;
        }
        if (!observed) continue;
        const activity = item.lastActivity || item.updatedAt;
        if (settings.idleMinutes && activity) {
            const due = activity + settings.idleMinutes * 60000;
            if (due <= now) {
                const profile = projectRule(settings, route.project, item.cwd) || settings;
                if (profile.events.stalled.enabled) stalled[thread] = activity;
                continue;
            }
            // A sleeping extension host checks this absolute deadline on wakeup.
            schedule(due);
        }
        if (route.project) busy.add(route.project);
    }
    // Older players require "owner" and interpret a missing task list as idle.
    // A distinct PID field prevents premature summaries during an upgrade.
    return { vscodeOnly: true, turnVerified: true, monitorPid: process.pid, monitor: live.monitor, counts, ...totals(counts, settings), reviewAt,
        busyProjects: [...busy], stalled, remoteState, approvalCards, approvalProjects,
        ...(unavailableProjects.size && { unavailableProjects: [...unavailableProjects] }),
        finishes: live.finishes || [] };
}

function shareLive(directory) {
    const file = path.join(directory, 'live.json');
    const temporary = file + '.' + process.pid + '.tmp';
    let previous;
    return {
        sync(live, settings, entries, references) {
            if (!live.leader) {
                try {
                    const latest = JSON.parse(fs.readFileSync(file, 'utf8'));
                    // A pre-upgrade window can include CLI sessions in its SSH counts.
                    const pid = latest.monitorPid;
                    if (!Number.isInteger(pid) || pid < 1) throw new Error('Missing monitor PID');
                    process.kill(pid, 0);
                    if (latest.vscodeOnly === true && latest.turnVerified === true && latest.monitor && latest.counts) {
                        return { monitor: latest.monitor, ...totals(latest.counts, settings) };
                    }
                } catch { /* Waiting for the elected host to publish. */ }
                return { monitor: live.monitor, pendingCount: 0, suspectedCount: 0 };
            }
            const latest = snapshot(directory, live, settings, entries, references);
            const { pendingCount, suspectedCount, reviewAt, ...shared } = latest;
            const text = JSON.stringify(shared);
            if (text !== previous) {
                try {
                    fs.mkdirSync(directory, { recursive: true });
                    fs.writeFileSync(temporary, text);
                    fs.renameSync(temporary, file);
                    previous = text;
                } catch {
                    latest.monitor = { ...latest.monitor, status: 'error', partial: false };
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

module.exports = { snapshot, shareLive, projectRule };

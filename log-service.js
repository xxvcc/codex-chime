const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { createHash } = require('node:crypto');
const childProcess = require('node:child_process');
const { createMonitor } = require('./session-monitor');
const { signals, readSettings } = require('./settings');
const { remoteMonitoring, taskClient } = require('./sources');
const { registrations, routeFor, remoteRoute } = require('./workspace');
const { remoteInbox } = require('./remote-inbox');
const { watchCards } = require('./approval-cards');
const { projectRule } = require('./live');
const { completionGroups, stalledTasks } = require('./activity');

// Peers keep the latest scan boundary and event digests in memory. A cold
// launch has no peer to inherit from and still restores old logs silently.
function elect(directory, acquired) {
    const key = createHash('sha256').update(path.resolve(directory).toLowerCase()).digest('hex');
    const pipe = '\\\\.\\pipe\\CodexChimeMonitor-' + key;
    const peers = new Set();
    let disposed = false;
    let retry;
    let client;
    let resume;
    let checkpoint;
    const server = net.createServer(socket => {
        peers.add(socket);
        socket.on('error', () => socket.destroy());
        socket.on('close', () => peers.delete(socket));
        if (checkpoint) socket.write(checkpoint);
    });
    function publish(value) {
        const message = JSON.stringify(value) + '\n';
        if (message === checkpoint) return;
        checkpoint = message;
        for (const peer of peers) peer.write(message);
    }
    function claim() {
        if (!disposed) server.listen(pipe);
    }
    server.on('listening', () => {
        if (disposed) server.close();
        else acquired(resume, publish);
    });
    server.on('error', () => {
        if (disposed) return;
        client = net.createConnection(pipe);
        client.setEncoding('utf8');
        let partial = '';
        client.on('data', chunk => {
            const lines = (partial + chunk).split('\n');
            partial = lines.pop();
            if (partial.length > 128 * 1024) return client.destroy();
            if (!lines.length) return;
            try {
                const last = JSON.parse(lines.at(-1));
                if (last === null || (Number.isSafeInteger(last.since) && Array.isArray(last.keys) &&
                    last.keys.length <= 2048)) resume = last;
            } catch { /* Keep the previous complete checkpoint. */ }
        });
        client.on('error', () => client.destroy());
        client.on('close', () => {
            if (!disposed) retry = setTimeout(claim, 250);
        });
    });
    claim();
    return () => {
        disposed = true;
        clearTimeout(retry);
        client?.destroy();
        if (server.listening) server.close();
        for (const peer of peers) peer.destroy();
    };
}

function digest(key) {
    return createHash('sha256').update(key).digest('base64');
}

// Avoid launching PowerShell for the common notify + log pair. The player's
// named mutex still arbitrates races after this inexpensive lookup.
function alreadyHandled(directory, { threadId, turnId, kind, callId }) {
    const turn = digest(threadId + '/' + turnId);
    const prompt = kind === 'question' || kind === 'approval';
    const file = prompt ? 'recent-prompts.txt' : 'recent-turns.txt';
    const key = prompt ? turn + '/' + kind + '/' + digest(callId) : turn;
    try {
        const recent = fs.readFileSync(path.join(directory, file), 'utf8');
        return recent.split(/\r?\n/).some(line => line.split('|', 1)[0] === key);
    } catch { return false; }
}

// Use the time the event occurred, not the time the listener's fallback
// timer fired. SSH times have already been translated to the Windows clock.
function predatesAlerts(event, settings, scheduledAt) {
    const remote = event.remote || event.projectCard?.sourceId;
    const since = Math.max(settings.enabled ? settings.alertsSince || 0 : 0, remote ? settings.remoteAlertsSince || 0 : 0);
    if (!since) return false;
    const at = event.kind === 'stalled' ? event.activityAt + settings.idleMinutes * 60000 : event.updatedAt;
    return !Number.isSafeInteger(at) || Math.min(at, scheduledAt) <= since;
}

async function dispatch(options, event, accept, scheduledAt = Date.now()) {
    const { directory } = options;
    const { threadId, turnId, callId, cwd } = event;
    const client = event.projectCard ? (event.projectCard.sourceId ? 'remote' : 'vscode') : taskClient(event);
    if (!client || (event.projectCard && event.projectCard.turnVerified !== true)) return;
    if ((event.terminal || event.kind === 'question' || event.kind === 'complete' ||
        event.kind === 'approval' && callId) && alreadyHandled(directory, event)) return;
    // A different window may have stopped monitoring since the watcher fired.
    const settings = readSettings(directory);
    if (client === 'remote' ? !remoteMonitoring(settings) : !settings.monitor) return;
    if (predatesAlerts(event, settings, scheduledAt)) return;
    const alertsSince = settings.alertsSince || 0;
    const remoteAlertsSince = client === 'remote' ? settings.remoteAlertsSince || 0 : undefined;
    const owners = registrations(directory);
    if (event.projectCard) {
        const { windowId, project, sourceId, approvalKey } = event.projectCard;
        const owner = owners.find(item => item.windowId === windowId && item.sourceId === sourceId);
        if (owner?.roots.length !== 1 || owner.roots[0] !== project) return;
        const profile = projectRule(settings, project) || settings;
        if (!profile.events.approval.enabled) return;
        const remoteLabel = [profile.displayName || owner.names?.[0] || owner.name, owner.hostLabel]
            .filter(Boolean).join(' · ');
        const route = { id: '', project, windowId, host: owner.host, focused: !!owner.focused,
            activeSession: owner.activeSession || '', source: 'project', approvalProject: true,
            remote: !!sourceId, sourceId, remoteLabel, hostLabel: owner.hostLabel };
        return play(options, 'approval', { client, vscodeOnly: true, turnVerified: true, alertsSince, remoteAlertsSince,
            cwd: project, tool_use_id: approvalKey, route }, ['-FromCard']);
    }
    const route = event.remote ? remoteRoute(owners, event, '')
        : routeFor(owners, threadId, cwd, '', event.originWindowId);
    const profile = event.kind === 'allDone' ? settings : projectRule(settings, route.project, cwd) || settings;
    let kind = event.kind;
    if (!profile.events[kind].enabled) {
        if (event.terminal && (kind === 'disconnected' || kind === 'quota')) kind = 'failed';
        else if (!['question', 'complete', 'failed'].includes(kind)) return;
    }
    const payload = kind !== 'question' && kind !== 'approval' ? {
        type: 'agent-turn-complete', 'thread-id': threadId, 'turn-id': turnId, cwd, route,
        'last-assistant-message': event.summary, terminal: event.terminal,
        counts: event.counts, activityAt: event.activityAt
    } : {
        session_id: threadId, turn_id: turnId, tool_use_id: callId,
        tool_name: event.toolName, hook_event_name: kind === 'approval' ? 'PermissionRequest' : 'PreToolUse', cwd, route
    };
    payload.client = client;
    payload.vscodeOnly = true;
    payload.turnVerified = true;
    payload.alertsSince = alertsSince;
    if (event.remote) {
        const label = [profile.displayName || event.projectName, event.hostLabel].filter(Boolean).join(' · ');
        Object.assign(route, { label, remoteLabel: label, turnId });
        Object.assign(payload, { remote: true, sourceId: event.sourceId, remoteLabel: label, remoteAlertsSince,
            durationMs: Math.max(0, event.updatedAt - event.startedAt) });
    }
    const flags = [];
    if (event.card && kind === 'approval') flags.push('-FromCard');
    if (event.remote) flags.push('-FromRemote');
    else if (!event.card) flags.push('-FromLog');
    return play(options, kind, payload, flags, accept);
}

function play({ directory, powershell, extensionPath }, kind, payload, flags, accept) {
    const args = ['-NoProfile', '-NonInteractive', '-File', path.join(extensionPath, 'codex-sound.ps1'),
        '-Signal', signals[kind], ...flags];
    return new Promise((resolve, reject) => {
        const child = childProcess.execFile(powershell, args, {
            windowsHide: true, timeout: 10000, env: { ...process.env, CODEX_HOME: path.dirname(directory) }
        }, error => error ? reject(error) : resolve());
        child.stdin.on('error', reject);
        const text = JSON.stringify(payload);
        if (!accept) return child.stdin.end(text, 'utf8');
        // A spawn failure leaves a retryable lease. Once the player can read
        // the event, even a timeout cannot safely be interpreted as rejection.
        child.once('spawn', () => {
            try {
                accept();
                child.stdin.end(text, 'utf8');
            } catch (error) {
                child.stdin.destroy();
                reject(error);
            }
        });
    });
}

function logService(options) {
    const { directory, changed, connection } = options;
    let leader = false;
    let monitor;
    let status = 'starting';
    let health = {};
    let unavailable = [];
    let lastEvent = null;
    let tasks = [];
    let enabled = false;
    let remoteEnabled = true;
    let remoteSince = 0;
    const timers = new Map();
    const reported = new Map();
    let groups = completionGroups();
    let groupSince = 0;
    let summarize = false;
    let publish;
    const pending = new Set();
    const inbox = remoteInbox(directory);
    let remoteTasks = [];
    let checks = [];
    let draining;
    let inboxError;
    const cards = watchCards({
        ...options,
        onProjectApproval(projectCard, updatedAt) {
            if (!leader || !enabled || !monitor || (projectCard.sourceId && !remoteEnabled)) return false;
            dispatch(options, { kind: 'approval', projectCard, updatedAt }).catch(() => {
                if (leader && enabled && (!projectCard.sourceId || remoteEnabled)) options.onDeliveryError?.();
            });
        }
    }, () => [...tasks, ...remoteTasks], event => schedule(event, monitor));

    function syncGroups(since) {
        if (groupSince !== since) groups = completionGroups();
        groupSince = since;
    }

    function plan(events) {
        if (!summarize) return events;
        // A log or SSH frame can arrive before another window's settings
        // change is observed. Never combine completions across that boundary.
        const old = [];
        if (events.length) {
            let settings;
            try { settings = readSettings(directory); } catch { return events; }
            syncGroups(settings.alertsSince);
            if (!settings.enabled) return events;
            const now = Date.now();
            const current = [];
            for (const event of events) {
                if (predatesAlerts(event, settings, now)) old.push(event);
                else current.push(event);
            }
            events = current;
        }
        // Keep stale events on the normal dispatch path to acknowledge their
        // SSH leases and advance the local monitor's handoff checkpoint.
        return old.concat(groups.observe(events, [...tasks, ...remoteTasks], true, draining));
    }

    function poll(approvalDelay) {
        if (!leader || !enabled) return;
        if (!remoteEnabled) return cards.poll(approvalDelay);
        const current = monitor;
        const result = inbox.scan(true, Date.now(), remoteSince);
        remoteTasks = result.tasks;
        checks = result.checks;
        draining = result.draining;
        // An unscanned inbox must not clear a snoozed incident on window reload.
        const previousError = inboxError;
        inboxError = result.error ?? null;
        cards.poll(approvalDelay);
        if (!remoteEnabled || current !== monitor) return;
        if (!result.changed && !result.events.length && previousError === inboxError) return;
        const planned = plan(result.events);
        changed();
        for (const event of planned) schedule(event, current, true);
    }

    function active(event, current) {
        return leader && enabled && current && current === monitor &&
            taskClient(event) && (!event.remote || remoteEnabled);
    }

    function schedule(event, current, leased = false) {
        // changed() can synchronously stop or replace the monitor.
        if (!active(event, current)) return;
        // Give an existing native handler first choice of workspace and summary.
        const delay = !event.remote && !event.card && connection()[event.kind] ? 1300 : 0;
        const scheduledAt = Date.now();
        if (!event.remote) pending.add(event);
        const timer = setTimeout(() => {
            timers.delete(timer);
            if (!active(event, current)) {
                pending.delete(event);
                return;
            }
            let accepted = false;
            const accept = () => {
                if (accepted) return;
                if (!active(event, current)) throw new Error('Monitor stopped before handoff');
                inbox.accept(event);
                accepted = true;
            };
            dispatch(options, event, leased ? accept : undefined, scheduledAt).then(() => {
                // Disabled events and existing player receipts need no new process.
                if (leased) accept();
                pending.delete(event);
                if (!event.remote && current === monitor) publish(current.checkpoint(pending));
            }).catch(() => {
                pending.delete(event);
                if (active(event, current)) options.onDeliveryError?.();
            });
        }, delay);
        timers.set(timer, event);
    }

    function update(value) {
        if (status === value) return;
        status = value;
        changed();
    }

    function start(resume) {
        if (!leader || !enabled || monitor) return;
        status = 'starting';
        let dirty = false;
        const current = createMonitor({
            resume, turnProof: options.turnProof,
            sessionsDir: path.join(path.dirname(directory), 'sessions'),
            includeSummary: options.includeSummary,
            includeFailures: true,
            includeLifecycle: true,
            onHealth(info, unavailableSessions) {
                if (current !== monitor) return;
                health = info;
                unavailable = unavailableSessions;
                status = info.status;
                dirty = true;
            },
            onChange(next) {
                if (current !== monitor) return;
                tasks = next;
                dirty = true;
            },
            onError(error, scope) {
                // Per-file failures are published atomically with the remaining tasks.
                if (current === monitor && !scope?.partial) {
                    const wasPartial = health.partial;
                    health = {};
                    unavailable = [];
                    if (wasPartial && status === 'error') changed();
                    else update('error');
                }
            },
            onEvents(events) {
                if (current !== monitor) return;
                if (dirty || events.length) {
                    dirty = false;
                    const planned = plan(events);
                    if (events.length) lastEvent = Date.now();
                    changed();
                    if (current !== monitor || !enabled || !leader) return;
                    for (const event of planned) schedule(event, current);
                }
                publish(current.checkpoint(pending));
            }
        });
        monitor = current;
        current.ready.then(() => {
            if (current === monitor && status === 'starting') update('waiting');
        }, () => {
            if (current === monitor) update('error');
        });
    }

    function stop() {
        cards.stop();
        const previous = monitor;
        monitor = undefined;
        previous?.dispose();
        for (const timer of timers.keys()) clearTimeout(timer);
        timers.clear();
        pending.clear();
        if (leader) publish(null);
        reported.clear();
        groups = completionGroups();
        status = 'off';
        health = {};
        unavailable = [];
        inboxError = undefined;
        tasks = [];
        remoteTasks = [];
        checks = [];
        draining = undefined;
    }

    function discardRemoteBacklog() {
        if (!leader) return;
        try { inbox.scan(false, Date.now(), remoteSince); }
        catch { if (remoteEnabled) inboxError = 'state'; }
    }

    function syncRemote(next, since) {
        if (remoteEnabled === next && remoteSince === since) return;
        remoteEnabled = next;
        remoteSince = since;
        // A peer can already be publishing a fresh snapshot when this
        // window catches up. The next poll filters by the stored boundary.
        if (!next || !since) discardRemoteBacklog();
        remoteTasks = [];
        checks = [];
        draining = undefined;
        inboxError = undefined;
        groups.excludeRemote();
        for (const [timer, event] of timers) {
            if (!event.remote) continue;
            clearTimeout(timer);
            timers.delete(timer);
        }
    }

    const release = elect(directory, (resume, send) => {
        leader = true;
        publish = send;
        if (!remoteEnabled) discardRemoteBacklog();
        start(resume);
        changed();
    });
    return {
        poll,
        sync(value, allDone = false, remoteMonitor = true, alertsSince = 0, remoteAlertsSince = 0) {
            enabled = value;
            syncRemote(enabled && remoteMonitor, remoteAlertsSince);
            syncGroups(alertsSince);
            if (summarize && !allDone) groups = completionGroups();
            summarize = allDone;
            if (enabled) start();
            else if (status !== 'off') stop();
            return { leader, monitor: { ...health, status, lastEvent, inboxError }, checks: enabled ? checks : [],
                unavailable: enabled ? unavailable : [],
                approvalProjects: enabled ? cards.projects() : [],
                tasks: enabled ? [...tasks, ...remoteTasks].map(cards.project) : [], finishes: groups.finishes };
        },
        checkIdle(snapshot) {
            if (!leader || !monitor) return;
            const watching = status === 'listening' || health.partial ? tasks : [];
            const online = remoteTasks.filter(task => task.online);
            for (const event of stalledTasks([...watching, ...online], snapshot.stalled, reported)) {
                const remote = online.find(task => task.threadId === event.threadId);
                schedule(remote ? { ...remote, ...event } : event, monitor);
            }
        },
        dispose() {
            leader = false;
            stop();
            release();
        }
    };
}

module.exports = { logService, dispatch, elect };

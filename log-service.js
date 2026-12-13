const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { createHash } = require('node:crypto');
const childProcess = require('node:child_process');
const { createMonitor } = require('./session-monitor');
const { signals, readSettings } = require('./settings');
const { registrations, routeFor } = require('./workspace');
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
    const file = kind === 'question' ? 'recent-prompts.txt' : 'recent-turns.txt';
    const key = kind === 'question' ? turn + '/question/' + digest(callId) : turn;
    try {
        const recent = fs.readFileSync(path.join(directory, file), 'utf8');
        return recent.split(/\r?\n/).some(line => line.split('|', 1)[0] === key);
    } catch { return false; }
}

async function dispatch({ directory, powershell, extensionPath }, event) {
    const { threadId, turnId, callId, cwd } = event;
    if ((event.terminal || event.kind === 'question' || event.kind === 'complete') && alreadyHandled(directory, event)) return;
    const settings = readSettings(directory);
    const prefs = settings.sessions[threadId];
    const route = routeFor(registrations(directory), threadId, cwd, '', prefs?.binding);
    const profile = event.kind === 'allDone' ? settings : projectRule(settings, route.project, cwd) || settings;
    let kind = event.kind;
    if (!profile.events[kind].enabled) {
        if (event.terminal && (kind === 'disconnected' || kind === 'quota')) kind = 'failed';
        else if (!['question', 'complete', 'failed'].includes(kind)) return;
    }
    const payload = kind !== 'question' ? {
        type: 'agent-turn-complete', 'thread-id': threadId, 'turn-id': turnId, cwd, route,
        'last-assistant-message': event.summary, terminal: event.terminal,
        counts: event.counts, activityAt: event.activityAt
    } : {
        session_id: threadId, turn_id: turnId, tool_use_id: callId,
        tool_name: event.toolName, hook_event_name: 'PreToolUse', cwd, route
    };
    const args = ['-NoProfile', '-NonInteractive', '-File', path.join(extensionPath, 'codex-sound.ps1'),
        '-Signal', signals[kind], '-FromLog'];
    return new Promise((resolve, reject) => {
        const child = childProcess.execFile(powershell, args, {
            windowsHide: true, timeout: 10000, env: { ...process.env, CODEX_HOME: path.dirname(directory) }
        }, error => error ? reject(error) : resolve());
        child.stdin.on('error', reject);
        child.stdin.end(JSON.stringify(payload), 'utf8');
    });
}

function logService(options) {
    const { directory, changed, connection } = options;
    let leader = false;
    let monitor;
    let status = 'starting';
    let health = {};
    let lastEvent = null;
    let tasks = [];
    let enabled = false;
    const timers = new Set();
    const reported = new Map();
    let groups = completionGroups();
    let summarize = false;
    let publish;
    const pending = new Set();

    function schedule(event, current) {
        // Give an existing native handler first choice of workspace and summary.
        const delay = connection()[event.kind] ? 1300 : 0;
        pending.add(event);
        const timer = setTimeout(() => {
            timers.delete(timer);
            dispatch(options, event).then(() => {
                pending.delete(event);
                if (current === monitor) publish(current.checkpoint(pending));
            }, () => {
                pending.delete(event);
                if (current === monitor) update('error');
            });
        }, delay);
        timers.add(timer);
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
            resume,
            sessionsDir: path.join(path.dirname(directory), 'sessions'),
            includeSummary: options.includeSummary,
            includeFailures: true,
            includeLifecycle: true,
            onHealth(info) {
                if (current !== monitor) return;
                health = info;
                status = info.status;
                dirty = true;
            },
            onChange(next) {
                if (current !== monitor) return;
                tasks = next;
                dirty = true;
            },
            onError() {
                if (current === monitor) update('error');
            },
            onEvents(events) {
                if (current !== monitor) return;
                if (dirty || events.length) {
                    dirty = false;
                    const planned = groups.observe(events, tasks, summarize);
                    if (events.length) lastEvent = Date.now();
                    changed();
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
        const previous = monitor;
        monitor = undefined;
        previous?.dispose();
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        pending.clear();
        if (leader) publish(null);
        reported.clear();
        groups = completionGroups();
        status = 'off';
        health = {};
        tasks = [];
    }

    const release = elect(directory, (resume, send) => {
        leader = true;
        publish = send;
        start(resume);
        changed();
    });
    return {
        sync(value, allDone = false) {
            enabled = value;
            if (summarize && !allDone) groups = completionGroups();
            summarize = allDone;
            if (enabled) start();
            else if (status !== 'off') stop();
            return { leader, monitor: { ...health, status, lastEvent }, tasks, finishes: groups.finishes };
        },
        checkIdle(snapshot, settings) {
            if (!leader || !monitor || status !== 'listening') return;
            const enabledFor = (task, route) => {
                const profile = projectRule(settings, route.project, task.cwd) || settings;
                return profile.events.stalled.enabled;
            };
            for (const event of stalledTasks(tasks, snapshot, reported, enabledFor)) schedule(event, monitor);
        },
        dispose() {
            leader = false;
            stop();
            release();
        }
    };
}

module.exports = { logService, dispatch, elect };

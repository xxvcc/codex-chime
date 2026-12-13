const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { createMonitor } = require('./session-monitor');
const { signals, readSettings } = require('./settings');
const { registrations, routeFor } = require('./workspace');

// The named pipe has one owner per Codex home. Peers keep a connection open
// solely to notice shutdown or a crash. No conversation data crosses the pipe.
function elect(directory, acquired) {
    const key = createHash('sha256').update(path.resolve(directory).toLowerCase()).digest('hex');
    const pipe = '\\\\.\\pipe\\CodexChimeMonitor-' + key;
    const peers = new Set();
    let disposed = false;
    let retry;
    let client;
    const server = net.createServer(socket => {
        peers.add(socket);
        socket.on('error', () => socket.destroy());
        socket.on('close', () => peers.delete(socket));
    });
    function claim() {
        if (!disposed) server.listen(pipe);
    }
    server.on('listening', () => {
        if (disposed) server.close();
        else acquired();
    });
    server.on('error', () => {
        if (disposed) return;
        client = net.createConnection(pipe);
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
    const { kind, threadId, turnId, callId, cwd } = event;
    if (alreadyHandled(directory, event)) return;
    const prefs = readSettings(directory).sessions[threadId];
    const route = routeFor(registrations(directory), threadId, cwd, '', prefs?.binding);
    const payload = kind !== 'question' ? {
        type: 'agent-turn-complete', 'thread-id': threadId, 'turn-id': turnId, cwd, route,
        'last-assistant-message': event.summary
    } : {
        session_id: threadId, turn_id: turnId, tool_use_id: callId,
        tool_name: event.toolName, hook_event_name: 'PreToolUse', cwd, route
    };
    const args = ['-NoProfile', '-NonInteractive', '-File', path.join(extensionPath, 'codex-sound.ps1'),
        '-Signal', kind === 'failed' ? 'Failed' : signals[kind], '-FromLog'];
    return new Promise((resolve, reject) => {
        const child = execFile(powershell, args, {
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

    function update(value) {
        if (status === value) return;
        status = value;
        changed();
    }

    function start() {
        if (!leader || !enabled || monitor) return;
        status = 'starting';
        const current = createMonitor({
            sessionsDir: path.join(path.dirname(directory), 'sessions'),
            includeSummary: options.includeSummary,
            includeFailures: true,
            onHealth(info) {
                if (current !== monitor) return;
                health = info;
                status = info.status;
                changed();
            },
            onChange(next) {
                if (current !== monitor) return;
                tasks = next;
                changed();
            },
            onError() {
                if (current === monitor) update('error');
            },
            onEvent(event) {
                if (current !== monitor) return;
                lastEvent = Date.now();
                update('listening');
                // Give an existing native handler first choice of workspace and summary.
                const delay = connection()[event.kind] ? 1300 : 0;
                const timer = setTimeout(() => {
                    timers.delete(timer);
                    dispatch(options, event).catch(() => {
                        if (current === monitor) update('error');
                    });
                }, delay);
                timers.add(timer);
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
        status = 'off';
        health = {};
        tasks = [];
    }

    const release = elect(directory, () => {
        leader = true;
        start();
        changed();
    });
    return {
        sync(value) {
            enabled = value;
            if (enabled) start();
            else stop();
            return { leader, monitor: { ...health, status, lastEvent }, tasks };
        },
        dispose() {
            leader = false;
            stop();
            release();
        }
    };
}

module.exports = { logService, dispatch, elect };

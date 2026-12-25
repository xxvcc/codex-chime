const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { trustStates } = require('./hooks');
const { embeddedChannel, sshAlias, mappedHome } = require('./embedded');

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const rootId = /^[\da-f]{32,64}$/;
const terminal = new Set(['complete', 'failed', 'cancelled', 'quota', 'disconnected']);
const events = new Set([...terminal, 'question', 'approval', 'started', 'recovered']);
const statuses = new Set(['listening', 'waiting', 'off', 'format', 'unverified', 'error', 'starting']);
const states = new Set(['running', 'question', 'approval', 'completed', 'failed', 'cancelled']);
const trustResults = new Set([...trustStates, 'codexMissing', 'hookTimeout', 'hookNotFound', 'hookQueryFailed']);
const day = 86400000;

function digest(parts) {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

// Keep existing UUID-indexed settings and receipt tools isolated from raw remote IDs.
function virtualId(...parts) {
    const hex = digest(parts);
    return [hex.slice(0, 8), hex.slice(8, 12), '5' + hex.slice(13, 16),
        '8' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

function atomic(file, value) {
    const tmp = file + '.' + process.pid + '.tmp';
    try {
        fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
        fs.renameSync(tmp, file);
    } catch (error) {
        try { fs.unlinkSync(tmp); } catch { /* Preserve the original failure. */ }
        throw error;
    }
}

function clientId(folder) {
    const file = path.join(folder, 'client.json');
    try { fs.writeFileSync(file, JSON.stringify(randomUUID()), { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const id = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!uuid.test(id)) throw new Error('Invalid Chime client ID');
    return id;
}

function hostLabel(authority) {
    const alias = sshAlias(authority);
    if (/^[\w.-]{1,64}$/.test(alias || '')) return 'SSH · ' + alias;
    return 'SSH · ' + digest(authority || '').slice(0, 6);
}

function check(value) {
    if (!value) throw new Error('Invalid Chime remote message');
}

// A truncate can keep the same inode and reduce the offset. Compare the
// source file's modification time before byte counts, then snapshot times.
function compareSnapshots(left, right) {
    if (left.logEpoch && left.logEpoch === right.logEpoch) {
        for (const key of ['logModified', 'logOffset']) {
            if (left[key] !== undefined && right[key] !== undefined && left[key] !== right[key]) {
                return left[key] - right[key];
            }
        }
    }
    return left.snapshotAt - right.snapshotAt;
}

function normalizeBatch(message, channel, at) {
    check(message.turnVerified === true && message.vscodeOnly === true && message.protocol === 1 && message.sourceId === channel.sourceId && message.token === channel.token);
    check(Number.isSafeInteger(message.now) && Number.isSafeInteger(message.seq) && message.seq >= 0);
    check(statuses.has(message.status) && Array.isArray(message.events) && message.events.length <= 32);
    const sourceId = channel.sourceId;
    // SSH polling can deliver a frame several seconds after it was sent.
    // Use the least delayed clock sample on this connection for events so a
    // late frame cannot move an old completion past the master switch. Reset
    // on a clock jump larger than the collector's one-minute replay window.
    const offset = at - message.now;
    const clockOffset = Math.abs(offset - channel.clockOffset) <= 60000 ? Math.min(offset, channel.clockOffset) : offset;
    const sentAt = message.now + clockOffset;
    const localTime = (value, anchor = at) => Number.isSafeInteger(value) && value > 0
        ? Math.min(anchor, anchor + value - message.now) : null;
    function base(item, anchor = at) {
        check(item.client === undefined || item.client === 'remote');
        check(uuid.test(item.threadId) && uuid.test(item.turnId) && channel.roots.includes(item.projectKey));
        const project = 'ssh:' + sourceId + '/' + item.projectKey;
        return {
            remote: true, client: 'remote', turnVerified: true, sourceId, remoteSession: item.threadId, hostLabel: channel.host,
            projectName: channel.names[channel.roots.indexOf(item.projectKey)], cwd: project,
            threadId: virtualId(sourceId, item.threadId), turnId: virtualId(sourceId, item.threadId, item.turnId),
            startedAt: localTime(item.startedAt, anchor), updatedAt: localTime(item.updatedAt, anchor) || anchor
        };
    }
    function call(id) {
        check(typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(id));
        return virtualId(sourceId, id);
    }
    function ids(values = []) {
        check(Array.isArray(values) && values.length <= 32);
        return values.map(call);
    }
    const batch = message.events.map(event => {
        check(events.has(event.kind));
        const prompt = event.kind === 'approval' || event.kind === 'question';
        return { ...base(event, sentAt), kind: event.kind, terminal: terminal.has(event.kind),
            callId: prompt ? call(event.callId) : '' };
    });
    let tasks;
    let checks = [];
    if (message.tasks !== undefined || message.checks !== undefined) {
        const visible = message.tasks === undefined ? [] : message.tasks;
        const extra = message.checks === undefined ? [] : message.checks;
        check(Array.isArray(visible) && visible.length <= 64);
        check(Array.isArray(extra) && extra.length <= message.events.length);
        const snapshotAt = message.tasksAt ?? message.now;
        check(Number.isSafeInteger(snapshotAt) && snapshotAt >= 0);
        const allowApprovalProbe = message.approval === 'off' || message.approval === 'unavailable' ||
            ['untrusted', 'disabled', 'modified'].includes(message.approvalTrust);
        const normalized = [...visible, ...extra].map(task => {
            check(states.has(task.status));
            const { logEpoch, logOffset, logModified, suspectedSince, suspectedCount = 0 } = task;
            const { approvalProbeKey } = task;
            check(approvalProbeKey === undefined ||
                (typeof approvalProbeKey === 'string' && /^[a-f0-9]{32}$/.test(approvalProbeKey)));
            check(logEpoch === undefined || (typeof logEpoch === 'string' && /^[a-f0-9]{32}$/.test(logEpoch)));
            check(logOffset === undefined || (Number.isSafeInteger(logOffset) && logOffset >= 0));
            check(logModified === undefined || (Number.isFinite(logModified) && logModified >= 0));
            check(suspectedSince == null || (Number.isSafeInteger(suspectedSince) && suspectedSince >= 0));
            check(Number.isInteger(suspectedCount) && suspectedCount >= 0 && suspectedCount <= 32);
            const approvalIds = ids(task.approvalIds);
            return { ...base(task), snapshotAt, logEpoch, logOffset, logModified,
                ...(allowApprovalProbe && !approvalIds.length && approvalProbeKey && { approvalProbeKey }),
                suspectedSince: localTime(suspectedSince), suspectedCount,
                status: task.status, running: task.running === true,
                restored: task.restored === true, lastActivity: localTime(task.lastActivity),
                waitingSince: localTime(task.waitingSince),
                remaining: Number.isSafeInteger(task.remaining) ? Math.max(0, task.remaining) : 0,
                questionIds: ids(task.questionIds), approvalIds };
        });
        if (message.tasks !== undefined) tasks = normalized.slice(0, visible.length);
        checks = normalized.slice(visible.length);
        for (const row of checks) {
            check(batch.some(event => event.threadId === row.threadId && event.cwd === row.cwd));
            row.snapshotAt = message.now;
            row.expires = at + 60000;
        }
    }
    return { batch, tasks, checks, clockOffset, lastRead: localTime(message.lastRead), lastParsed: localTime(message.lastParsed) };
}

async function timed(request, timeout) {
    let timer;
    try {
        return await Promise.race([request, new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('Chime timeout'), { code: 'timeout' })), timeout);
        })]);
    } finally { clearTimeout(timer); }
}

function remoteBridge(vscode, directory, windowId, updateWindow, changed) {
    const name = vscode.env?.remoteName;
    if (name !== 'ssh-remote') return {
        state: name ? { host: name, status: 'unsupported' } : undefined,
        sync() {}, dispose() {}
    };
    const folder = path.join(directory, 'remote');
    const file = path.join(folder, windowId + '.state');
    const state = { host: '', status: 'starting', approval: 'unknown', received: 0 };
    let channel;
    let enabled;
    let remoteAlertsSince = 0;
    let disposed = false;
    let revision = 0;
    let retryAt = 0;
    let busy = false;
    let inspectTrust = false;
    let lastSource;
    let embedded;

    function disconnect() {
        embedded?.dispose();
        embedded = undefined;
        state.partial = false;
        if (enabled && channel?.snapshotId) {
            // Stop pending claims immediately, even while VS Code itself is still alive.
            try { writeState(Date.now(), false); }
            catch { /* The inbox also expires snapshots if local storage is unavailable. */ }
        }
        if (channel && !channel.worker) {
            void Promise.resolve(vscode.commands.executeCommand('codexChimeRemote.connect', {
                protocol: 1, clientId: channel.clientId, windowId, token: channel.token, enabled: false
            })).catch(() => {});
        }
        channel = undefined;
        register(false);
    }

    function offline() {
        disconnect();
        state.status = 'offline';
        retryAt = Date.now() + 3000;
        changed();
    }

    function send(active, action, en) {
        if (active.worker) return active.worker.manage(action, en);
        return vscode.commands.executeCommand('codexChimeRemote.manage', { token: active.token, action, en });
    }

    function register(active) {
        updateWindow(active ? { sourceId: channel.sourceId, hostLabel: state.host,
            roots: channel.roots.map(key => 'ssh:' + channel.sourceId + '/' + key),
            names: channel.names, codex: state.codex } : null);
    }

    function writeState(at, online) {
        const visible = new Set(channel.tasks.map(task => task.threadId));
        atomic(file, { vscodeOnly: true, turnVerified: true, at, windowId, pid: process.pid, online, tasks: channel.tasks,
            remoteAlertsSince: channel.remoteAlertsSince,
            draining: online && channel.moreEvents ? channel.sourceId : undefined,
            checks: [...channel.checks.values()].filter(task => !visible.has(task.threadId)), snapshotId: channel.snapshotId });
    }

    function receive(message) {
        if (!enabled || !channel || disposed || !vscode.workspace.isTrusted) return { accepted: false };
        try {
            const at = Date.now();
            const data = normalizeBatch(message, channel, at);
            if (message.seq <= channel.seq) return { accepted: true };
            if (data.tasks) {
                // A higher sequence accepts same-millisecond changes on this connection.
                // A heartbeat with no tasks must not make the cached snapshot newer.
                const previous = new Map(channel.tasks.map(task => [task.threadId, task]));
                channel.tasks = data.tasks.map(task => {
                    const prior = previous.get(task.threadId);
                    return prior && compareSnapshots(prior, task) > 0 ? prior : task;
                });
            }
            // The worker can report a damaged rollout and still supply
            // verifiable snapshots from the host's other readable sessions.
            const online = !['error', 'off', 'format'].includes(message.status) ||
                (message.status === 'error' && message.partial === true);
            for (const task of data.checks) channel.checks.set(task.threadId, task);
            // Another snapshot can evict the first wave of completed rows
            // before Windows has polled its inbox. Retain terminal evidence
            // only for received events, expiring it with the original batch.
            for (const task of channel.tasks) {
                const prior = channel.checks.get(task.threadId);
                if (!['completed', 'failed', 'cancelled'].includes(task.status) ||
                    task.questionIds.length || task.approvalIds.length) {
                    channel.checks.delete(task.threadId);
                    continue;
                }
                const received = data.batch.some(event => event.terminal && event.threadId === task.threadId &&
                    event.turnId === task.turnId && event.cwd === task.cwd);
                if (received) channel.checks.set(task.threadId, { ...task, expires: at + 60000 });
                else if (prior && (prior.turnId !== task.turnId || prior.cwd !== task.cwd || prior.status !== task.status)) {
                    channel.checks.delete(task.threadId);
                }
            }
            for (const [id, task] of channel.checks) if (task.expires <= at) channel.checks.delete(id);
            while (channel.checks.size > 2048) channel.checks.delete(channel.checks.keys().next().value);
            if (data.tasks || data.checks.length) channel.snapshotId = digest([channel.token, message.seq]);
            // Legacy collectors do not signal the end of a full frame. A
            // shorter frame or heartbeat clears the conservative hold.
            channel.moreEvents = message.moreEvents === true ||
                (message.moreEvents === undefined && message.events.length === 32);
            writeState(at, online);
            const snapshots = new Map(channel.tasks.map(task => [task.threadId, task]));
            const batch = data.batch.filter(event => {
                const task = snapshots.get(event.threadId) || channel.checks.get(event.threadId);
                return !task || task.cwd === event.cwd;
            });
            if (batch.length) {
                const key = digest([windowId, channel.token, message.seq]);
                for (const event of batch) {
                    const task = snapshots.get(event.threadId) || channel.checks.get(event.threadId);
                    if (task) {
                        event.snapshotAt = task.snapshotAt;
                        event.logEpoch = task.logEpoch;
                        event.logOffset = task.logOffset;
                        event.logModified = task.logModified;
                    }
                }
                atomic(path.join(folder, key + '.batch'), { vscodeOnly: true, turnVerified: true, at,
                    remoteAlertsSince: channel.remoteAlertsSince, events: batch });
            }
            channel.seq = message.seq;
            channel.clockOffset = data.clockOffset;
            state.lastHeartbeat = at;
            state.lastRead = data.lastRead;
            state.lastParsed = data.lastParsed;
            state.status = message.status;
            state.received += batch.length;
            updateHealth(message);
            register(online);
            changed();
            return { accepted: true };
        } catch { return { accepted: false }; }
    }

    function updateHealth(message) {
        state.reason = /^[a-zA-Z]{1,32}$/.test(message.reason || '') ? message.reason : '';
        state.partial = message.status === 'error' && message.partial === true;
        state.lastOversizeAt = Number.isSafeInteger(message.lastOversizeAt) && Number.isSafeInteger(message.now) &&
            message.lastOversizeAt > 0 && message.lastOversizeAt <= message.now
            ? Date.now() + message.lastOversizeAt - message.now : undefined;
        if (['off', 'installed', 'verified', 'unavailable', 'unknown'].includes(message.approval)) {
            state.approval = message.approval;
            state.approvalManaged = message.approvalManaged === true;
            state.lastHookAt = Number.isSafeInteger(message.lastHookAt) && Number.isSafeInteger(message.now)
                ? Math.min(Date.now(), Date.now() + message.lastHookAt - message.now) : undefined;
            if (message.approvalTrust !== undefined) {
                // A heartbeat can carry the cached result while a new query
                // is in progress. Only a new result can supersede that query.
                if (channel && Number.isSafeInteger(message.approvalTrustSeq)) {
                    if (message.approvalTrustSeq <= channel.approvalTrustSeq) return;
                    channel.approvalTrustSeq = message.approvalTrustSeq;
                }
                // Legacy heartbeats can omit trust entirely. An explicit
                // failure is a new result and invalidates earlier queries.
                if (channel) channel.trustRequest++;
                const trust = trustResults.has(message.approvalTrust) ? message.approvalTrust : 'hookQueryFailed';
                if (trustStates.includes(trust) && trustStates.includes(state.approvalTrust) &&
                    trust !== state.approvalTrust && [state.approvalTrust, trust].includes('trusted')) state.reloadPending = true;
                if (trustStates.includes(trust)) state.lastTrustAt = Date.now();
                state.approvalTrust = trust;
            }
            else if (!['installed', 'verified'].includes(state.approval)) state.approvalTrust = undefined;
            else if (channel && inspectTrust && !state.approvalTrust) void checkTrust();
        }
    }

    async function checkTrust() {
        inspectTrust = true;
        if (!channel?.supportsHookTrust || !['installed', 'verified'].includes(state.approval)) return;
        const active = channel;
        const request = ++active.trustRequest;
        state.approvalTrust = 'checking';
        changed();
        let trust = 'hookQueryFailed';
        try {
            const reply = await timed(send(active, 'checkTrust'), 15000);
            if (reply?.ok && trustResults.has(reply.trust)) {
                trust = reply.trust;
            }
        } catch { /* The remote host may have disconnected during the check. */ }
        if (channel !== active || active.trustRequest !== request || disposed || !state.approvalTrust) return;
        if (trustStates.includes(trust)) state.lastTrustAt = Date.now();
        state.approvalTrust = trust;
        changed();
    }

    async function connect() {
        const id = ++revision;
        const started = Date.now();
        busy = true;
        disconnect();
        state.approvalTrust = undefined;
        state.lastTrustAt = undefined;
        state.supportsConsent = false;
        state.approval = 'unknown';
        state.transport = undefined;
        state.fallbackReason = undefined;
        state.reason = '';
        state.partial = false;
        state.lastOversizeAt = undefined;
        state.version = '';
        state.status = enabled ? 'starting' : 'off';
        const token = randomUUID();
        const folders = vscode.workspace.workspaceFolders || [];
        const names = folders.map(root => root.name.replace(/[\x00-\x1f]/g, '').slice(0, 64));
        state.host = hostLabel(folders[0]?.uri.authority);
        const current = () => !disposed && revision === id && enabled && vscode.workspace.isTrusted;
        try {
            if (!current()) return;
            if (!folders.length) { state.status = 'error'; state.reason = 'noWorkspace'; return; }
            fs.mkdirSync(folder, { recursive: true });
            // Network reconnects reuse the outbox. An intentional stop starts
            // a distinct outbox even if the two machines' clocks differ.
            const client = clientId(folder);
            const request = { protocol: 1, windowId, token, enabled: true,
                clientId: remoteAlertsSince ? virtualId(client, remoteAlertsSince) : client };
            let result;
            if (vscode.window?.createTerminal) {
                try {
                    embedded = embeddedChannel(vscode, folders, request, receive, () => {
                        if (current()) offline();
                    });
                    result = await timed(embedded.open(), 35000);
                } catch (error) {
                    if (!current()) return;
                    embedded?.dispose();
                    embedded = undefined;
                    state.fallbackReason = ['runtime', 'timeout', 'storage', 'permission', 'unsupported', 'invalidConfig']
                        .includes(error.code) ? error.code : 'bootstrap';
                    // Older collectors cannot honor the per-host directory override.
                    if (['unsupported', 'invalidConfig'].includes(state.fallbackReason) ||
                        mappedHome(vscode, folders[0].uri.authority) !== undefined) throw error;
                }
            }
            if (!current()) return;
            if (!embedded) {
                result = await timed(vscode.commands.executeCommand('codexChimeRemote.connect', request), 12000);
            }
            if (!current()) return;
            state.transport = embedded ? 'embedded' : 'legacy';
            if (result?.protocol !== 1 || result.vscodeOnly !== true || result.turnVerified !== true) {
                // A source-only collector cannot verify who started a resumed turn.
                state.status = 'incompatible';
                if (!embedded && result?.protocol === 1) {
                    void Promise.resolve(vscode.commands.executeCommand('codexChimeRemote.connect',
                        { ...request, enabled: false })).catch(() => {});
                }
                return;
            }
            updateHealth(result);
            state.codex = result.codex === true;
            state.version = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(result.version) ? result.version : '';
            state.rtt = Date.now() - started;
            state.lastHeartbeat = Date.now();
            state.status = statuses.has(result.status) ? result.status : 'error';
            if (state.status === 'error' && !result.sourceId) return;
            check(uuid.test(result.sourceId) && Array.isArray(result.roots) && result.roots.length === names.length &&
                result.roots.every(key => rootId.test(key)));
            channel = { sourceId: result.sourceId, roots: result.roots, names, token, host: state.host, tasks: [], seq: -1,
                clockOffset: Number.isSafeInteger(result.now) ? state.lastHeartbeat - result.now : undefined,
                worker: embedded, clientId: request.clientId, remoteAlertsSince, checks: new Map(),
                supportsHookTrust: result.supportsHookTrust === true, trustRequest: 0,
                approvalTrustSeq: Number.isSafeInteger(result.approvalTrustSeq) ? result.approvalTrustSeq : -1 };
            state.supportsConsent = result.supportsConsent === true;
            if (lastSource !== channel.sourceId) state.reloadPending = false;
            lastSource = channel.sourceId;
            register(true);
            embedded?.listen();
            if (inspectTrust) void checkTrust();
        } catch {
            if (current()) {
                disconnect();
                state.reason = state.fallbackReason || 'storage';
                state.status = state.lastHeartbeat ? 'offline' : 'error';
            }
        } finally {
            if (!disposed && id === revision) {
                if (!channel) disconnect();
                busy = false;
                retryAt = Date.now() + (['runtime', 'unsupported', 'invalidConfig', 'noWorkspace'].includes(state.reason) ? 300000 : 15000);
                changed();
            }
        }
    }

    const receiver = vscode.commands.registerCommand('codexChime.receiveRemote', receive);
    const folders = vscode.workspace.onDidChangeWorkspaceFolders(() => { if (enabled) void connect(); });
    const config = vscode.workspace.onDidChangeConfiguration?.(event => {
        if (enabled && (event.affectsConfiguration('codexChime.remoteHomes') ||
            event.affectsConfiguration('codexChimeRemote.codexHome'))) void connect();
    });
    const timer = setInterval(() => {
        if (!enabled || busy || disposed) return;
        if (channel && Date.now() - state.lastHeartbeat > 45000) {
            offline();
        }
        if (!channel && Date.now() > retryAt) void connect();
    }, 5000);

    return {
        state,
        checkTrust,
        sync(value, since = 0) {
            const active = value && vscode.workspace.isTrusted;
            if (enabled === active && since === remoteAlertsSince) return;
            remoteAlertsSince = since;
            enabled = active;
            if (!active) fs.rmSync(file, { force: true });
            void connect();
        },
        async manage(action, options = {}) {
            if (action === 'retry') {
                await connect();
                return !!channel;
            }
            const consent = ['trustHook', 'revokeHook'].includes(action);
            if (!channel || !enabled || !vscode.workspace.isTrusted ||
                !(consent ? state.supportsConsent : ['test', 'installHook', 'removeHook'].includes(action))) return false;
            const active = channel;
            const before = active.seq;
            const reply = await timed(send(active, action, options.en), action === 'test' ? 10000 : 180000);
            if (channel !== active || disposed || !enabled || !vscode.workspace.isTrusted) return false;
            if (consent && reply?.ok) {
                if (reply.trust !== (action === 'trustHook' ? 'trusted' : 'untrusted')) return false;
                active.trustRequest++;
                state.approvalTrust = reply.trust;
                state.lastTrustAt = Date.now();
                state.reloadPending = true;
                changed();
                if (reply.reload === true) await options.reload?.();
            }
            if (action === 'removeHook' && reply?.ok) state.reloadPending = true;
            if (action === 'test' && reply?.ok) {
                for (let attempt = 0; attempt < 50 && channel === active && before === active.seq; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                }
                return channel === active && active.seq !== before;
            }
            if (reply?.reason) updateHealth(reply);
            if (reply?.ok && action === 'installHook' && state.supportsConsent) {
                state.approval = 'installed';
                await checkTrust();
                if (active !== channel) return false;
            }
            return reply?.ok === true;
        },
        dispose() {
            disposed = true;
            disconnect();
            clearInterval(timer);
            receiver.dispose();
            folders.dispose();
            config?.dispose();
        }
    };
}

module.exports = { remoteBridge, compareSnapshots, virtualId, digest, atomic, day };

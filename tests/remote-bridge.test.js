const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { remoteBridge, virtualId } = require('../remote-bridge');
const { remoteInbox, cardActions } = require('../remote-inbox');
const { createCollector } = require('../remote/collector');
const { source } = require('../remote/storage');
const { setTimeout: delay } = require('node:timers/promises');
const { readSettings } = require('../settings');
const { snapshot } = require('../live');
const { remoteRoute } = require('../workspace');
const { logService } = require('../log-service');
const { EventEmitter } = require('node:events');

function setup(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-ui-'));
    const dir = path.join(home, 'codex-chime');
    fs.mkdirSync(dir);
    const projectKey = 'a'.repeat(32);
    const threadId = randomUUID();
    const turnId = randomUUID();
    const resources = [];
    t.after(async () => {
        // Stop timers and release watched directories before removing them on Windows.
        for (const resource of resources.reverse()) resource.dispose();
        await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 5 });
    });
    async function connect(sourceId, host, checkTrust, consent, onInteraction, key = projectKey) {
        const windowId = randomUUID();
        const noop = { dispose() {} };
        let token;
        let receive;
        let owner;
        const api = {
            env: { remoteName: 'ssh-remote' },
            workspace: {
                isTrusted: true,
                workspaceFolders: [{ name: 'api', uri: { authority: 'ssh-remote+' + host } }],
                onDidChangeWorkspaceFolders() { return noop; }
            },
            commands: {
                registerCommand(name, handler) { receive = handler; return noop; },
                async executeCommand(name, request) {
                    if (name === 'codexChimeRemote.manage') {
                        assert.equal(request.token, token);
                        if (request.action !== 'checkTrust') return consent(request.action);
                        return { ok: true, trust: await checkTrust() };
                    }
                    assert.equal(name, 'codexChimeRemote.connect');
                    token = request.token;
                    return { sourceId, roots: [key], protocol: 1, version: '1.2.0', status: 'waiting',
                        approval: 'installed', supportsHookTrust: !!checkTrust, supportsConsent: !!consent };
                }
            }
        };
        const client = remoteBridge(api, dir, windowId, value => {
            owner = value && { ...value, windowId, host: process.pid };
        }, () => {}, onInteraction);
        resources.push(client);
        client.sync(true);
        await new Promise(resolve => setImmediate(resolve));
        const now = Date.now();
        const row = { threadId, turnId, projectKey, status: 'completed',
            startedAt: now - 20000, updatedAt: now, cwd: 'hidden', title: 'hidden' };
        const message = { protocol: 1, seq: 1, token, now, sourceId, status: 'listening',
            events: [{ ...row, kind: 'complete', summary: 'hidden' }], tasks: [row] };
        return { message, receive, owner, row, client };
    }
    return { dir, connect, threadId, resources };
}

test('an SSH summary spans 32 + 1 terminal frames and accepts its final lease once', { skip: process.platform !== 'win32' }, async t => {
    const { dir, connect, resources } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'host');
    const played = [];
    t.mock.method(require('node:child_process'), 'execFile', (program, args, options, done) => {
        const child = new EventEmitter();
        child.stdin = {
            on() {}, destroy() {},
            end(text) {
                played.push({ signal: args[args.indexOf('-Signal') + 1], counts: JSON.parse(text).counts });
                done();
            }
        };
        process.nextTick(() => child.emit('spawn'));
        return child;
    });
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ events: { allDone: { enabled: true } } }));
    const service = logService({ directory: dir, changed() {}, connection: () => ({}), extensionPath: __dirname });
    resources.push(service);
    for (let i = 0; i < 100 && !service.sync(true, true).leader; i++) await delay(10);
    assert.equal(service.sync(true, true).leader, true);
    let seq = 0;
    function send(events, tasks, moreEvents, checks) {
        const reply = receive({ ...message, seq: ++seq, tasks, events, checks, moreEvents });
        assert.equal(reply.accepted, true);
        service.poll();
    }
    const running = Array.from({ length: 33 }, () => ({
        ...row, threadId: randomUUID(), status: 'running', running: true, kind: 'started'
    }));
    send(running.slice(0, 32), running, true);
    send(running.slice(32), undefined, false);
    const finished = running.map(task => ({ ...task, status: 'completed', running: false, kind: 'complete' }));
    send(finished.slice(0, 32), finished.slice(0, 20), true, finished.slice(20, 32));
    send(finished.slice(32), undefined, false, finished.slice(32));
    for (let i = 0; i < 100 && played.length < 33; i++) await delay(10);
    assert.equal(played.filter(entry => entry.signal === 'TurnComplete').length, 32);
    assert.deepEqual(played.at(-1), { signal: 'AllDone', counts: { total: 33, completed: 33, failed: 0, cancelled: 0 } });
    assert.equal(played.length, 33);
    service.poll();
    assert.equal(fs.readdirSync(path.join(dir, 'remote')).filter(name => name.endsWith('.lease')).length, 0);
    assert.equal(receive({ ...message, seq: ++seq, tasks: undefined, events: finished.slice(32),
        checks: finished.slice(32) }).accepted, true);
    assert.deepEqual(remoteInbox(dir).scan(true, Date.now() + 6000).events, []);
});

test('two SSH waves remain deliverable when the next snapshot evicts the first twenty', async t => {
    const { dir, connect } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'host');
    for (let seq = 1; seq <= 2; seq++) {
        const tasks = Array.from({ length: 20 }, () => ({ ...row, threadId: randomUUID() }));
        const events = tasks.map(task => ({ ...task, kind: 'complete' }));
        assert.equal(receive({ ...message, seq, tasks, events }).accepted, true);
    }
    const result = remoteInbox(dir).scan(true);
    assert.equal(result.tasks.length, 20);
    assert.equal(result.checks.length, 20);
    assert.equal(result.events.length, 40);
    assert.equal(remoteInbox(dir).scan(true, Date.now() + 61000).checks.length, 0);
});

test('a denied rollout cannot suppress other SSH events or truncate simultaneous completions', async t => {
    const { dir, connect, resources } = setup(t);
    const home = path.join(dir, 'vps');
    const sessions = path.join(home, 'sessions');
    fs.mkdirSync(sessions, { recursive: true });
    const folders = ['/srv/app'];
    const { id, roots } = source(home, folders);
    const { receive, message, client } = await connect(id, 'host', null, null, null, roots[0]);
    const service = createCollector({ home, folders, token: message.token, clientId: randomUUID(), enabled: true,
        codex: true, send: receive });
    resources.push(service);
    await service.ready;
    function rollout(cwd, question = false) {
        const id = randomUUID();
        const turn_id = randomUUID();
        const name = path.join(sessions, 'rollout-test-' + id + '.jsonl');
        const row = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload });
        fs.writeFileSync(name, [
            row('session_meta', { id, cwd, source: 'vscode' }),
            row('event_msg', { type: 'task_started', turn_id }),
            question ? row('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'q' })
                : row('event_msg', { type: 'task_complete', turn_id }), ''
        ].join('\n'));
        return name;
    }
    const blocked = rollout('/srv/unrelated');
    const lstat = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', async name => {
        if (name === blocked) throw Object.assign(new Error('Denied'), { code: 'EACCES' });
        return lstat(name);
    });
    for (let i = 0; i < 33; i++) rollout('/srv/app');
    rollout('/srv/app', true);
    await service.refresh();
    for (let i = 0; i < 100 && client.state.received < 68; i++) await delay(25);
    assert.equal(client.state.status, 'error');
    assert.equal(client.state.partial, true);
    const inbox = remoteInbox(dir);
    const first = inbox.scan(true);
    assert.equal(first.tasks.length, 21);
    assert.equal(first.checks.length, 13);
    const completions = first.events.filter(event => event.kind === 'complete');
    assert.equal(completions.length, 33);
    assert.equal(first.events.filter(event => event.kind === 'question').length, 1);
    const live = snapshot(dir, first, readSettings(dir), [], new Map());
    assert.equal(live.tasks.length, 21);
    for (const event of completions) assert.equal(live.remoteState[event.threadId]?.online, true);
    for (const event of first.events) inbox.accept(event);
    assert.deepEqual(inbox.scan(true).events, []);
});

test('a leader recovers abandoned reservations and never repeats handed-off events', async t => {
    const { dir, connect } = setup(t);
    const { receive, message } = await connect(randomUUID(), 'host');
    receive(message);
    const start = Date.now();
    const old = remoteInbox(dir);
    const first = old.scan(true, start);
    assert.equal(first.events.length, 1);
    const next = remoteInbox(dir);
    assert.deepEqual(next.scan(true, start + 1000).events, []);
    const takeover = next.scan(true, start + 5100);
    assert.equal(takeover.events.length, 1);
    assert.throws(() => old.accept(first.events[0]), /expired/);
    next.accept(takeover.events[0]);
    assert.deepEqual(remoteInbox(dir).scan(true, start + 12000).events, []);
    receive({ ...message, seq: 2 });
    assert.deepEqual(remoteInbox(dir).scan(true, start + 13000).events, []);
});

test('broken files are isolated, valid mirrored claims recover, and unknown claims stay deferred', async t => {
    const { dir, connect } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'host');
    const folder = path.join(dir, 'remote');
    const inbox = remoteInbox(dir);
    receive(message);
    fs.writeFileSync(path.join(folder, randomUUID() + '.state'), '{');
    fs.writeFileSync(path.join(folder, 'a'.repeat(64) + '.batch'), '{');
    const first = inbox.scan(true);
    assert.ok(first.error);
    assert.equal(first.events.length, 1);
    inbox.accept(first.events[0]);
    inbox.scan(true);
    const ledger = path.join(folder, 'claimed.json');
    const backup = path.join(folder, 'claimed.backup.json');
    const safe = fs.readFileSync(backup);
    fs.writeFileSync(ledger, '{');
    receive({ ...message, seq: 2 });
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
    assert.deepEqual(fs.readFileSync(ledger), safe);
    fs.writeFileSync(ledger, '{');
    fs.writeFileSync(backup, '{}');
    const next = { ...row, turnId: randomUUID() };
    receive({ ...message, seq: 3, tasks: [next], events: [{ ...next, kind: 'complete' }] });
    const blocked = remoteInbox(dir).scan(true);
    assert.equal(blocked.error, 'ledger');
    assert.equal(blocked.tasks.length, 1);
    assert.deepEqual(blocked.events, []);
    fs.writeFileSync(backup, safe);
    assert.equal(remoteInbox(dir).scan(true).events.length, 1);
});

test('an unreadable action file cannot block unrelated notification clicks', async t => {
    const { dir } = setup(t);
    const folder = path.join(dir, 'actions');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, randomUUID() + '.json'), '{');
    const id = randomUUID();
    fs.writeFileSync(path.join(folder, id + '.json'), JSON.stringify({ kind: 'open', id }));
    const clicked = [];
    const poll = cardActions(dir, item => {
        clicked.push(item);
        return true;
    });
    poll();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(clicked, [{ kind: 'open', id }]);
    assert.equal(fs.readFileSync(path.join(folder, id + '.result'), 'utf8'), 'ok');
});

test('overflow checks must belong to the batch and an oversized hook reports only a timestamp', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row, client } = await connect(randomUUID(), 'host');
    const frame = { ...message, tasks: [], lastOversizeAt: message.now - 2000 };
    assert.equal(receive({ ...frame, checks: [{ ...row, threadId: randomUUID() }] }).accepted, false);
    assert.equal(receive({ ...frame, checks: [row, row] }).accepted, false);
    const start = Date.now();
    assert.equal(receive({ ...frame, checks: [row] }).accepted, true);
    assert.ok(client.state.lastOversizeAt >= start - 2000 && client.state.lastOversizeAt <= Date.now() - 2000);
    const data = remoteInbox(dir).scan(true);
    assert.equal(data.tasks.length, 0);
    assert.equal(data.checks.length, 1);
    assert.doesNotMatch(JSON.stringify(data), /hidden/);
});

test('remote consent requires a live channel and an explicit matching trust result', async t => {
    const { connect } = setup(t);
    let reloads = 0;
    const options = { reload: () => reloads++ };
    const stale = await connect(randomUUID(), 'legacy');
    assert.equal(await stale.client.manage('trustHook', options), false);
    let answer = { ok: false, reason: 'cancelled', reload: true };
    const { client } = await connect(randomUUID(), 'current', () => 'untrusted', () => answer);
    assert.equal(await client.manage('trustHook', options), false);
    answer = { ok: true, trust: 'untrusted', reload: true };
    assert.equal(await client.manage('trustHook', options), false);
    answer = { ok: true, trust: 'trusted', reload: false };
    assert.equal(await client.manage('trustHook', options), true);
    assert.equal(client.state.reloadPending, true);
    assert.equal(reloads, 0);
    answer = { ok: true, trust: 'untrusted', reload: true };
    assert.equal(await client.manage('revokeHook', options), true);
    assert.equal(reloads, 1);
    let resolve;
    answer = new Promise(done => { resolve = done; });
    const pending = client.manage('trustHook', options);
    await client.manage('retry');
    resolve({ ok: true, trust: 'trusted', reload: true });
    assert.equal(await pending, false);
    assert.equal(reloads, 1);
});

test('remote trust is independent of received approvals and drops stale and unexpected replies', async t => {
    const { connect } = setup(t);
    const legacy = await connect(randomUUID(), 'old');
    await legacy.client.checkTrust();
    assert.equal(legacy.client.state.approvalTrust, undefined);
    let reply = 'trusted';
    const { client, receive, message } = await connect(randomUUID(), 'new', () => reply);
    await client.checkTrust();
    assert.equal(client.state.approvalTrust, 'trusted');
    receive({ ...message, approval: 'verified' });
    assert.equal(client.state.approvalTrust, 'trusted');
    reply = 'unknown-private-content';
    await client.checkTrust();
    assert.equal(client.state.approvalTrust, 'hookQueryFailed');
    let finish;
    reply = new Promise(resolve => { finish = resolve; });
    const pending = client.checkTrust();
    reply = 'modified';
    await client.checkTrust();
    finish('trusted');
    await pending;
    assert.equal(client.state.approvalTrust, 'modified');
    receive({ ...message, seq: 2, approval: 'off' });
    assert.equal(client.state.approvalTrust, undefined);
});

test('only registered sources and roots reach the inbox and metadata is allowlisted', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'alpha');
    assert.equal(receive({ ...message, token: randomUUID() }).accepted, false);
    assert.equal(receive({ ...message, sourceId: randomUUID() }).accepted, false);
    assert.equal(receive({ ...message, tasks: [{ ...row, projectKey: 'elsewhere' }] }).accepted, false);
    assert.equal(receive(message).accepted, true);
    const result = remoteInbox(dir).scan(true);
    assert.equal(result.events.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /hidden/);
});

test('authenticated interactions use virtual IDs and the remote clock without replaying alerts', async t => {
    const { connect, dir } = setup(t);
    const interactions = [];
    const source = randomUUID();
    const { receive, row, message, client } = await connect(source, 'host', null, null, item => interactions.push(item));
    const now = Date.now() - 3600000;
    const callId = 'd'.repeat(32);
    const answer = { ...row, kind: 'answer', callId, at: now - 3000 };
    const frame = { ...message, now, events: [], interactions: [answer] };
    for (const invalid of [{ projectKey: 'wrong' }, { kind: 'unknown' }, { callId: '' },
        { turnId: undefined }, { at: now + 1 }, { at: now - 60001 }]) {
        assert.equal(receive({ ...frame, interactions: [{ ...answer, ...invalid }] }).accepted, false);
    }
    assert.equal(interactions.length, 0);
    const start = Date.now();
    assert.equal(receive(frame).accepted, true);
    assert.equal(receive(frame).accepted, true);
    assert.equal(receive({ ...frame, seq: 2, now: now + 500 }).accepted, true);
    const followup = { ...row, kind: 'message', callId: '', turnId: undefined, at: now };
    assert.equal(receive({ ...frame, seq: 3, interactions: [followup] }).accepted, true);
    assert.equal(interactions.length, 2);
    assert.deepEqual(interactions[0], {
        sourceId: source, threadId: virtualId(source, row.threadId), turnId: virtualId(source, row.threadId, row.turnId),
        callId: virtualId(source, callId), kind: 'answer', at: interactions[0].at
    });
    assert.ok(interactions[0].at >= start - 3000 && interactions[0].at <= Date.now() - 3000);
    assert.equal(interactions[1].turnId, undefined);
    assert.equal(client.state.received, 0);
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
});

test('duplicate SSH windows share one delivery even after takeover, separate hosts keep independent tasks', async t => {
    const { connect, dir, threadId } = setup(t);
    const source = randomUUID();
    const first = await connect(source, 'alpha');
    const second = await connect(source, 'alias');
    const other = await connect(randomUUID(), 'beta');
    for (const window of [first, second, other]) assert.equal(window.receive(window.message).accepted, true);
    const inbox = remoteInbox(dir);
    const data = inbox.scan(true);
    assert.equal(data.tasks.length, 2);
    assert.equal(data.events.length, 2);
    const item = data.tasks.find(task => task.threadId === virtualId(source, threadId));
    assert.equal(remoteRoute([other.owner], item, randomUUID()).host, undefined);
    assert.equal(remoteRoute([first.owner, second.owner], item, randomUUID()).ambiguous, true);
    assert.equal(remoteRoute([first.owner, other.owner], item, randomUUID()).windowId, first.owner.windowId);
    assert.equal(first.receive({ ...first.message, seq: 2 }).accepted, true);
    assert.equal(remoteInbox(dir).scan(true).events.length, 0);
    assert.ok(inbox.scan(true, Date.now() + 46000).tasks.every(task => task.online === false));
});

test('remote approval review, completion mute and offline status remain separate', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'alpha');
    const callId = randomUUID();
    const waiting = { ...row, running: true, status: 'running', approvalIds: [callId], waitingSince: message.now };
    const prompt = { ...row, kind: 'approval', callId };
    assert.equal(receive({ ...message, events: [prompt], tasks: [waiting] }).accepted, true);
    const data = remoteInbox(dir).scan(true);
    const settings = readSettings(dir);
    settings.approvalDelay = 3;
    const view = () => snapshot(dir, data, settings, [], new Map()).tasks[0];
    const result = view();
    assert.equal(result.client, 'remote');
    assert.equal(data.events[0].client, 'remote');
    assert.equal(result.reviewing, 1);
    assert.equal(result.pendingCount, 0);
    const task = data.tasks[0];
    settings.sessions[task.threadId] = { mutedTurn: result.round };
    task.waitingSince -= 4000;
    assert.equal(view().pendingCount, 1);
    assert.equal(view().muted, true);
    task.online = false;
    assert.equal(view().offline, true);
    task.turnId = randomUUID();
    assert.equal(view().muted, false);
});

function approval(window, extra = {}) {
    const callId = randomUUID();
    const row = { ...window.row, status: 'running', running: true, approvalIds: [callId], ...extra };
    return { ...window.message, tasks: [row], events: [{ ...row, kind: 'approval', callId }] };
}

test('source snapshot time survives duplicate-window heartbeats and delayed full snapshots', async t => {
    const { connect, dir } = setup(t);
    const source = randomUUID();
    const active = await connect(source, 'main');
    const other = await connect(source, 'alias');
    const pending = approval(active);
    const now = pending.now;
    const inbox = remoteInbox(dir);
    const stale = { ...other.message, events: [], tasks: [{ ...pending.tasks[0], approvalIds: [] }], now: now - 1 };
    other.receive(stale);
    active.receive(pending);
    other.receive({ ...stale, tasks: undefined, now: now + 1, seq: 2 });
    const initial = inbox.scan(true);
    assert.equal(initial.tasks[0].approvalIds.length, 1);
    assert.deepEqual(initial.events.map(event => event.kind), ['approval']);

    other.receive({ ...pending, token: other.message.token, seq: 3, now: now + 2, tasksAt: now });
    active.receive({ ...stale, token: pending.token, seq: 2, now: now + 3, tasksAt: now + 1 });
    assert.equal(inbox.scan(true).tasks[0].approvalIds.length, 0);
    other.receive({ ...stale, tasks: undefined, seq: 4, now: now + 4 });
    assert.equal(inbox.scan(true).tasks[0].approvalIds.length, 0);
    other.receive({ ...pending, token: other.message.token, seq: 5, now: now + 5, tasksAt: now });
    const delayed = remoteInbox(dir).scan(true);
    assert.equal(delayed.tasks[0].approvalIds.length, 0);
    assert.deepEqual(delayed.events, []);
});

test('log offsets order competing views only within the same file generation', async t => {
    const { connect, dir } = setup(t);
    const source = randomUUID();
    const active = await connect(source, 'main');
    const other = await connect(source, 'alias');
    const logEpoch = 'c'.repeat(32);
    const pending = approval(other, { logEpoch, logOffset: 100 });
    const inbox = remoteInbox(dir);
    active.receive({ ...active.message, now: pending.now - 1, events: [],
        tasks: [{ ...active.row, logEpoch, logOffset: 200 }] });
    other.receive(pending);
    const latest = inbox.scan(true);
    assert.equal(latest.tasks[0].logOffset, 200);
    assert.deepEqual(latest.events, []);
    active.receive({ ...pending, token: active.message.token, seq: 2, now: pending.now + 1 });
    assert.equal(inbox.scan(true).tasks[0].logOffset, 200);
    const rotated = approval(other, { logEpoch: 'd'.repeat(32), logOffset: 5 });
    other.receive({ ...rotated, seq: 2, now: pending.now + 2 });
    const current = inbox.scan(true);
    assert.equal(current.tasks[0].logOffset, 5);
    assert.equal(current.events.length, 1);
});

test('a shorter rewrite clears a pending request despite a delayed view of the old bytes', async t => {
    const { connect, dir } = setup(t);
    const source = randomUUID();
    const active = await connect(source, 'main');
    const peer = await connect(source, 'alias');
    const logEpoch = 'd'.repeat(32);
    const pending = approval(active, { logEpoch, logOffset: 900, logModified: 1000.1 });
    const inbox = remoteInbox(dir);
    active.receive(pending);
    assert.equal(inbox.scan(true).tasks[0].approvalIds.length, 1);
    active.receive({ ...active.message, seq: 2, events: [],
        tasks: [{ ...active.row, logEpoch, logOffset: 300, logModified: 1000.2 }] });
    peer.receive({ ...pending, token: peer.message.token, now: pending.now + 10 });
    const current = inbox.scan(true);
    assert.equal(current.tasks[0].logOffset, 300);
    assert.equal(current.tasks[0].approvalIds.length, 0);
    assert.deepEqual(current.events, []);
});

test('same-millisecond changes update the task view and an older sequence cannot restore a prompt', async t => {
    const { connect, dir } = setup(t);
    const client = await connect(randomUUID(), 'main');
    const pending = approval(client);
    const inbox = remoteInbox(dir);
    const now = pending.now;
    t.mock.method(Date, 'now', () => now);
    client.receive(pending);
    assert.equal(inbox.scan(true).tasks[0].approvalIds.length, 1);
    client.receive({ ...client.message, seq: 2, events: [] });
    const latest = inbox.scan(true);
    assert.equal(latest.changed, true);
    assert.equal(latest.tasks[0].approvalIds.length, 0);
    client.receive(pending);
    assert.equal(inbox.scan(true).changed, false);
});

test('defer offline approval claims until reconnection, including across inbox restarts', async t => {
    const { connect, dir } = setup(t);
    const client = await connect(randomUUID(), 'main');
    const pending = approval(client);
    let now = pending.now;
    t.mock.method(Date, 'now', () => now);
    client.receive(pending);
    now += 46000;
    const offline = remoteInbox(dir).scan(true);
    assert.equal(offline.tasks[0].online, false);
    assert.deepEqual(offline.events, []);
    client.receive({ ...pending, seq: 2, now, events: [], tasks: undefined });
    assert.deepEqual(remoteInbox(dir).scan(true).events.map(event => event.kind), ['approval']);
    client.receive({ ...pending, seq: 3, now });
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
});

test('an equivalent peer can take over an offline snapshot without another alert', async t => {
    const { connect, dir } = setup(t);
    const source = randomUUID();
    const latest = await connect(source, 'main');
    const peer = await connect(source, 'alias');
    const pending = approval(latest, { logEpoch: 'b'.repeat(32), logOffset: 220 });
    let now = pending.now;
    t.mock.method(Date, 'now', () => now);
    peer.receive({ ...pending, token: peer.message.token, tasksAt: now - 1 });
    latest.receive(pending);
    const inbox = remoteInbox(dir);
    const first = inbox.scan(true);
    assert.equal(first.events.length, 1);
    inbox.accept(first.events[0]);
    now += 46000;
    peer.receive({ ...peer.message, now, seq: 2, tasks: undefined, events: [] });
    const result = remoteInbox(dir).scan(true);
    assert.equal(result.tasks[0].online, true);
    assert.equal(result.tasks[0].hostLabel, 'SSH · alias');
    assert.deepEqual(result.events, []);
});

test('an online SSH peer cannot revive a probe disabled by a more recent hook configuration', async t => {
    const { connect, dir } = setup(t);
    const source = randomUUID();
    const latest = await connect(source, 'main');
    const peer = await connect(source, 'alias');
    let now = latest.message.now;
    t.mock.method(Date, 'now', () => now);
    const task = { ...latest.row, status: 'running', running: true, logEpoch: 'a'.repeat(32), logOffset: 555 };
    peer.receive({ ...peer.message, now, tasksAt: now - 1, events: [], approval: 'off',
        tasks: [{ ...task, approvalProbeKey: 'b'.repeat(32) }] });
    latest.receive({ ...latest.message, now, tasksAt: now, events: [], approval: 'installed', tasks: [task] });
    now += 46000;
    peer.receive({ ...peer.message, now, seq: 2, tasks: undefined, events: [] });
    const [row] = remoteInbox(dir).scan(true).tasks;
    assert.equal(row.online, true);
    assert.equal(row.approvalProbeKey, undefined);
});

test('a delayed approval is discarded after resolution or expiry even if a peer still has an old snapshot', async t => {
    const { connect, dir } = setup(t);
    const source = randomUUID();
    const active = await connect(source, 'main');
    const other = await connect(source, 'alias');
    const pending = approval(active, { logEpoch: 'c'.repeat(32), logOffset: 400 });
    const delayed = { ...pending, token: other.message.token, events: [] };
    let now = pending.now;
    t.mock.method(Date, 'now', () => now);
    active.receive(pending);
    now += 46000;
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
    active.receive({ ...active.message, now, seq: 2, events: [],
        tasks: [{ ...active.row, logEpoch: 'c'.repeat(32), logOffset: 500 }] });
    other.receive({ ...delayed, now: now + 1 });
    const cleared = remoteInbox(dir).scan(true);
    assert.equal(cleared.tasks[0].approvalIds.length, 0);
    assert.deepEqual(cleared.events, []);

    const another = approval(active, { logEpoch: 'c'.repeat(32), logOffset: 600 });
    active.receive({ ...another, now, seq: 3 });
    now += 46000;
    other.receive({ ...delayed, now, seq: 2, tasks: undefined });
    const stale = remoteInbox(dir).scan(true);
    assert.equal(stale.tasks[0].online, false);
    assert.deepEqual(stale.events, []);
    now += 15000;
    active.receive({ ...another, now, seq: 4, events: [] });
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
    assert.ok(!fs.readdirSync(path.join(dir, 'remote')).some(file => file.endsWith('.batch')));
});

test('reconnect suppresses an old completion after the thread moves to a new turn', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'main');
    let now = message.now;
    t.mock.method(Date, 'now', () => now);
    receive(message);
    now += 46000;
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
    receive({ ...message, now, seq: 2, events: [], tasks: [{ ...row, turnId: randomUUID() }] });
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
});

test('reconnect delivers a still-open cross-turn question once', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'main');
    const callId = randomUUID();
    let now = message.now;
    t.mock.method(Date, 'now', () => now);
    receive({ ...message, events: [{ ...row, kind: 'question', callId }] });
    now += 46000;
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
    receive({ ...message, now, seq: 2, events: [], tasks: [
        { ...row, turnId: randomUUID(), status: 'question', running: true, questionIds: [callId] }
    ] });
    assert.deepEqual(remoteInbox(dir).scan(true).events.map(event => event.kind), ['question']);
    assert.deepEqual(remoteInbox(dir).scan(true).events, []);
});

test('SSH accepts only an optional approval probe digest and suppresses it for hooks', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'main');
    const key = 'abc123de'.repeat(4);
    const task = { ...row, running: true, status: 'running', approvalProbeKey: key,
        tools: [{ id: 'private-id', arguments: 'private-argument' }] };
    const frame = { ...message, approval: 'off', tasks: [task], events: [] };
    for (const invalid of [null, 1, [key], '', key.toUpperCase(), key.slice(1), key + '0', 'g'.repeat(32)]) {
        assert.equal(receive({ ...frame, tasks: [{ ...task, approvalProbeKey: invalid }] }).accepted, false);
    }
    assert.equal(receive(frame).accepted, true);
    const inbox = remoteInbox(dir);
    const first = inbox.scan(true);
    assert.equal(first.tasks[0].approvalProbeKey, key);
    assert.doesNotMatch(JSON.stringify(first), /private|tools/);
    assert.deepEqual(first.events, []);
    let seq = 1;
    for (const approval of ['installed', 'verified', 'unknown']) {
        assert.equal(receive({ ...frame, seq: ++seq, approval }).accepted, true);
        assert.ok(!Object.hasOwn(inbox.scan(true).tasks[0], 'approvalProbeKey'));
    }
    assert.equal(receive({ ...frame, seq: ++seq, tasks: [{ ...task, approvalIds: [randomUUID()] }] }).accepted, true);
    assert.ok(!Object.hasOwn(inbox.scan(true).tasks[0], 'approvalProbeKey'));
    assert.equal(receive({ ...message, seq: ++seq, events: [] }).accepted, true);
    assert.ok(!Object.hasOwn(inbox.scan(true).tasks[0], 'approvalProbeKey'));
});

test('remote suspected approvals carry only bounded counts and adjusted timestamps', async t => {
    const { connect, dir } = setup(t);
    const { receive, message, row } = await connect(randomUUID(), 'main');
    const now = message.now + 30000;
    t.mock.method(Date, 'now', () => now);
    for (const invalid of [{ logEpoch: 'invalid' }, { logOffset: -1 }, { logOffset: 1.5 }, { logModified: 'bad' },
        { suspectedCount: 33 }, { suspectedCount: -1 }, { suspectedSince: 'bad' }]) {
        assert.equal(receive({ ...message, tasks: [{ ...row, ...invalid }] }).accepted, false);
    }
    assert.equal(receive({ ...message, tasksAt: 'bad' }).accepted, false);
    const task = { ...row, logEpoch: 'a'.repeat(32), logOffset: 0, suspectedCount: 2, suspectedSince: message.now - 1500 };
    assert.equal(receive({ ...message, events: [], tasks: [task] }).accepted, true);
    const received = remoteInbox(dir).scan(true).tasks[0];
    assert.equal(received.suspectedCount, 2);
    assert.equal(received.suspectedSince, now - 1500);
    assert.equal(received.logOffset, 0);
    assert.equal(received.logEpoch, task.logEpoch);
});

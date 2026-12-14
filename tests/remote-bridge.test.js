const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { remoteBridge, virtualId } = require('../remote-bridge');
const { remoteInbox } = require('../remote-inbox');
const { readSettings } = require('../settings');
const { snapshot } = require('../live');
const { remoteRoute } = require('../workspace');

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-ui-'));
    const projectKey = 'a'.repeat(32);
    const threadId = randomUUID();
    const turnId = randomUUID();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    async function connect(sourceId, host, checkTrust, consent, onInteraction) {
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
                    return { sourceId, roots: [projectKey], protocol: 1, version: '1.2.0', status: 'waiting',
                        approval: 'installed', supportsHookTrust: !!checkTrust, supportsConsent: !!consent };
                }
            }
        };
        const client = remoteBridge(api, dir, windowId, value => {
            owner = value && { ...value, windowId, host: process.pid };
        }, () => {}, onInteraction);
        t.after(() => client.dispose());
        client.sync(true);
        await new Promise(resolve => setImmediate(resolve));
        const now = Date.now();
        const row = { threadId, turnId, projectKey, status: 'completed',
            startedAt: now - 20000, updatedAt: now, cwd: 'hidden', title: 'hidden' };
        const message = { protocol: 1, seq: 1, token, now, sourceId, status: 'listening',
            events: [{ ...row, kind: 'complete', summary: 'hidden' }], tasks: [row] };
        return { message, receive, owner, row, client };
    }
    return { dir, connect, threadId };
}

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
    assert.equal(remoteInbox(dir).scan(true).events.length, 1);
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

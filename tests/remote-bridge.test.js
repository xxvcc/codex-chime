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
    async function connect(sourceId, host, checkTrust) {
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
                        assert.equal(request.action, 'checkTrust');
                        assert.equal(request.token, token);
                        return { ok: true, trust: await checkTrust() };
                    }
                    assert.equal(name, 'codexChimeRemote.connect');
                    token = request.token;
                    return { sourceId, roots: [projectKey], protocol: 1, version: '1.2.0', status: 'waiting',
                        approval: 'installed', supportsHookTrust: !!checkTrust };
                }
            }
        };
        const client = remoteBridge(api, dir, windowId, value => {
            owner = value && { ...value, windowId, host: process.pid };
        }, () => {});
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

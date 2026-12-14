const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { dispatch, elect, logService } = require('../log-service');
const { routeFor } = require('../workspace');
const { history } = require('../settings');
const { remoteInbox } = require('../remote-inbox');
const { snapshot } = require('../live');

const windows = { skip: process.platform !== 'win32' };
const threadId = randomUUID();
const turnId = randomUUID();

test('an SSH completion outside visible history retries spawn failure and reaches the real player once', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-remote-handoff-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
    const directory = path.join(home, 'codex-chime');
    const folder = path.join(directory, 'remote');
    fs.mkdirSync(folder, { recursive: true });
    const settings = { events: { complete: { volume: 0, ring: false } } };
    fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify(settings));
    const at = Date.now();
    const sourceId = randomUUID();
    const item = { remote: true, sourceId, threadId, turnId, startedAt: at - 5000, updatedAt: at,
        projectName: 'sample', cwd: 'ssh:' + sourceId + '/' + 'a'.repeat(32), remoteSession: randomUUID() };
    const check = { ...item, status: 'completed', questionIds: [], approvalIds: [], expires: at + 60000 };
    const event = { ...item, terminal: true, kind: 'complete', callId: '' };
    fs.writeFileSync(path.join(folder, randomUUID() + '.state'), JSON.stringify({
        pid: process.pid, at, online: true, tasks: [], checks: [check]
    }));
    fs.writeFileSync(path.join(folder, 'c'.repeat(64) + '.batch'), JSON.stringify({ at, events: [event] }));
    const inbox = remoteInbox(directory);
    const pending = inbox.scan(true);
    const live = snapshot(directory, pending, settings, [], new Map());
    assert.equal(live.tasks.length, 0);
    fs.writeFileSync(path.join(directory, 'live.json'), JSON.stringify(live));
    const options = { directory, powershell: 'not-installed-' + randomUUID() + '.exe', extensionPath: path.join(__dirname, '..') };
    await assert.rejects(dispatch(options, pending.events[0], () => inbox.accept(event)));
    const next = remoteInbox(directory);
    const retry = next.scan(true, at + 5100);
    assert.equal(retry.events.length, 1);
    await dispatch({ ...options, powershell: 'powershell.exe' }, retry.events[0], () => next.accept(event));
    assert.deepEqual(remoteInbox(directory).scan(true, at + 12000).events, []);
    assert.deepEqual(history(directory).map(item => [item.trigger, item.event, item.reason]), [['remote', 'complete', 'silent']]);
});

test('source switches cancel only the disabled pending log delivery and discard offline SSH batches', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-switch-'));
    const directory = path.join(home, 'codex-chime');
    const folder = path.join(directory, 'remote');
    const sessions = path.join(home, 'sessions');
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(sessions);
    const sent = [];
    t.mock.method(require('node:child_process'), 'execFile', (_program, _args, _options, done) => ({
        stdin: { on() {}, end(text) { sent.push(JSON.parse(text).client); done(); } }
    }));
    const service = logService({ directory, extensionPath: __dirname, changed() {}, connection: () => ({ complete: true }) });
    t.after(() => {
        service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    });
    function sync(desktop, remote) {
        const sources = { vscode: true, desktop, remote };
        fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ sources }));
        return service.sync(true, false, sources);
    }
    const current = () => service.sync(true, false, { vscode: true, desktop: true, remote: true });
    sync(true, true);
    for (let i = 0; i < 80 && current().monitor.status !== 'waiting'; i++) await delay(25);
    assert.equal(current().monitor.status, 'waiting');
    for (const originator of ['codex_vscode', 'codex_work_desktop']) {
        const id = randomUUID();
        const timestamp = new Date().toISOString();
        const logs = [
            { type: 'session_meta', payload: { id, source: 'vscode', originator } },
            { type: 'event_msg', payload: { type: 'task_started', turn_id: id } },
            { type: 'event_msg', payload: { type: 'task_complete', turn_id: id } }
        ];
        fs.writeFileSync(path.join(sessions, 'rollout-test-' + id + '.jsonl'),
            logs.map(line => JSON.stringify({ ...line, timestamp }) + '\n').join(''));
    }
    for (let i = 0; i < 100 && current().tasks.length < 2; i++) await delay(20);
    assert.equal(current().tasks.length, 2);
    assert.deepEqual(sync(false, false).tasks.map(task => task.client), ['vscode']);
    const batch = path.join(folder, 'b'.repeat(64) + '.batch');
    fs.writeFileSync(batch, JSON.stringify({ at: Date.now(), events: [{ kind: 'complete', remote: true, threadId }] }));
    sync(true, true);
    assert.equal(fs.existsSync(batch), false);
    await delay(1450);
    assert.deepEqual(sent, ['vscode']);
});

test('inbox recovery requires a successful scan after activation or re-enabling', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-inbox-health-'));
    const directory = path.join(home, 'codex-chime');
    const folder = path.join(directory, 'remote');
    fs.mkdirSync(folder, { recursive: true });
    const bad = path.join(folder, randomUUID() + '.state');
    fs.writeFileSync(bad, '{');
    const service = logService({ directory, changed() {}, connection: () => ({}) });
    t.after(() => {
        service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    });
    for (let i = 0; i < 40 && !service.sync(true).leader; i++) await delay(25);
    const read = () => service.sync(true).monitor.inboxError;
    assert.equal(read(), undefined);
    service.poll(0);
    assert.equal(read(), 'state');
    fs.unlinkSync(bad);
    service.poll(0);
    assert.equal(read(), null);
    service.sync(false);
    service.poll(0);
    assert.equal(read(), undefined);
    service.poll(0);
    assert.equal(read(), null);
});

test('only one monitor runs and a remaining window takes over', windows, async t => {
    const leaders = [];
    const directory = path.join(os.tmpdir(), randomUUID());
    const release = [0, 1, 2].map(i => elect(directory, () => leaders.push(i)));
    t.after(() => release.forEach(stop => stop()));
    await delay(300);
    assert.equal(leaders.length, 1);
    release[leaders[0]]();
    for (let count = 0; count < 40 && leaders.length < 2; count++) await delay(50);
    assert.equal(leaders.length, 2);
    assert.notEqual(leaders[0], leaders[1]);
});

test('a live peer reclaims delayed alerts and the handoff gap without replaying delivered or cold events', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-handoff-'));
    const directory = path.join(home, 'codex-chime');
    const sessions = path.join(home, 'sessions');
    fs.mkdirSync(sessions);
    const sent = [];
    let deliveryErrors = 0;
    const services = [];
    t.after(() => {
        for (const service of services) service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    });
    t.mock.method(require('node:child_process'), 'execFile', (exe, args, options, done) => ({
        stdin: {
            on() {},
            end(text) {
                const payload = JSON.parse(text);
                const id = payload['turn-id'] || payload.tool_use_id;
                sent.push(id);
                done(id === 'player-failed' ? new Error('Player unavailable') : undefined);
            }
        }
    }));
    function open(connection = {}) {
        const service = logService({
            directory, extensionPath: __dirname, changed() {}, connection: () => connection,
            onDeliveryError() { deliveryErrors++; }
        });
        services.push(service);
        service.sync(true);
        return service;
    }
    async function until(ready) {
        for (let attempt = 0; attempt < 120 && !ready(); attempt++) await delay(25);
        assert.ok(ready());
    }
    const file = path.join(sessions, 'rollout-test-' + threadId + '.jsonl');
    function append(payload, type = 'event_msg') {
        fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n');
    }
    function complete(turn_id) {
        append({ type: 'task_started', turn_id });
        append({ type: 'task_complete', turn_id });
    }
    append({ id: threadId, source: 'vscode' }, 'session_meta');
    complete('cold');
    const connection = {};
    const first = open(connection);
    await until(() => first.sync(true).monitor.status === 'listening');
    const second = open();
    complete('delivered');
    await until(() => sent.length === 1);
    connection.complete = true;
    complete('delayed');
    await until(() => first.sync(true).tasks[0].turnId === 'delayed');
    first.dispose();
    complete('gap');
    append({ type: 'task_started', turn_id: 'asking' });
    append({ type: 'function_call', name: 'request_user_input_async', call_id: 'ask' }, 'response_item');
    await until(() => sent.length >= 4);
    assert.deepEqual(sent, ['delivered', 'delayed', 'gap', 'ask']);
    second.dispose();
    const cold = open();
    await until(() => cold.sync(true).monitor.status === 'listening');
    await delay(100);
    assert.equal(sent.length, 4);
    append({ type: 'function_call', name: 'request_user_input_async', call_id: 'player-failed' }, 'response_item');
    await until(() => deliveryErrors === 1);
    assert.equal(cold.sync(true).monitor.status, 'listening');
});

test('resumed conversations use an identified editor, never a focused unrelated window', () => {
    const first = { host: 100, focused: true, roots: ['F:\\First'] };
    const second = { host: 200, sessions: [threadId], roots: ['F:\\Second'] };
    const route = () => routeFor([first, second], threadId, 'F:/First', randomUUID());
    assert.equal(route().project, 'F:\\Second');
    second.sessions = [];
    assert.equal(route().host, first.host);
    second.roots = first.roots;
    assert.equal(route().source, 'session');
    second.roots = ['F:\\First', 'F:\\First\\nested'];
    const nested = routeFor([first, second], threadId, 'F:/First/nested/src', randomUUID());
    assert.equal(nested.project, second.roots[1]);
    assert.equal(nested.source, 'multi');
});

test('the bundled Windows player handles logs without hooks and arbitrates concurrent duplicates', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-bridge-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const directory = path.join(home, 'codex-chime');
    const sessions = path.join(home, 'sessions');
    fs.mkdirSync(directory);
    fs.mkdirSync(sessions);
    fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ events: {
        complete: { ring: false }, question: { ring: false }
    }}));
    const file = path.join(sessions, 'rollout-test-' + threadId + '.jsonl');
    const cwd = path.join(home, '工作区');
    function append(type, payload) {
        fs.appendFileSync(file, JSON.stringify({ type, payload }) + '\n');
    }
    append('session_meta', { id: threadId, source: 'vscode', cwd });
    append('event_msg', { type: 'task_started', turn_id: turnId });
    append('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'q1' });
    const options = { directory, powershell: 'powershell.exe', extensionPath: path.join(__dirname, '..') };
    const question = { kind: 'question', threadId, turnId, callId: 'q1', cwd };
    await Promise.all([dispatch(options, question), dispatch(options, question)]);
    assert.deepEqual(history(directory).map(x => [x.project, x.event, x.trigger, x.reason]),
        [['工作区', 'question', 'log', 'silent']]);
    await dispatch({ ...options, powershell: 'must-not-run.exe' }, question);
    append('response_item', { type: 'function_call_output', call_id: 'q1', output: '{"accepted":true}' });
    append('event_msg', { type: 'task_complete', turn_id: turnId });
    const complete = { kind: 'complete', threadId, turnId, cwd };
    await dispatch(options, complete);
    assert.equal(history(directory)[0].reason, 'pending');
    append('event_msg', { type: 'user_message', message: 'Continue' });
    await Promise.all([dispatch(options, complete), dispatch(options, complete)]);
    assert.equal(history(directory).length, 3);
    assert.equal(history(directory)[0].reason, 'silent');
    await dispatch({ ...options, powershell: 'must-not-run.exe' }, complete);
    assert.equal(fs.existsSync(path.join(home, 'config.toml')), false);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { dispatch, elect, logService } = require('../log-service');
const { routeFor } = require('../workspace');
const { history, readSettings } = require('../settings');
const { remoteInbox } = require('../remote-inbox');
const { snapshot } = require('../live');

const windows = { skip: process.platform !== 'win32' };
const threadId = randomUUID();
const turnId = randomUUID();

test('non-editor, absent and inconsistent client identities never start a player', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-origin-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
    const options = { directory, powershell: 'must-not-run.exe', extensionPath: __dirname };
    for (const client of ['cli', 'desktop', 'unknown', undefined, 'remote', 'vscode']) {
        await dispatch(options, { kind: 'complete', client, threadId, turnId });
        if (client !== 'vscode') await dispatch(options, { turnVerified: true, kind: 'complete', client, threadId, turnId });
        if (client !== 'remote') {
            await dispatch(options, { turnVerified: true, kind: 'question', remote: true, client, threadId, turnId });
        }
    }
    assert.deepEqual(history(directory), []);
});

test('dispatch rechecks both monitoring settings before playing a verified SSH event', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-ssh-off-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
    const options = { directory, powershell: 'must-not-run.exe', extensionPath: __dirname };
    const remote = { turnVerified: true, client: 'remote', remote: true, sourceId: randomUUID(),
        threadId, turnId, callId: randomUUID() };
    for (const [monitor, remoteMonitor] of [[true, false], [false, true]]) {
        fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ monitor, remoteMonitor,
            events: { stalled: { enabled: true }, allDone: { enabled: true } } }));
        for (const kind of ['complete', 'question', 'approval', 'allDone', 'stalled']) {
            await dispatch(options, { ...remote, kind });
        }
    }
    assert.deepEqual(history(directory), []);
});

test('the master switch filters by occurrence, keeps disabled history and tags each player handoff', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-alert-time-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
    const options = { directory, extensionPath: __dirname };
    const alertsSince = Date.now() - 2000;
    const settings = { alertsSince, idleMinutes: 3, events: { stalled: { enabled: true } } };
    const save = enabled => fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ ...settings, enabled }));
    const sent = [];
    t.mock.method(require('node:child_process'), 'execFile', (_exe, _args, _options, done) => ({
        stdin: { on() {}, end(text) { sent.push(JSON.parse(text)); done(); } }
    }));
    const project = 'C:\\demo';
    const windowId = randomUUID();
    fs.mkdirSync(path.join(directory, 'workspaces'));
    fs.writeFileSync(path.join(directory, 'workspaces', process.pid + '.json'),
        JSON.stringify({ host: process.pid, windowId, roots: [project] }));
    const local = { client: 'vscode', turnVerified: true, threadId, turnId, cwd: project, kind: 'complete' };
    const remote = { ...local, client: 'remote', remote: true, sourceId: randomUUID(), startedAt: alertsSince - 5000 };
    save(true);
    const cases = [
        local, remote, { ...local, kind: 'question', callId: randomUUID() },
        { ...remote, kind: 'approval', callId: randomUUID() },
        { ...local, kind: 'approval', card: true, callId: randomUUID() },
        { kind: 'approval', projectCard: { project, windowId, turnVerified: true, approvalKey: randomUUID() } }
    ];
    for (const event of cases) {
        const before = sent.length;
        await dispatch(options, { ...event, updatedAt: alertsSince });
        await dispatch(options, { ...event, updatedAt: alertsSince + 1 }, undefined, alertsSince - 1);
        assert.equal(sent.length, before);
        await dispatch(options, { ...event, updatedAt: alertsSince + 1 });
        assert.equal(sent.length, before + 1);
        assert.equal(sent.at(-1).alertsSince, alertsSince);
    }
    // The idle deadline, not the old activity or the delayed poll, defines the alert.
    const stalled = { ...remote, kind: 'stalled', updatedAt: alertsSince - 200000 };
    await dispatch(options, { ...stalled, activityAt: alertsSince - 180000 });
    assert.equal(sent.length, cases.length);
    await dispatch(options, { ...stalled, activityAt: alertsSince - 179999 });
    assert.equal(sent.length, cases.length + 1);
    save(false);
    await dispatch(options, { ...local, updatedAt: alertsSince - 1 });
    assert.equal(sent.length, cases.length + 2);
    const boundary = alertsSince + 1000;
    settings.remoteAlertsSince = boundary;
    save(true);
    const before = sent.length;
    await dispatch(options, { ...remote, kind: 'complete', updatedAt: boundary });
    await dispatch(options, { ...remote, kind: 'approval', updatedAt: boundary + 1 }, undefined, boundary);
    assert.equal(sent.length, before);
    await dispatch(options, { ...local, updatedAt: boundary });
    assert.equal(sent.length, before + 1);
    assert.equal(sent.at(-1).remoteAlertsSince, undefined);
    await dispatch(options, { ...remote, kind: 'complete', updatedAt: boundary + 1 });
    assert.equal(sent.at(-1).remoteAlertsSince, boundary);
    const ownerFile = path.join(directory, 'workspaces', process.pid + '.json');
    fs.writeFileSync(ownerFile, JSON.stringify({ host: process.pid, windowId, roots: [project], sourceId: remote.sourceId }));
    await dispatch(options, { kind: 'approval', updatedAt: boundary + 1,
        projectCard: { project, windowId, sourceId: remote.sourceId, turnVerified: true, approvalKey: randomUUID() } });
    assert.equal(sent.length, before + 3);
    assert.equal(sent.at(-1).remoteAlertsSince, boundary);
});

test('re-enabling clears old completion counts and settles late SSH leases without replay', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-group-reset-'));
    const directory = path.join(home, 'codex-chime');
    const folder = path.join(directory, 'remote');
    fs.mkdirSync(folder, { recursive: true });
    const sent = [];
    t.mock.method(require('node:child_process'), 'execFile', (_exe, _args, _options, done) => ({
        once(name, fn) { assert.equal(name, 'spawn'); fn(); },
        stdin: { on() {}, end(text) { sent.push(JSON.parse(text)); done(); } }
    }));
    const service = logService({ directory, extensionPath: __dirname, changed() {}, connection: () => ({}) });
    t.after(() => {
        service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    });
    async function until(ready) {
        for (let i = 0; i < 100 && !ready(); i++) await delay(20);
        assert.ok(ready());
    }
    const at = Date.now();
    const since = at - 5000;
    const save = alertsSince => fs.writeFileSync(path.join(directory, 'settings.json'),
        JSON.stringify({ enabled: true, alertsSince, events: { allDone: { enabled: true } } }));
    save(0);
    await until(() => service.sync(true, true).leader);
    const sourceId = randomUUID();
    const state = path.join(folder, randomUUID() + '.state');
    const frame = { vscodeOnly: true, turnVerified: true, at };
    const start = offset => ({ ...frame, kind: 'started', remote: true, client: 'remote', sourceId,
        cwd: 'ssh:' + sourceId + '/' + 'a'.repeat(32), threadId: randomUUID(), turnId: randomUUID(),
        startedAt: since + offset, updatedAt: since + offset, questionIds: [], approvalIds: [], running: true });
    const end = (task, offset) => ({ ...task, kind: 'complete', terminal: true, running: false,
        status: 'completed', updatedAt: since + offset });
    async function poll(name, events) {
        const tasks = [...new Map(events.map(event => [event.threadId, event])).values()];
        fs.writeFileSync(state, JSON.stringify({ ...frame, pid: process.pid, online: true, tasks }));
        fs.writeFileSync(path.join(folder, name.repeat(64) + '.batch'), JSON.stringify({ ...frame, events }));
        service.poll(0);
        await until(() => fs.readdirSync(folder).filter(file => file.endsWith('.sent')).length === events.length);
    }
    const a = start(-7), b = start(-6), c = start(-4), d = start(-3), e = start(3), f = start(4);
    await poll('a', [a, b, end(a, -5)]);
    // Another window toggled the switch before the settings watcher fired.
    save(since);
    await poll('b', [c, d, end(c, -2), end(b, 1), end(d, 2), e, f, end(e, 5), end(f, 6)]);
    assert.deepEqual(sent.map(item => [item['turn-id'], item.counts?.total]), [
        [a.turnId, undefined], [b.turnId, undefined], [d.turnId, undefined], [e.turnId, undefined], [f.turnId, 2]
    ]);
    service.poll(0);
    assert.deepEqual(fs.readdirSync(folder).filter(file => /\.(lease|batch|sent)$/.test(file)), []);
});

test('an SSH completion outside visible history retries spawn failure and reaches the real player once', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-remote-handoff-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
    const directory = path.join(home, 'codex-chime');
    const folder = path.join(directory, 'remote');
    fs.mkdirSync(folder, { recursive: true });
    const settings = { enabled: true, alertsSince: Date.now() - 1000, events: { complete: { volume: 0, ring: false } } };
    fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify(settings));
    const at = Date.now();
    const sourceId = randomUUID();
    const item = { turnVerified: true, remote: true, client: 'remote', sourceId, threadId, turnId, startedAt: at - 5000, updatedAt: at,
        projectName: 'sample', cwd: 'ssh:' + sourceId + '/' + 'a'.repeat(32), remoteSession: randomUUID() };
    const check = { ...item, status: 'completed', questionIds: [], approvalIds: [], expires: at + 60000 };
    const event = { ...item, terminal: true, kind: 'complete', callId: '' };
    fs.writeFileSync(path.join(folder, randomUUID() + '.state'), JSON.stringify({
        vscodeOnly: true, turnVerified: true, pid: process.pid, at, online: true, tasks: [], checks: [check]
    }));
    fs.writeFileSync(path.join(folder, 'c'.repeat(64) + '.batch'), JSON.stringify({ vscodeOnly: true, turnVerified: true, at, events: [event] }));
    const inbox = remoteInbox(directory);
    const pending = inbox.scan(true);
    const live = snapshot(directory, pending, settings, [], new Map());
    assert.deepEqual(live.busyProjects, []);
    assert.equal(live.remoteState[threadId].online, true);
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

test('switching SSH monitoring leaves verified local alerts intact and discards the disabled backlog', windows, async t => {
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
    const editor = randomUUID();
    const service = logService({ directory, extensionPath: __dirname, turnProof: id => id === editor,
        changed() {}, connection: () => ({ complete: true }) });
    t.after(() => {
        service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    });
    function sync(remoteMonitor) {
        fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ remoteMonitor }));
        return service.sync(true, false, remoteMonitor);
    }
    const current = () => service.sync(true);
    sync(true);
    for (let i = 0; i < 80 && current().monitor.status !== 'waiting'; i++) await delay(25);
    assert.equal(current().monitor.status, 'waiting');
    for (const originator of ['codex_vscode', 'codex_work_desktop', 'Codex Desktop', undefined]) {
        const id = originator === 'codex_vscode' ? editor : randomUUID();
        const timestamp = new Date().toISOString();
        const logs = [
            { type: 'session_meta', payload: { id, source: 'vscode', originator } },
            { type: 'event_msg', payload: { type: 'task_started', turn_id: id } },
            { type: 'event_msg', payload: { type: 'task_complete', turn_id: id } }
        ];
        fs.writeFileSync(path.join(sessions, 'rollout-test-' + id + '.jsonl'),
            logs.map(line => JSON.stringify({ ...line, timestamp }) + '\n').join(''));
    }
    for (let i = 0; i < 100 && current().tasks.length < 1; i++) await delay(20);
    assert.deepEqual(current().tasks.map(task => task.client), ['vscode']);
    assert.deepEqual(sync(false).tasks.map(task => task.client), ['vscode']);
    const batch = path.join(folder, 'b'.repeat(64) + '.batch');
    fs.writeFileSync(batch, JSON.stringify({ turnVerified: true, vscodeOnly: true, at: Date.now(),
        events: [{ kind: 'complete', remote: true, client: 'remote', turnVerified: true, threadId }] }));
    await delay(1450);
    sync(true);
    assert.equal(fs.existsSync(batch), false);
    assert.deepEqual(sent, ['vscode']);
});

test('a settings refresh can stop, replace or release the monitor before scheduling an event', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-monitor-switch-'));
    const directory = path.join(home, 'codex-chime');
    const settings = path.join(directory, 'settings.json');
    const sessions = path.join(home, 'sessions');
    const file = path.join(sessions, 'rollout-test-' + threadId + '.jsonl');
    fs.mkdirSync(directory);
    fs.mkdirSync(sessions);
    const sent = [];
    t.mock.method(require('node:child_process'), 'execFile', (_exe, _args, _options, done) => ({
        stdin: { on() {}, end(text) { sent.push(JSON.parse(text)['turn-id']); done(); } }
    }));
    let live, service, action;
    function refresh() {
        const cfg = readSettings(directory);
        live = service.sync(cfg.monitor, false, cfg.remoteMonitor);
        if (action && live.monitor.lastEvent) {
            const stop = action;
            action = undefined;
            stop();
        }
    }
    const options = { directory, extensionPath: __dirname, changed: refresh, connection: () => ({}) };
    service = logService({ ...options, turnProof: () => true });
    t.after(() => {
        service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    });
    async function until(test) {
        for (let i = 0; i < 120 && !test(); i++) await delay(25);
        assert.ok(test());
    }
    function append(turn_id) {
        const line = (type, payload) => JSON.stringify({ type, payload, timestamp: new Date().toISOString() }) + '\n';
        const header = fs.existsSync(file) ? '' : line('session_meta', { id: threadId, source: 'vscode', originator: 'codex_vscode' });
        fs.appendFileSync(file, header + line('event_msg', { type: 'task_started', turn_id }) +
            line('event_msg', { type: 'task_complete', turn_id }));
    }
    refresh();
    await until(() => live.monitor.status === 'waiting');
    // Another window wrote settings. The event watcher is first to notice.
    fs.writeFileSync(settings, JSON.stringify({ monitor: false }));
    append('off');
    await until(() => live.monitor.status === 'off');
    await dispatch(options, { turnVerified: true, kind: 'complete', client: 'vscode', threadId, turnId: 'pending-before-off' });
    fs.writeFileSync(settings, JSON.stringify({ monitor: true }));
    refresh();
    await until(() => live.monitor.status === 'listening');
    action = () => { service.sync(false); refresh(); };
    append('replaced');
    await until(() => !action && live.monitor.status === 'listening');
    append('allowed');
    await until(() => sent.includes('allowed'));
    action = () => service.dispose();
    append('released');
    await until(() => !action);
    await delay(100);
    assert.deepEqual(sent, ['allowed']);
});

test('one unreadable local log leaves the other project eligible for a stall check', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-partial-'));
    const directory = path.join(home, 'codex-chime');
    const sessions = path.join(home, 'sessions');
    const file = id => path.join(sessions, 'rollout-test-' + id + '.jsonl');
    const unknown = randomUUID();
    fs.mkdirSync(directory);
    fs.mkdirSync(sessions);
    fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({
        idleMinutes: 3, events: { stalled: { enabled: true } }
    }));
    const sent = [];
    t.mock.method(require('node:child_process'), 'execFile', (_exe, _args, _options, done) => ({
        stdin: { on() {}, end(text) { sent.push(JSON.parse(text)['thread-id']); done(); } }
    }));
    const lstat = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', async name => {
        if (name === file(unknown)) throw Object.assign(new Error('locked'), { code: 'EACCES' });
        return lstat(name);
    });
    const service = logService({ directory, turnProof: () => true, extensionPath: __dirname, changed() {}, connection: () => ({}) });
    t.after(() => {
        service.dispose();
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    });
    for (let i = 0; i < 100 && service.sync(true).monitor.status !== 'waiting'; i++) await delay(25);
    fs.writeFileSync(file(unknown), '');
    fs.writeFileSync(file(threadId), [
        { type: 'session_meta', payload: { id: threadId, source: 'vscode', originator: 'codex_vscode', cwd: 'C:\\Online' } },
        { type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } }
    ].map(entry => JSON.stringify({ ...entry, timestamp: new Date().toISOString() }) + '\n').join(''));
    for (let i = 0; i < 100 && !service.sync(true).monitor.partial; i++) await delay(25);
    const live = service.sync(true);
    assert.equal(live.monitor.partial, true);
    assert.deepEqual(live.unavailable, [{ threadId: unknown, cwd: '' }]);
    const settings = readSettings(directory);
    const first = snapshot(directory, live, settings);
    assert.ok(first.reviewAt > Date.now());
    const clock = t.mock.method(Date, 'now', () => first.reviewAt + 1000);
    const state = snapshot(directory, live, settings);
    clock.mock.restore();
    assert.equal(state.stalled[threadId], live.tasks[0].lastActivity);
    assert.equal(state.stalled[unknown], undefined);
    service.checkIdle(state);
    for (let i = 0; i < 100 && !sent.length; i++) await delay(25);
    assert.deepEqual(sent, [threadId]);
});

test('inbox recovery requires a successful scan after activation or re-enabling', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-inbox-health-'));
    const directory = path.join(home, 'codex-chime');
    const folder = path.join(directory, 'remote');
    fs.mkdirSync(folder, { recursive: true });
    const bad = path.join(folder, randomUUID() + '.state');
    fs.writeFileSync(bad, '{');
    const service = logService({ directory, turnProof: () => true, changed() {}, connection: () => ({}) });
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
            directory, turnProof: () => true, extensionPath: __dirname, changed() {}, connection: () => connection,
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
    append({ id: threadId, source: 'vscode', originator: 'codex_vscode' }, 'session_meta');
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
    append('session_meta', { id: threadId, source: 'vscode', originator: 'codex_vscode', cwd });
    append('event_msg', { type: 'task_started', turn_id: turnId });
    append('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'q1' });
    const options = { directory, powershell: 'powershell.exe', extensionPath: path.join(__dirname, '..') };
    const question = { turnVerified: true, kind: 'question', client: 'vscode', threadId, turnId, callId: 'q1', cwd };
    await Promise.all([dispatch(options, question), dispatch(options, question)]);
    assert.deepEqual(history(directory).map(x => [x.project, x.event, x.trigger, x.reason]),
        [['工作区', 'question', 'log', 'silent']]);
    await dispatch({ ...options, powershell: 'must-not-run.exe' }, question);
    append('response_item', { type: 'function_call_output', call_id: 'q1', output: '{"accepted":true}' });
    append('event_msg', { type: 'task_complete', turn_id: turnId });
    const complete = { turnVerified: true, kind: 'complete', client: 'vscode', threadId, turnId, cwd };
    await dispatch(options, complete);
    assert.equal(history(directory)[0].reason, 'pending');
    append('event_msg', { type: 'user_message', message: 'Continue' });
    await Promise.all([dispatch(options, complete), dispatch(options, complete)]);
    assert.equal(history(directory).length, 3);
    assert.equal(history(directory)[0].reason, 'silent');
    await dispatch({ ...options, powershell: 'must-not-run.exe' }, complete);
    // The monitor still hands disabled events to the player for history and deduplication.
    const mutedTurn = randomUUID();
    const alertsSince = Date.now();
    fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ enabled: false, alertsSince, mode: 'silent' }));
    append('event_msg', { type: 'task_started', turn_id: mutedTurn });
    append('event_msg', { type: 'task_complete', turn_id: mutedTurn });
    await dispatch(options, { ...complete, turnId: mutedTurn, updatedAt: alertsSince - 1 });
    assert.equal(history(directory)[0].reason, 'disabled');
    assert.equal(fs.existsSync(path.join(home, 'config.toml')), false);
});

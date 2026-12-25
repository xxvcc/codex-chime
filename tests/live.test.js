const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { shareLive, snapshot, projectRule } = require('../live');
const { history, pendingEntries, readSettings, updateSettings } = require('../settings');
const { execFileSync } = require('node:child_process');

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-state-'));
    t.after(() => fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 5 }));
    const task = { turnVerified: true, client: 'vscode', threadId: randomUUID(), turnId: randomUUID(), cwd: 'F:\\Example\\api', file: 'private.jsonl',
        status: 'running', startedAt: 50, updatedAt: 100 };
    const live = { leader: true, monitor: { status: 'listening', lastEvent: 90 }, tasks: [task] };
    const settings = { language: 'zh', projects: [{ path: 'F:\\Example', displayName: '演示项目' }] };
    return { directory, task, live, settings };
}

test('excluded clients, ambiguous old receipts and unverified SSH batches cannot enter history or pending counts', t => {
    const { directory, live, settings, task } = fixture(t);
    const folder = path.join(directory, 'receipts');
    fs.mkdirSync(folder);
    const at = Date.now();
    const id = randomUUID();
    const kept = randomUUID();
    const ref = { client: 'desktop', kind: 'question', route: { session: task.threadId, project: task.cwd },
        at, waiting: true, turn_id: task.turnId };
    fs.writeFileSync(path.join(folder, id + '.ref'), JSON.stringify(ref));
    fs.writeFileSync(path.join(folder, kept + '.pending'), JSON.stringify({ ...ref, client: 'cli',
        route: { session: randomUUID(), project: task.cwd } }));
    fs.writeFileSync(path.join(directory, 'history.jsonl'), [
        { at, id, event: 'question', source: 'session' },
        { at, event: 'complete', trigger: 'remote' },
        { at, event: 'complete', trigger: 'remote', client: 'remote' },
        { at, event: 'complete', trigger: 'remote', client: 'remote', vscodeOnly: true },
        { at, event: 'complete', trigger: 'remote', client: 'desktop', vscodeOnly: true },
        { at, event: 'complete' },
        { at, event: 'complete', client: 'vscode', source: 'editor' },
        { at, event: 'complete', client: 'unrecognized' }
    ].map(item => JSON.stringify(item)).join('\n'));
    task.client = 'desktop';
    const refs = new Map();
    const entries = history(directory, refs);
    const tracked = pendingEntries(directory, entries, refs);
    assert.deepEqual(entries.map(row => row.client), ['remote', 'vscode']);
    assert.equal(entries[1].source, 'editor');
    assert.equal(snapshot(directory, live, settings, tracked, refs).pendingCount, 0);
    assert.equal(refs.size, 0);
});

test('only verified remote receipts survive rotation', t => {
    const { directory } = fixture(t);
    const folder = path.join(directory, 'receipts');
    fs.mkdirSync(folder);
    const files = [true, false, undefined, 'true'].map(vscodeOnly => {
        const id = randomUUID();
        const entry = { at: Date.now(), waiting: true, kind: 'approval', route: { remote: true },
            vscodeOnly, turnVerified: true, client: 'remote' };
        fs.writeFileSync(path.join(folder, id + '.pending'), JSON.stringify(entry));
        return id;
    });
    assert.deepEqual(pendingEntries(directory, [], new Map()).map(row => row.id), [files[0]]);
});

test('stopping SSH drops only remote verification, pending counts and active projects in all windows', t => {
    const { directory, settings, task, live } = fixture(t);
    const owner = shareLive(directory);
    const peer = shareLive(directory);
    const ssh = { ...task, remote: true, online: true, client: 'remote', threadId: randomUUID(),
        cwd: 'ssh:example/app', approvalIds: [], questionIds: ['q'] };
    live.tasks = [ssh, { ...task, questionIds: ['q'] }];
    live.checks = [{ ...ssh, threadId: randomUUID() }];
    assert.equal(owner.sync(live, settings).pendingCount, 2);
    for (const flags of [{ remoteMonitor: false }, { monitor: false, remoteMonitor: true }]) {
        assert.equal(peer.sync({ leader: false }, flags).pendingCount, 1);
        const state = snapshot(directory, live, { ...settings, ...flags });
        assert.equal(state.pendingCount, 1);
        assert.deepEqual(state.busyProjects, [task.cwd]);
        assert.deepEqual(state.remoteState, {});
    }
    owner.dispose();
});

test('partial monitoring maps unavailable sessions to workspace roots and preserves unknown ownership', t => {
    const { directory, task, live, settings } = fixture(t);
    fs.mkdirSync(path.join(directory, 'workspaces'));
    fs.writeFileSync(path.join(directory, 'workspaces', process.pid + '.json'),
        JSON.stringify({ host: process.pid, windowId: randomUUID(), roots: ['F:\\Example'] }));
    live.monitor = { status: 'error', partial: true };
    live.unavailable = [{ threadId: task.threadId, cwd: task.cwd }, { threadId: randomUUID(), cwd: '' }];
    const state = snapshot(directory, live, settings, [], new Map());
    assert.deepEqual(state.unavailableProjects, ['F:\\Example', '']);
    assert.deepEqual(state.stalled, {});
    live.unavailable = [];
    assert.equal(snapshot(directory, live, settings, [], new Map()).unavailableProjects, undefined);
});

test('malformed projects stay on disk while valid project rules and edits remain available', async t => {
    const { directory, live, settings } = fixture(t);
    const file = path.join(directory, 'settings.json');
    const invalid = [null, { path: 42, preserved: 'original' }, {}, { path: ' ' }, { path: 'relative' }];
    const projects = [invalid[0], settings.projects[0], ...invalid.slice(1)];
    fs.writeFileSync(file, JSON.stringify({ projects }));
    const current = readSettings(directory);
    assert.equal(current.invalidProjectCount, invalid.length);
    assert.equal(current.projects.length, 1);
    assert.doesNotMatch(JSON.stringify(current), /preserved/);
    assert.equal(projectRule(current, live.tasks[0].cwd).displayName, '演示项目');
    const saved = await updateSettings(directory, next => {
        next.projects[0].displayName = 'edited';
        next.language = 'en';
    });
    assert.deepEqual(saved, readSettings(directory));
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.hasOwn(stored, 'invalidProjectCount'), false);
    assert.equal(stored.projects[1].displayName, 'edited');
    assert.deepEqual(stored.projects.filter((_, i) => i !== 1), invalid);
    await updateSettings(directory, next => { next.projects = []; });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).projects, invalid);
    assert.equal(readSettings(directory).language, 'en');
});

test('a malformed project list survives unrelated edits and a later project addition', async t => {
    const { directory, settings } = fixture(t);
    const file = path.join(directory, 'settings.json');
    const malformed = { unknown: { field: 'keep' } };
    fs.writeFileSync(file, JSON.stringify({ projects: malformed }));
    const saved = await updateSettings(directory, next => { next.voice = true; });
    assert.equal(saved.invalidProjectCount, 1);
    assert.deepEqual(saved.projects, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).projects, malformed);
    await updateSettings(directory, next => { next.projects.push(settings.projects[0]); });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).projects, [malformed, settings.projects[0]]);
    assert.equal(readSettings(directory).projects.length, 1);
});

test('clearing or rotating history retains active approvals until resolution or expiry', {
    skip: process.platform !== 'win32'
}, t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-history-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const directory = path.join(home, 'codex-chime');
    const receipts = path.join(directory, 'receipts');
    fs.mkdirSync(receipts, { recursive: true });
    const session = randomUUID();
    const turn = randomUUID();
    const rows = Array.from({ length: 100 }, (_, index) => ({
        id: randomUUID(), client: 'vscode', turnVerified: true, vscodeOnly: true,
        event: index < 3 ? 'approval' : 'complete', at: Date.now(), reason: 'played'
    }));
    fs.writeFileSync(path.join(directory, 'history.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
    for (const row of rows.slice(0, 3)) {
        fs.writeFileSync(path.join(receipts, row.id + '.ref'), JSON.stringify({
            client: 'vscode', turnVerified: true, vscodeOnly: true, waiting: true, session_id: session, turn_id: turn, tool_use_id: randomUUID(),
            route: { session, project: home }
        }));
    }
    fs.writeFileSync(path.join(receipts, rows[2].id + '.done'), '');
    const run = command => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd: path.join(__dirname, '..'), env: { ...process.env, CODEX_HOME: home }, windowsHide: true
    });
    run(". .\\codex-sound.ps1 -Signal CheckOnly\nAdd-ChimeEntry 'history.jsonl' '{}'");
    assert.ok(fs.existsSync(path.join(receipts, rows[0].id + '.pending')));
    run('.\\chime-pending.ps1 -ClearHistory');
    assert.deepEqual(history(directory), []);
    const refs = new Map();
    const retained = pendingEntries(directory, [], refs);
    const state = snapshot(directory, { tasks: [] }, { projects: [] }, retained, refs);
    assert.equal(state.pendingCount, 2);
    assert.deepEqual(state.busyProjects, [home]);
    for (const [id, ref] of refs) {
        fs.writeFileSync(path.join(receipts, id + '.pending'), JSON.stringify({ ...ref, at: 1 }));
    }
    run('.\\chime-pending.ps1');
    assert.deepEqual(fs.readdirSync(receipts), []);
});

test('a pending native prompt keeps its resumed workspace busy while the receipt owner is live', t => {
    const { directory, live, task, settings } = fixture(t);
    const project = 'F:\\Resumed';
    const owner = { host: process.pid, windowId: randomUUID(), roots: [project] };
    fs.mkdirSync(path.join(directory, 'workspaces'));
    fs.writeFileSync(path.join(directory, 'workspaces', process.pid + '.json'), JSON.stringify(owner));
    const entry = { client: 'vscode', id: randomUUID(), pending: true, trigger: 'hook', at: 150, event: 'approval' };
    const route = { session: task.threadId, project, windowId: owner.windowId };
    const refs = new Map([[entry.id, { turnVerified: true, vscodeOnly: true, turn_id: task.turnId, route }]]);
    const busy = () => snapshot(directory, live, settings, [entry], refs).busyProjects;
    assert.deepEqual(busy(), [project]);
    entry.trigger = 'log';
    assert.deepEqual(busy(), [task.cwd]);
    entry.trigger = 'hook';
    route.windowId = randomUUID();
    assert.deepEqual(busy(), [task.cwd]);
});

test('old monitoring windows cannot supply unverified SSH or desktop counts', t => {
    const { directory, live } = fixture(t);
    const file = path.join(directory, 'live.json');
    fs.writeFileSync(file, JSON.stringify({ owner: process.pid, monitor: live.monitor,
        tasks: [{ client: 'desktop', pendingCount: 1, title: 'private' }, { client: 'vscode', suspected: true }] }));
    const peer = shareLive(directory);
    assert.deepEqual(peer.sync({ leader: false, monitor: live.monitor }), { monitor: live.monitor, pendingCount: 0, suspectedCount: 0 });
    fs.writeFileSync(file, JSON.stringify({ monitorPid: process.pid, monitor: live.monitor,
        counts: { remote: { pending: 8, suspected: 2 } } }));
    assert.equal(peer.sync({ leader: false }).pendingCount, 0);
    peer.dispose();
});

test('a peer receives counts and health without session details or routes', t => {
    const { directory, task, live, settings } = fixture(t);
    const primary = shareLive(directory);
    const peer = shareLive(directory);
    Object.assign(task, { client: 'vscode', running: true, questionIds: ['private-question'] });
    const first = primary.sync(live, settings, [], new Map());
    assert.equal(first.pendingCount, 1);
    assert.deepEqual(first.busyProjects, [task.cwd]);
    assert.deepEqual(peer.sync({ leader: false }), { monitor: live.monitor, pendingCount: 1, suspectedCount: 0 });
    assert.equal(peer.sync({ leader: false }, { remoteMonitor: false }).pendingCount, 1);
    const file = path.join(directory, 'live.json');
    const published = fs.readFileSync(file, 'utf8');
    assert.equal(JSON.parse(published).owner, undefined);
    assert.equal(JSON.parse(published).monitorPid, process.pid);
    assert.doesNotMatch(published, /private\.jsonl|private-question|turnId|tasks|routes|title|alias|floating/);
    assert.equal(published.includes(task.threadId), false);
    Object.assign(task, { running: false, status: 'cancelled', questionIds: [] });
    primary.sync(live, settings, [], new Map());
    assert.equal(peer.sync({ leader: false }).pendingCount, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).busyProjects, []);
    peer.dispose();
    assert.equal(fs.existsSync(file), true);
    primary.dispose();
    assert.equal(fs.existsSync(file), false);
});

test('async questions and late hook receipts count once and cannot revive an answered call', t => {
    const { directory, task, live, settings } = fixture(t);
    Object.assign(task, { running: true, status: 'question', questionIds: ['one', 'two'] });
    const entry = { client: 'vscode', id: randomUUID(), at: 85, event: 'question', pending: true };
    const refs = new Map([[entry.id, { turnVerified: true, vscodeOnly: true, turn_id: task.turnId, tool_use_id: 'one', route: { session: task.threadId } }]]);
    const count = () => snapshot(directory, live, settings, [entry], refs).pendingCount;
    assert.equal(count(), 2);
    task.questionIds = ['two'];
    task.closedQuestions = new Map([['one', task.turnId]]);
    assert.equal(count(), 1);
    task.turnId = randomUUID();
    assert.equal(count(), 1);
    entry.pending = false;
    assert.equal(count(), 1);
});

test('history and status use the delay recorded with each approval, including zero', t => {
    const { directory, task, live, settings } = fixture(t);
    const folder = path.join(directory, 'receipts');
    fs.mkdirSync(folder);
    const at = Date.now();
    for (const [saved, current, delay] of [[0, 3, 0], [3, 0, 3], [undefined, 2, 2]]) {
        const id = randomUUID();
        fs.writeFileSync(path.join(directory, 'history.jsonl'), JSON.stringify({ client: 'vscode', turnVerified: true, vscodeOnly: true, id, event: 'approval', at }));
        settings.approvalDelay = current;
        const ref = { turnVerified: true, vscodeOnly: true, approvalDelay: saved, waiting: true, turn_id: task.turnId, route: { session: task.threadId } };
        fs.writeFileSync(path.join(folder, id + '.ref'), JSON.stringify(ref));
        const refs = new Map();
        const entries = history(directory, refs);
        assert.equal(entries[0].approvalDelay ?? settings.approvalDelay, delay);
        const view = snapshot(directory, live, settings, entries, refs);
        assert.equal(view.pendingCount, delay ? 0 : 1);
        assert.equal(view.reviewAt, delay ? at + delay * 1000 : null);
    }
});

test('possible approvals remain silent until confirmed, delayed or superseded', t => {
    const { directory, task, live, settings } = fixture(t);
    const now = Date.now();
    Object.assign(task, { running: true, suspectedCount: 1, suspectedSince: now, suspectedIds: ['private-call'] });
    const render = () => snapshot(directory, live, settings);
    assert.equal(render().reviewAt, now + 1500);
    assert.equal(render().suspectedCount, 0);
    task.suspectedSince -= 2000;
    const view = render();
    assert.equal(view.suspectedCount, 1);
    assert.equal(view.pendingCount, 0);
    assert.doesNotMatch(JSON.stringify(view), /private-call/);
    const entry = { client: 'vscode', id: randomUUID(), at: now, event: 'approval', pending: true };
    const refs = new Map([[entry.id, { turnVerified: true, vscodeOnly: true, turn_id: task.turnId, route: { session: task.threadId } }]]);
    const confirmed = snapshot(directory, live, settings, [entry], refs);
    assert.equal(confirmed.pendingCount, 1);
    assert.equal(confirmed.suspectedCount, 0);
    settings.approvalDelay = 3;
    const delayed = snapshot(directory, live, settings, [entry], refs);
    assert.equal(delayed.suspectedCount, 0);
    assert.equal(delayed.pendingCount, 0);
    assert.equal(delayed.reviewAt, now + 3000);
    task.restored = true;
    assert.equal(render().suspectedCount, 0);
    Object.assign(task, { restored: false, remote: true, client: 'remote', online: false, approvalIds: [], questionIds: [] });
    assert.equal(render().suspectedCount, 0);
    task.online = true;
    assert.equal(render().suspectedCount, 1);
    task.suspectedCount = 0;
    assert.equal(render().suspectedCount, 0);
});

test('pending approval receipts clear with terminal evidence or explicit resolution', t => {
    const { directory, task, live, settings } = fixture(t);
    const entry = { client: 'vscode', id: randomUUID(), at: 110, event: 'approval', pending: true };
    const refs = new Map([[entry.id, { turnVerified: true, vscodeOnly: true, turn_id: task.turnId, route: { session: task.threadId, project: task.cwd } }]]);
    const state = () => snapshot(directory, live, settings, [entry], refs);
    assert.equal(state().pendingCount, 1);
    entry.pending = false;
    assert.equal(state().pendingCount, 0);
    task.status = 'failed';
    entry.pending = true;
    assert.equal(state().pendingCount, 0);
    live.tasks = [];
    assert.equal(state().pendingCount, 1);
    assert.deepEqual(state().busyProjects, [task.cwd]);
    entry.reason = 'resolved';
    assert.equal(state().pendingCount, 0);
    assert.deepEqual(state().busyProjects, []);
});

test('idle deadlines use wall time, exclude pending work and respect project notification rules', t => {
    const { directory, task, live, settings } = fixture(t);
    const now = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now });
    settings.idleMinutes = 3;
    settings.projects[0].events = { stalled: { enabled: true } };
    Object.assign(task, { running: true, lastActivity: now });
    const read = () => snapshot(directory, live, settings);
    assert.equal(read().reviewAt, now + 180000);
    assert.deepEqual(read().busyProjects, [task.cwd]);
    t.mock.timers.tick(240000);
    assert.deepEqual(read().stalled, { [task.threadId]: now });
    assert.equal(read().reviewAt, null);
    assert.deepEqual(read().busyProjects, []);
    settings.projects[0].events.stalled.enabled = false;
    assert.deepEqual(read().stalled, {});
    settings.projects[0].events.stalled.enabled = true;
    task.questionIds = ['q'];
    assert.deepEqual(read().stalled, {});
    assert.deepEqual(read().busyProjects, [task.cwd]);
    task.questionIds = [];
    live.unavailable = [task];
    assert.deepEqual(read().stalled, {});
    live.unavailable = [];
    task.restored = true;
    assert.deepEqual(read().stalled, {});
    assert.deepEqual(read().busyProjects, []);
    Object.assign(task, { restored: false, remote: true, client: 'remote', online: false, approvalIds: [] });
    assert.deepEqual(read().stalled, {});
    assert.deepEqual(read().busyProjects, [task.cwd]);
});

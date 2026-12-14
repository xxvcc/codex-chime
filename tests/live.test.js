const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { shareTasks, snapshot } = require('../live');
const { history, pendingEntries, readSettings, updateSettings } = require('../settings');
const { execFileSync } = require('node:child_process');

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-state-'));
    t.after(() => fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 5 }));
    const task = { threadId: randomUUID(), turnId: randomUUID(), cwd: 'F:\\Example\\api', file: 'private.jsonl',
        status: 'running', startedAt: 50, updatedAt: 100 };
    const live = { leader: true, monitor: { status: 'listening', lastEvent: 90 }, tasks: [task] };
    const settings = { language: 'zh', projects: [{ path: 'F:\\Example', displayName: '演示项目' }] };
    return { directory, task, live, settings };
}

test('source switches hide active, retained and unread tasks without removing receipts', t => {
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
        { at, event: 'complete', client: 'vscode', source: 'editor' },
        { at, event: 'complete', client: 'unrecognized' }
    ].map(item => JSON.stringify(item)).join('\n'));
    task.client = 'desktop';
    const render = sources => {
        const refs = new Map();
        const entries = history(directory, refs, sources);
        const tracked = pendingEntries(directory, entries, refs, sources);
        const { tasks } = snapshot(directory, live, { ...settings, sources }, tracked, refs);
        return { tasks, entries };
    };
    const disabled = render({ desktop: false, remote: false, cli: false });
    assert.deepEqual(disabled.tasks, []);
    assert.deepEqual(disabled.entries.map(row => row.client), ['vscode', undefined]);
    assert.equal(disabled.entries[0].source, 'editor');
    const enabled = render({ desktop: true, cli: true });
    assert.deepEqual(enabled.tasks.map(row => row.client).sort(), ['cli', 'desktop']);
    assert.equal(enabled.entries.find(row => row.client === 'desktop').unread, true);
    assert.equal(enabled.entries.find(row => row.trigger === 'remote').client, 'remote');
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
    assert.equal(snapshot(directory, live, current, [], new Map()).tasks[0].project, '演示项目');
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
        id: randomUUID(), event: index < 3 ? 'approval' : 'complete', at: Date.now(), reason: 'played'
    }));
    fs.writeFileSync(path.join(directory, 'history.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
    for (const row of rows.slice(0, 3)) {
        fs.writeFileSync(path.join(receipts, row.id + '.ref'), JSON.stringify({
            waiting: true, session_id: session, turn_id: turn, tool_use_id: randomUUID(),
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
    assert.equal(state.tasks[0].pendingCount, 2);
    assert.equal(state.tasks[0].status, 'approval');
    assert.equal(state.routes[state.tasks[0].id].session, session);
    for (const [id, ref] of refs) {
        fs.writeFileSync(path.join(receipts, id + '.pending'), JSON.stringify({ ...ref, at: 1 }));
    }
    run('.\\chime-pending.ps1');
    assert.deepEqual(fs.readdirSync(receipts), []);
});

test('a second window reads the same tasks without copying transcripts or question content', t => {
    const { directory, task, live, settings } = fixture(t);
    const primary = shareTasks(directory);
    const peer = shareTasks(directory);
    const first = primary.sync(live, settings, [], new Map());
    assert.equal(first.tasks[0].project, '演示项目');
    assert.deepEqual(peer.sync({ leader: false }), first);
    assert.doesNotMatch(JSON.stringify(first), /private\.jsonl|turnId/);
    task.client = 'desktop';
    primary.sync(live, settings, [], new Map());
    assert.deepEqual(peer.sync({ leader: false }, { sources: { desktop: false } }).tasks, []);
    task.status = 'cancelled';
    primary.sync(live, settings, [], new Map());
    assert.equal(peer.sync({ leader: false }).tasks[0].status, 'cancelled');
    peer.dispose();
    assert.equal(fs.existsSync(path.join(directory, 'live.json')), true);
    primary.dispose();
    assert.equal(fs.existsSync(path.join(directory, 'live.json')), false);
});

test('async requests are counted independently, without counting their hook receipts twice', t => {
    const { directory, task, live, settings } = fixture(t);
    Object.assign(task, { running: true, status: 'question', questionIds: ['one', 'two'], remaining: 3, waitingSince: 71 });
    const entry = { id: randomUUID(), at: 85, event: 'question', pending: true, unread: true };
    const refs = new Map([[entry.id, { turn_id: task.turnId, tool_use_id: 'one', route: { session: task.threadId } }]]);
    const row = () => snapshot(directory, live, settings, [entry], refs).tasks[0];
    assert.equal(row().pendingCount, 2);
    assert.equal(row().running, true);
    assert.equal(row().remaining, 3);
    settings.sessions = { [task.threadId]: { alias: 'Review', dismissed: row().round, pinned: true } };
    assert.equal(row().hidden, true);
    assert.equal(row().title, 'Review');
    task.turnId = randomUUID();
    assert.equal(row().hidden, false);
    assert.equal(row().pinned, true);
    task.questionIds = ['two'];
    entry.pending = false;
    assert.equal(row().pendingCount, 1);
});

test('possible approvals are delayed, silent and superseded by real requests', t => {
    const { directory, task, live, settings } = fixture(t);
    const now = Date.now();
    Object.assign(task, { running: true, suspectedCount: 1, suspectedSince: now, suspectedIds: ['private-call'] });
    const render = () => snapshot(directory, live, settings, [], new Map());
    assert.equal(render().reviewAt, now + 1500);
    assert.ok(!render().tasks[0].suspected);
    task.suspectedSince -= 2000;
    const view = render();
    assert.equal(view.tasks[0].suspected, true);
    assert.equal(view.tasks[0].pendingCount, 0);
    assert.equal(view.tasks[0].status, 'running');
    assert.doesNotMatch(JSON.stringify(view), /private-call/);
    const entry = { id: randomUUID(), at: now, event: 'approval', pending: true };
    const refs = new Map([[entry.id, { turn_id: task.turnId, route: { session: task.threadId } }]]);
    const confirmed = snapshot(directory, live, settings, [entry], refs).tasks[0];
    assert.equal(confirmed.status, 'approval');
    assert.equal(confirmed.pendingCount, 1);
    assert.ok(!confirmed.suspected);
    settings.approvalDelay = 3;
    assert.ok(!snapshot(directory, live, settings, [entry], refs).tasks[0].suspected);
    task.restored = true;
    assert.ok(!render().tasks[0].suspected);
    Object.assign(task, { restored: false, remote: true, online: false, approvalIds: [], questionIds: [] });
    assert.ok(!render().tasks[0].suspected);
    task.online = true;
    assert.equal(render().tasks[0].suspected, true);
    task.suspectedCount = 0;
    assert.ok(!render().tasks[0].suspected);
});

test('approval requires a pending receipt and is cleared by the corresponding terminal state', t => {
    const { directory, task, live, settings } = fixture(t);
    const entry = { id: randomUUID(), at: 110, event: 'approval', project: '来源窗口', pending: true, unread: true };
    const refs = new Map([[entry.id, { turn_id: task.turnId, route: { session: task.threadId } }]]);
    const state = () => snapshot(directory, live, settings, [entry], refs);
    assert.equal(state().tasks.length, 1);
    assert.equal(state().tasks[0].status, 'approval');
    entry.unread = false;
    assert.equal(state().tasks[0].status, 'approval');
    entry.pending = false;
    assert.equal(state().tasks[0].status, 'running');
    task.status = 'failed';
    entry.pending = true;
    assert.equal(state().tasks[0].status, 'failed');
    live.tasks = [];
    assert.equal(state().tasks[0].status, 'approval');
    entry.reason = 'resolved';
    assert.equal(state().tasks.length, 0);
});

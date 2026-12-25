const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { watchCards, targets, confirm } = require('../approval-cards');
const { snapshot } = require('../live');
const { dispatch } = require('../log-service');

function fixture(remote = false) {
    const sourceId = remote ? randomUUID() : undefined;
    const cwd = remote ? 'ssh:' + sourceId + '/' + 'a'.repeat(32) : 'C:\\project';
    const owner = { windowId: randomUUID(), host: process.pid, roots: [cwd], sourceId, name: 'project',
        focused: false, activeSession: '', hostLabel: remote ? 'SSH · demo' : undefined };
    const task = {
        turnVerified: true, client: remote ? 'remote' : 'vscode', threadId: randomUUID(), turnId: randomUUID(), status: 'running', running: true, cwd,
        startedAt: Date.now(), updatedAt: Date.now(), approvalProbeKey: 'a'.repeat(32), remote,
        sourceId, online: true, questionIds: [], approvalIds: [], remoteSession: remote ? randomUUID() : undefined
    };
    return { owner, task };
}

test('a matching card requires consecutive samples for the same window, turn and operation', () => {
    const { task, owner } = fixture();
    const requested = targets([task], [owner], false);
    assert.equal(requested.length, 1);
    const matches = [owner.windowId];
    const first = confirm(new Map(), requested, matches, requested);
    assert.equal(first.active.size, 0);
    const second = confirm(first.samples, requested, matches, requested);
    assert.equal(second.active.size, 1);
    assert.equal(confirm(second.samples, requested, [], requested).active.size, 0);
    assert.equal(confirm(first.samples, requested, [randomUUID()], requested).active.size, 0);
    for (const change of [{ turnId: randomUUID() }, { approvalProbeKey: 'b'.repeat(32) }]) {
        const changed = targets([{ ...task, ...change }], [owner], false);
        assert.equal(confirm(first.samples, requested, matches, changed).active.size, 0);
    }
});

test('a desktop or CLI run in the same working directory never competes for an editor approval', () => {
    const { owner, task } = fixture();
    const other = ['desktop', 'cli', undefined, 'remote'].map(client => ({ ...task, client, threadId: randomUUID() }));
    assert.deepEqual(targets(other, [owner], false, true), []);
    const [match] = targets([...other, { ...task, client: 'vscode' }], [owner], false, true);
    assert.equal(match.task.threadId, task.threadId);
});

test('ambiguous tasks, different chats, inactive tools, restored tasks and existing hooks stay silent', () => {
    const { task, owner } = fixture();
    assert.deepEqual(targets([task], [owner], true), []);
    const other = { ...task, threadId: randomUUID() };
    assert.deepEqual(targets([task, other], [owner], false), []);
    assert.deepEqual(targets([task], [owner, { ...owner, windowId: randomUUID() }], false), []);
    assert.deepEqual(targets([task], [{ ...owner, visibleSidebar: other.threadId }], false), []);
    for (const change of [{ running: false }, { restored: true }, { status: 'question' },
        { approvalProbeKey: undefined }, { approvalIds: [randomUUID()] }]) {
        assert.deepEqual(targets([{ ...task, ...change }], [owner], false), []);
    }
    const ssh = fixture(true);
    assert.equal(targets([ssh.task], [ssh.owner], true).length, 1);
    ssh.task.online = false;
    assert.deepEqual(targets([ssh.task], [ssh.owner], false), []);
});

test('visible conversation can resolve concurrent tasks without guessing across windows', () => {
    for (const remote of [false, true]) {
        const { task, owner } = fixture(remote);
        const other = { ...task, threadId: randomUUID(), turnId: randomUUID() };
        owner.activeSession = task.threadId;
        owner.sessions = [task.threadId];
        const rows = [other, task];
        const [target] = targets(rows, [owner], false);
        assert.equal(target.task.threadId, task.threadId);
        assert.equal(target.title, remote ? 'project [SSH: demo]' : 'project');
        owner.visibleSidebar = other.threadId;
        assert.deepEqual(targets(rows, [owner], false), []);
        owner.visibleSidebar = '';
        const peer = { ...owner, windowId: randomUUID(), activeSession: '', sessions: [] };
        assert.deepEqual(targets(rows, [owner, peer], false), []);
    }
});

test('returning to a waiting editor ignores a stale finished tab in Codex log hints', () => {
    const { task, owner } = fixture();
    const other = { ...task, threadId: randomUUID(), status: 'completed', running: false };
    owner.sessions = owner.visibleConversations = [task.threadId, other.threadId];
    owner.visibleSessions = [other.threadId];
    assert.deepEqual(targets([task, other], [owner], false), []);
    owner.visibleSessions = [task.threadId];
    assert.equal(targets([task, other], [owner], false)[0].task.threadId, task.threadId);
    assert.deepEqual(targets([task], [owner], false), []);
});

test('editor and sidebar evidence cannot be combined across a tab switch', () => {
    const { task, owner } = fixture();
    const sidebar = targets([task], [owner], false);
    owner.visibleSessions = [task.threadId];
    const editor = targets([task], [owner], false);
    assert.equal(editor[0].editor, true);
    const matches = [owner.windowId];
    const first = confirm(new Map(), sidebar, matches, sidebar);
    assert.equal(confirm(first.samples, sidebar, matches, editor).samples.size, 0);
    assert.equal(confirm(first.samples, editor, matches, editor).active.size, 0);
    owner.visibleSessions.push(randomUUID());
    assert.deepEqual(targets([task], [owner], false, true), []);
});

test('project fallback requires a single live root and all candidate probes, locally and over SSH', () => {
    for (const remote of [false, true]) {
        const { task, owner } = fixture(remote);
        const other = { ...task, threadId: randomUUID(), turnId: randomUUID() };
        owner.activeSession = task.threadId;
        owner.visibleSessions = [task.threadId, other.threadId];
        const rows = [task, other];
        const [target] = targets(rows, [owner], false, true);
        assert.equal(target.task, undefined);
        assert.equal(target.project.project, task.cwd);
        assert.equal(target.project.sourceId, owner.sourceId);
        assert.equal(target.project.approvalKey, targets([other, task], [owner], false, true)[0].callId);
        const ids = ({ threadId, turnId }) => ({ threadId, turnId });
        assert.deepEqual(target.project.candidates.map(ids), rows.map(ids));
        assert.deepEqual(targets(rows, [owner], false), []);
        for (const change of [{ restored: true }, { approvalProbeKey: undefined }, { approvalIds: ['pending'] }]) {
            assert.deepEqual(targets([task, { ...other, ...change }], [owner], false, true), []);
        }
        owner.roots.push('D:\\other');
        assert.deepEqual(targets(rows, [owner], false, true), []);
    }
});

test('watcher deduplicates project and thread alerts across splits and sends only window metadata', t => {
    const { owner, task } = fixture();
    const rows = [task, { ...task, threadId: randomUUID(), turnId: randomUUID() }];
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-split-'));
    const file = path.join(directory, 'workspaces', process.pid + '.json');
    fs.mkdirSync(path.dirname(file));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.stdout.end(); }
    });
    let starts = 0;
    t.mock.method(childProcess, 'spawn', () => { starts++; return child; });
    child.stdin.on('data', line => {
        assert.deepEqual(JSON.parse(line), { windows: [{ id: owner.windowId, title: owner.name, editor: true }] });
        child.stdout.write(JSON.stringify([owner.windowId]) + '\n');
    });
    const projects = [];
    const alerts = [];
    let projectAt;
    const watcher = watchCards({
        directory, extensionPath: directory, changed() {}, connection: () => ({}),
        onProjectApproval(event, at) { projects.push(event); projectAt = at; }
    }, () => rows, event => alerts.push(event));
    t.after(watcher.stop);
    function sample(visible, count = 2) {
        owner.visibleSessions = visible;
        fs.writeFileSync(file, JSON.stringify(owner));
        for (let i = 0; i < count; i++) {
            now += 1000;
            watcher.poll();
        }
    }
    const split = rows.map(row => row.threadId);
    sample(split, 3);
    assert.equal(projects.length, 1);
    assert.equal(projectAt, now - 1000);
    assert.deepEqual(watcher.projects(), projects);
    assert.equal(watcher.project(task).approvalCardId, undefined);
    sample([task.threadId]);
    assert.deepEqual(watcher.projects(), []);
    assert.ok(watcher.project(task).approvalCardId);
    assert.equal(alerts.length, 0);
    sample([randomUUID()]);
    assert.equal(watcher.project(task).approvalCardId, undefined);
    task.approvalProbeKey = 'b'.repeat(32);
    sample([task.threadId]);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].updatedAt, now - 1000);
    sample(split);
    assert.equal(projects.length, 1);
    assert.equal(starts, 1);
});

test('project alerts respect mute rules, require current evidence and deduplicate on reload', async t => {
    const extensionPath = path.resolve(__dirname, '..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-project-'));
    const directory = path.join(root, 'codex-chime');
    fs.mkdirSync(path.join(directory, 'workspaces'), { recursive: true });
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const options = { directory, extensionPath, powershell: 'powershell.exe' };
    const read = () => {
        const file = path.join(directory, 'history.jsonl');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(JSON.parse) : [];
    };
    for (const remote of [false, true]) {
        const { owner, task } = fixture(remote);
        const other = { ...task, threadId: randomUUID(), turnId: randomUUID() };
        const tasks = [task, other];
        let [{ project }] = targets(tasks, [owner], false, true);
        fs.writeFileSync(path.join(directory, 'workspaces', process.pid + '.json'), JSON.stringify(owner));
        const settings = { mode: 'silent', projects: [{ path: task.cwd, displayName: 'Alias' }] };
        function publish(cards) {
            fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify(settings));
            const data = snapshot(directory, { monitor: { status: 'listening' }, tasks, approvalProjects: cards },
                settings, [], new Map());
            fs.writeFileSync(path.join(directory, 'live.json'), JSON.stringify(data));
            assert.equal(data.pendingCount, 0);
        }
        const send = () => dispatch(options, { kind: 'approval', projectCard: project });
        const before = read().length;
        publish([]);
        await send();
        assert.equal(read().length, before);
        settings.projects[0].muteUntil = Date.now() + 60000;
        publish([project]);
        await send();
        assert.equal(read().at(-1).reason, 'muted');
        settings.projects[0].muteUntil = 0;
        publish([project]);
        await send();
        assert.equal(read().length, before + 1, 'a muted approval must not replay on unmute');
        // A different operation for each candidate must still be eligible.
        for (const candidate of tasks) candidate.approvalProbeKey = 'b'.repeat(32);
        [{ project }] = targets(tasks, [owner], false, true);
        publish([project]);
        await send();
        await send();
        const entries = read().slice(before);
        assert.deepEqual(entries.map(entry => entry.reason), ['muted', 'quiet']);
        assert.equal(entries[1].project, remote ? 'Alias · SSH · demo' : 'Alias');
        assert.equal(fs.existsSync(path.join(directory, 'receipts', entries[1].id + '.ref')), false);
        const callId = project.candidates[0].callId;
        task.approvalCardId = callId;
        const data = snapshot(directory, { monitor: { status: 'listening' }, tasks }, settings, [], new Map());
        fs.writeFileSync(path.join(directory, 'live.json'), JSON.stringify(data));
        await dispatch(options, { ...task, card: true, callId, kind: 'approval' });
        assert.equal(read().length, before + 2);
    }
});

test('a short-lived card never claims delivery during review and can be confirmed on reopening', () => {
    const { task, owner } = fixture();
    const requested = targets([task], [owner], false);
    let state = { samples: new Map(), active: new Map() };
    function sample(at, visible = true) {
        state = confirm(state.samples, requested, visible ? [owner.windowId] : [], requested, state.active, 2, at);
        return state.ready.length;
    }
    assert.equal(sample(1000), 0);
    assert.equal(sample(2000), 0);
    assert.equal(sample(3200, false), 0);
    assert.equal(sample(4200), 0);
    assert.equal(sample(5200), 0);
    assert.equal(sample(7199), 0);
    assert.equal(sample(7200), 1);
    assert.equal(state.ready[0].updatedAt, 4200);
    assert.equal(sample(8500), 0);
});

test('local and SSH approval cards require live evidence, deduplicate and clear on disappearance', async t => {
    const extensionPath = path.resolve(__dirname, '..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-card-'));
    const directory = path.join(root, 'codex-chime');
    fs.mkdirSync(directory);
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const settings = { mode: 'silent', projects: [] };
    fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify(settings));
    const read = () => {
        const file = path.join(directory, 'history.jsonl');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(JSON.parse) : [];
    };
    for (const remote of [false, true]) {
        const { task, owner } = fixture(remote);
        const [{ callId }] = targets([task], [owner], false);
        const publish = (entries = [], refs = new Map()) => {
            const data = snapshot(directory, { monitor: { status: 'listening' }, tasks: [task] }, settings, entries, refs);
            fs.writeFileSync(path.join(directory, 'live.json'), JSON.stringify(data));
            return data;
        };
        const send = () => dispatch({ directory, extensionPath, powershell: 'powershell.exe' },
            { ...task, card: true, callId, kind: 'approval' });
        const before = read().length;
        publish();
        await send();
        assert.equal(read().length, before);
        task.approvalCardId = callId;
        assert.equal(publish().pendingCount, 1);
        await send();
        await send();
        const entries = read().slice(before);
        assert.deepEqual(entries.map(entry => [entry.trigger, entry.reason]), [['card', 'quiet']]);
        const [entry] = entries;
        entry.pending = true;
        const ref = JSON.parse(fs.readFileSync(path.join(directory, 'receipts', entry.id + '.ref'), 'utf8'));
        assert.equal(ref.route.approvalCard, true);
        const refs = new Map([[entry.id, ref]]);
        assert.equal(publish(entries, refs).pendingCount, 1);
        delete task.approvalCardId;
        assert.equal(publish(entries, refs).pendingCount, 0);
    }
});

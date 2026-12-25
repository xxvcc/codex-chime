const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createTurnProof } = require('../turn-origin');
const { createMonitor } = require('../session-monitor');
const { localTurnProof, routeFor } = require('../workspace');

function tag(at) {
    const offset = new Date(at).getTimezoneOffset() * 60000;
    return new Date(at - offset).toISOString().replace('T', ' ').slice(0, -1) +
        ' [info] [extension-app-server-manager] ';
}
function submit(at, thread) {
    return tag(at) + 'Reasoning summary turn-start config resolved cloudFollowUp=false conversationId=' +
        thread + ' reasoningSummaryOverride=none\n';
}
function result(at, thread, turn) {
    return tag(at) + 'Reasoning summary item completed itemId=x summary=none summaryPartCount=1 threadId=' +
        thread + ' turnId=' + turn + '\n';
}
function v7(at) {
    const hex = at.toString(16).padStart(12, '0');
    return hex.slice(0, 8) + '-' + hex.slice(8) + '-7000-8abc-' + randomUUID().slice(-12);
}
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-turn-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    const file = path.join(dir, 'Codex.log');
    const owner = randomUUID(), thread = randomUUID(), at = Date.now();
    const files = [{ file, windowId: owner }];
    return { dir, file, files, owner, thread, at, proof: createTurnProof(() => files) };
}

test('opening, resuming and watching a thread are not editor submissions', t => {
    const { file, at, thread, proof } = fixture(t);
    const turn = v7(at - 10);
    assert.equal(proof(thread, turn, at), false);
    const valid = submit(at - 100, thread);
    fs.writeFileSync(file, tag(at) + 'thread_stream_view_activity_changed active=true threadId=' + thread + '\n' +
        tag(at) + 'thread/resume threadId=' + thread + '\n' + result(at, thread, turn) +
        valid.replace('false', 'true') + valid.replace('extension-app-server-manager', 'other') +
        'message=' + valid + submit(at - 100, randomUUID()) + submit(at + 1, thread));
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
});

test('early approval requires a single submit and a tightly bracketed UUIDv7 creation time', t => {
    const { file, at, thread, proof, owner } = fixture(t);
    fs.writeFileSync(file, submit(at - 100, thread));
    const turn = v7(at - 10);
    for (const id of [null, [turn], '', randomUUID(), v7(at - 101), v7(at + 1), turn.replace('-8abc-', '-0abc-')]) {
        assert.equal(proof(thread, id, at), false);
    }
    assert.equal(proof(thread, v7(at + 300), at + 301), false);
    assert.equal(proof(thread, turn, at + 260), false);
    assert.equal(proof(randomUUID(), turn, at), false);
    assert.equal(proof(thread, turn, null), false);
    assert.deepEqual(proof(thread, turn, at), { windowId: owner });
    proof.refresh();
    assert.deepEqual(proof(thread, turn.toUpperCase(), at), { windowId: owner });
    assert.equal(proof(thread, v7(at - 9), at), false);
});

test('complete log lines, exact IDs and current file contents govern late verification', t => {
    const { file, at, thread, proof, owner } = fixture(t);
    const turn = randomUUID();
    fs.writeFileSync(file, submit(at - 75, thread) + result(at, thread, turn).trimEnd());
    assert.equal(proof(thread, turn, at), false);
    fs.appendFileSync(file, '\r\n');
    proof.refresh();
    assert.equal(proof(thread, turn, at + 1500), false);
    assert.equal(proof(thread, v7(at - 10), at), false);
    assert.deepEqual(proof(thread, turn, at), { windowId: owner });
    fs.appendFileSync(file, result(at, thread, randomUUID()));
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
    fs.writeFileSync(file, result(at, thread, turn));
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
    fs.unlinkSync(file);
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
});

test('a conflicting explicit ID revokes an early time match before later alerts', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const { dir, file, thread, proof } = fixture(t);
    const sessionsDir = path.join(dir, 'sessions');
    fs.mkdirSync(sessionsDir);
    let tasks = [];
    const events = [];
    const monitor = createMonitor({ sessionsDir, turnProof: proof, onChange: list => { tasks = list; },
        onEvent: event => events.push(event) });
    t.after(() => monitor.dispose());
    await monitor.ready;
    const at = Date.now();
    const turn_id = v7(at - 10);
    const rollout = path.join(sessionsDir, 'rollout-test-' + thread + '.jsonl');
    const line = (type, payload) => JSON.stringify({ type, payload, timestamp: new Date(at).toISOString() }) + '\n';
    fs.writeFileSync(file, submit(at - 80, thread));
    fs.writeFileSync(rollout, line('session_meta', { id: thread, source: 'vscode', originator: 'codex_vscode' }) +
        line('event_msg', { type: 'task_started', turn_id }));
    await monitor.refresh();
    assert.deepEqual(tasks, []);
    t.mock.timers.tick(1600);
    await monitor.refresh();
    assert.equal(tasks[0].turnId, turn_id);
    fs.appendFileSync(file, result(at + 55, thread, v7(at - 3)));
    fs.appendFileSync(rollout, line('event_msg', { type: 'task_complete', turn_id }));
    await monitor.refresh();
    assert.deepEqual(tasks, []);
    assert.deepEqual(events, []);
});

test('a later exact ID displaces a provisional match before even a fast completion can escape', async t => {
    const { dir, file, thread, proof } = fixture(t);
    const sessionsDir = path.join(dir, 'sessions');
    fs.mkdirSync(sessionsDir);
    const events = [];
    const monitor = createMonitor({ sessionsDir, turnProof: proof, includeLifecycle: true,
        onEvent: event => events.push([event.kind, event.turnId]) });
    t.after(() => monitor.dispose());
    await monitor.ready;
    const at = Date.now(), first = v7(at + 10), actual = v7(at + 200);
    const rollout = path.join(sessionsDir, 'rollout-test-' + thread + '.jsonl');
    const row = (time, payload, type = 'event_msg') =>
        JSON.stringify({ type, payload, timestamp: new Date(at + time).toISOString() }) + '\n';
    fs.writeFileSync(file, submit(at, thread));
    fs.writeFileSync(rollout, row(0, { id: thread, source: 'cli', originator: 'codex_cli_rs' }, 'session_meta') +
        row(15, { type: 'task_started', turn_id: first }) + row(155, { type: 'task_complete', turn_id: first }));
    await monitor.refresh();
    assert.deepEqual(events, []);
    fs.appendFileSync(file, result(at + 250, thread, actual));
    fs.appendFileSync(rollout, row(220, { type: 'task_started', turn_id: actual }) +
        row(300, { type: 'task_complete', turn_id: actual }));
    await monitor.refresh();
    await monitor.refresh();
    assert.deepEqual(events, [['started', actual], ['complete', actual]]);
});

test('a timing-only submission is retried without a rollout append and cannot verify a competing turn', async t => {
    const { dir, file, thread, proof } = fixture(t);
    const sessionsDir = path.join(dir, 'sessions');
    fs.mkdirSync(sessionsDir);
    const events = [];
    const monitor = createMonitor({ sessionsDir, turnProof: proof, onEvent: event => events.push(event.kind) });
    t.after(() => monitor.dispose());
    await monitor.ready;
    const at = Date.now(), turn_id = v7(at);
    fs.writeFileSync(file, submit(at, thread));
    const line = (type, payload) => JSON.stringify({ type, payload, timestamp: new Date(at).toISOString() }) + '\n';
    fs.writeFileSync(path.join(sessionsDir, 'rollout-test-' + thread + '.jsonl'),
        line('session_meta', { id: thread, source: 'vscode', originator: 'codex_vscode' }) +
        line('event_msg', { type: 'task_started', turn_id }) + line('event_msg', { type: 'task_complete', turn_id }));
    await monitor.refresh();
    assert.deepEqual(events, []);
    for (let i = 0; i < 50 && !events.length; i++) await new Promise(resolve => setTimeout(resolve, 100));
    await monitor.refresh();
    assert.deepEqual(events, ['complete']);
    const other = randomUUID();
    fs.appendFileSync(file, submit(at, other));
    proof.refresh();
    const a = v7(at + 1), b = v7(at + 2);
    assert.ok(proof(other, a, at + 5));
    assert.equal(proof(other, b, at + 5), false);
    assert.equal(proof(other, a, at + 5), false);
});

test('exact IDs survive a log burst outside the timing-only window on cold start and append', t => {
    const { file, thread, proof, at, owner } = fixture(t);
    const turn = v7(at);
    fs.writeFileSync(file, submit(at, thread));
    assert.ok(proof(thread, turn, at));
    fs.appendFileSync(file, 'unrelated\n'.repeat(220000) + result(at + 45, thread, turn));
    proof.refresh();
    assert.deepEqual(proof(thread, turn, at), { windowId: owner });
    const restored = createTurnProof(() => [{ file, windowId: owner }]);
    assert.deepEqual(restored(thread, turn, at), { windowId: owner });
    // A longer replacement with the same inode is not an append.
    fs.writeFileSync(file, 'unrelated\n'.repeat(230000) + result(at + 45, thread, turn));
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
});

test('two candidate windows require one exact turn match, including after log rotation', t => {
    const { file, files, at, thread, proof, owner } = fixture(t);
    const turn = v7(at - 10);
    fs.writeFileSync(file, submit(at - 70, thread));
    files.push({ file: file + '.second', windowId: randomUUID() });
    fs.writeFileSync(files[1].file, submit(at - 90, thread));
    assert.equal(proof(thread, turn, at), false);
    fs.appendFileSync(file, result(at + 200, thread, turn));
    proof.refresh();
    assert.deepEqual(proof(thread, turn, at), { windowId: owner });
    fs.appendFileSync(files[1].file, result(at + 200, thread, turn));
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
    fs.writeFileSync(file, submit(at - 70, thread) + 'x'.repeat(2 * 1024 * 1024) + '\n');
    files.pop();
    proof.refresh();
    assert.equal(proof(thread, turn, at), false);
});

test('only registered local windows in this log session can prove and own a submission', t => {
    const { dir, thread, owner, at } = fixture(t);
    const logSession = '20261225T120000';
    const host = path.join(dir, logSession, 'window2', 'exthost');
    const log = path.join(host, 'openai.chatgpt', 'Codex.log');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.mkdirSync(path.join(dir, 'workspaces'));
    const proof = localTurnProof({ logUri: { fsPath: path.join(host, 'Longlan.codex-chime') } }, dir);
    const turn = v7(at - 10);
    fs.writeFileSync(log, submit(at - 70, thread) + result(at, thread, turn));
    const registration = { host: process.pid, windowId: owner, roots: [], logWindow: 'window2', logSession };
    function register(extra) {
        fs.writeFileSync(path.join(dir, 'workspaces', process.pid + '.json'), JSON.stringify({ ...registration, ...extra }));
        proof.refresh();
        return proof(thread, turn, at);
    }
    assert.equal(proof(thread, turn, at), false);
    assert.equal(register({ sourceId: randomUUID() }), false);
    assert.equal(register({ logSession: '20261224T120000' }), false);
    assert.equal(register({ logWindow: 'window2/../window2' }), false);
    assert.deepEqual(register({}), { windowId: owner });
    const editor = { ...registration, roots: ['C:\\app'], activeSession: thread };
    const owners = [editor, { ...editor, windowId: randomUUID(), focused: true }];
    assert.equal(routeFor(owners, thread, 'C:\\app', '').ambiguous, true);
    assert.equal(routeFor(owners, thread, 'C:\\app', '', owner).windowId, owner);
});

test('a desktop thread can switch to VS Code and back without lending the next turn its proof', async t => {
    const { dir, file, thread, proof, owner } = fixture(t);
    const sessionsDir = path.join(dir, 'sessions');
    fs.mkdirSync(sessionsDir);
    const events = [];
    const monitor = createMonitor({ sessionsDir, turnProof: proof, onEvent: event => events.push(event) });
    t.after(() => monitor.dispose());
    await monitor.ready;
    const rollout = path.join(sessionsDir, 'rollout-test-' + thread + '.jsonl');
    const line = (type, payload, at) => JSON.stringify({ type, payload, timestamp: new Date(at).toISOString() }) + '\n';
    const at = Date.now();
    fs.writeFileSync(rollout, line('session_meta', { id: thread, source: 'vscode', originator: 'Codex Desktop' }, at));
    const editorTurn = v7(at + 100);
    fs.writeFileSync(file, submit(at + 40, thread) + result(at + 120, thread, editorTurn));
    for (const [turn_id, time] of [[v7(at - 10), at], [editorTurn, at + 110], [v7(at + 135), at + 145]]) {
        fs.appendFileSync(rollout, line('event_msg', { type: 'task_started', turn_id }, time) +
            line('event_msg', { type: 'task_complete', turn_id }, time + 5));
        await monitor.refresh();
    }
    assert.deepEqual(events.filter(e => e.kind === 'complete').map(e =>
        [e.turnId, e.turnVerified, e.originWindowId]), [[editorTurn, true, owner]]);
});

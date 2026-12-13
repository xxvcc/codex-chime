const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { dispatch, elect } = require('../log-service');
const { routeFor } = require('../workspace');
const { history } = require('../settings');

const windows = { skip: process.platform !== 'win32' };
const threadId = randomUUID();
const turnId = randomUUID();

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

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { createMonitor } = require('../session-monitor');

function line(type, payload, timestamp = new Date().toISOString()) {
    return JSON.stringify({ timestamp, type, payload }) + '\n';
}

const meta = (id, extra) => line('session_meta', { id, source: 'vscode', originator: 'codex_vscode', cwd: 'D:\\工作', ...extra });
const start = turn_id => line('event_msg', { type: 'task_started', turn_id });
const done = (turn_id, extra) => line('event_msg', { type: 'task_complete', turn_id, ...extra });
const prompt = (call_id, name = 'request_user_input_async') => line('response_item', {
    type: 'function_call', name, call_id, arguments: '{"questions":[{},{}]}'
});
const output = (call_id, output) => line('response_item', { type: 'function_call_output', call_id, output });
function reply(id, index) {
    const questionItemId = JSON.stringify(['request_user_input_async', id, index]);
    const text = '<send_user_message_question_reply>' + JSON.stringify([{ questionItemId }]) +
        '</send_user_message_question_reply>';
    return line('response_item', { type: 'message', role: 'user', content: [{ text }] });
}

function setup(t, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-monitor-'));
    const sessionsDir = path.join(root, 'sessions');
    const directory = path.join(sessionsDir, '2026', '12', '13');
    const fileFor = id => path.join(directory, 'rollout-test-' + id + '.jsonl');
    const thread = randomUUID();
    const file = fileFor(thread);
    const events = [];
    const errors = [];
    let tasks;
    let monitor;
    async function restart() {
        monitor?.dispose();
        monitor = createMonitor({
            sessionsDir, turnProof: () => true,
            onEvent: event => events.push(event), onChange: next => { tasks = next; },
            onError: error => errors.push(error), ...options
        });
        await monitor.ready;
    }
    async function append(text) {
        fs.appendFileSync(file, text);
        await monitor.refresh();
    }
    t.after(() => {
        monitor?.dispose();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
        assert.deepEqual(errors, []);
    });
    fs.mkdirSync(directory, { recursive: true });
    return { thread, directory, sessionsDir, file, fileFor, restart, append, events,
        tasks: () => tasks, refresh: () => monitor.refresh(), stop: () => monitor.dispose(),
        checkpoint: () => monitor.checkpoint([]) };
}

for (const client of ['vscode', 'remote']) {
    test(client + ' stays silent without a proof provider, including for editor-created sessions', async t => {
        const s = setup(t, { remoteProject: client === 'remote' ? () => true : undefined,
            turnProof: undefined, includeFailures: true, includeLifecycle: true });
        await s.restart();
        await s.append(meta(s.thread) + start('one') + context('one') + command('tool', escalated) + prompt('question'));
        assert.deepEqual(s.tasks(), []);
        await s.append(done('one', { status: 'failed' }) + start('two') + done('two'));
        assert.deepEqual(s.tasks(), []);
        assert.deepEqual(s.events, []);
    });

    test(client + ' identifies each turn independently when users switch apps', async t => {
        const windowId = randomUUID();
        const checks = [];
        const s = setup(t, { remoteProject: client === 'remote' ? () => true : undefined,
            includeLifecycle: true, includeFailures: true,
            turnProof(thread, turn, at, cwd) {
                checks.push([thread, turn, at, cwd]);
                if (turn === 'editor') return { windowId };
                return turn === 'next';
            } });
        await s.restart();
        for (const extra of [{}, { originator: 'Codex Desktop' }, { originator: 'codex_work_desktop' },
            { source: 'cli', originator: 'codex_cli_rs' }]) {
            const id = randomUUID();
            const file = s.fileFor(id);
            const at = new Date().toISOString();
            fs.writeFileSync(file, meta(id, extra) + start('other') + prompt('ignored') + done('other') +
                line('event_msg', { type: 'task_started', turn_id: 'editor' }, at) + context('editor') +
                command('shell', escalated));
            await s.refresh();
            const task = s.tasks().find(row => row.threadId === id);
            assert.deepEqual(checks.find(([thread, turn]) => thread === id && turn === 'editor'),
                [id, 'editor', Date.parse(at), 'D:\\工作']);
            assert.equal(task.client, client);
            assert.equal(task.turnVerified, true);
            assert.equal(task.originWindowId, windowId);
            assert.ok(task.approvalProbeKey);
            assert.deepEqual(task.questionIds, []);
            fs.appendFileSync(file, done('editor') + start('desktop') + context('desktop') +
                command('tool', escalated) + prompt('untrusted') + done('desktop', { status: 'failed' }));
            await s.refresh();
            assert.ok(!s.tasks().some(row => row.threadId === id));
            fs.appendFileSync(file, start('next') + done('next'));
            await s.refresh();
            const events = s.events.filter(event => event.threadId === id);
            assert.deepEqual(events.map(e => [e.turnId, e.kind, e.originWindowId]), [
                ['editor', 'started', windowId], ['editor', 'complete', windowId],
                ['next', 'started', undefined], ['next', 'complete', undefined]
            ]);
            assert.ok(events.every(e => e.turnVerified === true));
        }
    });

    test(client + ' rejects noninteractive, unknown and child sessions even with matching proof', async t => {
        const health = [];
        const s = setup(t, { remoteProject: client === 'remote' ? () => true : undefined,
            includeFailures: true, includeLifecycle: true, onHealth: state => health.push(state) });
        await s.restart();
        const blocked = [
            { source: 'cli' }, { source: 'exec' }, { source: 'mcp' }, { source: 'unknown' },
            { source: 'exec', originator: 'codex_exec' }, { originator: 'new_client' },
            { originator: undefined }, { originator: '' }, { originator: 'CODEX_VSCODE' }, { source: undefined },
            { source: { subagent: {} } }, { thread_source: 'subagent' }, { thread_source: 'guardian_review' },
            { threadSource: 'subagent' }, { thread_id: randomUUID() }, { parentThreadId: randomUUID() },
            { parent_thread_id: s.thread }, { agent_path: '/root/reviewer' }, { thread_source: 'future_type' }
        ];
        for (const extra of blocked) {
            const id = randomUUID();
            fs.writeFileSync(s.fileFor(id), meta(id, extra) + start('other') + context('other') +
                command('shell', escalated) + prompt('ignored') + done('other'));
        }
        await s.refresh();
        assert.deepEqual(s.tasks(), []);
        assert.deepEqual(s.events, []);
        assert.equal(health.at(-1).status, 'waiting');
        assert.equal(health.at(-1).files, 0);
        await s.append(meta(s.thread, { thread_source: 'user', agent_path: '/root' }) +
            start('editor') + context('editor') + command('shell', escalated));
        assert.equal(s.tasks().length, 1);
        assert.equal(s.tasks()[0].client, client);
        assert.ok(s.tasks()[0].approvalProbeKey);
        await s.append(done('editor'));
        assert.deepEqual(s.events.map(e => [e.client, e.kind]), [[client, 'started'], [client, 'complete']]);
        assert.equal(health.at(-1).files, 1);
    });

    test(client + ' checks turns before the recent limit and skips completions while stopped', async t => {
        const s = setup(t, { remoteProject: client === 'remote' ? () => true : undefined,
            turnProof: (_, turn) => turn !== 'other' });
        fs.writeFileSync(s.file, meta(s.thread) + start('old') + done('old'));
        for (let i = 0; i < 21; i++) {
            const id = randomUUID();
            fs.writeFileSync(s.fileFor(id), meta(id, { originator: 'Codex Desktop' }) + start('other') + done('other'));
        }
        await s.restart();
        assert.deepEqual(s.tasks().map(task => task.client), [client]);
        s.stop();
        fs.appendFileSync(s.file, start('disabled') + done('disabled'));
        await s.restart();
        assert.deepEqual(s.events, []);
        await s.append(start('fresh') + done('fresh'));
        assert.deepEqual(s.events.map(event => event.turnId), ['fresh']);
    });
}

test('only a dated task_started with consistent identifiers can be verified', async t => {
    const checks = [];
    const s = setup(t, { includeLifecycle: true, includeFailures: true,
        turnProof: (_, turn) => { checks.push(turn); return true; } });
    await s.restart();
    const marker = { type: 'task_started', turn_id: 'bad', started_at: Date.now() / 1000 };
    await s.append(meta(s.thread) + context('bad') + prompt('question') + done('bad') +
        line('event_msg', marker, null) + done('bad') +
        line('event_msg', marker, 'invalid') + done('bad') +
        line('event_msg', { ...marker, turnId: 'conflict' }) + done('bad') +
        line('event_msg', { ...marker, thread_id: randomUUID() }) + done('bad') +
        line('response_item', marker) + prompt('other') + done('bad'));
    assert.deepEqual(checks, []);
    assert.deepEqual(s.tasks(), []);
    assert.deepEqual(s.events, []);
    await s.append(start('editor') + done('foreign') + done('editor', { threadId: randomUUID() }));
    assert.equal(s.tasks()[0].running, true);
    await s.append(line('event_msg', { type: 'task_started' }) + prompt('invalid') + done('editor'));
    assert.deepEqual(s.events.map(event => event.kind), ['started']);
    assert.deepEqual(s.tasks(), []);
});

test('malformed proof responses cannot authorize turns', async t => {
    const results = ['vscode', {}, { windowId: ' ' }, { windowId: 5 }, { turnVerified: true }];
    const s = setup(t, { includeLifecycle: true, turnProof: (_, turn) => results[Number(turn)] });
    await s.restart();
    await s.append(meta(s.thread) + results.map((_, index) => start(String(index)) + done(String(index))).join(''));
    assert.deepEqual(s.events, []);
    assert.deepEqual(s.tasks(), []);
});

test('a delayed editor log verifies recent work once without rereading old or still-unconfirmed rollouts', async t => {
    t.mock.method(fs, 'watch', () => ({ on() {}, close() {} }));
    let available = false;
    let indexed = false;
    let scans = 0;
    const turnProof = () => indexed;
    turnProof.refresh = () => { scans++; indexed = available; };
    const s = setup(t, { turnProof, includeLifecycle: true });
    const old = randomUUID();
    const stamp = new Date(Date.now() - 60000).toISOString();
    fs.writeFileSync(s.fileFor(old), meta(old) +
        line('event_msg', { type: 'task_started', turn_id: 'old' }, stamp) +
        line('event_msg', { type: 'task_complete', turn_id: 'old' }, stamp));
    await s.restart();
    await s.append(meta(s.thread) + start('editor') + done('editor') + start('second') + done('second'));
    assert.deepEqual(s.events, []);
    const open = t.mock.method(fs.promises, 'open');
    await s.refresh();
    assert.equal(scans, 3);
    assert.equal(open.mock.callCount(), 0);
    available = true;
    for (let n = 0; !s.events.length && n < 60; n++) await sleep(25);
    assert.equal(s.events.length, 4);
    await s.refresh();
    assert.deepEqual(s.events.map(e => e.turnId), ['editor', 'editor', 'second', 'second']);
    assert.deepEqual(s.tasks().map(task => task.turnId), ['second']);
    assert.deepEqual(open.mock.calls.map(call => call.arguments[0]), [s.file]);
});

test('a live proof retry survives handoff without replaying the cold prefix of the same file', async t => {
    const now = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now });
    let available = false;
    const s = setup(t, { turnProof: () => available, includeLifecycle: true });
    fs.writeFileSync(s.file, meta(s.thread) + start('cold') + done('cold'));
    await s.restart();
    t.mock.timers.tick(100);
    await s.append(start('fresh') + done('fresh'));
    t.mock.timers.tick(3000);
    await s.refresh();
    assert.equal(s.checkpoint().since, now + 100);
    available = true;
    await s.refresh();
    assert.deepEqual(s.events.map(event => event.turnId), ['fresh', 'fresh']);
    assert.ok(s.checkpoint().since > now + 100);
});

test('unmatched starts stop probing and cannot replay after their retry window', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let lookups = 0;
    const s = setup(t, { turnProof: () => ++lookups > 1, includeLifecycle: true });
    await s.restart();
    await s.append(meta(s.thread) + start('unknown') + done('unknown'));
    t.mock.timers.tick(6000);
    await s.refresh();
    await s.append(start('editor') + done('editor'));
    assert.equal(lookups, 2);
    assert.deepEqual(s.events.map(event => event.turnId), ['editor', 'editor']);
});

test('answers from another client can close editor prompts without importing its questions or recovery', async t => {
    const s = setup(t, { includeLifecycle: true, includeFailures: true,
        turnProof: (_, turn) => turn.startsWith('editor') });
    await s.restart();
    await s.append(meta(s.thread) + start('editor') + prompt('ask') + done('editor'));
    await s.append(start('other') + reply('ask', 0) + prompt('ignored') + done('other'));
    assert.deepEqual(s.tasks(), []);
    await s.append(start('editor-2'));
    assert.equal(s.tasks()[0].remaining, 1);
    await s.append(reply('ask', 1) + done('editor-2', { error: { codex_error_info: 'http_connection_failed' } }));
    const answer = line('event_msg', { type: 'agent_message' });
    await s.append(start('desktop') + answer + done('desktop') + start('editor-3') + answer + done('editor-3'));
    assert.deepEqual(s.events.map(event => event.kind), ['started', 'question', 'started', 'disconnected', 'started', 'complete']);
});

test('a conflicting thread header cancels its snapshot and pending batch', async t => {
    const s = setup(t, { includeLifecycle: true });
    fs.writeFileSync(s.file, meta(s.thread) + start('editor'));
    await s.restart();
    assert.equal(s.tasks()[0].turnId, 'editor');
    await s.append(done('editor') + meta(randomUUID()) + start('desktop') + prompt('other'));
    assert.deepEqual(s.tasks(), []);
    assert.deepEqual(s.events, []);
    await s.append(done('desktop') + start('second') + done('second'));
    await s.restart();
    assert.deepEqual(s.tasks(), []);
    assert.deepEqual(s.events, []);
});

test('rewriting an originator beyond the first 4 KiB invalidates the previous VS Code cursor', async t => {
    const s = setup(t);
    const header = line('session_meta', { id: s.thread, source: 'vscode', extra: 'X'.repeat(5000), originator: 'codex_vscode' });
    const initial = header + start('editor') + line('event_msg', { type: 'token_count', pad: 'X'.repeat(500) });
    fs.writeFileSync(s.file, initial);
    await s.restart();
    assert.equal(s.tasks().length, 1);
    fs.writeFileSync(s.file, initial.replace('codex_vscode', 'other_client') + done('editor'));
    await s.refresh();
    assert.deepEqual(s.tasks(), []);
    assert.deepEqual(s.events, []);
});

test('restores without replay and tracks a partial async answer across turns and restarts', async t => {
    const s = setup(t);
    fs.writeFileSync(s.file, meta(s.thread) + start('old') + done('old') + start('one'));
    await s.restart();
    assert.equal(s.tasks()[0].status, 'running');
    await s.append(prompt('ask') + output('ask', '{"accepted":true}') + done('one'));
    assert.deepEqual(s.events.map(event => event.kind), ['question']);
    assert.equal(s.events[0].callId, 'ask');
    await s.append(start('two') + reply('ask', -1) + reply('ask', 0) + reply('ask', 0));
    await s.restart();
    assert.deepEqual(s.tasks()[0].questionIds, ['ask']);
    assert.equal(s.tasks()[0].status, 'question');
    await s.append(done('two'));
    await s.append(start('three') + reply('ask', 1));
    assert.equal(s.tasks()[0].status, 'running');
    await s.append(done('three') + done('three'));
    await s.restart();
    assert.deepEqual(s.events.map(event => event.turnId), ['one', 'three']);
    assert.equal(s.tasks()[0].status, 'completed');
});

test('cold scans distinguish new work from undated, old and future completions', async t => {
    const s = setup(t);
    const now = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now });
    const entries = when => line('event_msg', { type: 'task_complete', turn_id: 'old' }, when);
    const readdir = fs.promises.readdir;
    t.mock.method(fs.promises, 'readdir', async (...args) => {
        t.mock.timers.tick(15);
        fs.writeFileSync(s.file, meta(s.thread) + start('new') +
            line('event_msg', { type: 'user_message', message: 'continue' }) + done('new'));
        for (const at of [null, 'invalid', now, now - 500, now + 120000]) {
            const id = randomUUID();
            const stamp = typeof at === 'number' ? new Date(at).toISOString() : at;
            fs.writeFileSync(s.fileFor(id), meta(id) + entries(stamp));
        }
        t.mock.timers.tick(45);
        return readdir(...args);
    }, { times: 1 });
    await s.restart();
    await s.refresh();
    assert.deepEqual(s.events.map(event => event.turnId), ['new']);
    assert.equal(s.tasks().find(task => task.threadId === s.thread).restored, false);
});

test('continuing a conversation does not emit user messages or copies of their text', async t => {
    const s = setup(t, { resume: { since: Date.now() - 60000 } });
    const user = message => line('event_msg', { type: 'user_message', message });
    fs.writeFileSync(s.file, meta(s.thread) + start('previous') + user('old') + done('previous'));
    await s.restart();
    await s.append(start('next') + user('  ') + user('<environment_context>context</environment_context>') +
        user('# AGENTS.md instructions for test') + user('<send_user_message_question_reply>invalid') +
        line('response_item', { type: 'message', role: 'user', content: [{ text: 'injected' }] }) +
        line('event_msg', { type: 'user_message', message: 'stale' }, '2000-01-01T00:00:00Z') +
        line('event_msg', { type: 'user_message', message: 'unknown' }, null));
    const message = user('private');
    await s.append(message + message);
    const id = randomUUID();
    fs.writeFileSync(s.fileFor(id), meta(id, { source: 'exec' }) + start('exec') + user('automated'));
    fs.writeFileSync(s.file, meta(s.thread) + start('next') + message);
    await s.refresh();
    assert.deepEqual(s.events.map(event => event.kind), ['complete']);
    assert.doesNotMatch(JSON.stringify([s.events, s.tasks()]), /private|injected|automated/);
});

test('partial replies reduce only their matching question group across turns and restart', async t => {
    const s = setup(t);
    await s.restart();
    await s.append(meta(s.thread) + start('one') + prompt('a') + prompt('b') +
        output('a', { accepted: true }) + done('one') + start('two'));
    await s.append(reply('a', -1) + reply('unknown', 0) + reply('b', 2));
    assert.equal(s.tasks()[0].remaining, 4);
    const first = reply('a', 0);
    await s.append(first + first);
    assert.equal(s.tasks()[0].remaining, 3);
    await s.restart();
    assert.equal(s.tasks()[0].remaining, 3);
    await s.append(reply('a', 0) + reply('a', 1));
    assert.deepEqual(s.tasks()[0].questionIds, ['b']);
    assert.equal(s.tasks()[0].remaining, 2);
    await s.append(line('event_msg', { type: 'turn_aborted' }));
    assert.equal(s.tasks()[0].remaining, 0);
    assert.deepEqual(s.events.map(e => e.kind), ['question', 'question']);
});

test('the live count drops immediately after one independent request closes, even before receipt cleanup', async t => {
    const { snapshot } = require('../live');
    const s = setup(t);
    await s.restart();
    await s.append(meta(s.thread) + start('one') + prompt('q1') + prompt('q2') +
        output('q1', { accepted: true }) + output('q2', { accepted: true }));
    const entries = ['q1', 'q2'].map(call => ({ id: randomUUID(), client: 'vscode', turnVerified: true, event: 'question', pending: true,
        at: Date.now(), call }));
    const refs = new Map(entries.map(e => [e.id, { client: 'vscode', turnVerified: true, turn_id: 'one', tool_use_id: e.call, route: { session: s.thread } }]));
    const view = () => snapshot(s.directory, { tasks: s.tasks() }, { projects: [] }, entries, refs);
    await s.append(reply('q1', 0));
    assert.equal(view().pendingCount, 2);
    await s.append(reply('q1', 1));
    assert.equal(view().pendingCount, 1);
    assert.deepEqual(s.tasks()[0].questionIds, ['q2']);
    assert.doesNotMatch(JSON.stringify(view()), /closedQuestions|q1/);
    // An early hook for a different call may still precede the rollout.
    refs.get(entries[0].id).tool_use_id = 'not-yet-flushed';
    assert.equal(view().pendingCount, 2);
});

test('ignores inherited parent transcripts, subagents, unverified sources and long tools', async t => {
    const s = setup(t);
    await s.restart();
    for (const extra of [
        { parent_thread_id: s.thread }, { thread_source: 'subagent' }, { source: { subagent: {} } },
        { thread_source: 'guardian_review' }, { agent_path: '/root/reviewer' }, { source: 'unknown' },
        { id: s.thread }
    ]) {
        const id = randomUUID();
        fs.writeFileSync(s.fileFor(id), meta(id, extra) + start('child') + prompt('prompt') + done('child'));
    }
    await s.append(meta(s.thread, { thread_source: 'user' }) + start('user') + prompt('tool', 'exec_command'));
    assert.deepEqual(s.tasks().map(task => task.status), ['running']);
    assert.deepEqual(s.events, []);
    await s.append(prompt('sync', 'functions.request_user_input'));
    assert.equal(s.tasks()[0].status, 'question');
    await s.append(output('sync', '{"answers":{}}') + done('user'));
    assert.deepEqual(s.events.map(e => e.kind), ['question', 'complete']);
});

test('follows split UTF-8 and skips oversized or malformed records without exposing summaries', async t => {
    let enabled = false;
    const s = setup(t, { includeSummary: () => enabled });
    await s.restart();
    const bytes = Buffer.from('\uFEFF' + meta(s.thread) + start('first'));
    const split = bytes.indexOf('工') + 1;
    await s.append(bytes.subarray(0, split));
    assert.deepEqual(s.tasks(), []);
    await s.append(bytes.subarray(split));
    assert.equal(s.tasks()[0].cwd, 'D:\\工作');
    await s.append('malformed\n' + 'x'.repeat(3 * 1024 * 1024));
    await s.append('\n' + done('first', { last_agent_message: 'private' }));
    assert.equal(s.events.length, 1);
    assert.equal(s.events[0].summary, undefined);
    enabled = true;
    const summary = '🌙'.repeat(100);
    const message = Buffer.from(start('next') + done('next', { last_agent_message: summary + 'private' }));
    const boundary = message.indexOf('🌙') + 1;
    await s.append(message.subarray(0, boundary));
    assert.equal(s.events.length, 1);
    await s.append(message.subarray(boundary));
    assert.equal(s.events[1].summary, summary);
    assert.doesNotMatch(JSON.stringify(s.tasks()), /private|🌙/);
});

test('reports failure and interruption, including stray completions, without a sound', async t => {
    const s = setup(t);
    await s.restart();
    await s.append(meta(s.thread) + start('1') + line('event_msg', { type: 'turn_aborted' }) + done('1'));
    assert.equal(s.tasks()[0].status, 'cancelled');
    await s.append(start('2') + line('event_msg', { type: 'error' }) + done('2'));
    assert.equal(s.tasks()[0].status, 'failed');
    await s.append(start('3') + done('3', { status: 'failed' }));
    assert.equal(s.tasks()[0].status, 'failed');
    assert.deepEqual(s.events, []);
});

test('failure alerts are limited to explicit terminal events and deduplicated', async t => {
    const s = setup(t, { includeFailures: true });
    await s.restart();
    await s.append(meta(s.thread) + start('1') + line('event_msg', { type: 'turn_aborted' }));
    await s.append(start('2') + line('event_msg', { type: 'error' }));
    assert.equal(s.events.length, 0);
    await s.append(line('event_msg', { type: 'turn_failed' }) + done('2', { status: 'failed' }));
    assert.deepEqual(s.events.map(e => e.kind), ['failed']);
});

test('only an observed task start notifies and each cancelled turn ends once', async t => {
    const s = setup(t, { includeLifecycle: true, includeFailures: true });
    fs.writeFileSync(s.file, meta(s.thread) + start('old') + done('old'));
    await s.restart();
    await s.append(line('turn_context', { turn_id: 'one' }));
    assert.deepEqual(s.events, []);
    await s.append(start('one') + start('one') + line('event_msg', { type: 'turn_aborted', reason: 'interrupted' }));
    await s.append(done('one') + start('two') + done('two', { status: 'cancelled' }) +
        line('event_msg', { type: 'turn_failed' }));
    assert.deepEqual(s.events.map(e => e.kind), ['started', 'cancelled', 'started', 'cancelled']);
    assert.equal(s.events[1].terminal, true);
    assert.equal(s.tasks()[0].status, 'cancelled');
});

test('retries, free text and utilization percentages cannot trigger terminal alerts', async t => {
    const s = setup(t, { includeLifecycle: true, includeFailures: true });
    const error = { message: 'usage_limit_exceeded', codexErrorInfo: { responseStreamDisconnected: {} } };
    await s.restart();
    await s.append(meta(s.thread) + start('work') + prompt('ask', 'request_user_input') +
        line('event_msg', { type: 'error', willRetry: true, error }) +
        line('event_msg', { type: 'error', will_retry: true, error }) +
        line('event_msg', { type: 'stream_error', codex_error_info: 'rate_limit_exceeded' }) +
        line('event_msg', { type: 'token_count', rate_limits: { primary: { used_percent: 100 } } }));
    assert.equal(s.tasks()[0].running, true);
    assert.deepEqual(s.tasks()[0].questionIds, ['ask']);
    await s.append(output('ask', {}) + done('work') + start('bad') + done('bad', { error: { message: error.message } }));
    assert.deepEqual(s.events.map(e => e.kind), ['started', 'question', 'complete', 'started', 'failed']);
    assert.doesNotMatch(JSON.stringify(s.events), /usage_limit_exceeded/);
});

test('typed failures produce one alert and recovery needs a new assistant output in the same thread', async t => {
    const s = setup(t, { includeLifecycle: true, includeFailures: true });
    await s.restart();
    const interrupted = done('one', { error: { codex_error_info: { response_stream_disconnected: {} } } });
    const response = line('response_item', { type: 'message', role: 'assistant' });
    await s.append(meta(s.thread) + start('one') + interrupted + line('event_msg', { type: 'task_failed' }));
    assert.equal(s.tasks()[0].status, 'failed');
    const other = randomUUID();
    fs.writeFileSync(s.fileFor(other), meta(other) + start('other') + response);
    await s.append(response + start('two') + line('event_msg', { type: 'user_message', message: 'continue' }));
    assert.equal(s.events.some(event => event.kind === 'recovered'), false);
    await s.append(response + response + done('two'));
    await s.append(start('three') + done('three', { error: { codex_error_info: 'usage_limit_exceeded' } }) +
        line('event_msg', { type: 'turn_aborted' }));
    await s.append(start('four') + line('event_msg', { type: 'error', willRetry: false,
        error: { codexErrorInfo: 'projectSpendLimitExceeded' } }) + done('four', { status: 'failed' }));
    const events = s.events.filter(event => event.kind !== 'started');
    assert.deepEqual(events.map(e => e.kind), ['disconnected', 'recovered', 'complete', 'quota', 'quota']);
    assert.deepEqual(events.filter(e => e.terminal).map(e => e.turnId), ['one', 'two', 'three', 'four']);
    assert.equal(s.tasks().find(task => task.threadId === s.thread).status, 'failed');
});

test('a delayed proof rebuilds the outage and announces its recovery only once', async t => {
    let ready = false;
    const s = setup(t, { includeLifecycle: true, includeFailures: true,
        turnProof: (_, turn) => turn === 'first' || ready });
    await s.restart();
    await s.append(meta(s.thread) + start('first') +
        done('first', { error: { codex_error_info: 'response_stream_disconnected' } }));
    await s.append(start('again') + line('event_msg', { type: 'agent_message' }) + done('again'));
    assert.deepEqual(s.events.map(event => event.kind), ['started', 'disconnected']);
    ready = true;
    await s.refresh();
    await s.refresh();
    assert.deepEqual(s.events.map(event => event.kind), ['started', 'disconnected', 'started', 'recovered', 'complete']);
});

test('a peer taking over a live outage can announce recovery without repeating the outage', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const options = { includeLifecycle: true, includeFailures: true };
    const s = setup(t, options);
    await s.restart();
    await s.append(meta(s.thread) + start('lost') +
        done('lost', { error: { codex_error_info: 'response_stream_disconnected' } }));
    options.resume = s.checkpoint();
    t.mock.timers.tick(300);
    await s.restart();
    await s.append(start('back') + line('event_msg', { type: 'agent_message' }) + done('back'));
    assert.deepEqual(s.events.map(event => event.kind), ['started', 'disconnected', 'started', 'recovered', 'complete']);
});

test('restarting does not replay an old outage and old subscribers retain failure semantics', async t => {
    const s = setup(t, { includeLifecycle: true });
    const error = { codex_error_info: { http_connection_failed: {} } };
    fs.writeFileSync(s.file, meta(s.thread) + start('past') + done('past', { error }));
    await s.restart();
    await s.append(start('new') + line('event_msg', { type: 'agent_message' }) + done('new'));
    assert.deepEqual(s.events.map(e => e.kind), ['started', 'complete']);
    const legacy = setup(t, { includeFailures: true });
    await legacy.restart();
    await legacy.append(meta(legacy.thread) + start('old') + done('old', { error }));
    assert.deepEqual(legacy.events.map(e => e.kind), ['failed']);
});

test('a budget interruption cannot sound again when a rewritten rollout reports a generic failure', async t => {
    const s = setup(t, { includeLifecycle: true, includeFailures: true });
    await s.restart();
    await s.append(meta(s.thread) + start('one') + line('event_msg', { type: 'turn_aborted', reason: 'budget_limited' }));
    assert.equal(s.tasks()[0].status, 'failed');
    fs.writeFileSync(s.file, meta(s.thread) + start('one') + done('one', { status: 'failed' }));
    await s.refresh();
    assert.deepEqual(s.events.map(e => e.kind), ['started', 'quota']);
});

test('one scan publishes its final task snapshot before a stable, chronological event batch', async t => {
    const batches = [];
    const s = setup(t, { includeLifecycle: true, onEvents: batch => batches.push([batch, s.tasks()]) });
    await s.restart();
    assert.deepEqual(batches, [[[], []]]);
    const stamp = new Date(Date.now() + 100).toISOString();
    const other = randomUUID();
    fs.writeFileSync(s.file, meta(s.thread) + line('event_msg', { type: 'task_started', turn_id: 'late' }, stamp) +
        line('event_msg', { type: 'task_complete', turn_id: 'late' }, stamp));
    fs.writeFileSync(s.fileFor(other), meta(other) + start('early'));
    await s.refresh();
    const [events, tasks] = batches[1];
    assert.deepEqual(events.map(e => e.turnId), ['early', 'late', 'late']);
    assert.deepEqual(events.map(e => e.kind), ['started', 'started', 'complete']);
    assert.deepEqual(tasks.map(t => t.status), ['completed', 'running']);
});

test('handles rewritten and rotated files, concurrent scans and imported old records', async t => {
    const s = setup(t);
    await s.restart();
    const first = meta(s.thread) + start('one') + done('one');
    await s.append(first);
    const second = meta(s.thread) + start('another') + done('another');
    fs.writeFileSync(s.file, second);
    await Promise.all([s.refresh(), s.refresh(), s.refresh()]);
    fs.renameSync(s.file, s.file + '.old');
    fs.writeFileSync(s.file, first);
    await s.refresh();
    fs.truncateSync(s.file);
    await s.refresh();
    assert.deepEqual(s.tasks(), []);
    const old = new Date(Date.now() - 100000).toISOString();
    await s.append(meta(s.thread) + start('old') + line('event_msg', { type: 'task_complete', turn_id: 'old' }, old));
    await s.append(start('fresh') + done('fresh'));
    assert.deepEqual(s.events.map(e => e.turnId), ['one', 'another', 'fresh']);
});

test('equal-length rewrites and rapid regrowth with unchanged suffixes replace the active turn', async t => {
    const s = setup(t);
    await s.restart();
    const noise = output('other', 'x'.repeat(5000));
    const old = meta(s.thread) + noise + start('turn-a') + noise;
    await s.append(old);
    const replacement = old.replace('turn-a', 'turn-b');
    fs.writeFileSync(s.file, replacement);
    fs.utimesSync(s.file, new Date(), new Date(Date.now() + 1000));
    await s.refresh();
    assert.equal(s.tasks()[0].turnId, 'turn-b');
    await s.append(done('turn-b') + start('turn-x') + noise);
    // A rewrite and an append can be coalesced into one filesystem event.
    const next = fs.readFileSync(s.file, 'utf8').replace('turn-x', 'turn-c') + done('turn-c');
    fs.writeFileSync(s.file, next);
    await s.refresh();
    fs.writeFileSync(s.file, next.replace('工作', '目录') + noise);
    await s.refresh();
    assert.equal(s.tasks()[0].cwd, 'D:\\目录');
    assert.equal(s.tasks()[0].status, 'completed');
    assert.deepEqual(s.events.map(e => e.turnId), ['turn-b', 'turn-c']);
    await s.restart();
    assert.equal(s.tasks()[0].turnId, 'turn-c');
    assert.equal(s.tasks()[0].status, 'completed');
});

test('native watcher discovers nested logs, limits recent results and respects disposal', async t => {
    const s = setup(t);
    await s.restart();
    fs.writeFileSync(s.file, meta(s.thread) + start('open'));
    for (let attempt = 0; attempt < 50 && !s.tasks().length; attempt++) await sleep(50);
    assert.equal(s.tasks()[0].status, 'running');
    for (let i = 0; i < 25; i++) {
        const id = randomUUID();
        fs.writeFileSync(s.fileFor(id), meta(id) + start('done') + done('done'));
    }
    await s.refresh();
    assert.equal(s.tasks().length, 21);
    assert.ok(s.tasks().some(task => task.threadId === s.thread));
    s.stop();
    await s.append(done('open'));
    assert.equal(s.events.length, 25);
});

test('reports an empty directory separately from recognized activity', async t => {
    const health = [];
    const s = setup(t, { onHealth: state => health.push(state) });
    await s.restart();
    assert.equal(health.at(-1).status, 'waiting');
    await s.append(meta(s.thread) + line('event_msg', { type: 'new_format' }));
    assert.equal(health.at(-1).status, 'format');
    await s.append(start('active'));
    assert.equal(health.at(-1).status, 'listening');
    assert.equal(health.at(-1).files, 1);
});

for (const failure of ['fingerprint', 'close']) {
    test('a failed ' + failure + ' rolls back the cursor, event keys and question answers together', async t => {
        const errors = [];
        const s = setup(t, {
            onError: error => errors.push(error.code)
        });
        fs.writeFileSync(s.file, meta(s.thread) + start('one') + prompt('old'));
        await s.restart();
        const open = fs.promises.open;
        const data = reply('old', 0) + reply('old', 1) + done('one');
        const end = fs.statSync(s.file).size + Buffer.byteLength(data);
        t.mock.method(fs.promises, 'open', async (...args) => {
            const handle = await open(...args);
            const fail = () => { throw Object.assign(new Error('Transient I/O failure'), { code: 'EIO' }); };
            const read = handle.read.bind(handle);
            const close = handle.close.bind(handle);
            handle.read = async (buffer, offset, length, position) => {
                if (failure === 'fingerprint' && position + length === end && length === 256) fail();
                return read(buffer, offset, length, position);
            };
            handle.close = async () => {
                await close();
                if (failure === 'close') fail();
            };
            return handle;
        }, { times: 1 });
        await s.append(data);
        assert.deepEqual(errors, ['EIO']);
        assert.equal(s.tasks()[0].remaining, 2);
        assert.deepEqual(s.events, []);
        assert.deepEqual(s.tasks()[0].questionIds, ['old']);
        await s.refresh();
        await s.refresh();
        assert.equal(s.tasks()[0].status, 'completed');
        assert.deepEqual(s.events.map(event => event.kind), ['complete']);
        assert.equal(s.tasks()[0].closedQuestions.get('old'), 'one');
    });
}

test('a successful sweep restores unchanged health after directory failures', async t => {
    const states = [];
    const s = setup(t, {
        onHealth: value => states.push(value.status),
        onError: () => states.push('error')
    });
    fs.writeFileSync(s.file, meta(s.thread) + start('active'));
    await s.restart();
    const denied = t.mock.method(fs.promises, 'readdir', async () => {
        throw Object.assign(new Error('Read denied'), { code: 'EACCES' });
    });
    await s.refresh();
    await s.refresh();
    assert.deepEqual(states, ['listening', 'error', 'error']);
    denied.mock.restore();
    await s.refresh();
    await s.refresh();
    assert.deepEqual(states, ['listening', 'error', 'error', 'listening']);
});

test('unrelated incremental scans cannot clear an unreadable remote log', async t => {
    let notify;
    t.mock.method(fs, 'watch', (root, options, callback) => {
        notify = callback;
        return { on() {}, close() {} };
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let resolveScan;
    let status;
    const s = setup(t, {
        remoteProject: () => true,
        onHealth: value => { status = value; },
        onError: (error, scope) => {
            assert.equal(error.code, 'EACCES');
            assert.equal(scope.partial, true);
        },
        onEvents: () => resolveScan?.()
    });
    const other = randomUUID();
    fs.writeFileSync(s.file, meta(s.thread) + start('active'));
    fs.writeFileSync(s.fileFor(other), meta(other) + start('other'));
    await s.restart();
    const lstat = fs.promises.lstat;
    const denied = t.mock.method(fs.promises, 'lstat', async file => {
        if (file === s.file) throw Object.assign(new Error('Read denied'), { code: 'EACCES' });
        return lstat(file);
    });
    await s.refresh();
    assert.equal(status.status, 'error');
    assert.equal(status.partial, true);
    assert.deepEqual(s.tasks().map(row => row.threadId), [other]);
    function change(file) {
        const scanned = new Promise(resolve => { resolveScan = resolve; });
        notify('change', path.relative(s.sessionsDir, file));
        t.mock.timers.tick(100);
        return scanned;
    }
    await change(s.fileFor(other));
    assert.equal(status.status, 'error');
    denied.mock.restore();
    await change(s.file);
    assert.equal(status.status, 'listening');
    assert.equal(status.partial, undefined);
    assert.equal(s.tasks().length, 2);
});

test('local file failures retain only restored evidence and distinguish partial and total failure', async t => {
    let health;
    let unavailable;
    const s = setup(t, {
        onHealth(info, missing) { health = info; unavailable = missing; },
        onError(error, scope) { assert.equal(error.code, 'EACCES'); assert.ok(scope.partial); }
    });
    const other = randomUUID();
    const locked = new Set();
    const lstat = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', async file => {
        if (locked.has(file)) throw Object.assign(new Error('in use'), { code: 'EACCES' });
        return lstat(file);
    });
    await s.restart();
    fs.writeFileSync(s.fileFor(other), meta(other) + start('other'));
    await s.append(meta(s.thread, { cwd: 'C:\\Known' }) + start('ok'));
    locked.add(s.file);
    await s.refresh();
    assert.equal(health.status, 'error');
    assert.equal(health.partial, true);
    assert.deepEqual(unavailable, [{ threadId: s.thread, cwd: 'C:\\Known' }]);
    assert.equal(s.tasks().find(task => task.threadId === s.thread).restored, true);
    assert.equal(s.tasks().find(task => task.threadId === other).restored, false);
    locked.add(s.fileFor(other));
    await s.refresh();
    assert.equal(health.status, 'error');
    assert.equal(health.partial, undefined);
    locked.clear();
    await s.refresh();
    assert.equal(health.status, 'listening');
    assert.deepEqual(unavailable, []);
    assert.ok(s.tasks().every(task => !task.restored));
});

test('a remote delivery snapshot includes terminal tasks beyond the recent 20', async t => {
    let visible;
    let all;
    const s = setup(t, {
        remoteProject: () => true,
        onChange: (rows, delivery) => { visible = rows; all = delivery; }
    });
    await s.restart();
    for (let i = 0; i < 33; i++) {
        const id = randomUUID();
        fs.writeFileSync(s.fileFor(id), meta(id) + start('one') + done('one'));
    }
    await s.refresh();
    assert.equal(visible.length, 20);
    assert.equal(all.length, 33);
    assert.deepEqual(new Set(all.map(row => row.threadId)), new Set(s.events.map(event => event.threadId)));
    assert.equal(all.some(row => Object.hasOwn(row, 'file')), false);
    fs.unlinkSync(s.fileFor(all.at(-1).threadId));
    await s.refresh();
    assert.equal(all.length, 32);
});

test('incomplete and malformed logs leave healthy conversations available', async t => {
    const health = [];
    const s = setup(t, { onHealth: value => health.push(value) });
    const incomplete = randomUUID();
    fs.writeFileSync(s.fileFor(incomplete), meta(incomplete) + line('event_msg', { type: 'token_count' }));
    fs.writeFileSync(s.fileFor(randomUUID()), 'invalid\n');
    await s.restart();
    assert.equal(health.at(-1).status, 'format');
    await s.append(meta(s.thread) + start('active'));
    assert.equal(health.at(-1).status, 'listening');
    assert.equal(health.at(-1).formatFiles, 2);
    assert.equal(s.tasks()[0].running, true);
    await s.append(done('active'));
    assert.equal(s.events[0].kind, 'complete');
});

test('copies of a rollout cannot replace the current project with an older active turn', async t => {
    const s = setup(t);
    const copy = path.join(s.directory, 'rollout-duplicate-' + s.thread + '.jsonl');
    const previous = new Date(Date.now() - 10000).toISOString();
    const old = meta(s.thread, { cwd: 'D:\\Old' }) +
        line('event_msg', { type: 'task_started', turn_id: 'old' }, previous);
    const current = meta(s.thread, { cwd: 'D:\\New' }) + start('new') + done('new');
    for (const [first, second] of [[s.file, copy], [copy, s.file]]) {
        fs.writeFileSync(first, old);
        fs.writeFileSync(second, current);
        await s.restart();
        const rows = () => s.tasks().map(task => [task.turnId, task.status, task.cwd]);
        assert.deepEqual(rows(), [['new', 'completed', 'D:\\New']]);
        fs.appendFileSync(first, line('event_msg', { type: 'user_message', message: 'delayed' }));
        await s.refresh();
        assert.deepEqual(rows(), [['new', 'completed', 'D:\\New']]);
        fs.unlinkSync(first);
        await s.refresh();
        assert.deepEqual(rows(), [['new', 'completed', 'D:\\New']]);
    }
});

test('starts before the sessions directory exists and recovers on rescan', async t => {
    const s = setup(t);
    fs.rmSync(s.sessionsDir, { recursive: true });
    await s.restart();
    assert.deepEqual(s.tasks(), []);
    fs.mkdirSync(s.directory, { recursive: true });
    await s.append(meta(s.thread) + line('turn_context', { turn_id: 'resume', cwd: 'C:\\新项目' }));
    assert.deepEqual(s.tasks(), []);
    await s.append(start('resume') + prompt('ask') + output('ask', { status: 'pending' }));
    assert.equal(s.events[0].cwd, 'C:\\新项目');
    await s.append(line('event_msg', { type: 'user_message', message: '继续' }));
    assert.equal(s.tasks()[0].status, 'running');
});

test('a day-long task with fresh output remains visible while an old completion expires', async t => {
    const s = setup(t);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const started = line('event_msg', { type: 'task_started', turn_id: 'day-long' }, old);
    const output = line('event_msg', { type: 'agent_message' });
    const ended = randomUUID();
    fs.writeFileSync(s.file, meta(s.thread) + started + output);
    fs.writeFileSync(s.fileFor(ended), meta(ended) + started +
        line('event_msg', { type: 'task_complete', turn_id: 'day-long' }, old) + output);
    await s.restart();
    assert.deepEqual(s.tasks().map(task => task.threadId), [s.thread]);
    assert.equal(s.tasks()[0].running, true);
    assert.equal(s.tasks()[0].startedAt, Date.parse(old));
    assert.deepEqual(s.events, []);
    await s.append(done('day-long'));
    assert.deepEqual(s.events.map(event => event.kind), ['complete']);
});

test('finds the active turn beyond an oversized result and expires old task snapshots', async t => {
    const s = setup(t);
    const old = randomUUID();
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(s.fileFor(old), meta(old) +
        line('event_msg', { type: 'task_started', turn_id: 'stale' }, yesterday));
    fs.writeFileSync(s.file, meta(s.thread) + start('big') + prompt('ask') +
        output('tool', 'x'.repeat(9 * 1024 * 1024)));
    await s.restart();
    assert.deepEqual(s.tasks().map(task => task.status), ['question']);
    await s.append(done('big'));
    assert.deepEqual(s.events, []);
});

test('a bounded restart skips injected context when searching for the last real user prompt', async t => {
    const s = setup(t);
    const filler = output('tool', 'x'.repeat(300 * 1024));
    const context = line('event_msg', { type: 'user_message', message: '<environment_context>context</environment_context>' });
    const instructions = line('response_item', { type: 'message', role: 'user',
        content: [{ text: '# AGENTS.md instructions for synthetic project' }] });
    fs.writeFileSync(s.file, meta(s.thread) + start('before') + prompt('older') + done('before') +
        filler + start('answer') + filler + context + instructions);
    await s.restart();
    assert.deepEqual(s.tasks()[0].questionIds, ['older']);
    await s.append(done('answer'));
    assert.deepEqual(s.events, []);
});

test('markup at the start of new user text resumes a prompt, injected context does not', async t => {
    const s = setup(t);
    const user = message => line('event_msg', { type: 'user_message', message });
    await s.restart();
    await s.append(meta(s.thread) + start('one') + prompt('ask') + done('one') + start('next'));
    for (const message of ['', '  ', '<environment_context>auto</environment_context>', '# AGENTS.md instructions',
        '<subagent_notification>notice</subagent_notification>', '<send_user_message_question_reply>invalid']) {
        await s.append(user(message));
        assert.equal(s.tasks()[0].remaining, 2);
    }
    await s.append(user('<button>Test</button> Please replace this') + done('next'));
    assert.equal(s.tasks()[0].remaining, 0);
    assert.equal(s.tasks()[0].closedQuestions.get('ask'), 'one');
    await s.append(start('again') + prompt('second') +
        line('response_item', { type: 'message', role: 'user', content: [{ text: '<xml>Test</xml>' }] }) + done('again'));
    assert.deepEqual(s.events.map(e => e.kind), ['question', 'complete', 'complete']);
    assert.equal(s.tasks()[0].closedQuestions.get('second'), 'again');
    await s.restart();
    assert.equal(s.tasks()[0].status, 'completed');
});

test('a quiet sweep expires each question after 24 hours and a late completion agrees with restart', async t => {
    const s = setup(t);
    const hour = 3600000;
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const append = async text => {
        fs.appendFileSync(s.file, text);
        fs.utimesSync(s.file, new Date(), new Date());
        await s.refresh();
    };
    await s.restart();
    await append(meta(s.thread) + start('one') + prompt('old') + done('one'));
    t.mock.timers.tick(23 * hour);
    await append(start('next') + prompt('new'));
    t.mock.timers.tick(hour - 1);
    await s.refresh();
    assert.deepEqual(s.tasks()[0].questionIds, ['old', 'new']);
    t.mock.timers.tick(1);
    await s.refresh();
    assert.deepEqual(s.tasks()[0].questionIds, ['new']);
    t.mock.timers.tick(24 * hour);
    await append(done('next'));
    assert.deepEqual(s.events.map(e => e.kind), ['question', 'question', 'complete']);
    assert.equal(s.tasks()[0].status, 'completed');
    await s.restart();
    assert.equal(s.tasks()[0].status, 'completed');
    assert.equal(s.tasks()[0].remaining, 0);
});

test('a bounded restart cannot declare completion when a previous prompt may be outside the snapshot', async t => {
    const s = setup(t);
    fs.writeFileSync(s.file, meta(s.thread) + start('before') + prompt('older'));
    fs.truncateSync(s.file, 34 * 1024 * 1024);
    fs.appendFileSync(s.file, '\n' + start('answer') + reply('older', 0));
    await s.restart();
    await s.append(done('answer') + start('other') + done('other'));
    assert.deepEqual(s.events, []);
    const fresh = line('response_item', { type: 'message', role: 'user', content: [{ text: 'Continue' }] });
    await s.append(start('fresh') + fresh + done('fresh'));
    assert.deepEqual(s.events.map(event => event.turnId), ['fresh']);
});

test('empty questions and replayed calls after answers do not reopen prompts', async t => {
    const s = setup(t);
    await s.restart();
    const empty = line('response_item', {
        type: 'function_call', name: 'request_user_input_async', call_id: 'empty', arguments: '{"questions":[]}'
    });
    const sync = prompt('sync', 'request_user_input');
    await s.append(meta(s.thread) + start('sync') + empty + sync + output('sync', { answers: {} }) + sync);
    assert.equal(s.tasks()[0].remaining, 0);
    assert.deepEqual(s.events, []);
    await s.append(done('sync') + start('two') + prompt('async') +
        output('async', [{ type: 'input_text', text: '{"accepted":true}' }]));
    assert.equal(s.tasks()[0].remaining, 2);
    const structured = JSON.stringify([{ questionItemId: ['request_user_input_async', 'async', 0] }]);
    const response = line('event_msg', { type: 'user_message',
        message: '<send_user_message_question_reply>\n' + structured + '\n</send_user_message_question_reply>' });
    await s.append(response + output('async', '[{"status":"pending"}]') + done('two'));
    assert.equal(s.tasks()[0].remaining, 1);
    await s.append(start('three') + reply('async', 1) + prompt('async'));
    await s.restart();
    assert.equal(s.tasks()[0].remaining, 0);
    await s.append(done('three'));
    assert.deepEqual(s.events.map(event => event.kind), ['complete', 'question', 'complete']);
});

const context = (turn_id, approval_policy = 'on-request', approvals_reviewer = 'user') =>
    line('turn_context', { turn_id, approval_policy, approvals_reviewer });
const command = (call_id, args, name = 'exec_command', stamp) => line('response_item', {
    type: 'function_call', call_id, name, arguments: JSON.stringify(args)
}, stamp);
const escalated = { sandbox_permissions: 'require_escalated', cmd: 'private-command' };
const access = { file_system: { entries: [
    { path: { type: 'special', value: { kind: 'project_roots', subpath: 'private-path' } }, access: 'write' }
] } };

test('oversized outputs close only the matching tool after a complete line across polls', async t => {
    const s = setup(t);
    await s.restart();
    const task = () => s.tasks()[0];
    const large = 'x'.repeat(3 * 1024 * 1024) + ' near the end "call_id":"second"';
    await s.append(meta(s.thread) + start('one') + context('one') + command('first', escalated));
    const bytes = output('first', large);
    await s.append(bytes.slice(0, -1000));
    await s.append(bytes.slice(-1000, -1));
    assert.equal(task().suspectedCount, 1);
    await s.append('\n' + command('second', escalated));
    assert.equal(task().suspectedCount, 1);
    assert.doesNotMatch(JSON.stringify(task()), /second|suspectedIds|longCommand/);
    assert.ok(task().approvalProbeKey);
    await s.append(line('response_item', { type: 'custom_tool_call_output', output: large, call_id: 'second' }));
    assert.equal(task().suspectedCount, 0);
    assert.equal(task().approvalProbeKey, undefined);
    await s.append(command('third', escalated) + output('unknown', large));
    assert.equal(task().suspectedCount, 1);
    await s.append(output('third', [{ type: 'input_text', text: large }]));
    assert.equal(task().suspectedCount, 0);
    assert.deepEqual(s.events, []);
});

test('oversized arrays tolerate nested items, punctuation in text and a trailing call ID', async t => {
    const s = setup(t);
    await s.restart();
    await s.append(meta(s.thread) + start('one') + context('one') + command('a', escalated));
    const body = [{ text: 'x'.repeat(3 * 1024 * 1024) + ' [1,2], text ]} "quoted" \\ end' },
        { values: [[1, 2], [3]], text: 'tail ], or ]} more' }];
    const data = line('response_item', { type: 'custom_tool_call_output', output: body, call_id: 'a' });
    await s.append(data.slice(0, -50));
    assert.equal(s.tasks()[0].suspectedCount, 1);
    await s.append(data.slice(-50));
    assert.equal(s.tasks()[0].suspectedCount, 0);
    assert.equal(s.tasks()[0].approvalProbeKey, undefined);
});

test('a remote shell retains its execution state after approval and late archive updates', async t => {
    const s = setup(t, { remoteProject: () => true });
    await s.restart();
    const task = () => s.tasks()[0];
    const overflow = Array.from({ length: 64 }, (_, i) => command('other-' + i, {}, 'other')).join('');
    await s.append(meta(s.thread) + start('one') + command('a', escalated, 'functions.exec_command') + overflow);
    assert.equal(task().pendingTools.length, 1);
    assert.match(task().pendingTools[0].originalToolHash, /^[a-f0-9]{32}$/);
    const at = Date.now();
    const begin = time => line('event_msg', { type: 'exec_command_begin', call_id: 'a' }, new Date(time).toISOString());
    await s.append(begin(at) + begin(at + 1));
    const previous = task();
    assert.equal(previous.pendingTools, undefined);
    assert.equal(previous.resolvedTools[0].approvalResolvedAt, at);
    await s.append(output('a', [{ text: 'x'.repeat(3 * 1024 * 1024) + ' [1,2], text' }]));
    assert.equal(previous.resolvedTools[0].doneAt, undefined);
    assert.ok(task().resolvedTools[0].doneAt);
    await s.restart();
    assert.equal(task().resolvedTools[0].approvalResolvedAt, at);
});

test('evicted remote tool completions retain only matching metadata for the current turn', async t => {
    const s = setup(t, { remoteProject: () => true });
    await s.restart();
    const task = () => s.tasks()[0];
    const other = Array.from({ length: 100 }, (_, index) => command('next-' + index, {})).join('');
    await s.append(meta(s.thread) + start('one') + context('one') + command('original-id', escalated) +
        output('original-id', 'private-result') + other);
    assert.equal(task().tools.length, 64);
    assert.equal(task().resolvedTools.length, 1);
    assert.match(task().resolvedTools[0].callHash, /^[a-f0-9]{32}$/);
    assert.equal(task().resolvedTools[0].shell, true);
    assert.doesNotMatch(JSON.stringify(task().resolvedTools), /private|original-id|exec_command/);
    await s.append(done('one'));
    assert.equal(task().resolvedTools, undefined);
});

test('literal and symbolic permission entries require a recognized path and grant', async t => {
    const s = setup(t);
    await s.restart();
    const request = (id, path, access = 'read') => command(id, {
        permissions: { file_system: { entries: [{ path, access }] } }
    }, 'request_permissions');
    await s.append(meta(s.thread) + start('one') + context('one') +
        request('literal', { type: 'path', path: '/private-path' }) +
        request('project', { type: 'special', value: { kind: 'project_roots' } }, 'write') +
        request('invalid', { type: 'path', path: ' ' }) +
        request('empty', { type: 'special', value: {} }) +
        request('unknown', { type: 'special', value: { kind: 'unknown' } }) +
        request('wrong', { type: 'path', value: 'private-path' }) +
        request('denied', { type: 'path', path: '/private-path' }, 'deny') +
        request('null', null));
    assert.equal(s.tasks()[0].suspectedCount, 2);
    assert.doesNotMatch(JSON.stringify(s.tasks()), /private-path/);
    assert.deepEqual(s.events, []);
});

test('Codex Implement TODO can present a user approval only in the main VS Code conversation', async t => {
    const s = setup(t);
    for (const extra of [{ source: 'exec' }, { parent_thread_id: randomUUID() }]) {
        fs.writeFileSync(s.file, meta(s.thread, { thread_source: 'implement_todo', ...extra }) + start('task'));
        await s.restart();
        assert.deepEqual(s.tasks(), []);
    }
    fs.writeFileSync(s.file, meta(s.thread, { thread_source: 'implement_todo' }) +
        start('task') + context('task') + command('one', escalated));
    await s.restart();
    assert.ok(s.tasks()[0].approvalProbeKey);
});

test('UI probes track interactive calls independently of approval evidence and long command activity', async t => {
    const s = setup(t);
    await s.restart();
    const current = () => s.tasks()[0];
    const begin = meta(s.thread) + start('one') + context('one');
    const shell = command('private-call', { cmd: 'private-command' });
    const patch = line('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'patch' });
    await s.append(begin + shell);
    const key = current().approvalProbeKey;
    assert.match(key, /^[0-9a-f]{32}$/);
    assert.equal(current().suspectedCount, 0);
    assert.doesNotMatch(JSON.stringify(current()), /private-call|private-command/);
    await s.append(shell + command('other', {}, 'mcp__shell'));
    assert.equal(current().approvalProbeKey, key);
    await s.append(patch);
    assert.equal(current().approvalProbeKey, undefined);
    await s.restart();
    assert.equal(current().approvalProbeKey, undefined);
    await s.append(line('event_msg', { type: 'patch_apply_begin', call_id: 'patch' }));
    assert.equal(current().approvalProbeKey, key);
    await s.append(line('event_msg', { type: 'exec_command_begin', call_id: 'private-call' }));
    assert.equal(current().approvalProbeKey, undefined);
    await s.append(start('two') + context('two') + command('private-call', { cmd: 'private-command' }));
    assert.match(current().approvalProbeKey, /^[0-9a-f]{32}$/);
    assert.notEqual(current().approvalProbeKey, key);
    await s.append(output('private-call', {}));
    assert.equal(current().approvalProbeKey, undefined);
    await s.append(command('id', { permissions: access }, 'request_permissions'));
    assert.match(current().approvalProbeKey, /^[0-9a-f]{32}$/);
    await s.append(line('event_msg', { type: 'turn_aborted', turn_id: 'two' }));
    assert.equal(current().approvalProbeKey, undefined);
    assert.deepEqual(s.events, []);
});

test('non-interactive sessions and requests outside the current approval policy skip UI probing', async t => {
    const s = setup(t, { remoteProject: () => true });
    for (const source of ['exec', 'mcp', 'cli']) {
        fs.writeFileSync(s.file, meta(s.thread, { source }) + start('one') + context('one') + command('one', {}));
        await s.restart();
        assert.deepEqual(s.tasks(), []);
    }
    fs.writeFileSync(s.file, meta(s.thread) + start('one') +
        context('one', { granular: { request_permissions: true } }) + command('one', {}));
    await s.restart();
    assert.equal(s.tasks()[0].approvalProbeKey, undefined);
    await s.append(command('two', { permissions: access }, 'request_permissions'));
    assert.match(s.tasks()[0].approvalProbeKey, /^[0-9a-f]{32}$/);
    await s.append(output('two', {}));
    assert.equal(s.tasks()[0].approvalProbeKey, undefined);
    assert.deepEqual(s.events, []);
});

test('manual permission candidates use exact fields and follow per-call results across restarts', async t => {
    const s = setup(t);
    await s.restart();
    const begin = meta(s.thread) + start('one') + context('one');
    const initial = Date.now();
    const first = command('one', escalated, 'functions.exec_command', new Date(initial + 1).toISOString());
    const second = command('two', { permissions: access }, 'request_permissions', new Date(initial + 2).toISOString());
    await s.append(begin + first + first + second);
    const current = () => s.tasks()[0];
    assert.equal(current().suspectedCount, 2);
    assert.equal(current().suspectedSince, initial + 1);
    assert.equal(current().status, 'running');
    assert.doesNotMatch(JSON.stringify(current()), /private-path|private-command/);
    await s.append(output('one', {}) + first);
    await s.restart();
    assert.equal(current().suspectedCount, 1);
    assert.equal(current().suspectedSince, initial + 2);
    await s.append(output('two', {}) + second);
    assert.equal(current().suspectedCount, 0);
    assert.equal(current().suspectedSince, undefined);
    await s.append(command('three', { sandbox_permissions: 'with_additional_permissions',
        additional_permissions: { network: { enabled: true } } }));
    assert.equal(current().suspectedCount, 1);
    await s.append(line('event_msg', { type: 'exec_command_begin', call_id: 'three' }));
    assert.equal(current().suspectedCount, 0);
    await s.append(line('event_msg', { type: 'exec_command_end', call_id: 'three' }));
    assert.equal(current().suspectedCount, 0);
    await s.append(start('next') + command('same', escalated));
    assert.equal(current().suspectedCount, 0);
    assert.deepEqual(s.events, []);
    await s.append(context('next') + command('one', escalated) + done('next') + command('late', escalated));
    assert.equal(current().suspectedCount, 0);
    assert.deepEqual(s.events.map(event => event.kind), ['complete']);
});

test('parallel candidates stay bounded and reset on interruption or a new turn', async t => {
    const s = setup(t);
    await s.restart();
    // Records acquire timestamps when constructed. Calls older than the turn
    // start are intentionally ignored even if they appear later in the file.
    const begin = meta(s.thread) + start('one') + context('one');
    const parallel = Array.from({ length: 40 }, (_, index) => command('cmd-' + index, escalated)).join('');
    await s.append(begin + parallel);
    assert.equal(s.tasks()[0].suspectedCount, 32);
    await s.append(start('two') + context('two') + command('new', escalated));
    assert.equal(s.tasks()[0].suspectedCount, 1);
    await s.append(line('event_msg', { type: 'turn_aborted', turn_id: 'two' }));
    assert.equal(s.tasks()[0].suspectedCount, 0);
    assert.deepEqual(s.events, []);
});

test('policy and reviewer checks exclude ordinary long tools and unrecognized or automated requests', async t => {
    const s = setup(t);
    await s.restart();
    await s.append(meta(s.thread) + start('ordinary') + context('ordinary') +
        command('plain', { cmd: 'sandbox_permissions require_escalated' }) +
        command('nested', { tool_input: escalated }) + command('mcp', escalated, 'mcp__exec_command') +
        command('empty', { permissions: {} }, 'request_permissions') +
        command('other', { permissions: { file_system: { entries: [] } } }, 'request_permissions') +
        command('previous', escalated, 'exec_command', new Date(Date.now() - 60000).toISOString()));
    assert.equal(s.tasks()[0].suspectedCount, 0);
    for (const [policy, reviewer] of [
        ['never'], ['unknown'], ['on-request', 'auto_review'], ['on-request', 'guardian_subagent'],
        ['on-request', 'unknown'], [{ granular: { sandbox_approval: false, request_permissions: false } }]
    ]) {
        const id = randomUUID();
        await s.append(start(id) + context(id, policy, reviewer) + command('one', escalated) +
            command('two', { permissions: access }, 'request_permissions'));
        assert.equal(s.tasks()[0].suspectedCount, 0);
        assert.equal(s.tasks()[0].approvalProbeKey, undefined);
    }
    await s.append(start('granular') + context('granular', { granular: { request_permissions: true } }) +
        command('one', escalated) + command('two', { permissions: access }, 'request_permissions'));
    assert.equal(s.tasks()[0].suspectedCount, 1);
    await s.append(start('untrusted') + context('untrusted', 'untrusted') +
        command('plain', { cmd: 'test' }) + command('patch', {}, 'apply_patch'));
    assert.equal(s.tasks()[0].suspectedCount, 2);
    await s.append(line('event_msg', { type: 'thread_settings_applied', thread_id: s.thread,
        thread_settings: { approval_policy: 'on-request', approvals_reviewer: 'auto_review' } }));
    assert.equal(s.tasks()[0].suspectedCount, 0);
    assert.equal(s.tasks()[0].approvalProbeKey, undefined);
    assert.deepEqual(s.events, []);
});

test('remote versions track complete bytes and preserve the first tool completion time on replay', async t => {
    const s = setup(t, { remoteProject: () => true });
    const begin = meta(s.thread) + start('task') + context('task');
    const call = command('one', escalated);
    const initial = begin + call;
    fs.writeFileSync(s.file, initial);
    await s.restart();
    const task = () => s.tasks()[0];
    const epoch = task().logEpoch;
    assert.match(epoch, /^[0-9a-f]{32}$/);
    assert.equal(task().logModified, fs.statSync(s.file).mtimeMs);
    assert.equal(task().logOffset, Buffer.byteLength(initial));
    const ended = Date.now();
    const result = line('response_item', { type: 'function_call_output', call_id: 'one', output: 'private' },
        new Date(ended).toISOString());
    await s.append(result.slice(0, -1));
    assert.equal(task().logOffset, Buffer.byteLength(initial));
    await s.append('\n' + call + output('one', {}));
    await s.restart();
    assert.equal(task().logEpoch, epoch);
    assert.equal(task().logOffset, fs.statSync(s.file).size);
    assert.equal(task().tools[0].doneAt, ended);
    assert.equal(task().suspectedCount, 0);
    assert.doesNotMatch(JSON.stringify(task()), /private/);
    const modified = task().logModified;
    fs.writeFileSync(s.file, initial);
    fs.utimesSync(s.file, new Date(), new Date(modified + 2000));
    await s.refresh();
    assert.equal(task().logEpoch, epoch);
    assert.ok(task().logModified > modified);
    assert.equal(task().logOffset, Buffer.byteLength(initial));
    fs.renameSync(s.file, s.file + '.old');
    fs.writeFileSync(s.file, initial);
    await s.refresh();
    assert.notEqual(task().logEpoch, epoch);
});

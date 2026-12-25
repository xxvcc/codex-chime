'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createCollector } = require('../remote/collector');
const { hookState, pendingApprovals } = require('../remote/approvals');
const { digest, source } = require('../remote/storage');

function fixture(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-collector-'));
    const logs = path.join(home, 'sessions');
    fs.mkdirSync(logs);
    const clientId = randomUUID();
    const threadId = randomUUID();
    const turnId = randomUUID();
    const frames = [];
    const folders = ['/srv/api', '/srv/api/Sub'];
    let service;
    let connected = true;
    async function start(options = {}) {
        service?.dispose();
        service = createCollector({
            home, clientId, token: randomUUID(), folders, codex: true, enabled: true,
            turnProof: () => true, ...options,
            send(frame) {
                frames.push(frame);
                return { accepted: connected };
            }
        });
        await service.ready;
        return service;
    }
    function append(type, payload, id = threadId) {
        const file = path.join(logs, 'rollout-test-' + id + '.jsonl');
        fs.appendFileSync(file, JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n');
    }
    function begin(cwd = '/srv/api/Sub/hidden', id = threadId, extra = {}) {
        append('session_meta', { source: 'vscode', originator: 'codex_vscode', id, cwd, ...extra }, id);
        append('event_msg', { type: 'task_started', turn_id: turnId }, id);
    }
    async function current() {
        await service.refresh();
        const count = frames.length;
        service.heartbeat();
        await waitFor(() => frames.length > count);
        return frames.findLast(frame => frame.token === service.token && frame.tasks?.length).tasks[0];
    }
    t.after(() => {
        service?.dispose();
        fs.rmSync(home, { force: true, recursive: true, maxRetries: 3 });
    });
    return { home, frames, start, append, begin, current, clientId, threadId, turnId, disconnect() { connected = false; },
        reconnect() { connected = true; } };
}

async function waitFor(check) {
    for (let i = 0; i < 100; i++) {
        const result = check();
        if (result) return result;
        await delay(25);
    }
    assert.fail('Expected a collector frame');
}

test('SSH rejects other apps in the same root, including hook approvals and waiting questions', async t => {
    const s = fixture(t);
    const service = await s.start({ turnProof: id => id === s.threadId });
    assert.equal(hookState(service.directory, '/usr/bin/python3').change(false).ok, true);
    const denied = [];
    for (const meta of [
        { source: 'cli', originator: 'codex_cli_rs' }, { source: 'exec', originator: 'codex_exec' },
        { originator: 'Codex Desktop' }, { originator: 'codex_work_desktop' }, { originator: undefined },
        { thread_source: 'subagent' }, { source: 'vscode', originator: 'codex_vscode' }
    ]) {
        const id = randomUUID();
        denied.push(id);
        s.begin('/srv/api/Sub', id, meta);
        s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'other' }, id);
        const request = { threadId: id, turnHash: digest(s.turnId), callHash: digest('other'),
            toolHash: digest('exec_command'), at: Date.now() };
        fs.writeFileSync(path.join(service.directory, 'approvals', randomUUID() + '.json'), JSON.stringify(request));
        s.append('response_item', { type: 'function_call', name: 'request_user_input', call_id: 'question' }, id);
    }
    await service.refresh();
    service.heartbeat();
    const hello = service.handshake();
    assert.equal(hello.vscodeOnly, true);
    assert.equal(hello.turnVerified, true);
    assert.equal(hello.approval, hookState(service.directory).status);
    assert.equal(hello.lastHookAt, undefined);
    s.begin();
    const active = await s.current();
    assert.equal(active.threadId, s.threadId);
    assert.deepEqual(active.approvalIds, []);
    for (const frame of s.frames) {
        assert.equal(frame.vscodeOnly, true);
        assert.equal(frame.turnVerified, true);
        assert.equal(frame.lastHookAt, undefined);
        for (const row of [...frame.events, ...(frame.tasks || []), ...(frame.checks || [])]) {
            assert.equal(row.threadId, s.threadId);
        }
    }
    for (const id of denied) assert.ok(!JSON.stringify(s.frames).includes(id));
});

test('SSH stays silent without server logs, even if an editor rollout is present', async t => {
    const s = fixture(t);
    const service = await s.start({ turnProof: undefined });
    s.begin();
    s.append('event_msg', { type: 'task_complete', turn_id: s.turnId });
    await service.refresh();
    service.heartbeat();
    await waitFor(() => s.frames.some(frame => frame.tasks));
    assert.ok(!JSON.stringify(s.frames).includes(s.threadId));
    assert.deepEqual(fs.readdirSync(path.join(service.directory, 'outbox')), []);
});

test('a verified SSH turn cannot authorize a later turn in the same conversation', async t => {
    const s = fixture(t);
    const service = await s.start({ turnProof: (id, turn) => id === s.threadId && turn === s.turnId });
    s.begin();
    s.append('event_msg', { type: 'task_complete', turn_id: s.turnId });
    await service.refresh();
    const prior = await waitFor(() => s.frames.find(frame => frame.events.some(event => event.kind === 'complete')));
    const next = randomUUID();
    s.append('event_msg', { type: 'task_started', turn_id: next });
    s.append('response_item', { type: 'function_call', name: 'request_user_input', call_id: 'other' });
    s.append('event_msg', { type: 'task_complete', turn_id: next });
    await service.refresh();
    service.heartbeat();
    await waitFor(() => s.frames.some(frame => frame.seq > prior.seq));
    assert.ok(!JSON.stringify(s.frames).includes(next));
});

test('the VS Code SSH outbox cannot replay a pre-filter queued event into a matching thread', async t => {
    const s = fixture(t);
    s.begin();
    const first = await s.start();
    const roots = first.handshake().roots;
    first.dispose();
    const legacy = { threadId: s.threadId, turnId: s.turnId, projectKey: roots[1], startedAt: Date.now(),
        updatedAt: Date.now(), kind: 'complete', terminal: true, callId: '' };
    const key = digest(JSON.stringify([legacy.threadId, legacy.turnId, 'terminal', '']));
    for (const namespace of [[], ['codex_vscode'], ['turnVerified']]) {
        const prefix = digest(JSON.stringify([...namespace, s.clientId, roots.slice().sort()]));
        const file = path.join(first.directory, 'outbox', prefix + '-' + key + '.json');
        fs.writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
    }
    const current = await s.start();
    const frame = await waitFor(() => s.frames.find(item => item.token === current.token && item.tasks?.length));
    assert.deepEqual(frame.events, []);
    assert.equal(frame.tasks[0].threadId, s.threadId);
});

test('SSH filters POSIX roots, redacts payloads and retries unconfirmed events across restart', async t => {
    const s = fixture(t);
    s.begin('/srv/API', randomUUID());
    s.begin('/srv/api-secret', randomUUID());
    const first = await s.start();
    const handshake = first.handshake();
    s.disconnect();
    s.begin();
    s.append('event_msg', { type: 'task_complete', turn_id: s.turnId, last_agent_message: 'private-answer' });
    await first.refresh();
    const sent = await waitFor(() => s.frames.find(frame => frame.events.length));
    assert.deepEqual(sent.events.map(item => item.kind), ['started', 'complete']);
    assert.equal(sent.tasks.length, 1);
    assert.equal(sent.tasks[0].projectKey, handshake.roots[1]);
    assert.doesNotMatch(JSON.stringify(s.frames), /private-answer|hidden|api|rollout-test/);
    s.reconnect();
    const second = await s.start();
    assert.equal(second.handshake().sourceId, handshake.sourceId);
    const restored = await waitFor(() => s.frames.find(frame => frame.token === second.token));
    assert.deepEqual(restored.events, sent.events);
    const third = await s.start();
    assert.deepEqual((await waitFor(() => s.frames.find(frame => frame.token === third.token))).events, []);
});

test('the SSH collector marks a partial queue until its last event frame', async t => {
    const s = fixture(t);
    const service = await s.start();
    for (let i = 0; i < 33; i++) s.begin('/srv/api', randomUUID());
    await service.refresh();
    await waitFor(() => s.frames.flatMap(frame => frame.events).length === 33);
    assert.deepEqual(s.frames.filter(frame => frame.events.length).map(frame => [frame.events.length, frame.moreEvents]),
        [[32, true], [1, false]]);
});

async function moveOfflineTask(t, newer) {
    const s = fixture(t);
    const first = await s.start();
    s.disconnect();
    s.begin();
    s.append('event_msg', { type: 'task_complete', turn_id: s.turnId });
    await first.refresh();
    const original = await waitFor(() => s.frames.find(frame => frame.events.length));
    assert.equal(original.events.length, 2);
    first.dispose();
    const file = path.join(s.home, 'sessions', 'rollout-test-' + s.threadId + '.jsonl');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('/srv/api/Sub/hidden', '/srv/api'));
    await delay(20);
    for (let i = 0; i < newer; i++) {
        const id = randomUUID();
        s.begin('/srv/api', id);
        s.append('event_msg', { type: 'task_complete', turn_id: s.turnId }, id);
    }
    s.reconnect();
    const second = await s.start();
    const restored = await waitFor(() => s.frames.find(frame => frame.token === second.token && frame.tasks));
    assert.deepEqual(restored.events, []);
    assert.deepEqual(fs.readdirSync(path.join(second.directory, 'outbox')), []);
    assert.equal(restored.tasks[0].projectKey, second.handshake().roots[0]);
    return { restored, threadId: s.threadId };
}

test('an old SSH batch never uses a verification row from a different project', async t => {
    const { restored, threadId } = await moveOfflineTask(t, 20);
    assert.equal(restored.tasks.length, 20);
    assert.ok(restored.tasks.every(row => row.threadId !== threadId));
    assert.equal(restored.checks, undefined);
});

test('moving a visible SSH conversation invalidates queued events for its previous root', async t => {
    const { restored, threadId } = await moveOfflineTask(t, 0);
    assert.equal(restored.tasks[0].threadId, threadId);
});

test('SSH retains cross-turn questions without sending command state or text', async t => {
    const s = fixture(t);
    const service = await s.start();
    s.begin();
    s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'shell123', arguments: 'private' });
    await service.refresh();
    await waitFor(() => s.frames.some(frame => frame.tasks?.[0]?.running));
    s.append('response_item', { type: 'function_call_output', call_id: 'shell123', output: 'private' });
    s.append('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'private-question' });
    s.append('event_msg', { type: 'task_complete', turn_id: s.turnId });
    await service.refresh();
    const question = await waitFor(() => s.frames.find(frame => frame.events.some(item => item.kind === 'question')));
    assert.doesNotMatch(JSON.stringify(s.frames), /longCommand|suspectedIds/);
    assert.equal(question.events[0].callId, question.tasks[0].questionIds[0]);
    assert.doesNotMatch(JSON.stringify(s.frames), /private|shell123|exec_command|"kind":"complete"/);
});

test('SSH retries prompt resolution across turns without forwarding user activity or text', async t => {
    const s = fixture(t);
    const service = await s.start();
    s.begin();
    s.append('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'private-call' });
    await service.refresh();
    const sent = await waitFor(() => s.frames.find(frame => frame.events.some(event => event.kind === 'question')));
    const prompt = sent.events.find(event => event.kind === 'question');
    assert.deepEqual(sent.tasks[0].questionIds, [prompt.callId]);
    s.disconnect();
    const other = randomUUID();
    s.begin('/outside', other);
    s.append('event_msg', { type: 'user_message', message: 'private-elsewhere' }, other);
    const next = randomUUID();
    s.append('event_msg', { type: 'task_started', turn_id: next });
    const reply = [{ questionItemId: ['request_user_input_async', 'private-call', 0], answer: 'private' }];
    s.append('event_msg', { type: 'user_message',
        message: '<send_user_message_question_reply>' + JSON.stringify(reply) + '</send_user_message_question_reply>' });
    await service.refresh();
    const resolved = item => item.tasks?.some(task => task.turnId === next && !task.questionIds.length);
    const frame = await waitFor(() => s.frames.find(resolved));
    s.reconnect();
    const retried = await waitFor(() => s.frames.find(item => item.seq > frame.seq && resolved(item)));
    assert.deepEqual(retried.tasks, frame.tasks);
    assert.deepEqual(retried.events.map(event => event.kind), ['started']);
    s.append('event_msg', { type: 'user_message', message: 'private-message' });
    s.append('event_msg', { type: 'task_complete', turn_id: next });
    assert.equal((await s.current()).status, 'completed');
    const reloaded = await s.start();
    const initial = await waitFor(() => s.frames.find(item => item.token === reloaded.token && resolved(item)));
    assert.deepEqual(initial.events, []);
    assert.equal(initial.tasks.length, 1);
    assert.doesNotMatch(JSON.stringify(s.frames), /private|send_user_message_question_reply|interactions/);
});

test('SSH sends only metadata for possible approvals, with ordered snapshots and no sound event', async t => {
    const s = fixture(t);
    const service = await s.start();
    s.begin();
    s.append('turn_context', { turn_id: s.turnId, approval_policy: 'on-request', approvals_reviewer: 'user' });
    s.append('response_item', { type: 'function_call', name: 'request_permissions', call_id: 'private-call',
        arguments: JSON.stringify({ permissions: { file_system: { write: ['/private/path'] } } }) });
    await service.refresh();
    const frame = await waitFor(() => s.frames.find(item => item.tasks?.[0]?.suspectedCount === 1));
    const task = frame.tasks[0];
    assert.ok(frame.tasksAt <= frame.now && task.suspectedSince <= frame.now);
    assert.match(task.logEpoch, /^[0-9a-f]{32}$/);
    assert.match(task.approvalProbeKey, /^[0-9a-f]{32}$/);
    assert.ok(task.logOffset > 0);
    s.append('response_item', { type: 'function_call_output', call_id: 'private-call', output: 'private-result' });
    await service.refresh();
    const cleared = await waitFor(() => s.frames.flatMap(item => item.tasks || []).find(item =>
        item.logEpoch === task.logEpoch && item.logOffset > task.logOffset && !item.suspectedCount));
    assert.ok(!cleared.suspectedSince);
    assert.ok(!Object.hasOwn(cleared, 'approvalProbeKey'));
    assert.doesNotMatch(JSON.stringify(s.frames), /private|request_permissions|"kind":"approval"/);
});

test('SSH disables the approval probe as soon as a hook is installed or its state is unknown', async t => {
    const s = fixture(t);
    const service = await s.start();
    s.begin();
    s.append('turn_context', { turn_id: s.turnId, approval_policy: 'on-request', approvals_reviewer: 'user' });
    s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'private-shell-id',
        arguments: JSON.stringify({ cmd: 'private-command' }) });
    await service.refresh();
    const first = await waitFor(() => s.frames.find(frame => frame.tasks?.[0]?.approvalProbeKey));
    const key = first.tasks[0].approvalProbeKey;
    assert.match(key, /^[0-9a-f]{32}$/);
    assert.equal(first.tasks[0].suspectedCount, 0);
    async function refreshHooks() {
        const start = s.frames.length;
        service.heartbeat();
        return waitFor(() => s.frames.slice(start).find(frame => frame.tasks?.length));
    }
    const hook = () => hookState(service.directory, '/usr/bin/python3');
    assert.equal(hook().change(false).ok, true);
    assert.ok(!Object.hasOwn((await refreshHooks()).tasks[0], 'approvalProbeKey'));
    assert.equal(hook().change(true).ok, true);
    assert.equal((await refreshHooks()).tasks[0].approvalProbeKey, key);
    fs.writeFileSync(path.join(s.home, 'hooks.json'), '{');
    const invalid = await refreshHooks();
    assert.equal(invalid.approval, 'unknown');
    assert.ok(!Object.hasOwn(invalid.tasks[0], 'approvalProbeKey'));
    assert.doesNotMatch(JSON.stringify(s.frames), /private|exec_command|"kind":"approval"/);
});

test('SSH hook backs up and preserves existing TOML or JSON settings and rejects concurrent edits', t => {
    for (const [name, original] of [
        ['config.toml', 'model = "example"\n[hooks]\nStop = []'],
        ['hooks.json', '{"hooks":{"Stop":[]}}']
    ]) {
        const s = fixture(t);
        const { directory } = source(s.home, ['/srv/demo']);
        const file = path.join(s.home, name);
        const state = () => hookState(directory, '/usr/bin/python3');
        fs.writeFileSync(file, original);
        assert.equal(state().change(false).ok, true);
        assert.equal(state().status, 'installed');
        assert.equal(state().change(false).ok, true);
        assert.equal(fs.readdirSync(s.home).filter(entry => entry.endsWith('.bak')).length, 1);
        const installed = state();
        fs.appendFileSync(file, '\n');
        assert.equal(installed.change(true).ok, false);
        assert.equal(state().change(true).ok, true);
        const restored = fs.readFileSync(file, 'utf8');
        if (name.endsWith('json')) assert.deepEqual(JSON.parse(restored), JSON.parse(original));
        else assert.equal(restored, original + '\n');
    }
});

test('SSH consent rejects modified scripts, ambiguous or redirected commands and stale removal', async t => {
    const { home } = fixture(t);
    const { directory } = source(home, ['/srv/demo']);
    const state = () => hookState(directory, '/usr/bin/python3');
    assert.ok(state().change(false).ok);
    assert.equal(state().managed, true);
    const script = path.join(directory, 'approval.py');
    fs.appendFileSync(script, '# edited');
    await assert.rejects(state().reviewApproval(null, home, 'trust', () => true), { code: 'hookInvalid' });
    assert.equal(state().change(false).ok, false);
    const file = state().file;
    const original = JSON.parse(fs.readFileSync(file));
    const [entry] = original.hooks.PermissionRequest;
    const update = hooks => fs.writeFileSync(file, JSON.stringify({ hooks: { PermissionRequest: hooks } }));
    update([entry, entry]);
    assert.equal(state().managed, false);
    assert.equal(state().change(true).ok, false);
    update([entry, { hooks: [] }]);
    assert.throws(() => state().change(true), { code: 'hookInvalid' });
    entry.hooks[0].command = 'echo extra && ' + entry.hooks[0].command;
    update([entry]);
    assert.equal(state().managed, false);
    assert.equal(state().change(true).ok, false);
});

test('SSH approvals remain pending for ambiguous concurrent tools', () => {
    const threadId = randomUUID();
    const turnId = randomUUID();
    const record = { threadId, turnHash: digest(turnId), toolHash: digest('Bash') };
    const task = { threadId, turnId, running: true, tools: [{ name: 'exec_command', done: true }] };
    assert.deepEqual(pendingApprovals(task, [record]), []);
    task.tools.push({ name: 'exec_command', done: false });
    assert.deepEqual(pendingApprovals(task, [record]), [record]);
    task.running = false;
    assert.deepEqual(pendingApprovals(task, [record]), []);
});

test('SSH retires only the matching approval on execution start while the shell keeps running', async t => {
    const s = fixture(t);
    const service = await s.start();
    assert.equal(hookState(service.directory, '/usr/bin/python3').change(false).ok, true);
    s.begin();
    for (const [id, name] of [['first', 'exec_command'], ['second', 'exec_command'], ['edit', 'apply_patch']]) {
        s.append('response_item', { type: 'function_call', name, call_id: id });
        const request = { threadId: s.threadId, turnHash: digest(s.turnId), callHash: digest(id),
            toolHash: digest(name), at: Date.now() };
        fs.writeFileSync(path.join(service.directory, 'approvals', randomUUID() + '.json'), JSON.stringify(request));
    }
    assert.equal((await s.current()).approvalIds.length, 3);
    const status = hookState(service.directory).status;
    assert.equal(service.handshake().approval, status === 'installed' ? 'verified' : status);
    assert.ok(service.handshake().lastHookAt);
    s.append('event_msg', { type: 'exec_command_begin', call_id: 'first' });
    s.append('event_msg', { type: 'exec_command_begin', call_id: 'first' });
    s.append('event_msg', { type: 'patch_apply_begin', call_id: 'edit' });
    const active = await s.current();
    assert.deepEqual(active.approvalIds, [digest(JSON.stringify([s.threadId, digest(s.turnId), digest('second')]))]);
    s.append('event_msg', { type: 'exec_command_end', call_id: 'second' });
    const remaining = await s.current();
    assert.deepEqual(remaining.approvalIds, []);
    s.append('event_msg', { type: 'exec_command_end', call_id: 'first' });
    assert.deepEqual((await s.current()).approvalIds, []);
});

test('a late SSH tool result resolves an evicted approval before and after restart', async t => {
    const s = fixture(t);
    const service = await s.start();
    assert.equal(hookState(service.directory, '/usr/bin/python3').change(false).ok, true);
    s.begin();
    s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'original' });
    const request = { threadId: s.threadId, turnHash: digest(s.turnId), callHash: digest('original'),
        toolHash: digest('Bash'), at: Date.now() };
    fs.writeFileSync(path.join(service.directory, 'approvals', randomUUID() + '.json'), JSON.stringify(request));
    for (let i = 1; i <= 65; i++) {
        s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'sibling-' + i });
        if (i >= 63) assert.equal((await s.current()).approvalIds.length, 1);
    }
    s.append('response_item', { type: 'function_call_output', call_id: 'original', output: 'private' });
    assert.equal((await s.current()).approvalIds.length, 0);
    const next = await s.start();
    const restored = await waitFor(() => s.frames.find(frame => frame.token === next.token && frame.tasks?.length));
    assert.deepEqual(restored.tasks[0].approvalIds, []);
    assert.doesNotMatch(JSON.stringify(s.frames), /original|private|pendingTools|resolvedTools|sibling-/);
});

test('an active SSH monitor still expires old approval records after hook removal', async t => {
    const s = fixture(t);
    const service = await s.start();
    const state = () => hookState(service.directory, '/usr/bin/python3');
    assert.equal(state().change(false).ok, true);
    assert.equal(state().change(true).ok, true);
    const dir = path.join(service.directory, 'approvals');
    const file = () => path.join(dir, randomUUID() + '.json');
    const expired = file(), recent = file();
    const old = JSON.stringify({ threadId: s.threadId, at: Date.now() - 86400001 });
    fs.writeFileSync(expired, old);
    fs.writeFileSync(recent, JSON.stringify({ threadId: s.threadId, at: Date.now() }));
    service.heartbeat();
    assert.equal(fs.existsSync(expired), false);
    assert.equal(fs.existsSync(recent), true);
    assert.equal(service.handshake().lastHookAt, undefined);
    service.dispose();
    fs.writeFileSync(expired, old);
    const next = await s.start();
    assert.equal(fs.existsSync(expired), false);
    assert.equal(fs.existsSync(recent), true);
    assert.equal(next.handshake().lastHookAt, undefined);
});

test('an exact approval stays resolved past the 64-tool window and a collector restart', async t => {
    const s = fixture(t);
    const service = await s.start();
    const directory = service.directory;
    assert.equal(hookState(directory, '/usr/bin/python3').change(false).ok, true);
    s.begin();
    s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'original' });
    await service.refresh();
    const request = { threadId: s.threadId, turnHash: digest(s.turnId), callHash: digest('original'),
        toolHash: digest('Bash'), at: Date.now() };
    fs.writeFileSync(path.join(directory, 'approvals', randomUUID() + '.json'), JSON.stringify(request));
    service.heartbeat();
    await waitFor(() => s.frames.some(frame => frame.tasks?.[0]?.approvalIds.length === 1));
    s.append('response_item', { type: 'function_call_output', call_id: 'original', output: 'finished' });
    for (let i = 0; i < 100; i++) {
        s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'later-' + i });
    }
    await service.refresh();
    service.heartbeat();
    const latest = await waitFor(() => s.frames.findLast(frame => frame.tasks?.[0]?.logOffset ===
        fs.statSync(path.join(s.home, 'sessions', 'rollout-test-' + s.threadId + '.jsonl')).size));
    assert.deepEqual(latest.tasks[0].approvalIds, []);
    const restarted = await s.start();
    const restored = await waitFor(() => s.frames.find(frame => frame.token === restarted.token && frame.tasks?.length));
    assert.deepEqual(restored.tasks[0].approvalIds, []);
    assert.doesNotMatch(JSON.stringify(s.frames), /original|resolvedTools|later-/);
});

test('1.5.4 observer remains recognized and removable without rewriting its trusted script', t => {
    const { home } = fixture(t);
    const { directory } = source(home, ['/srv/demo']);
    const state = () => hookState(directory, '/usr/bin/python3');
    assert.equal(state().change(false).ok, true);
    const script = path.join(directory, 'approval.py');
    const original = fs.readFileSync(script, 'utf8').replace(/    limit = 1024 \* 1024[\s\S]*?    payload = json.loads\(data\)/,
        '    payload = json.loads(sys.stdin.buffer.read(1024 * 1024))');
    fs.writeFileSync(script, original);
    assert.equal(state().status, 'installed');
    assert.equal(state().change(false).ok, true);
    assert.equal(fs.readFileSync(script, 'utf8'), original);
    assert.equal(state().change(true).ok, true);
    assert.equal(fs.existsSync(script), false);
});

test('a resolved approval stays resolved when the next shell starts, including after a restart', () => {
    const threadId = randomUUID();
    const turnId = randomUUID();
    const first = { id: 'a', name: 'exec_command', at: 100, done: true, doneAt: 130 };
    const second = { id: 'b', name: 'exec_command', at: 160, done: false };
    const task = { threadId, turnId, running: true, tools: [first, second] };
    const old = { threadId, turnHash: digest(turnId), toolHash: digest('Bash'), at: 105, id: randomUUID() };
    const active = { ...old, id: randomUUID(), at: 161 };
    assert.deepEqual(pendingApprovals({ ...task, tools: [first] }, [{ ...old, at: 140 }]), []);
    assert.deepEqual(pendingApprovals({ ...task, tools: [] }, [active]), [active]);
    assert.deepEqual(pendingApprovals(task, [old, active]), [active]);
    const exact = { ...active, callHash: digest(second.id) };
    const duplicate = { ...exact, id: randomUUID() };
    const results = pendingApprovals(task, [old, exact, duplicate]);
    assert.equal(results.length, 1);
    assert.equal(results[0].id, pendingApprovals(task, [duplicate])[0].id);
    second.done = true;
    second.doneAt = 200;
    assert.deepEqual(pendingApprovals(task, [old, active, exact, duplicate]), []);
});

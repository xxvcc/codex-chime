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
    async function start() {
        service?.dispose();
        service = createCollector({
            home, clientId, token: randomUUID(), folders, codex: true, enabled: true,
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
    function begin(cwd = '/srv/api/Sub/hidden', id = threadId) {
        append('session_meta', { source: 'vscode', id, cwd }, id);
        append('event_msg', { type: 'task_started', turn_id: turnId }, id);
    }
    t.after(() => {
        service?.dispose();
        fs.rmSync(home, { force: true, recursive: true, maxRetries: 3 });
    });
    return { home, frames, start, append, begin, threadId, turnId, disconnect() { connected = false; },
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

test('SSH tracks command execution and cross-turn pending questions without sending text', async t => {
    const s = fixture(t);
    const service = await s.start();
    s.begin();
    s.append('response_item', { type: 'function_call', name: 'exec_command', call_id: 'shell123', arguments: 'private' });
    await service.refresh();
    await waitFor(() => s.frames.some(frame => frame.tasks?.[0]?.longCommand));
    s.append('response_item', { type: 'function_call_output', call_id: 'shell123', output: 'private' });
    s.append('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'private-question' });
    s.append('event_msg', { type: 'task_complete', turn_id: s.turnId });
    await service.refresh();
    const question = await waitFor(() => s.frames.find(frame => frame.events.some(item => item.kind === 'question')));
    assert.equal(question.tasks[0].longCommand, false);
    assert.equal(question.events[0].callId, question.tasks[0].questionIds[0]);
    assert.doesNotMatch(JSON.stringify(s.frames), /private|shell123|exec_command|"kind":"complete"/);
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

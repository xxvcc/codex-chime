'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const runtime = require('../remote/runtime');
const { save } = require('../remote/storage');
const { start } = require('../remote/worker');

async function waitFor(check) {
    for (let attempt = 0; attempt < 160; attempt++) {
        const result = check();
        if (result) return result;
        await delay(25);
    }
    assert.fail('Worker response timed out');
}

async function fixture(t, overrides = {}, executable) {
    const root = process.platform === 'win32' ? os.tmpdir() : '/tmp';
    const dir = path.join(root, 'codex-chime-' + randomUUID());
    fs.mkdirSync(dir, { mode: 0o700 });
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-home-'));
    const logs = path.join(home, 'sessions');
    fs.mkdirSync(logs);
    const token = randomUUID();
    const options = { clientId: randomUUID(), windowId: randomUUID(), folders: ['/srv/project'], home, token, ...overrides };
    t.mock.method(runtime, 'discoverCodex', async () => executable);
    const channel = path.join(home, 'Codex.log');
    t.mock.method(runtime, 'discoverTurnLogs', () => [{ file: channel }]);
    const access = fs.accessSync;
    t.mock.method(fs, 'accessSync', (name, mode) => {
        if (name !== '/usr/bin/python3') access(name, mode);
    });
    const file = name => path.join(dir, name);
    const read = name => fs.existsSync(file(name)) && JSON.parse(fs.readFileSync(file(name), 'utf8'));
    const write = (name, value = {}) => save(file(name), JSON.stringify({ token, ...value }));
    write('lease.json', { at: 1 });
    const worker = await start(dir, options);
    t.after(async () => {
        worker.dispose();
        await fs.promises.rm(home, { force: true, recursive: true, maxRetries: 5 });
    });
    async function request(action, properties) {
        const id = randomUUID();
        write('request-' + id + '.json', { action, ...properties });
        return waitFor(() => read('response-' + id + '.json'));
    }
    return { dir, file, read, write, logs, channel, home, request, token };
}

test('the worker exports scoped metadata and only a matching acknowledgment releases the next frame', async t => {
    const { dir, logs, channel, read, write, request, token } = await fixture(t);
    const hello = read('hello.json');
    assert.ok(hello.supportsConsent && hello.supportsHookTrust && hello.roots.length === 1);
    const first = await waitFor(() => read('frame.json'));
    assert.equal(first.token, token);
    assert.equal(hello.vscodeOnly, true);
    assert.equal(first.vscodeOnly, true);
    assert.equal(hello.turnVerified, true);
    assert.equal(first.turnVerified, true);
    write('ack.json', { token: randomUUID(), seq: first.seq });
    const thread = randomUUID();
    const turn = randomUUID();
    const now = new Date();
    const start = new Date(now.valueOf() - 50 - now.getTimezoneOffset() * 60000).toISOString().slice(0, 23).replace('T', ' ');
    const prefix = start + ' [info] [extension-app-server-manager] Reasoning summary ';
    fs.writeFileSync(channel, prefix + 'turn-start config resolved cloudFollowUp=false conversationId=' + thread + '\n' +
        prefix + 'item completed itemId=1 summary=private summaryPartCount=1 threadId=' + thread + ' turnId=' + turn + '\n');
    const rows = [
        ['session_meta', { source: 'vscode', originator: 'codex_vscode', id: thread, cwd: '/srv/project/private' }],
        ['event_msg', { type: 'task_started', turn_id: turn }],
        ['event_msg', { type: 'task_complete', turn_id: turn, last_agent_message: 'private-answer' }]
    ].map(([type, payload]) => JSON.stringify({ type, timestamp: now.toISOString(), payload }));
    fs.writeFileSync(path.join(logs, 'rollout-test-' + thread + '.jsonl'), rows.join('\n') + '\n');
    assert.equal((await request('test')).ok, true);
    write('ack.json', { seq: first.seq + 1 });
    await delay(300);
    assert.equal(read('frame.json').seq, first.seq);
    write('ack.json', { seq: first.seq });
    const complete = await waitFor(() => {
        const frame = read('frame.json');
        if (frame.seq > first.seq) write('ack.json', { seq: frame.seq });
        return frame.events.some(event => event.kind === 'complete') && frame;
    });
    assert.doesNotMatch(JSON.stringify([hello, complete]), /private|srv\/project|rollout-test|Codex\.log|summary/);
    assert.equal(complete.events.at(-1).projectKey, hello.roots[0]);
    write('stop.json');
    await waitFor(() => !fs.existsSync(dir));
    assert.ok(fs.existsSync(logs));
});

test('remote hook changes require a one-use review and a fresh configuration', async t => {
    const { home, request, write } = await fixture(t);
    const hooks = path.join(home, 'hooks.json');
    assert.equal((await request('installHook')).ok, false);
    const review = await request('prepare', { operation: 'installHook' });
    assert.equal(review.sourcePath, hooks);
    assert.ok(review.reviewId && !fs.existsSync(hooks));
    assert.equal((await request('commit', { reviewId: randomUUID() })).ok, false);
    assert.equal((await request('cancel', { reviewId: review.reviewId })).ok, true);
    assert.equal((await request('commit', { reviewId: review.reviewId })).ok, false);
    assert.equal(fs.existsSync(hooks), false);
    const stale = await request('prepare', { operation: 'installHook' });
    fs.writeFileSync(hooks, '{"hooks":{"Stop":[]}}');
    assert.equal((await request('commit', { reviewId: stale.reviewId })).ok, false);
    assert.equal(fs.readFileSync(hooks, 'utf8'), '{"hooks":{"Stop":[]}}');
    const install = await request('prepare', { operation: 'installHook' });
    write('request-' + randomUUID() + '.json', { token: randomUUID(), action: 'commit', reviewId: install.reviewId });
    await delay(300);
    assert.equal(fs.readFileSync(hooks, 'utf8'), '{"hooks":{"Stop":[]}}');
    assert.equal((await request('commit', { reviewId: install.reviewId })).ok, true);
    assert.equal((await request('commit', { reviewId: install.reviewId })).ok, false);
    assert.equal(JSON.parse(fs.readFileSync(hooks)).hooks.PermissionRequest.length, 1);
    assert.equal((await request('checkTrust')).trust, 'codexMissing');
    assert.deepEqual(await request('prepare', { operation: 'trustHook' }), { ok: false, reason: 'codexMissing' });
    const remove = await request('prepare', { operation: 'removeHook' });
    assert.equal((await request('commit', { reviewId: remove.reviewId })).ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(hooks)), { hooks: { Stop: [] } });
});

test('the worker keeps hook trust capabilities in memory and writes only after confirmation', async t => {
    const { request, home } = await fixture(t, {}, 'mock-codex');
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, 'approval_policy = "on-request"\n');
    const sourcePath = path.join(home, 'hooks.json');
    const currentHash = 'sha256:' + 'a'.repeat(64);
    let trustStatus = 'untrusted';
    const writes = [];
    t.mock.method(childProcess, 'spawn', (executable, args, options) => {
        assert.equal(executable, 'mock-codex');
        assert.equal(options.env.CODEX_HOME, home);
        const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, kill() {}
        });
        child.stdin.on('data', line => {
            const { method, id, params } = JSON.parse(line);
            if (method === 'initialized') return;
            let result = {};
            if (method === 'hooks/list') {
                const command = JSON.parse(fs.readFileSync(sourcePath)).hooks.PermissionRequest[0].hooks[0].command;
                const hook = {
                    sourcePath, command, currentHash, trustStatus, key: sourcePath + ':permission_request:0:0',
                    handlerType: 'command', eventName: 'permissionRequest', enabled: true,
                    source: 'user', isManaged: false, async: true, timeoutSec: 3
                };
                result = { data: [{ hooks: [hook] }] };
            }
            if (method === 'config/read') result = { layers: [{ name: { type: 'user', file }, version: 'current' }] };
            if (method === 'config/batchWrite') {
                writes.push(params.edits[0].value);
                trustStatus = params.edits[0].value === currentHash ? 'trusted' : 'untrusted';
                result = { status: 'ok', version: 'next', filePath: file };
            }
            child.stdout.write(JSON.stringify({ id, result }) + '\n');
        });
        return child;
    });
    const install = await request('prepare', { operation: 'installHook' });
    assert.ok((await request('commit', { reviewId: install.reviewId })).ok);
    const review = await request('prepare', { operation: 'trustHook' });
    assert.equal(review.sourcePath, sourcePath);
    assert.match(review.command, /approval\.py/);
    assert.equal(review.timeoutSec, 3);
    assert.doesNotMatch(JSON.stringify(review), /sha256|permission_request:|approval_policy/);
    assert.deepEqual(writes, []);
    assert.deepEqual(await request('commit', { reviewId: review.reviewId }), { ok: true, trust: 'trusted' });
    const revoke = await request('prepare', { operation: 'revokeHook' });
    assert.deepEqual(writes, [currentHash]);
    assert.deepEqual(await request('commit', { reviewId: revoke.reviewId }), { ok: true, trust: 'untrusted' });
    assert.deepEqual(writes, [currentHash, null]);
});

test('a stale lease and foreign stop message cannot change the lifetime of a session', async t => {
    const now = Date.now();
    let elapsed = 0;
    t.mock.method(Date, 'now', () => now + elapsed);
    const { dir, home, request, write } = await fixture(t);
    write('stop.json', { token: randomUUID() });
    assert.ok((await request('test')).ok);
    elapsed = 30000;
    write('lease.json', { at: now + 86400000 });
    assert.ok((await request('test')).ok);
    elapsed = 50000;
    assert.ok((await request('test')).ok);
    elapsed = 75001;
    await waitFor(() => !fs.existsSync(dir));
    assert.ok(fs.existsSync(path.join(home, 'codex-chime-remote', 'source.json')));
});

test('the worker refuses an unsafe target and redacts startup errors', async t => {
    const { file, home } = await fixture(t, { home: 'private-relative-path' });
    assert.equal(fs.readFileSync(file('failure'), 'utf8'), 'storage');
    await assert.rejects(start(home, {}), /Invalid session directory/);
    assert.ok(fs.existsSync(home));
});

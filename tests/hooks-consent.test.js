'use strict';

const { confirmHook } = require('../consent');

const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parse } = require('smol-toml');
const { reviewHook } = require('../hooks');
const { inspect, install, uninstall, reviewApproval, checkTrust } = require('../integration');

const extension = path.resolve(__dirname, '..');
const hash = 'sha256:' + 'a'.repeat(64);
const original = 'approval_policy = "on-request"\r\n# keep this comment\r\n';

function fixture(t, prefix = 'chime-test-') {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(home, { force: true, recursive: true }));
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, original);
    const hook = {
        handlerType: 'command', eventName: 'permissionRequest', async: true, timeoutSec: 5, command: 'test',
        enabled: true, source: 'user', isManaged: false, trustStatus: 'untrusted', currentHash: hash,
        sourcePath: file, key: file + ':permission_request:0:0'
    };
    const opts = {
        executable: 'mock-codex', home, cwd: home, sourcePath: file, command: hook.command,
        action: 'trust', validate: () => true
    };
    const layer = { name: { type: 'user', file }, config: {}, version: 'before' };
    const server = { hook, hooks: [hook], writes: [], layer };
    t.mock.method(childProcess, 'spawn', () => {
        const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, kill() {}
        });
        child.stdin.on('data', line => {
            const { method, id, params } = JSON.parse(line);
            if (method === 'initialized') return;
            let result = {};
            if (method === 'hooks/list') result = { data: [{ hooks: server.hooks, errors: [] }] };
            if (method === 'config/read') result = { layers: [layer] };
            if (method === 'config/batchWrite') {
                server.writes.push(params);
                if (server.conflict) {
                    child.stdout.write(JSON.stringify({ id, error: { message: 'private config text' } }) + '\n');
                    return;
                }
                if (!server.verificationFails) hook.trustStatus = params.edits[0].value === hash ? 'trusted' : 'untrusted';
                result = { status: 'ok', version: 'after', filePath: file };
            }
            child.stdout.write(JSON.stringify({ id, result }) + '\n');
        });
        return child;
    });
    return { home, file, opts, hook, server };
}

test('review is read-only until consumed once, with a backup and one version-checked trust field', async t => {
    const { home, file, opts, hook, server } = fixture(t);
    const review = await reviewHook(opts);
    assert.equal(review.sourcePath, file);
    assert.equal(review.timeoutSec, 5);
    assert.deepEqual(fs.readdirSync(home), ['config.toml']);
    assert.equal(server.writes.length, 0);
    assert.equal(await review.commit(), 'trusted');
    await assert.rejects(review.commit(), { code: 'hookChanged' });
    const keyPath = 'hooks.state.' + JSON.stringify(hook.key) + '.trusted_hash';
    assert.deepEqual(server.writes, [{
        edits: [{ keyPath, value: hash, mergeStrategy: 'replace' }], expectedVersion: 'before', reloadUserConfig: true
    }]);
    const backup = fs.readdirSync(home).find(name => name.includes('.bak-chime-'));
    assert.equal(fs.readFileSync(path.join(home, backup), 'utf8'), original);
    const revoke = await reviewHook({ ...opts, action: 'revoke' });
    assert.equal(await revoke.commit(), 'untrusted');
    assert.deepEqual(server.writes[1].edits, [{ keyPath, value: null, mergeStrategy: 'replace' }]);
});

test('reject ambiguous, disabled, non-user, unsigned or unexpected command declarations', async t => {
    const { opts, hook, server } = fixture(t);
    for (const changed of [
        { handlerType: 'prompt' }, { source: 'project' }, { command: 'other' }, { enabled: false },
        { async: false }, { matcher: '*' }, { isManaged: true }, { eventName: 'preToolUse' },
        { currentHash: 'unusable' }, { sourcePath: path.join(opts.home, 'hooks.json') },
        { key: hook.key + '.other' }, { environmentId: 'env' }, { pluginId: 'plugin' }
    ]) {
        server.hooks = [{ ...hook, ...changed }];
        await assert.rejects(reviewHook(opts), { code: 'hookInvalid' });
    }
    server.hooks = [hook, hook];
    await assert.rejects(reviewHook(opts), { code: 'hookInvalid' });
    assert.equal(server.writes.length, 0);
});

test('intervening changes to either config file, server metadata or runtime cancel the reviewed grant', async t => {
    const { home, file, opts, hook, server } = fixture(t);
    for (const change of [
        () => fs.appendFileSync(file, '# concurrent edit\n'),
        () => fs.writeFileSync(path.join(home, 'hooks.json'), '{}'),
        () => { hook.timeoutSec++; },
        () => { opts.validate = () => false; }
    ]) {
        const review = await reviewHook({ ...opts, validate: () => opts.validate() });
        change();
        await assert.rejects(review.commit(), { code: 'hookChanged' });
    }
    assert.equal(server.writes.length, 0);
});

test('Codex version conflicts stay private and failed verification only rolls back a grant', async t => {
    const { opts, server, hook } = fixture(t);
    server.conflict = true;
    const first = await reviewHook(opts);
    await assert.rejects(first.commit(), { code: 'hookWriteFailed', message: 'hookWriteFailed' });
    server.conflict = false;
    server.verificationFails = true;
    hook.trustStatus = 'modified';
    const oldHash = 'sha256:' + 'b'.repeat(64);
    server.layer.config = { hooks: { state: { [hook.key]: { trusted_hash: oldHash } } } };
    const second = await reviewHook(opts);
    await assert.rejects(second.commit(), { code: 'hookVerifyFailed' });
    assert.equal(server.writes.length, 3);
    assert.equal(server.writes[2].expectedVersion, 'after');
    assert.equal(server.writes[2].edits[0].value, oldHash);
    hook.trustStatus = 'trusted';
    const revoke = await reviewHook({ ...opts, action: 'revoke' });
    await assert.rejects(revoke.commit(), { code: 'hookVerifyFailed' });
    assert.equal(server.writes.length, 4);
    assert.equal(server.writes[3].edits[0].value, null);
});

function local(t) {
    const f = fixture(t);
    const connection = install(f.home, extension, { approvalOnly: true });
    const windows = process.platform === 'win32';
    const platform = (windows ? 'windows-' : 'linux-') + (process.arch === 'arm64' ? 'aarch64' : 'x86_64');
    const bin = path.join(f.home, 'bin', platform);
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, windows ? 'codex.exe' : 'codex'), '');
    const codex = { extensionUri: { scheme: 'file' }, extensionPath: f.home };
    f.hook.command = parse(fs.readFileSync(f.file, 'utf8')).hooks.PermissionRequest[0].hooks[0].command;
    return { ...f, connection, codex };
}

test('local grants revalidate the packaged runtime, including auxiliary scripts and sounds', async t => {
    const { home, hook, connection, codex, server } = local(t);
    const grant = await reviewApproval(codex, extension, home, 'trust');
    const runtime = path.dirname(connection.script);
    fs.appendFileSync(path.join(runtime, 'chime-events.ps1'), '# modified\n');
    await assert.rejects(grant.commit(), { code: 'hookChanged' });
    await assert.rejects(reviewApproval(codex, extension, home, 'trust'), { code: 'hookInvalid' });
    assert.throws(() => install(home, extension, { approvalOnly: true }));
    assert.equal(server.writes.length, 0);
    fs.unlinkSync(path.join(runtime, 'sounds', 'glass.wav'));
    hook.trustStatus = 'trusted';
    const missing = inspect(home);
    assert.equal(missing.script, null);
    assert.equal(missing.approvalManaged, true);
    assert.deepEqual(await checkTrust(codex, extension, home, missing), { approval: 'trusted' });
    const revoke = await reviewApproval(codex, extension, home, 'revoke');
    assert.equal(await revoke.commit(), 'untrusted');
});

test('missing bundled assets prevent a new grant but never prevent revocation', async t => {
    const { home, codex, server, hook } = local(t);
    const incomplete = path.join(home, 'missing-package');
    assert.equal(inspect(home, incomplete).bundledMissing, true);
    await assert.rejects(reviewApproval(codex, incomplete, home, 'trust'), { code: 'hookInvalid' });
    assert.equal(server.writes.length, 0);
    hook.trustStatus = 'trusted';
    const revoke = await reviewApproval(codex, incomplete, home, 'revoke');
    assert.equal(await revoke.commit(), 'untrusted');
});

test('local grants reject expansion in paths and modified commands', async t => {
    const { home, file, server } = fixture(t, 'chime-%TEMP%-');
    install(home, extension, { approvalOnly: true });
    await assert.rejects(reviewApproval(undefined, extension, home, 'trust'), { code: 'hookInvalid' });
    const config = fs.readFileSync(file, 'utf8').replace('command = "', 'command = "other ');
    fs.writeFileSync(file, config);
    assert.equal(inspect(home).approvalManaged, false);
    await assert.rejects(reviewApproval(undefined, extension, home, 'revoke'), { code: 'hookInvalid' });
    assert.equal(server.writes.length, 0);
});

test('removal handles Codex moving the last comment, preserves state and requires explicit revocation', t => {
    const { home, file, hook } = fixture(t);
    install(home, extension, { approvalOnly: true });
    const state = '[hooks.state.' + JSON.stringify(hook.key) + ']\n';
    const trusted = 'trusted_hash = "' + hash + '"\n';
    const edited = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
        .replace('# End Codex Chime approval', '\n' + state + trusted + '# End Codex Chime approval');
    fs.writeFileSync(file, edited);
    assert.equal(inspect(home).approvalManaged, true);
    assert.throws(() => uninstall(home), { code: 'revokeFirst' });
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
    fs.writeFileSync(file, edited.replace(trusted, ''));
    assert.equal(uninstall(home).optional, true);
    const restored = fs.readFileSync(file, 'utf8');
    assert.ok(restored.includes(state));
    assert.ok(restored.startsWith(original.replaceAll('\r\n', '\n')));
    assert.doesNotMatch(restored, /Codex Chime/);
});

test('a native consent dialog binds command, host, reload choice and live workspace to the commit', async () => {
    for (const remote of [true, false]) {
        let online = true;
        let commits = 0;
        let choice;
        const review = { command: 'synthetic-script', sourcePath: '/test/config.toml',
            action: 'trust', timeoutSec: 5, commit: async () => { commits++; return 'trusted'; } };
        const api = { workspace: { isTrusted: true }, window: {
            async showWarningMessage(title, { modal, detail }, now, later) {
                assert.equal(modal, true);
                assert.ok(detail.includes(remote ? 'Linux SSH' : 'Windows'));
                assert.ok(detail.includes(review.sourcePath) && detail.includes(review.command));
                if (choice === 'disconnect') online = false;
                if (choice) return choice === 'later' ? later : now;
            }
        } };
        const run = () => confirmHook(api, review, { remote, en: !remote, connected: () => online });
        assert.equal((await run()).ok, false);
        choice = 'disconnect';
        assert.equal((await run()).ok, false);
        assert.equal(commits, 0);
        online = true;
        choice = 'later';
        assert.equal((await run()).reload, false);
        choice = 'now';
        assert.equal((await run()).reload, true);
        assert.equal(commits, 2);
    }
});

test('removal refuses to shift a later permission hook to a different trust key', t => {
    const { home, file } = fixture(t);
    install(home, extension, { approvalOnly: true });
    fs.appendFileSync(file, '[[hooks.PermissionRequest]]\n[[hooks.PermissionRequest.hooks]]\n' +
        'type = "command"\ncommand = "other"\n');
    const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => uninstall(home), { code: 'hookInvalid' });
    assert.equal(fs.readFileSync(file, 'utf8'), before);
});

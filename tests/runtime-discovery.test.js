'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { bootstrapShell } = require('../remote/runtime');

// Exercise Linux discovery from Windows without reading any real profiles or
// starting a server. Only paths in this virtual installation are usable.
function installation({ custom = false, arch = 'x64' } = {}) {
    const home = '/home/test';
    const root = custom ? '/opt/custom VS Code' : home + '/.vscode-server';
    const server = root + '/cli/servers/Stable-' + 'a'.repeat(40) + '/server';
    const node = custom ? server + '/node' : '/usr/bin/node';
    const folder = root + '/extensions/openai.chatgpt-26.1209.41427-linux-' + arch;
    const executable = folder + '/bin/linux-' + (arch === 'arm64' ? 'aarch64' : 'x86_64') + '/codex';
    const entry = {
        identifier: { id: 'openai.chatgpt' }, relativeLocation: path.posix.basename(folder),
        location: { scheme: 'file', path: folder }
    };
    const manifest = { publisher: 'openai', name: 'chatgpt', version: '26.1209.41427' };
    const index = [entry];
    const cli = server + '/bin/code-server';
    const files = new Map([
        [node, ''], [cli, ''], [server + '/out/server-main.js', ''],
        [root + '/extensions/extensions.json', index], [folder + '/package.json', manifest], [executable, '']
    ]);
    const permissions = new Map();
    const calls = [];
    const env = {};
    const fixture = { root, env, files, folder, executable, entry, manifest, index, cli, calls, permissions, location: folder };
    const modules = {
        'node:os': { userInfo: () => ({ homedir: home }) },
        'node:path': path.posix,
        'node:child_process': {
            execFile(file, args, options, done) {
                calls.push({ file, args, options });
                done(null, { stdout: fixture.location + '\n' });
            }
        },
        'node:fs': {
            readdirSync(dir) {
                return [...new Set([...files.keys()].filter(file => file.startsWith(dir + '/'))
                    .map(file => file.slice(dir.length + 1).split('/')[0]))];
            },
            lstatSync(file) {
                return { uid: 1000, mode: 0o755, isFile: () => files.has(file),
                    isDirectory: () => !files.has(file), ...permissions.get(file) };
            },
            statSync: () => ({ size: 512 }),
            readFileSync: file => JSON.stringify(files.get(file)),
            constants: fs.constants,
            accessSync: file => assert.ok(files.has(file))
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve('../remote/runtime'), 'utf8'), {
        module, require: name => modules[name] || require(name),
        process: { platform: 'linux', arch, execPath: node, env, getuid: () => 1000 }
    });
    return { ...module.exports, fixture };
}

test('the built-in collector only discovers Codex logs under its own Linux server', () => {
    const { discoverTurnLogs, extensionTurnLogs, fixture } = installation({ custom: true });
    const { files, root, permissions } = fixture;
    const one = root + '/data/logs/20261223T192055/exthost1';
    const two = root + '/data/logs/20261224T093155/exthost2';
    const codex = '/openai.chatgpt/Codex.log';
    const window = one + '/Longlan.codex-chime-remote';
    const found = () => [...discoverTurnLogs()].map(item => item.file);
    assert.deepEqual(found(), []);
    files.set(one + codex, '');
    files.set(two + codex, '');
    files.set('/home/test/.vscode-server/data/logs/20261224T220000/exthost1' + codex, '');
    files.set(one + '/other/Codex.log', '');
    files.set(one + '/openai.chatgpt/Codex.log.1', '');
    files.set(root + '/data/logs/recent/exthost1' + codex, '');
    files.set(root + '/data/logs/20261224T100000/window1/exthost' + codex, '');
    assert.deepEqual(found(), [two + codex, one + codex]);
    assert.deepEqual([...extensionTurnLogs(window)].map(item => item.file), [one + codex]);
    assert.equal(extensionTurnLogs().length, 0);
    for (const [file, change] of [
        [one, { isDirectory: () => false }],
        [one + '/openai.chatgpt', { mode: 0o777 }],
        [one + codex, { uid: 1234 }],
        [one + codex, { isFile: () => false }]
    ]) {
        permissions.set(file, change);
        assert.deepEqual(found(), [two + codex]);
        assert.equal(extensionTurnLogs(window).length, 0);
        permissions.clear();
    }
    files.delete(one + codex);
    assert.equal(extensionTurnLogs(window).length, 0);
});

test('a system runtime cannot redirect log evidence to a workspace or a conflicting agent directory', () => {
    const { discoverTurnLogs, fixture } = installation();
    const suffix = '/data/logs/20261224T135358/exthost1/openai.chatgpt/Codex.log';
    fixture.files.set('/project' + suffix, '');
    fixture.files.set(fixture.root + suffix, '');
    assert.equal(discoverTurnLogs()[0].file, fixture.root + suffix);
    fixture.env.VSCODE_AGENT_FOLDER = '/project';
    assert.equal(discoverTurnLogs().length, 0);
});

test('custom server locates Codex by ID and rejects arbitrary CLI paths', async () => {
    const { discoverCodex, fixture } = installation({ custom: true, arch: 'arm64' });
    assert.equal(await discoverCodex(), fixture.executable);
    assert.equal(fixture.calls[0].file, fixture.cli);
    assert.deepEqual([...fixture.calls[0].args], ['--locate-extension', 'openai.chatgpt']);
    assert.equal(fixture.calls[0].options.env.PATH, '/usr/bin:/bin');
    fixture.location = '/project/extensions/' + fixture.entry.relativeLocation;
    assert.equal(await discoverCodex(), undefined);
});

test('a system runtime only uses an unambiguous registered official Codex', async () => {
    const { discoverCodex, fixture } = installation();
    assert.equal(await discoverCodex(), fixture.executable);
    assert.equal(fixture.calls.length, 0);
    fixture.index.push(fixture.entry);
    assert.equal(await discoverCodex(), undefined);
    fixture.index.pop();
    fixture.entry.identifier.uuid = randomUUID();
    assert.equal(await discoverCodex(), undefined);
    delete fixture.entry.identifier.uuid;
    fixture.entry.relativeLocation = '../' + fixture.entry.relativeLocation;
    assert.equal(await discoverCodex(), undefined);
});

test('discovery rejects unsafe owners, writable or redirected installations and changed identities', async () => {
    const { discoverCodex, fixture } = installation();
    for (const [file, changes] of [
        [fixture.executable, { uid: 1234 }],
        [fixture.folder, { mode: 0o777 }],
        [fixture.folder + '/bin', { isDirectory: () => false }],
        [fixture.executable, { isFile: () => false }]
    ]) {
        fixture.permissions.set(file, changes);
        assert.equal(await discoverCodex(), undefined);
        fixture.permissions.clear();
    }
    fixture.manifest.publisher = 'other';
    assert.equal(await discoverCodex(), undefined);
});

if (process.platform === 'linux') {
    test('a standalone collector ignores sibling windows and a redirected output channel', t => {
        const { extensionTurnLogs } = require('../remote/runtime');
        const directory = fs.mkdtempSync('/tmp/chime-host-');
        t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
        const host = path.join(directory, 'exthost1');
        const other = path.join(directory, 'exthost2', 'openai.chatgpt');
        const channel = path.join(host, 'openai.chatgpt');
        const log = path.join(channel, 'Codex.log');
        const discover = () => extensionTurnLogs(path.join(host, 'Longlan.codex-chime-remote'));
        fs.mkdirSync(host, { mode: 0o700 });
        fs.mkdirSync(other, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(other, 'Codex.log'), '', { mode: 0o600 });
        assert.deepEqual(discover(), []);
        fs.symlinkSync(other, channel);
        assert.deepEqual(discover(), []);
        fs.unlinkSync(channel);
        fs.mkdirSync(channel, { mode: 0o700 });
        fs.writeFileSync(log, '', { mode: 0o600 });
        assert.deepEqual(discover(), [{ file: log }]);
    });

    test('bootstrap refuses reused or invalid paths and does not inherit a Node preload', t => {
        const directory = '/tmp/codex-chime-' + randomUUID();
        const payload = 'console.log(process.cwd(), process.env.PATH, !!process.env.NODE_OPTIONS)';
        const start = dir => spawnSync('/bin/sh', ['-c', bootstrapShell, 'chime', dir, payload, 'b'.repeat(64)],
            { env: { PATH: '/project', NODE_OPTIONS: '--invalid-option' }, encoding: 'utf8', timeout: 8000 });
        assert.equal(start(directory + '/..').status, 1);
        assert.equal(fs.existsSync(directory), false);
        const result = start(directory);
        if (fs.existsSync(directory)) {
            t.after(() => {
                fs.unlinkSync(directory + '/ready');
                fs.rmdirSync(directory);
            });
        }
        assert.equal(result.status, 0);
        assert.equal(result.stdout.trim(), directory + ' /usr/bin:/bin false');
        assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
        assert.equal(fs.statSync(directory + '/ready').size, 0);
        assert.equal(start(directory).status, 1);
    });
}

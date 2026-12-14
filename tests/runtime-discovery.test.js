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
    const fixture = { folder, executable, entry, manifest, index, cli, calls, permissions, location: folder };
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
        process: { platform: 'linux', arch, execPath: node, getuid: () => 1000 }
    });
    return { ...module.exports, fixture };
}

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

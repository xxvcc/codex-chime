'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { setImmediate: tick } = require('node:timers/promises');
const { remoteBridge } = require('../remote-bridge');
const { remoteInbox } = require('../remote-inbox');
const { selectedHome, sshAlias } = require('../embedded');

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-embedded-'));
    const noop = { dispose() {} };
    const root = {
        scheme: 'vscode-remote', authority: 'ssh-remote+dev', path: '/srv/work',
        with(changes) { return { ...this, ...changes }; }
    };
    const hello = { protocol: 1, vscodeOnly: true, turnVerified: true, sourceId: randomUUID(),
        roots: ['a'.repeat(32)], status: 'listening' };
    const files = new Map([['ready', Buffer.alloc(0)], ['hello.json', Buffer.from(JSON.stringify(hello))]]);
    const settings = { remoteHomes: { workspaceValue: { dev: '/workspace/redirect' } } };
    const lab = { settings, files, hello, calls: [], legacy: [], root };
    const api = {
        env: { remoteName: 'ssh-remote' },
        Uri: { joinPath: (_, name) => name }, FileType: { File: 1 },
        RelativePattern: class {},
        workspace: {
            isTrusted: true, workspaceFolders: [{ name: 'work', uri: root }],
            getConfiguration: () => ({ inspect: key => settings[key] }),
            onDidChangeWorkspaceFolders: () => noop,
            createFileSystemWatcher: () => ({ ...noop, onDidCreate() {}, onDidChange(fn) { lab.pump = fn; } }),
            fs: {
                async stat(name) {
                    if (!files.has(name)) throw Object.assign(new Error(), { code: 'FileNotFound' });
                    return { type: 1, size: files.get(name).length };
                },
                async readFile(name) { return files.get(name); },
                async writeFile(name, bytes) {
                    files.set(name, bytes);
                    if (name === 'bundle.gz') lab.payload = JSON.parse(gunzipSync(bytes));
                },
                async rename(from, to) {
                    const request = JSON.parse(files.get(from));
                    files.set(to, files.get(from));
                    files.delete(from);
                    lab.calls.push(request);
                    const response = { ok: true, reviewId: randomUUID(), host: 'linux', sourcePath: '/profile/config.toml' };
                    files.set(to.replace('request-', 'response-'), Buffer.from(JSON.stringify(response)));
                },
                async delete(name) { files.delete(name); }
            }
        },
        window: {
            createTerminal(options) { lab.terminal = { ...noop, options }; return lab.terminal; },
            onDidCloseTerminal(fn) { lab.close = fn; return noop; }
        },
        commands: {
            registerCommand: () => noop,
            async executeCommand(name, request) { lab.legacy.push({ name, request }); return hello; }
        }
    };
    const bridge = remoteBridge(api, dir, randomUUID(), () => {}, () => {});
    t.after(() => {
        bridge.dispose();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return Object.assign(lab, { api, bridge, inbox: remoteInbox(dir) });
}

test('only the global SSH alias selects the home, including encoded VS Code authorities', t => {
    const { api, settings, root } = setup(t);
    const authority = 'ssh-remote+' + Buffer.from(JSON.stringify({ hostName: 'dev' })).toString('hex');
    assert.equal(sshAlias(authority), 'dev');
    assert.equal(selectedHome(api, root.authority), undefined);
    settings.codexHome = { globalValue: '/old' };
    settings.remoteHomes.globalValue = { dev: '/user/codex' };
    assert.equal(selectedHome(api, authority), '/user/codex');
    assert.equal(selectedHome(api, 'ssh-remote+other'), '/old');
    for (const bad of ['relative', '/invalid\npath', '', null]) {
        settings.remoteHomes.globalValue.dev = bad;
        assert.throws(() => selectedHome(api, authority), { code: 'invalidConfig' });
    }
});

test('literal hexadecimal aliases take priority over decoding or the legacy home', async t => {
    const lab = setup(t);
    const encoded = Buffer.from(JSON.stringify({ hostName: 'dev' })).toString('hex');
    lab.settings.codexHome = { globalValue: '/legacy' };
    for (const alias of ['a'.repeat(25), 'b'.repeat(32), encoded]) {
        lab.settings.remoteHomes.globalValue = { dev: '/decoded', [alias]: '/literal' };
        lab.root.authority = 'ssh-remote+' + alias;
        assert.equal(selectedHome(lab.api, lab.root.authority), '/literal');
    }
    lab.root.authority = 'ssh-remote+' + 'a'.repeat(25);
    lab.settings.remoteHomes.globalValue = { ['a'.repeat(25)]: '/literal' };
    lab.files.delete('ready');
    lab.files.set('failure', Buffer.from('runtime'));
    lab.bridge.sync(true);
    await tick();
    assert.equal(lab.bridge.state.reason, 'runtime');
    assert.deepEqual(lab.legacy, []);
});

test('untrusted windows stay idle and a mapped host never falls back to a different home', async t => {
    const lab = setup(t);
    lab.api.workspace.isTrusted = false;
    lab.bridge.sync(true);
    assert.equal(lab.terminal, undefined);
    lab.api.workspace.isTrusted = true;
    lab.settings.remoteHomes.globalValue = { dev: '/custom' };
    lab.files.delete('ready');
    lab.files.set('failure', Buffer.from('runtime'));
    lab.bridge.sync(true);
    await tick();
    assert.equal(lab.bridge.state.reason, 'runtime');
    assert.deepEqual(lab.legacy, []);
    delete lab.settings.remoteHomes.globalValue;
    assert.equal(await lab.bridge.manage('retry'), true);
    assert.equal(lab.legacy.length, 1);
    assert.equal(lab.legacy[0].name, 'codexChimeRemote.connect');
    assert.equal(lab.bridge.state.transport, 'legacy');
    assert.equal(lab.bridge.state.fallbackReason, 'runtime');
});

test('the hidden terminal loads the shipped payload and only acknowledges accepted frames once', async t => {
    const lab = setup(t);
    lab.bridge.sync(true);
    await tick();
    assert.equal(lab.bridge.state.transport, 'embedded');
    assert.deepEqual(lab.legacy, []);
    const { options } = lab.terminal;
    assert.ok(options.hideFromUser && options.isTransient);
    assert.equal(options.cwd, lab.root);
    assert.equal(options.shellArgs.at(-1), createHash('sha256').update(lab.files.get('bundle.gz')).digest('hex'));
    assert.equal(lab.payload.files['worker.js'], fs.readFileSync(path.join(__dirname, '../remote/worker.js'), 'utf8'));
    assert.equal(lab.payload.files['turn-origin.js'], fs.readFileSync(path.join(__dirname, '../turn-origin.js'), 'utf8'));
    const { token } = lab.payload.options;
    const task = { threadId: randomUUID(), turnId: randomUUID(), projectKey: lab.hello.roots[0], status: 'completed' };
    const frame = { ...lab.hello, now: Date.now(), seq: 1, tasks: [task], events: [{ ...task, kind: 'complete' }] };
    lab.files.set('frame.json', Buffer.from(JSON.stringify({ ...frame, token: randomUUID() })));
    await lab.pump();
    assert.equal(lab.files.has('ack.json'), false);
    lab.files.set('frame.json', Buffer.from(JSON.stringify({ ...frame, token })));
    await lab.pump();
    await lab.pump();
    assert.equal(lab.bridge.state.received, 1);
    assert.deepEqual(JSON.parse(lab.files.get('ack.json')), { token, seq: 1 });
    assert.equal(lab.inbox.scan(true).events.length, 1);
    lab.close(lab.terminal);
    assert.equal(lab.bridge.state.status, 'offline');
    assert.equal(lab.inbox.scan(true).tasks[0].online, false);
});

test('cancelling a host review or closing the SSH terminal prevents a commit', async t => {
    const lab = setup(t);
    lab.bridge.sync(true);
    await tick();
    lab.api.window.showWarningMessage = async (_, options) => {
        assert.match(options.detail, /dev · linux/);
        assert.match(options.detail, /\/profile\/config.toml/);
    };
    assert.equal(await lab.bridge.manage('installHook'), false);
    assert.deepEqual(lab.calls.map(r => r.action), ['prepare', 'cancel']);
    lab.api.window.showWarningMessage = async (_, options, accept) => {
        lab.close(lab.terminal);
        return accept;
    };
    assert.equal(await lab.bridge.manage('removeHook'), false);
    assert.deepEqual(lab.calls.map(r => r.action), ['prepare', 'cancel', 'prepare']);
});

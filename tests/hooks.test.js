const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { localCodex, hookTrust } = require('../hooks');

function installations(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-hooks-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const entry = {
        identifier: { id: 'openai.chatgpt' },
        location: { scheme: 'file' },
        relativeLocation: 'openai.chatgpt-1.2.3-win32-' + process.arch
    };
    const chimePath = path.join(dir, 'longlan.codex-chime-1.2.0');
    const index = path.join(dir, 'extensions.json');
    return { dir, entry, chimePath, index };
}

function mockBundle(t, directory) {
    const windows = process.platform === 'win32';
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const platform = (windows ? 'windows-' : 'linux-') + arch;
    const executable = path.join(directory, 'bin', platform, windows ? 'codex.exe' : 'codex');
    t.mock.method(fs, 'existsSync', file => file === executable);
    return executable;
}

test('SSH windows can find local Codex when VS Code exposes only the remote copy or no copy', t => {
    const { dir, entry, chimePath, index } = installations(t);
    fs.writeFileSync(index, JSON.stringify([entry]));
    const executable = mockBundle(t, path.join(dir, entry.relativeLocation));
    const remote = { extensionUri: { scheme: 'vscode-remote' }, extensionPath: '/remote/codex' };
    assert.equal(localCodex(remote, chimePath), executable);
    assert.equal(localCodex(undefined, chimePath), executable);
});

test('a local Codex installation exposed by VS Code works without an index', t => {
    const { dir, chimePath } = installations(t);
    const extensionPath = path.join(dir, 'local-codex');
    const executable = mockBundle(t, extensionPath);
    assert.equal(localCodex({ extensionUri: { scheme: 'file' }, extensionPath }, chimePath), executable);
});

test('missing, damaged or unusable installation records leave local Codex unavailable', t => {
    const { dir, entry, chimePath, index } = installations(t);
    const extensionPath = path.join(dir, entry.relativeLocation);
    mockBundle(t, extensionPath);
    assert.equal(localCodex(undefined, chimePath), undefined);
    assert.equal(localCodex({ extensionUri: { scheme: 'vscode-remote' }, extensionPath }, chimePath), undefined);
    fs.writeFileSync(index, '{');
    assert.equal(localCodex(undefined, chimePath), undefined);
    fs.writeFileSync(index, JSON.stringify([
        { ...entry, location: { scheme: 'vscode-remote' } },
        { ...entry, identifier: { id: 'other.extension' } },
        { ...entry, relativeLocation: 'openai.chatgpt-0.0.1-win32-x64' }
    ]));
    assert.equal(localCodex(undefined, chimePath), undefined);
});

function identify(hook) {
    if (hook.command !== 'chime') return;
    if (hook.eventName === 'permissionRequest') return 'approval';
    if (hook.eventName === 'preToolUse') return 'question';
}

const approval = { eventName: 'permissionRequest', handlerType: 'command', command: 'chime',
    enabled: true, trustStatus: 'trusted' };
const question = { ...approval, eventName: 'preToolUse' };

test('enabled approval and question hooks retain their independent Codex trust states', () => {
    const hooks = [approval, { ...question, trustStatus: 'untrusted' }];
    assert.deepEqual(hookTrust([{ hooks }], identify), { approval: 'trusted', question: 'untrusted' });
    const changed = [{ ...approval, trustStatus: 'modified' }, { ...question, trustStatus: 'managed' }];
    assert.deepEqual(hookTrust([{ hooks: changed }], identify), { approval: 'modified', question: 'managed' });
});

test('disabling a hook takes precedence over its previous trust status', () => {
    const hooks = [{ ...approval, enabled: false }, { ...question, enabled: false, trustStatus: 'modified' }];
    assert.deepEqual(hookTrust([{ hooks }], identify), { approval: 'disabled', question: 'disabled' });
});

test('unrelated hooks and incomplete trust records cannot confirm a Chime hook', () => {
    const hooks = [
        { ...approval, command: 'another-extension' },
        { ...question, eventName: 'postToolUse' },
        { ...question, handlerType: 'prompt' },
        { ...approval, enabled: undefined },
        { ...question, trustStatus: 'unknown' }
    ];
    assert.deepEqual(hookTrust([{ hooks }], identify), {});
});

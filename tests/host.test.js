const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { history, readSettings, updateSettings, createMasterSwitch } = require('../settings');

// Exercise the actual activation and webview handlers without starting VS Code.
async function host(t, fail, execFile) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-host-'));
    const prior = process.env.CODEX_HOME;
    process.env.CODEX_HOME = root;
    const directory = path.join(root, 'codex-chime');
    const folder = path.join(directory, 'receipts');
    const file = path.join(directory, 'history.jsonl');
    const session = randomUUID();
    const id = randomUUID();
    const extensionPath = path.resolve(__dirname, '..');
    const context = { extensionPath, extensionUri: { fsPath: extensionPath }, subscriptions: [] };
    t.after(async () => {
        for (const sub of context.subscriptions) sub.dispose();
        delete require.cache[require.resolve('../extension')];
        if (prior === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = prior;
        await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
    });
    fs.mkdirSync(folder, { recursive: true });
    await updateSettings(directory, s => { s.monitor = false; });
    fs.writeFileSync(file, JSON.stringify({ id, at: Date.now(), event: 'question', project: 'Demo',
        reason: 'played', turnVerified: true, vscodeOnly: true, client: 'vscode', trigger: 'log' }));
    fs.writeFileSync(path.join(folder, id + '.ref'), JSON.stringify({ route: { session, id, project: root },
        turnVerified: true, vscodeOnly: true, client: 'vscode', kind: 'question', waiting: true, turn_id: randomUUID() }));
    const commands = new Map();
    const errors = [];
    const messages = [];
    const notifications = [];
    let handle, state, opened, confirmClear = false;
    const picker = {};
    const status = { show() {}, dispose() {} };
    const register = () => ({ dispose() {} });
    const tabGroups = { activeTabGroup: { viewColumn: 1 }, onDidChangeTabs: register, onDidChangeTabGroups: register,
        get all() { const { activeTab } = this.activeTabGroup; return [{ activeTab, tabs: activeTab ? [activeTab] : [] }]; } };
    const api = {
        TabInputCustom: class { constructor(uri, viewType) { Object.assign(this, { uri, viewType }); } },
        StatusBarAlignment: { Right: 1 }, ViewColumn: { Active: 1 }, env: {}, ThemeColor: class {},
        Uri: { from: v => v, file: fsPath => ({ fsPath }), joinPath: (uri, part) => ({ fsPath: path.join(uri.fsPath, part) }) },
        workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: 'file', fsPath: root } }],
            fs: { writeFile: (uri, bytes) => fs.promises.writeFile(uri.fsPath, bytes) },
            onDidChangeWorkspaceFolders: register },
        window: { tabGroups, state: { focused: true, active: true }, onDidChangeWindowState: register,
            createStatusBarItem: () => status,
            showSaveDialog: async () => ({ fsPath: path.join(root, 'sounds.json') }),
            showOpenDialog: async () => picker.chooseFile ? picker.chooseFile() : [{ fsPath: path.join(root, 'sounds.json') }],
            showQuickPick: async (options, { title }) => {
                picker.options = options;
                picker.title = title;
                return options.find(item => item.minutes === picker.choice);
            },
            createWebviewPanel: () => ({ active: true, visible: true, reveal() {}, dispose() {}, onDidDispose: register,
                webview: { onDidReceiveMessage(fn) { handle = fn; return register(); }, cspSource: 'mock',
                    postMessage(message) {
                        messages.push(message);
                        if (message.type === 'state') state = message;
                    }, asWebviewUri: () => 'mock' } }),
            showWarningMessage: async (_message, options, confirm) => confirmClear && options?.modal ? confirm : undefined,
            showErrorMessage: async error => errors.push(error),
            showInformationMessage: async (message, options, action) => {
                if (options?.modal && action === '应用音效包') return action;
                notifications.push(message);
            } },
        extensions: { getExtension: () => ({}) },
        commands: {
            registerCommand(name, fn) { commands.set(name, fn); return register(); },
            async executeCommand(name, uri, viewType) {
                if (name !== 'vscode.openWith') return;
                opened = uri.path;
                tabGroups.activeTabGroup.activeTab = { input: new api.TabInputCustom(uri, viewType) };
            }
        }
    };
    const load = Module._load;
    const loader = t.mock.method(Module, '_load', (id, ...args) => {
        if (id === 'vscode') return api;
        if (id === 'node:child_process' && execFile) return { ...load(id, ...args), execFile };
        return load(id, ...args);
    });
    t.mock.method(require('../diagnostics'), 'inspectAudio', async () => ({ powershell: true, missing: 0 }));
    const { activate } = require('../extension');
    loader.mock.restore();
    let fault = fail;
    for (const [method, target] of [['readFileSync', file], ['readdirSync', folder], ['statSync', path.join(folder, id + '.ref')]]) {
        const real = fs[method];
        t.mock.method(fs, method, (name, ...args) => {
            if (name === target && fault === method) throw Object.assign(new Error('access'), { code: 'EACCES' });
            return real(name, ...args);
        });
    }
    activate(context);
    const expected = ['check', 'history', 'mute', 'open', 'rules'].map(id => 'codexChime.' + id);
    assert.deepEqual([...commands.keys()].sort(), expected);
    const { contributes } = require('../package.json');
    assert.deepEqual(contributes.commands.map(item => item.command).sort(), expected);
    assert.deepEqual(contributes.keybindings.map(item => item.command), ['codexChime.mute']);
    commands.get('codexChime.history')();
    async function send(type, input = {}) {
        await handle({ type, ...input });
        assert.deepEqual(errors, []);
        assert.ok(!Object.hasOwn(state, 'tasks') && !Object.hasOwn(state, 'counts'));
        assert.ok(!Object.hasOwn(state.settings, 'sessions') && !Object.hasOwn(state.settings, 'floating'));
        return state;
    }
    async function pick(minutes) {
        picker.choice = minutes;
        picker.options = undefined;
        await commands.get('codexChime.mute')();
        return picker;
    }
    return { directory, id, send, pick, picker, status, handle, messages, notifications, errors, confirmClear() { confirmClear = true; },
        setFault(value) { fault = value; }, opened: () => opened === '/local/' + session };
}

const windows = { skip: process.platform !== 'win32' };

test('later policy, pause and theme edits win even when an earlier edit retries the settings lock', windows, async t => {
    const app = await host(t);
    await app.send('ready');
    const lock = path.join(app.directory, 'settings.lock');
    async function contend(first, second) {
        fs.mkdirSync(lock);
        const pending = app.handle(first);
        await new Promise(setImmediate);
        fs.rmdirSync(lock);
        await Promise.all([pending, app.handle(second)]);
        assert.deepEqual(app.errors, []);
        return readSettings(app.directory);
    }
    for (const [field, start, end] of [['voice', true, false], ['desktop', true, false], ['showSummary', true, false],
        ['remoteMonitor', false, true], ['voiceVolume', 50, 80]]) {
        const policy = { type: 'policy', field };
        const saved = await contend({ ...policy, value: start }, { ...policy, value: end });
        assert.equal(saved[field], end, field);
    }
    const resumed = await contend({ type: 'mute', minutes: 30 }, { type: 'mute', minutes: 0 });
    assert.equal(resumed.muteUntil, 0);
    const { events } = await contend({ type: 'event', scope: '', kind: 'complete', field: 'sound', value: 'wood' },
        { type: 'theme', scope: '', value: 'glass' });
    assert.deepEqual([events.complete.sound, events.question.sound, events.approval.sound], ['glass', 'glass-pair', 'glass-pair']);
    // No lock contention is necessary to expose a second event-only microtask queue.
    await Promise.all([
        app.send('event', { scope: '', kind: 'complete', field: 'sound', value: 'glass' }),
        app.send('theme', { scope: '', value: 'wood' })
    ]);
    assert.equal(readSettings(app.directory).events.complete.sound, 'wood');
});

test('an open file chooser does not block another event or hold the settings lock', windows, async t => {
    const app = await host(t);
    await app.send('ready');
    let dismiss;
    app.picker.chooseFile = () => new Promise(resolve => { dismiss = resolve; });
    const choice = app.send('event', { scope: '', kind: 'complete', field: 'sound', value: 'custom', request: 1 });
    await new Promise(setImmediate);
    try {
        assert.equal(fs.existsSync(path.join(app.directory, 'settings.lock')), false);
        const edit = app.send('event', { scope: '', kind: 'question', field: 'voice', value: true, request: 2 });
        await new Promise(setImmediate);
        assert.equal(readSettings(app.directory).events.question.voice, true);
        assert.equal((await edit).eventAck, 2);
    } finally {
        dismiss();
        await choice;
    }
    assert.equal(readSettings(app.directory).events.complete.sound, 'complete');
});

test('project voice tests bind both the player and the result to the original selection', windows, async t => {
    const calls = [];
    const app = await host(t, undefined, (file, args, options, done) => {
        calls.push({ args, signal: options.signal });
        options.signal.addEventListener('abort', () => done(new Error('cancelled')), { once: true });
    });
    const a = path.join(app.directory, 'a');
    const b = path.join(app.directory, 'b');
    await updateSettings(app.directory, settings => {
        settings.projects = [a, b].map(path => ({ path, events: structuredClone(settings.events) }));
    });
    await app.send('scope', { value: a });
    const test = { type: 'testChannel', channel: 'voice', kind: 'complete', scope: a, request: 7 };
    const playing = app.send('testChannel', test);
    await new Promise(setImmediate);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args[calls[0].args.indexOf('-TestProject') + 1], a);
    await app.send('scope', { value: b });
    await playing;
    assert.equal(calls[0].signal.aborted, true);
    const reply = app.messages.find(item => item.type === 'testResult');
    assert.equal(reply.scope, a);
    assert.equal(reply.request, 7);
    await app.handle({ ...test, request: 8 });
    assert.equal(calls.length, 1);
    assert.match(app.errors.pop(), /设置范围已变化/);
});

test('sound pack round trips retain per-prompt timeout settings until the first separate edit', windows, async t => {
    const app = await host(t);
    await updateSettings(app.directory, settings => {
        settings.inheritTimeout = true;
        settings.repeatSeconds = 60;
        Object.assign(settings.events.approval, { voice: true, sound: 'wood' });
        Object.assign(settings.events.question, { voice: false, sound: 'glass', volume: 71 });
        Object.assign(settings.events.timeout, { enabled: true, sound: 'wood-pair', volume: 20 });
    });
    await app.send('ready');
    await app.send('export', { scope: '' });
    await updateSettings(app.directory, settings => { delete settings.inheritTimeout; });
    const { settings } = await app.send('import', { scope: '' });
    assert.equal(settings.inheritTimeout, true);
    assert.equal(settings.events.approval.sound, 'wood');
    assert.equal(settings.events.question.sound, 'glass');
    const result = await app.send('event', { scope: '', kind: 'timeout', field: 'desktop', value: true });
    assert.equal(result.settings.inheritTimeout, undefined);
    assert.deepEqual(result.settings.events.timeout, { ...settings.events.question, enabled: true, desktop: true });
    await app.send('export', { scope: '' });
    await updateSettings(app.directory, settings => { settings.inheritTimeout = true; });
    assert.equal((await app.send('import', { scope: '' })).settings.inheritTimeout, undefined);
});

test('event and channel switches preserve sound, volume and independent alert choices', windows, async t => {
    const app = await host(t);
    await app.send('ready');
    let request = 0;
    async function edit(field, value) {
        const response = await app.send('event', { kind: 'complete', scope: '', field, value, request: ++request });
        assert.equal(response.eventAck, request);
        return response.settings.events.complete;
    }
    await edit('sound', 'glass');
    await edit('volume', 37);
    await app.send('policy', { field: 'desktop', value: true });
    const ringOff = await edit('ring', false);
    assert.deepEqual(ringOff, { enabled: true, volume: 0, lastVolume: 37, sound: 'glass' });
    assert.deepEqual(await edit('volume', 91), ringOff);
    assert.deepEqual(await edit('sound', 'wood'), ringOff);
    await edit('voice', true);
    const voice = await edit('desktop', false);
    assert.deepEqual(voice, { ...ringOff, voice: true, desktop: false });
    assert.deepEqual(await edit('voice', false), { ...voice, enabled: false });
    assert.deepEqual(await edit('ring', true), { ...voice, enabled: false });
    assert.deepEqual(await edit('enabled', true), voice);
    const both = await edit('ring', true);
    assert.deepEqual(both, { enabled: true, volume: 37, sound: 'glass', voice: true, desktop: false });
    await edit('enabled', false);
    assert.deepEqual(await edit('enabled', true), both);
    for (const [field, value] of [['volume', 0], ['volume', 101], ['voice', null], ['ring', 'false'], ['desktop', 1]]) {
        assert.deepEqual(await edit(field, value), both);
    }
    const saved = readSettings(app.directory);
    assert.equal(saved.desktop, true);
    assert.equal(saved.voice, false);
    assert.equal(saved.alertsSince, 0);
    assert.equal(saved.events.approval.desktop, undefined);
    assert.deepEqual(saved.events.complete, both);
});

test('ordered event edits survive lock contention, failures and a stale project selection', windows, async t => {
    const app = await host(t);
    const folder = path.dirname(app.directory);
    await updateSettings(app.directory, settings => {
        settings.projects = [{ path: folder, events: structuredClone(settings.events) }];
        settings.projects[0].events.question = { enabled: true, volume: 0, sound: 'wood' };
    });
    await app.send('scope', { value: folder });
    const event = { type: 'event', kind: 'question', scope: folder };
    const lock = path.join(app.directory, 'settings.lock');
    fs.mkdirSync(lock);
    const first = app.handle({ ...event, field: 'voice', value: true, request: 1 });
    await new Promise(setImmediate);
    fs.rmdirSync(lock);
    const last = app.handle({ ...event, field: 'voice', value: false, request: 2 });
    await Promise.all([first, last]);
    const saved = readSettings(app.directory);
    assert.deepEqual(saved.projects[0].events.question, { enabled: false, voice: true, volume: 0, sound: 'wood' });
    assert.equal(saved.events.question.volume, 100);
    assert.equal(app.messages.at(-1).eventAck, 2);
    await app.send('event', { ...event, kind: 'allDone', field: 'enabled', value: true, request: 3 });
    await app.send('scope', { value: '' });
    await app.handle({ ...event, field: 'enabled', value: true, request: 4 });
    assert.match(app.errors.pop(), /设置范围已变化/);
    assert.equal(app.messages.at(-1).eventAck, 4);
    assert.deepEqual(readSettings(app.directory), saved);
    const next = await app.send('event', { ...event, scope: '', field: 'ring', value: false, request: 5 });
    assert.equal(next.eventAck, 5);
    assert.equal(next.settings.events.question.enabled, false);
    assert.equal(next.settings.events.question.volume, 100);
});

test('event previews respect the selected sound, stop on request and ignore disabled rules', windows, async t => {
    const calls = [];
    const app = await host(t, undefined, (file, args, options, done) => {
        assert.ok(args.includes('-Preview'));
        calls.push({ args, options });
        options.signal.addEventListener('abort', () => done(new Error('cancelled')), { once: true });
    });
    await app.send('ready');
    const target = { scope: '', kind: 'complete' };
    const first = app.send('preview', { ...target, request: 1 });
    await new Promise(setImmediate);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes('TurnComplete'));
    await app.send('stopPreview');
    await first;
    assert.ok(calls[0].options.signal.aborted);
    assert.deepEqual(app.messages.at(-1), { type: 'played', kind: 'complete', request: 1 });
    await app.send('event', { ...target, field: 'desktop', value: true });
    const mute = app.send('event', { ...target, field: 'ring', value: false });
    await app.send('preview', { ...target, request: 2 });
    await mute;
    assert.equal(calls.length, 1);
    // The settings refresh and preview completion are independent responses.
    assert.equal(app.messages.filter(item => item.type === 'played').at(-1).request, 2);
    await app.send('preview', { scope: '', kind: 'stalled', request: 3 });
    assert.equal(calls.length, 1);
});

test('pausing a legacy timeout preserves prompt inheritance until its own options change', windows, async t => {
    const app = await host(t);
    await updateSettings(app.directory, settings => {
        settings.repeatSeconds = 30;
        settings.inheritTimeout = true;
        settings.events.timeout.enabled = true;
    });
    await app.send('ready');
    const edit = async (field, value) => (await app.send('event', { kind: 'timeout', scope: '', field, value })).settings;
    const paused = await edit('enabled', false);
    assert.equal(paused.inheritTimeout, true);
    assert.equal(paused.events.timeout.enabled, false);
    assert.equal((await edit('enabled', true)).inheritTimeout, true);
    const changed = await edit('desktop', true);
    assert.equal(changed.inheritTimeout, undefined);
    assert.equal(changed.events.timeout.desktop, true);
    assert.equal(changed.repeatSeconds, 30);
});

test('master switch saves both transitions in order after contention, even in one millisecond', windows, async t => {
    const app = await host(t);
    const initial = await app.send('ready');
    assert.equal(initial.settings.alertsSince, 0);
    const now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now);
    const lock = path.join(app.directory, 'settings.lock');
    fs.mkdirSync(lock);
    const off = app.send('enabled', { value: false, request: 1 });
    await new Promise(setImmediate);
    fs.rmdirSync(lock);
    const on = app.send('enabled', { value: true, request: 2 });
    await Promise.all([off, on]);
    const saved = app.messages.find(m => m.masterAck === 1);
    assert.equal(saved.settings.enabled, false);
    assert.equal(saved.settings.alertsSince, now);
    const final = app.messages.find(m => m.masterAck === 2);
    assert.equal(final.settings.enabled, true);
    assert.equal(final.settings.alertsSince, now + 1);
    assert.equal(Object.hasOwn(final.settings, 'alertsRequest'), false);
    await app.send('mute', { minutes: 15 });
    assert.equal(readSettings(app.directory).alertsSince, now + 1);
    clock.mock.mockImplementation(() => now - 60000);
    assert.equal((await app.send('enabled', { value: false })).settings.alertsSince, now - 60000);
});

test('a retry from a different window cannot overwrite a newer switch intent', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-switch-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const first = createMasterSwitch(dir);
    const second = createMasterSwitch(dir);
    const lock = path.join(dir, 'settings.lock');
    for (const current of [true, false]) {
        await first(current);
        const before = readSettings(dir);
        fs.mkdirSync(lock);
        const retry = first(!current);
        await new Promise(setImmediate);
        fs.rmdirSync(lock);
        const latest = await second(current);
        assert.ok(latest.alertsSince > before.alertsSince);
        await updateSettings(dir, next => { next.language = 'en'; });
        const file = path.join(dir, 'settings.json');
        const saved = fs.readFileSync(file, 'utf8');
        await retry;
        const after = readSettings(dir);
        assert.equal(after.enabled, current);
        assert.equal(after.language, 'en');
        assert.equal(after.alertsSince, latest.alertsSince);
        assert.equal(fs.readFileSync(file, 'utf8'), saved);
    }
});

test('legacy defaults remain valid but corrupted master settings are never silently enabled', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-switch-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'settings.json');
    for (const alertsSince of [undefined, 0, -1, 1.5, '123']) {
        fs.writeFileSync(file, JSON.stringify({ language: 'en', alertsSince }));
        assert.equal(readSettings(dir).enabled, true);
        assert.equal(readSettings(dir).alertsSince, 0);
    }
    for (const source of [null, [], { enabled: null }, { enabled: 'false' }, { enabled: 0 }, { alertsSince: 1 }]) {
        const raw = JSON.stringify(source);
        fs.writeFileSync(file, raw);
        assert.throws(() => readSettings(dir), SyntaxError);
        await assert.rejects(updateSettings(dir, next => { next.voice = true; }), SyntaxError);
        assert.equal(fs.readFileSync(file, 'utf8'), raw);
    }
});

test('failed master saves refresh the switch, unreadable settings report a fault and recover', windows, async t => {
    const app = await host(t);
    await app.send('ready');
    const settings = path.join(app.directory, 'settings.json');
    const original = fs.readFileSync(settings, 'utf8');
    const rename = fs.renameSync;
    const blocked = t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === settings) throw Object.assign(new Error('write denied'), { code: 'EACCES' });
        return rename(from, to);
    });
    await app.handle({ type: 'enabled', value: false, request: 1 });
    blocked.mock.restore();
    assert.match(app.errors.pop(), /无法保存提醒开关/);
    assert.equal(app.messages.at(-1).masterAck, 1);
    assert.equal(app.messages.at(-1).settings.enabled, true);
    assert.equal(fs.readFileSync(settings, 'utf8'), original);
    assert.equal(fs.existsSync(path.join(app.directory, 'settings.lock')), false);
    fs.writeFileSync(settings, '{bad');
    await app.handle({ type: 'enabled', value: false, request: 2 });
    assert.match(app.errors.pop(), /无法保存提醒开关/);
    assert.equal(app.messages.at(-1).type, 'fault');
    assert.equal(app.messages.at(-1).masterAck, 2);
    assert.equal((await app.pick(30)).options, undefined);
    assert.equal(app.messages.at(-1).type, 'fault');
    assert.equal(fs.readFileSync(settings, 'utf8'), '{bad');
    fs.writeFileSync(settings, original);
    assert.equal((await app.send('ready')).settings.enabled, true);
    assert.ok((await app.pick()).options.length);
    assert.equal((await app.send('enabled', { value: false, request: 3 })).settings.enabled, false);
});

test('a fallback card reads the saved switch before showing a delayed VS Code message', windows, async t => {
    const app = await host(t);
    const folderRoot = path.dirname(app.directory);
    await updateSettings(app.directory, settings => {
        settings.desktop = true;
        settings.projects = [{ path: folderRoot, events: structuredClone(settings.events) }];
        settings.projects[0].events.question.desktop = false;
        settings.events.approval.enabled = false;
        settings.events.timeout.enabled = true;
        settings.repeatSeconds = 60;
        settings.inheritTimeout = true;
    });
    await app.send('ready');
    const switchInPeer = createMasterSwitch(app.directory);
    const folder = path.join(app.directory, 'actions');
    fs.mkdirSync(folder, { recursive: true });
    const enqueue = (alertsSince, extra) => {
        const base = path.join(folder, randomUUID());
        fs.writeFileSync(base + '.json', JSON.stringify({ kind: 'fallback', id: app.id, alertsSince, at: Date.now(),
            client: 'vscode', turnVerified: true, vscodeOnly: true, event: 'question', ...extra }));
        return base + '.result';
    };
    await switchInPeer(false);
    const latest = await switchInPeer(true);
    const blocked = [
        enqueue(0),
        enqueue(latest.alertsSince, { ruleDirectory: path.join(folderRoot, 'sub') }),
        enqueue(latest.alertsSince, { event: 'approval', ruleDirectory: path.dirname(folderRoot) }),
        enqueue(latest.alertsSince, { event: 'timeout', promptKind: 'approval', ruleDirectory: path.dirname(folderRoot) })
    ];
    const current = enqueue(latest.alertsSince, { ruleDirectory: path.dirname(folderRoot) });
    for (let i = 0; i < 100 && ![current, ...blocked].every(file => fs.existsSync(file)); i++) {
        await new Promise(resolve => setTimeout(resolve, 30));
    }
    blocked.forEach((file, index) => assert.equal(fs.readFileSync(file, 'utf8'), 'failed',
        ['stale master', 'muted project card', 'disabled event', 'disabled prompt'][index]));
    assert.equal(fs.readFileSync(current, 'utf8'), 'ok');
    assert.deepEqual(app.notifications, ['Codex Chime · 等待回复']);
});

test('SSH fallback cards require the current remote monitoring period', windows, async t => {
    const app = await host(t);
    await updateSettings(app.directory, settings => {
        settings.monitor = settings.desktop = true;
    });
    const { settings } = await app.send('ready');
    const since = settings.remoteAlertsSince;
    assert.ok(since > 0);
    const folder = path.join(app.directory, 'actions');
    fs.mkdirSync(folder, { recursive: true });
    const enqueue = (at, remoteAlertsSince) => {
        const base = path.join(folder, randomUUID());
        fs.writeFileSync(base + '.json', JSON.stringify({ kind: 'fallback', id: randomUUID(), at, remoteAlertsSince,
            alertsSince: settings.alertsSince, client: 'remote', route: { remote: true }, turnVerified: true,
            vscodeOnly: true, event: 'complete' }));
        return base + '.result';
    };
    const now = Math.max(Date.now(), since + 1);
    const results = [enqueue(now, 0), enqueue(since - 1, since), enqueue(undefined, since), enqueue(now, since)];
    for (let i = 0; i < 100 && !results.every(file => fs.existsSync(file)); i++) {
        await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.deepEqual(results.map(file => fs.readFileSync(file, 'utf8')), ['failed', 'failed', 'failed', 'ok']);
    assert.deepEqual(app.notifications, ['Codex Chime · 任务提醒']);
});

test('panel keeps the last click through stale refreshes, rolls back and recovers from unknown state', () => {
    const nodes = new Map();
    const sent = [];
    let receive;
    function control() {
        return { options: [], dataset: {}, nextElementSibling: {}, classList: { toggle() {}, remove() {} },
            querySelector: control, querySelectorAll: () => [], closest: control, matches: () => false,
            setAttribute() {}, addEventListener() {}, append() {},
            replaceChildren(...items) { this.options = this.selectedOptions = items; } };
    }
    function getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, control());
        return nodes.get(id);
    }
    getElementById('eventRow').content = { firstElementChild: { cloneNode: control } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../media/panel.js'), 'utf8'), {
        document: { getElementById, querySelectorAll: () => [], documentElement: {} },
        window: { addEventListener(type, listener) { if (type === 'message') receive = listener; } },
        Option: class { constructor(text, value) { Object.assign(this, { text, value }); } },
        acquireVsCodeApi: () => ({ postMessage: data => sent.push(data) })
    });
    const toggle = getElementById('enabled');
    const state = getElementById('state');
    const mute = getElementById('mute');
    const render = (enabled, masterAck) => receive({ data: { type: 'state', tab: 'rules', masterAck,
        connection: {}, settings: { enabled, events: {} } } });
    const click = value => {
        toggle.checked = value;
        toggle.onchange({ target: toggle });
        return sent.at(-1).request;
    };
    render(true);
    const off = click(false);
    const on = click(true);
    render(false);
    render(false, off);
    assert.equal(toggle.checked, true);
    assert.match(state.textContent, /正在保存/);
    assert.equal(mute.disabled, true);
    render(true, on);
    assert.equal(mute.disabled, false);
    render(true, click(false)); // A failed save sent back the persisted "on" state.
    assert.equal(toggle.checked, true);
    receive({ data: { type: 'fault', message: 'read error', masterAck: click(false) } });
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.indeterminate, true);
    assert.equal(mute.disabled, true);
    assert.match(state.textContent, /未知/);
    render(false);
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.indeterminate, false);
    assert.equal(toggle.checked, false);
    assert.match(state.textContent, /已关闭/);
});

test('pause, expiry and the master switch keep independent settings and never hide history', windows, async t => {
    const app = await host(t);
    const now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now);
    for (const minutes of [15, 30, 60]) {
        const paused = await app.send('mute', { minutes });
        assert.equal(paused.settings.muteUntil, now + minutes * 60000);
        assert.equal(paused.settings.enabled, true);
        assert.equal(paused.entries[0].id, app.id);
        assert.match(app.status.tooltip, /已暂停提醒/);
    }
    const saved = now + 3600000;
    for (const minutes of [undefined, null, '', '0', -1, 1, 120]) {
        assert.equal((await app.send('mute', { minutes })).settings.muteUntil, saved);
    }
    assert.equal((await app.send('enabled', { value: false })).settings.enabled, false);
    assert.match(app.status.tooltip, /已关闭/);
    assert.equal((await app.send('mute', { minutes: 15 })).settings.muteUntil, saved);
    assert.equal((await app.send('enabled', { value: 'false' })).settings.enabled, false);
    assert.equal((await app.send('enabled', { value: true })).settings.muteUntil, saved);
    assert.equal((await app.send('mute', { minutes: 0 })).settings.muteUntil, 0);
    assert.match(app.status.tooltip, /已开启/);
    await app.send('mute', { minutes: 15 });
    clock.mock.mockImplementation(() => now + 15 * 60000);
    await app.send('ready');
    assert.match(app.status.tooltip, /已开启/);
});

test('pause shortcut offers the same durations and only resumes a running pause', windows, async t => {
    const app = await host(t);
    const picker = await app.pick();
    assert.equal(picker.title, 'Codex Chime · 暂停提醒');
    assert.deepEqual(picker.options.map(o => o.label), ['暂停 15 分钟', '暂停 30 分钟', '暂停 1 小时']);
    assert.equal((await app.send('ready')).settings.muteUntil, 0);
    await app.pick(60);
    assert.ok((await app.send('ready')).settings.muteUntil > Date.now());
    await app.send('policy', { field: 'language', value: 'en' });
    const running = await app.pick(0);
    assert.deepEqual(running.options.map(o => o.minutes), [15, 30, 60, 0]);
    assert.equal(running.options.at(-1).label, 'Resume alerts');
    assert.equal((await app.send('ready')).settings.muteUntil, 0);
    await app.send('enabled', { value: false });
    assert.equal((await app.pick(30)).options, undefined);
    assert.equal((await app.send('ready')).settings.enabled, false);
});

test('stale commands and panel messages cannot restore the removed presentation screen', windows, async t => {
    const app = await host(t);
    const file = path.join(app.directory, 'settings.json');
    const before = fs.readFileSync(file, 'utf8');
    for (const field of ['presentation', 'presentationUntil']) {
        const state = await app.send('policy', { field, value: true, minutes: 15 });
        assert.equal(Object.hasOwn(state.settings, field), false);
        assert.equal(state.entries[0].id, app.id);
        assert.equal(fs.readFileSync(file, 'utf8'), before);
    }
});

for (const method of ['readFileSync', 'readdirSync', 'statSync']) {
    test('activation and recovery with an unavailable history store: ' + method, windows, async t => {
        const app = await host(t, method);
        const degraded = await app.send('ready');
        assert.ok(degraded.issues.some(issue => issue.target === 'environment' && issue.severity === 'warning'));
        app.setFault();
        const healthy = await app.send('ready');
        assert.equal(healthy.entries[0].pending, true);
        assert.ok(!healthy.issues.some(issue => issue.target === 'environment'));
        app.setFault(method);
        assert.equal((await app.send('ready')).entries[0].pending, true);
        const stopped = await app.send('policy', { field: 'remoteMonitor', value: false });
        assert.equal(stopped.settings.remoteMonitor, false);
        assert.equal(stopped.entries[0].pending, true);
    });
}

test('stale controls cannot reenable other clients or navigate to a filtered notification', windows, async t => {
    const app = await host(t);
    const file = path.join(app.directory, 'settings.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete old.remoteMonitor;
    old.sources = { vscode: false, remote: false, desktop: true, cli: true };
    fs.writeFileSync(file, JSON.stringify(old));
    for (const client of ['vscode', 'remote', 'desktop', 'cli', 'unknown']) {
        const state = await app.send('policy', { field: 'sources', client, value: true });
        assert.ok(!Object.hasOwn(state.settings, 'sources'));
        assert.equal(state.settings.remoteMonitor, false);
        assert.equal(state.entries[0].id, app.id);
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), old);
    const invalid = await app.send('policy', { field: 'remoteMonitor', value: 'true' });
    assert.equal(invalid.settings.remoteMonitor, false);
    const enabled = await app.send('policy', { field: 'remoteMonitor', value: true });
    assert.equal(enabled.settings.remoteMonitor, true);
    assert.ok(!Object.hasOwn(JSON.parse(fs.readFileSync(file)), 'sources'));
    const refPath = path.join(app.directory, 'receipts', app.id + '.ref');
    const ref = JSON.parse(fs.readFileSync(refPath, 'utf8'));
    fs.writeFileSync(refPath, JSON.stringify({ ...ref, client: 'desktop' }));
    assert.deepEqual((await app.send('ready')).entries, []);
    await app.send('openEntry', { id: app.id });
    assert.equal(app.opened(), false);
});

test('viewing history and opening a conversation cannot write flags or resolve a request', windows, async t => {
    const app = await host(t);
    const dir = path.join(app.directory, 'receipts');
    const state = await app.send('ready');
    assert.equal(state.tab, 'history');
    assert.equal('autoRead' in state.settings, false);
    assert.equal('unread' in state.entries[0], false);
    assert.equal(state.entries[0].canOpen, true);
    await app.send('openEntry', { id: app.id });
    assert.equal(app.opened(), true);
    // An old panel that has not reloaded cannot write markers either.
    await app.send('viewed', { ids: [app.id] });
    await app.send('read', { id: app.id });
    await app.send('readAll');
    assert.deepEqual(fs.readdirSync(dir), [app.id + '.ref']);
    assert.equal(history(app.directory)[0].pending, true);
    fs.writeFileSync(path.join(dir, app.id + '.done'), '');
    const finished = await app.send('ready');
    assert.equal(finished.entries[0].pending, false);
    assert.equal(finished.entries[0].canOpen, true);
});

test('clearing the single history log requires confirmation and retains active requests', windows, async t => {
    const app = await host(t);
    const folder = path.join(app.directory, 'receipts');
    await app.send('ready');
    await app.send('clear');
    assert.equal(history(app.directory).length, 1);
    app.confirmClear();
    const cleared = await app.send('clear');
    assert.deepEqual(cleared.entries, []);
    assert.deepEqual(history(app.directory), []);
    assert.deepEqual(fs.readdirSync(folder), [app.id + '.pending']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, app.id + '.pending'))).waiting, true);
    assert.notEqual(app.status.command, 'codexChime.history');
});

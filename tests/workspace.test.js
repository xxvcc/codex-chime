const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { trackWorkspace, routeFor, registrations } = require('../workspace');
const { sidebarHint, titles } = require('../identity');
const { virtualId } = require('../remote-bridge');

test('sidebar evidence overrides the old cwd and manual bindings require a live window', () => {
    const session = randomUUID();
    const marker = 'thread_stream_view_activity_changed active=true conversationId=' + session;
    const original = { roots: ['D:\\Old'], windowId: randomUUID() };
    const resumed = { roots: ['D:\\New'], windowId: randomUUID(), ...sidebarHint(marker) };
    const binding = { windowId: original.windowId, project: original.roots[0] };
    const locate = pref => routeFor([original, resumed], session, 'D:\\Old', session, pref);
    assert.equal(locate().project, 'D:\\New');
    assert.equal(locate().source, 'sidebar');
    assert.equal(locate(binding).source, 'manual');
    assert.equal(locate({ ...binding, windowId: randomUUID() }).host, undefined);
    assert.equal(sidebarHint(marker + '\nActivating Codex extension').sidebar, '');
    const other = randomUUID();
    const concurrent = sidebarHint(marker + '\n' + marker.replace(session, other));
    assert.equal(concurrent.sidebar, '');
    assert.deepEqual(concurrent.multiple, [session, other].sort());
    assert.equal(sidebarHint(marker + '\n' + marker.replace('true', 'false')).visible, '');
});

test('a visible sidebar wins over historical evidence, ties keep the original directory', () => {
    const session = randomUUID();
    const prior = { roots: ['D:\\Old'], sidebar: session, visibleSidebar: '' };
    const next = { roots: ['D:\\New'], sidebar: session, visibleSidebar: session };
    const route = () => routeFor([prior, next], session, 'D:\\Old', randomUUID());
    assert.equal(route().project, 'D:\\New');
    prior.visibleSidebar = session;
    assert.equal(route().ambiguous, true);
});

test('title index reuses unchanged files and detects replacement or removal', t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-title-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
    const file = path.join(home, 'session_index.jsonl');
    const directory = path.join(home, 'codex-chime');
    const id = randomUUID();
    fs.writeFileSync(file, JSON.stringify({ id, thread_name: 'one' }));
    const initial = titles(directory);
    assert.equal(initial.get(id), 'one');
    assert.equal(titles(directory), initial);
    fs.writeFileSync(file + '.next', JSON.stringify({ id, thread_name: 'two' }));
    fs.renameSync(file + '.next', file);
    assert.equal(titles(directory).get(id), 'two');
    fs.unlinkSync(file);
    assert.equal(titles(directory).size, 0);
});

function setup(t, { initial, remoteName, sidebar } = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-workspace-'));
    const first = path.join(directory, '项目');
    const nested = path.join(first, 'nested');
    fs.mkdirSync(nested, { recursive: true });
    const legacy = path.join(directory, 'workspaces', process.ppid + '.txt');
    fs.mkdirSync(path.dirname(legacy));
    fs.writeFileSync(legacy, first);
    const folder = fsPath => ({ uri: { scheme: 'file', fsPath } });
    const callbacks = {};
    const register = key => handler => {
        callbacks[key] = handler;
        return { dispose() { delete callbacks[key]; } };
    };
    class TabInputCustom {
        constructor(uri, viewType) { this.uri = uri; this.viewType = viewType; }
    }
    const tab = id => ({
        input: new TabInputCustom({ scheme: 'openai-codex', authority: 'route', path: '/local/' + id },
            'chatgpt.conversationEditor')
    });
    const commands = [];
    const tabs = {
        activeTabGroup: { activeTab: initial && tab(initial) },
        get all() { return [{ tabs: this.activeTabGroup.activeTab ? [this.activeTabGroup.activeTab] : [] }]; },
        onDidChangeTabs: register('tabs'),
        onDidChangeTabGroups: register('groups')
    };
    const vscode = {
        TabInputCustom,
        env: { remoteName },
        Uri: { from: value => value },
        workspace: {
            name: 'Demo',
            workspaceFolders: [folder(first), folder(nested)],
            onDidChangeWorkspaceFolders: register('roots')
        },
        window: { state: { focused: !!(initial || sidebar), active: true }, tabGroups: tabs,
            onDidChangeWindowState: register('focus') },
        extensions: { getExtension: id => id === 'openai.chatgpt' },
        commands: {
            async executeCommand(command, uri, viewType) {
                commands.push(command);
                if (command === 'workbench.action.focusWindow') {
                    vscode.window.state.focused = true;
                    callbacks.focus();
                } else if (command === 'vscode.openWith') {
                    tabs.activeTabGroup.activeTab = { input: new TabInputCustom(uri, viewType) };
                    callbacks.tabs();
                }
            }
        }
    };
    const opened = [];
    const openedViews = [];
    const viewed = [];
    const preferences = new Map();
    const workspaceState = {
        get: key => preferences.get(key),
        update: (key, value) => preferences.set(key, value)
    };
    const context = { subscriptions: [], workspaceState };
    if (sidebar) {
        context.logUri = { fsPath: path.join(directory, 'chime') };
        const log = path.join(directory, 'openai.chatgpt', 'Codex.log');
        fs.mkdirSync(path.dirname(log));
        fs.writeFileSync(log, sidebar);
        t.mock.method(fs, 'watchFile', (file, options, refresh) => {
            assert.equal(file, log);
            callbacks.sidebar = text => {
                fs.appendFileSync(file, text);
                refresh();
            };
        });
    }
    const workspace = trackWorkspace(context, vscode, directory, (id, view) => {
        opened.push(id);
        openedViews.push(view);
    }, view => viewed.push(view));
    const file = path.join(directory, 'workspaces', process.pid + '.json');
    const route = { ...workspace.current(), project: nested, session: randomUUID(), id: randomUUID() };
    t.after(() => {
        for (const item of context.subscriptions) item.dispose();
        // Windows may release handles after disposal. Retry on the real clock.
        t.mock.timers.reset();
        return fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return { context, directory, first, nested, callbacks, vscode, commands, workspace, file, legacy, route,
        opened, openedViews, viewed, tab };
}

const windows = { skip: process.platform !== 'win32' };

test('viewing requires a fresh arrival and uninterrupted foreground activity in the exact group', windows, t => {
    const session = randomUUID();
    const { viewed, vscode, callbacks, tab } = setup(t, { initial: session });
    const { state, tabGroups } = vscode.window;
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    callbacks.tabs();
    callbacks.focus();
    t.mock.timers.tick(2000);
    assert.deepEqual(viewed, []);
    state.focused = false;
    callbacks.focus();
    state.focused = true;
    callbacks.focus();
    t.mock.timers.tick(1400);
    tabGroups.activeTabGroup = { activeTab: tab(session) };
    callbacks.groups();
    t.mock.timers.tick(1499);
    assert.deepEqual(viewed, []);
    state.active = false;
    callbacks.focus();
    t.mock.timers.tick(2000);
    assert.deepEqual(viewed, []);
    state.active = true;
    callbacks.focus();
    const since = Date.now();
    t.mock.timers.tick(1499);
    callbacks.tabs();
    assert.deepEqual(viewed, []);
    t.mock.timers.tick(1);
    assert.deepEqual(viewed, [{ session, since, sourceId: undefined }]);
    const other = randomUUID();
    tabGroups.activeTabGroup.activeTab = tab(other);
    callbacks.tabs();
    t.mock.timers.tick(1500);
    assert.equal(viewed[1].session, other);
});

test('each new receipt has its own dwell and cannot outlive a tab change or disposal', windows, t => {
    const session = randomUUID();
    const { viewed, workspace, vscode, callbacks, tab, context } = setup(t);
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { state, tabGroups } = vscode.window;
    const id = randomUUID();
    tabGroups.activeTabGroup.activeTab = tab(session);
    callbacks.tabs();
    assert.equal(workspace.notice(session, undefined, id), false);
    state.focused = true;
    callbacks.focus();
    t.mock.timers.tick(1000);
    assert.equal(workspace.notice(randomUUID(), undefined, id), false);
    assert.equal(workspace.notice(session, undefined, id), true);
    t.mock.timers.tick(500);
    assert.deepEqual(viewed, [{ session, sourceId: undefined, since: 0 }]);
    assert.equal(workspace.notice(session, undefined, id), true);
    t.mock.timers.tick(1000);
    assert.deepEqual(viewed[1], { session, sourceId: undefined, since: 1000, id });
    workspace.notice(session, undefined, randomUUID());
    tabGroups.activeTabGroup.activeTab = undefined;
    callbacks.tabs();
    t.mock.timers.tick(1500);
    tabGroups.activeTabGroup.activeTab = tab(session);
    callbacks.tabs();
    workspace.notice(session, undefined, randomUUID());
    for (const disposable of context.subscriptions.splice(0)) disposable.dispose();
    t.mock.timers.tick(1500);
    assert.equal(viewed.length, 2);
});

test('remote visits require a connected matching source and survive only same-source heartbeats', windows, async t => {
    const original = randomUUID();
    const { viewed, workspace, vscode, callbacks, openedViews } = setup(t, { initial: original, remoteName: 'ssh-remote' });
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const sourceId = randomUUID();
    const host = { sourceId, roots: ['ssh:' + sourceId] };
    const session = virtualId(sourceId, original);
    const id = randomUUID();
    assert.equal(workspace.notice(original, undefined, id), false);
    workspace.setRemote(host);
    t.mock.timers.tick(1500);
    assert.deepEqual(viewed, []);
    assert.equal(workspace.notice(original, sourceId, id), false);
    assert.equal(workspace.notice(session, randomUUID(), id), false);
    assert.equal(workspace.notice(session, sourceId, id), true);
    workspace.setRemote(null);
    workspace.setRemote(host);
    t.mock.timers.tick(2000);
    assert.deepEqual(viewed, []);
    vscode.window.state.focused = false;
    callbacks.focus();
    vscode.window.state.focused = true;
    callbacks.focus();
    workspace.setRemote({ ...host });
    t.mock.timers.tick(1500);
    assert.deepEqual(viewed, [{ session, sourceId, since: 3500 }]);
    const route = { ...workspace.current(), remote: true, remoteSession: original, session, id, project: host.roots[0] };
    assert.equal(await workspace.open(route), true);
    assert.deepEqual(openedViews, [{ session, sourceId, since: 5000 }]);
    workspace.notice(session, sourceId, id);
    workspace.setRemote({ ...host, sourceId: randomUUID() });
    t.mock.timers.tick(1500);
    assert.equal(viewed.length, 1);
});

test('only an unambiguous live sidebar switch can establish a sidebar visit', windows, t => {
    const a = randomUUID();
    const b = randomUUID();
    const marker = (id, active) => 'thread_stream_view_activity_changed active=' + active + ' conversationId=' + id + '\n';
    const { viewed, callbacks, workspace, vscode, tab } = setup(t, { sidebar: marker(a, true) });
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    assert.equal(workspace.notice(a, undefined, randomUUID()), false);
    callbacks.sidebar(marker(a, false) + marker(b, true));
    t.mock.timers.tick(1500);
    assert.deepEqual(viewed, [{ session: b, sourceId: undefined, since: 0 }]);
    callbacks.sidebar(marker(a, true));
    vscode.window.tabGroups.activeTabGroup.activeTab = tab(a);
    callbacks.tabs();
    t.mock.timers.tick(1500);
    assert.equal(viewed.length, 1);
    callbacks.sidebar(marker(a, false));
    assert.equal(workspace.notice(a, undefined, randomUUID()), false);
});

test('a resumed sidebar keeps its workspace through a long turn and a cold start', windows, t => {
    const session = randomUUID();
    const marker = 'thread_stream_view_activity_changed active=true conversationId=' + session + '\n';
    const noise = 'background activity\n'.repeat(20000);
    const { callbacks, workspace, first, viewed } = setup(t, { sidebar: marker + noise });
    const locate = () => {
        const owner = { ...workspace.current(), roots: [first] };
        const old = { windowId: randomUUID(), roots: ['D:\\Old'], focused: true };
        return routeFor([old, owner], session, 'D:\\Old', randomUUID());
    };
    assert.equal(locate().project, first);
    // The original marker eventually falls outside even the initial scan limit.
    for (let i = 0; i < 12; i++) callbacks.sidebar(noise);
    assert.equal(locate().project, first);
    callbacks.sidebar(noise.repeat(12));
    assert.equal(locate().source, 'sidebar');
    assert.equal(locate().project, first);
    callbacks.sidebar(marker.replace('true', 'false'));
    assert.equal(workspace.current().visibleSidebar, '');
    assert.equal(locate().project, first);
    callbacks.sidebar('Activating Codex extension\n');
    assert.equal(locate().project, 'D:\\Old');
    assert.deepEqual(viewed, []);
});

test('cold start can recover an old sidebar marker beyond 4 MiB and reject recycled PIDs', windows, t => {
    const session = randomUUID();
    const sidebar = 'thread_stream_view_activity_changed active=true conversationId=' + session + '\n'
        + 'irrelevant background line\n'.repeat(210000);
    const { workspace, directory, file } = setup(t, { sidebar });
    assert.equal(workspace.current().sidebar, session);
    assert.equal(registrations(directory).length, 1);
    fs.utimesSync(file, 1, 1);
    assert.deepEqual(registrations(directory), []);
});

test('sidebar log splits, replacement and reactivation do not create false visits', windows, t => {
    const a = randomUUID();
    const b = randomUUID();
    const marker = id => 'thread_stream_view_activity_changed active=true conversationId=' + id + '\n';
    const { directory, workspace, viewed, callbacks } = setup(t, { sidebar: marker(a) });
    const file = path.join(directory, 'openai.chatgpt', 'Codex.log');
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    callbacks.sidebar(marker(b).slice(0, -10));
    assert.equal(workspace.current().sidebar, a);
    callbacks.sidebar(marker(b).slice(-10));
    assert.equal(workspace.current().sidebar, '');
    assert.deepEqual(workspace.current().visibleConversations, [a, b].sort());
    fs.writeFileSync(file, marker(a));
    callbacks.sidebar('other records\n'.repeat(20));
    assert.equal(workspace.current().visibleSidebar, a);
    callbacks.sidebar('Activating Codex extension\n' + marker(b));
    assert.equal(workspace.current().visibleSidebar, b);
    t.mock.timers.tick(1600);
    assert.deepEqual(viewed, []);
    fs.renameSync(file, file + '.old');
    callbacks.sidebar('new log\n');
    assert.equal(workspace.current().sidebar, '');
});

test('an equal-length rewrite with a matching log suffix replaces old sidebar evidence', windows, t => {
    const a = randomUUID();
    const b = randomUUID();
    const log = id => 'thread_stream_view_activity_changed active=true conversationId=' + id +
        '\n' + 'same background records\n'.repeat(20);
    const { directory, workspace, callbacks } = setup(t, { sidebar: log(a) });
    assert.equal(workspace.current().visibleSidebar, a);
    fs.writeFileSync(path.join(directory, 'openai.chatgpt', 'Codex.log'), log(b));
    callbacks.sidebar('');
    assert.equal(workspace.current().visibleSidebar, b);
});

test('a locked window registration is retried without losing the prior route or restoring a stale one', windows, t => {
    const { callbacks, vscode, file } = setup(t);
    const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const block = () => t.mock.method(fs, 'renameSync', () => {
        throw Object.assign(new Error('busy'), { code: 'EPERM' });
    }, { times: 1 });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    block();
    vscode.window.state.focused = true;
    callbacks.focus();
    assert.equal(read().focused, false);
    t.mock.timers.tick(50);
    assert.equal(read().focused, true);
    block();
    vscode.window.state.focused = false;
    callbacks.focus();
    vscode.workspace.workspaceFolders.length = 0;
    callbacks.roots();
    t.mock.timers.tick(1000);
    assert.equal(fs.existsSync(file), false);
});

test('workspace updates track focus and only identify verified Codex editor tabs', windows, t => {
    const { first, nested, callbacks, vscode, workspace, file, legacy, route } = setup(t);
    const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(read().roots, [first, nested]);
    assert.equal(read().focused, false);
    vscode.window.state.focused = true;
    callbacks.focus();
    assert.equal(read().focused, true);
    const uri = { scheme: 'openai-codex', authority: 'route', path: '/local/' + route.session };
    const input = new vscode.TabInputCustom(uri, 'another.editor');
    vscode.window.tabGroups.activeTabGroup.activeTab = { input };
    callbacks.tabs();
    assert.equal(read().activeSession, '');
    input.viewType = 'chatgpt.conversationEditor';
    callbacks.groups();
    assert.equal(read().activeSession, route.session);
    vscode.workspace.workspaceFolders.pop();
    callbacks.roots();
    assert.deepEqual(workspace.current().roots, [first]);
    assert.deepEqual(read().roots, [first]);
    vscode.workspace.workspaceFolders.length = 0;
    callbacks.roots();
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.readFileSync(legacy, 'utf8'), first);
});

test('split editor registration includes visible Codex tabs and namespaces SSH identities', windows, t => {
    const { callbacks, vscode, workspace, file } = setup(t);
    const sessions = [randomUUID(), randomUUID(), randomUUID()];
    const [first, second, hidden] = sessions.map(id => ({
        input: new vscode.TabInputCustom({ scheme: 'openai-codex', authority: 'route', path: '/local/' + id },
            'chatgpt.conversationEditor')
    }));
    const groups = vscode.window.tabGroups;
    const all = [{ activeTab: first, tabs: [first, hidden] }, { activeTab: second, tabs: [second] }];
    Object.defineProperty(groups, 'all', { value: all });
    groups.activeTabGroup = all[0];
    callbacks.groups();
    const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(read().visibleSessions, sessions.slice(0, 2));
    assert.equal(read().activeSession, sessions[0]);
    assert.ok(read().sessions.includes(sessions[2]));
    const sourceId = randomUUID();
    workspace.setRemote({ roots: ['ssh:' + sourceId], sourceId });
    const remoteIds = sessions.map(id => virtualId(sourceId, id));
    assert.deepEqual(read().visibleSessions, remoteIds.slice(0, 2));
    assert.equal(read().activeSession, remoteIds[0]);
    all[0].activeTab = hidden;
    callbacks.tabs();
    assert.deepEqual(read().visibleSessions, [remoteIds[2], remoteIds[1]]);
});

test('only the owning window and project can receive a session navigation', windows, async t => {
    const { commands, workspace, route, opened, openedViews, viewed, vscode } = setup(t);
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    for (const invalid of [{ windowId: randomUUID() }, { project: 'C:\\Other' }, { session: '../invalid' }, { id: '' }]) {
        assert.equal(await workspace.open({ ...route, ...invalid }), false);
    }
    assert.deepEqual(commands, []);
    assert.equal(await workspace.open(route), true);
    assert.deepEqual(commands, ['workbench.action.focusWindow', 'vscode.openWith']);
    assert.deepEqual(opened, [route.id]);
    assert.deepEqual(openedViews, [{ session: route.session, since: 0, sourceId: undefined }]);
    t.mock.timers.tick(1500);
    assert.deepEqual(viewed, []);
    vscode.extensions.getExtension = () => undefined;
    assert.equal(await workspace.open({ ...route, session: randomUUID(), id: randomUUID() }), false);
    assert.equal(commands.at(-1), 'workbench.action.focusWindow');
    assert.deepEqual(opened, [route.id]);
});

test('an unmatched task opens its exact conversation locally without taking over its project', windows, async t => {
    const { workspace, route, vscode, callbacks, opened, commands } = setup(t);
    vscode.workspace.workspaceFolders.pop();
    callbacks.roots();
    vscode.window.state.focused = true;
    const { session, id } = route;
    const project = 'F:\\OtherProject';
    const task = { session, project, id, source: 'session' };
    assert.equal(await workspace.openTask(task), true);
    assert.deepEqual(commands, ['vscode.openWith']);
    assert.equal(workspace.current().activeSession, session);
    assert.deepEqual(opened, [id]);
    const locate = () => routeFor([workspace.current()], session, project, id);
    assert.equal(locate().project, project);
    const tabs = vscode.window.tabGroups;
    const tab = tabs.activeTabGroup.activeTab;
    tabs.activeTabGroup.activeTab = undefined;
    callbacks.tabs({ closed: [tab] });
    tabs.activeTabGroup.activeTab = tab;
    assert.equal(locate().source, 'editor');
});

test('a visiting session keeps its project through reload until the last split closes', windows, async t => {
    const { context, directory, workspace, vscode, callbacks, route } = setup(t);
    vscode.workspace.workspaceFolders.pop();
    vscode.window.state.focused = true;
    const { session, id } = route;
    const project = 'F:\\OtherProject';
    assert.equal(await workspace.openTask({ session, id, project }), true);
    for (const item of context.subscriptions.splice(0)) item.dispose();
    const restored = trackWorkspace(context, vscode, directory, () => {});
    const locate = () => routeFor([restored.current()], session, project, id);
    const group = vscode.window.tabGroups.activeTabGroup;
    const tab = group.activeTab;
    assert.equal(locate().project, project);
    callbacks.tabs({ closed: [{ input: tab.input }] });
    assert.equal(locate().project, project);
    group.activeTab = undefined;
    callbacks.tabs({ closed: [tab] });
    assert.equal(context.workspaceState.get('visiting'), undefined);
    group.activeTab = tab;
    assert.equal(locate().source, 'editor');
});

test('task navigation rechecks reloaded windows and rejects invalid or unavailable sessions', windows, async t => {
    const { workspace, route, commands, opened, vscode } = setup(t);
    const stale = { ...route, windowId: randomUUID() };
    assert.equal(await workspace.openTask({ ...stale, session: '../wrong' }), false);
    assert.equal(await workspace.openTask({ ...stale, id: '' }), false);
    assert.equal(await workspace.openTask(undefined), false);
    assert.deepEqual(commands, []);
    assert.equal(await workspace.openTask(stale), true);
    assert.deepEqual(workspace.current().visiting, []);
    assert.deepEqual(opened, [route.id]);
    const missing = { session: randomUUID(), project: 'F:\\Closed', id: randomUUID() };
    vscode.commands.executeCommand = async () => { throw new Error('Missing editor'); };
    assert.equal(await workspace.openTask(missing), false);
    assert.deepEqual(workspace.current().visiting, []);
    vscode.extensions.getExtension = () => undefined;
    assert.equal(await workspace.openTask(missing), false);
    assert.deepEqual(opened, [route.id]);
});

test('PowerShell resolves the matching root and routes clicks to the originating host', windows, async t => {
    const { directory, route, opened, commands } = setup(t);
    await promisify(execFile)('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'routing.ps1'),
        directory, String(process.pid), route.session, route.id
    ], { windowsHide: true, timeout: 10000 });
    assert.deepEqual(commands, ['workbench.action.focusWindow', 'vscode.openWith']);
    assert.deepEqual(opened, [route.id]);
});

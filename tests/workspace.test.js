const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { trackWorkspace, routeFor, registrations } = require('../workspace');
const { sidebarHint } = require('../identity');
const { virtualId } = require('../remote-bridge');

test('sidebar evidence overrides the old cwd for notification routing', () => {
    const session = randomUUID();
    const marker = 'thread_stream_view_activity_changed active=true conversationId=' + session;
    const original = { roots: ['D:\\Old'], windowId: randomUUID() };
    const resumed = { roots: ['D:\\New'], windowId: randomUUID(), ...sidebarHint(marker) };
    const route = routeFor([original, resumed], session, 'D:\\Old', session);
    assert.equal(route.project, 'D:\\New');
    assert.equal(route.source, 'sidebar');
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
        window: { state: { focused: !!(initial || sidebar) }, tabGroups: tabs,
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
    const workspace = trackWorkspace(context, vscode, directory);
    const file = path.join(directory, 'workspaces', process.pid + '.json');
    const route = { ...workspace.current(), project: nested, session: randomUUID(), id: randomUUID() };
    t.after(() => {
        for (const item of context.subscriptions) item.dispose();
        // Windows may release handles after disposal. Retry on the real clock.
        t.mock.timers.reset();
        return fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return { context, directory, first, nested, callbacks, vscode, commands, workspace, file, legacy, route };
}

const windows = { skip: process.platform !== 'win32' };

test('remote notification navigation verifies the original session and current host before focusing', windows, async t => {
    const original = randomUUID();
    const { workspace, commands, vscode } = setup(t, { initial: original, remoteName: 'ssh-remote' });
    const sourceId = randomUUID();
    const host = { sourceId, roots: ['ssh:' + sourceId], codex: true };
    const session = virtualId(sourceId, original);
    workspace.setRemote(host);
    const route = { ...workspace.current(), remote: true, remoteSession: original, session,
        id: randomUUID(), project: host.roots[0] };
    assert.equal(await workspace.openNotification({ ...route, remoteSession: randomUUID() }), false);
    workspace.setRemote(null);
    assert.equal(await workspace.openNotification(route), false);
    workspace.setRemote({ ...host, sourceId: randomUUID() });
    assert.equal(await workspace.openNotification(route), false);
    assert.deepEqual(commands, []);
    workspace.setRemote(host);
    assert.equal(await workspace.openNotification(route), true);
    assert.deepEqual(commands, ['workbench.action.focusWindow']);
    const second = randomUUID();
    const next = virtualId(sourceId, second);
    assert.equal(await workspace.openNotification({ ...route, remoteSession: second, session: next }), true);
    assert.equal(workspace.current().activeSession, next);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.uri.path, '/local/' + second);
});

test('a live sidebar switch updates the window registration and split cards stay ambiguous', windows, t => {
    const a = randomUUID();
    const b = randomUUID();
    const marker = (id, active) => 'thread_stream_view_activity_changed active=' + active + ' conversationId=' + id + '\n';
    const { callbacks, file } = setup(t, { sidebar: marker(a, true) });
    const owner = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(owner().visibleSidebar, a);
    callbacks.sidebar(marker(a, false) + marker(b, true));
    assert.equal(owner().visibleSidebar, b);
    callbacks.sidebar(marker(a, true));
    assert.equal(owner().visibleSidebar, '');
    assert.deepEqual(owner().visibleConversations, [a, b].sort());
    callbacks.sidebar(marker(a, false));
    assert.equal(owner().visibleSidebar, b);
});

test('a resumed sidebar keeps its workspace through a long turn and a cold start', windows, t => {
    const session = randomUUID();
    const marker = 'thread_stream_view_activity_changed active=true conversationId=' + session + '\n';
    const noise = 'background activity\n'.repeat(20000);
    const { callbacks, workspace, first } = setup(t, { sidebar: marker + noise });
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

test('sidebar log splits, replacement and reactivation refresh the registered route', windows, t => {
    const a = randomUUID();
    const b = randomUUID();
    const marker = id => 'thread_stream_view_activity_changed active=true conversationId=' + id + '\n';
    const { directory, workspace, callbacks } = setup(t, { sidebar: marker(a) });
    const file = path.join(directory, 'openai.chatgpt', 'Codex.log');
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
    const { commands, workspace, route, vscode } = setup(t);
    for (const invalid of [{ windowId: randomUUID() }, { project: 'C:\\Other' }, { session: '../invalid' }, { id: '' }]) {
        assert.equal(await workspace.open({ ...route, ...invalid }), false);
    }
    assert.deepEqual(commands, []);
    assert.equal(await workspace.open(route), true);
    assert.deepEqual(commands, ['workbench.action.focusWindow', 'vscode.openWith']);
    assert.equal(workspace.current().activeSession, route.session);
    vscode.extensions.getExtension = () => undefined;
    assert.equal(await workspace.open({ ...route, session: randomUUID(), id: randomUUID() }), false);
    assert.equal(commands.at(-1), 'workbench.action.focusWindow');
    assert.equal(workspace.current().activeSession, route.session);
});

test('notification navigation and focus changes leave the pending receipt untouched', windows, async t => {
    const { workspace, directory, route, callbacks, vscode } = setup(t);
    const folder = path.join(directory, 'receipts');
    fs.mkdirSync(folder);
    const file = path.join(folder, route.id + '.ref');
    const original = JSON.stringify({ route, kind: 'question', waiting: true, tool_use_id: 'pending' });
    fs.writeFileSync(file, original);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    assert.equal(await workspace.openNotification(route), true);
    t.mock.timers.tick(3000);
    vscode.window.state.focused = false;
    callbacks.focus();
    vscode.window.state.focused = true;
    callbacks.focus();
    t.mock.timers.tick(3000);
    assert.equal(workspace.current().activeSession, route.session);
    assert.deepEqual(fs.readdirSync(folder), [route.id + '.ref']);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('a notification with no matching window opens locally without taking over its project', windows, async t => {
    const { workspace, route, vscode, callbacks, commands } = setup(t);
    vscode.workspace.workspaceFolders.pop();
    callbacks.roots();
    vscode.window.state.focused = true;
    const { session, id } = route;
    const project = 'F:\\OtherProject';
    const task = { session, project, id, source: 'session' };
    assert.equal(await workspace.openNotification(task), true);
    assert.deepEqual(commands, ['vscode.openWith']);
    assert.equal(workspace.current().activeSession, session);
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
    assert.equal(await workspace.openNotification({ session, id, project }), true);
    for (const item of context.subscriptions.splice(0)) item.dispose();
    const restored = trackWorkspace(context, vscode, directory);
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

test('notification navigation rechecks reloaded windows and rejects invalid or unavailable sessions', windows, async t => {
    const { workspace, route, commands, vscode } = setup(t);
    const stale = { ...route, windowId: randomUUID() };
    assert.equal(await workspace.openNotification({ ...stale, session: '../wrong' }), false);
    assert.equal(await workspace.openNotification({ ...stale, id: '' }), false);
    assert.equal(await workspace.openNotification(undefined), false);
    assert.deepEqual(commands, []);
    assert.equal(await workspace.openNotification(stale), true);
    assert.deepEqual(workspace.current().visiting, []);
    assert.equal(workspace.current().activeSession, route.session);
    const missing = { session: randomUUID(), project: 'F:\\Closed', id: randomUUID() };
    vscode.commands.executeCommand = async () => { throw new Error('Missing editor'); };
    assert.equal(await workspace.openNotification(missing), false);
    assert.deepEqual(workspace.current().visiting, []);
    vscode.extensions.getExtension = () => undefined;
    assert.equal(await workspace.openNotification(missing), false);
    assert.equal(workspace.current().activeSession, route.session);
});

test('PowerShell resolves the matching root and routes clicks to the originating host', windows, async t => {
    const { directory, route, workspace, commands } = setup(t);
    await promisify(execFile)('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'routing.ps1'),
        directory, String(process.pid), route.session, route.id
    ], { windowsHide: true, timeout: 10000 });
    assert.deepEqual(commands, ['workbench.action.focusWindow', 'vscode.openWith']);
    assert.equal(workspace.current().activeSession, route.session);
});

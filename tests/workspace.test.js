const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { trackWorkspace, routeFor } = require('../workspace');
const { sidebarHint } = require('../identity');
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

function setup(t) {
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
    const commands = [];
    const tabs = {
        activeTabGroup: {},
        get all() { return [{ tabs: this.activeTabGroup.activeTab ? [this.activeTabGroup.activeTab] : [] }]; },
        onDidChangeTabs: register('tabs'),
        onDidChangeTabGroups: register('groups')
    };
    const vscode = {
        TabInputCustom,
        Uri: { from: value => value },
        workspace: {
            name: 'Demo',
            workspaceFolders: [folder(first), folder(nested)],
            onDidChangeWorkspaceFolders: register('roots')
        },
        window: { state: { focused: false }, tabGroups: tabs, onDidChangeWindowState: register('focus') },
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
    const preferences = new Map();
    const workspaceState = {
        get: key => preferences.get(key),
        update: (key, value) => preferences.set(key, value)
    };
    const context = { subscriptions: [], workspaceState };
    const workspace = trackWorkspace(context, vscode, directory, id => opened.push(id));
    const file = path.join(directory, 'workspaces', process.pid + '.json');
    const route = { ...workspace.current(), project: nested, session: randomUUID(), id: randomUUID() };
    t.after(async () => {
        for (const item of context.subscriptions) item.dispose();
        await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return { context, directory, first, nested, callbacks, vscode, commands, workspace, file, legacy, route, opened };
}

const windows = { skip: process.platform !== 'win32' };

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
    const { commands, workspace, route, opened, vscode } = setup(t);
    for (const invalid of [{ windowId: randomUUID() }, { project: 'C:\\Other' }, { session: '../invalid' }, { id: '' }]) {
        assert.equal(await workspace.open({ ...route, ...invalid }), false);
    }
    assert.deepEqual(commands, []);
    assert.equal(await workspace.open(route), true);
    assert.deepEqual(commands, ['workbench.action.focusWindow', 'vscode.openWith']);
    assert.deepEqual(opened, [route.id]);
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

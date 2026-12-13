const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { observeSidebar } = require('./identity');
const { setTimeout: delay } = require('node:timers/promises');

const editor = 'chatgpt.conversationEditor';

function validId(value) {
    return typeof value === 'string' && value.length === 36 &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) &&
        value !== '00000000-0000-0000-0000-000000000000';
}

function activeSession(vscode) {
    return sessionId(vscode, vscode.window.tabGroups.activeTabGroup.activeTab?.input);
}

function sessionId(vscode, input) {
    if (!(input instanceof vscode.TabInputCustom) || input.viewType !== editor) return '';
    const uri = input.uri;
    if (uri.scheme !== 'openai-codex' || uri.authority !== 'route' || !uri.path.startsWith('/local/')) return '';
    const id = uri.path.slice('/local/'.length);
    return validId(id) ? id.toLowerCase() : '';
}

function pipeName(route) {
    return '\\\\.\\pipe\\CodexChime-' + route.host + '-' + route.windowId;
}

function validRoute(route) {
    return Number.isSafeInteger(route?.host) && route.host > 0 && route.host <= 0xffffffff &&
        validId(route.windowId) && validId(route.session) && validId(route.id) &&
        typeof route.project === 'string' && route.project.length > 0;
}

function requestOpen(route) {
    const { host, windowId, session, project, id, previous } = route;
    return new Promise(resolve => {
        const socket = net.createConnection(pipeName(route));
        socket.setTimeout(1200, () => socket.destroy());
        socket.on('error', () => resolve(false));
        socket.on('close', () => resolve(false));
        socket.once('data', reply => {
            resolve(reply[0] === 49);
            socket.destroy();
        });
        socket.write(JSON.stringify({ host, windowId, session, project, id, previous }) + '\n');
    });
}

// Each activation owns a distinct endpoint, including after an extension host restart.
function trackWorkspace(context, vscode, directory, onOpened) {
    const hosts = path.join(directory, 'workspaces');
    const windowId = randomUUID();
    const file = path.join(hosts, process.pid + '.json');
    let previous = '';
    let previousRoute;
    let disposed = false;
    const hint = observeSidebar(context, update);

    function current() {
        const folders = vscode.workspace.workspaceFolders || [];
        const roots = folders.map(folder => folder.uri)
            .filter(uri => uri.scheme === 'file' && /^[a-z]:\\./i.test(uri.fsPath))
            .map(uri => uri.fsPath.replace(/\\+$/, ''));
        return {
            name: vscode.workspace.name || '',
            // A partially local multi-root workspace cannot be treated as single-root.
            roots: roots.length === folders.length ? roots : [],
            host: process.pid, windowId,
            focused: vscode.window.state.focused,
            sessions: (vscode.window.tabGroups.all || []).flatMap(group =>
                group.tabs.map(tab => sessionId(vscode, tab.input)).filter(Boolean)),
            sidebar: hint().sidebar || '',
            visibleSidebar: hint().visible || '',
            activeSession: activeSession(vscode)
        };
    }

    function clear() {
        previous = '';
        try { fs.rmSync(file, { force: true }); } catch { /* Lifetime checks reject stale hosts. */ }
    }

    function update() {
        if (disposed) return;
        const registration = current();
        if (!registration.roots.length) return clear();
        const contents = JSON.stringify(registration);
        if (contents === previous) return;
        const temporary = file + '.tmp';
        try {
            fs.mkdirSync(hosts, { recursive: true });
            fs.writeFileSync(temporary, contents);
            fs.renameSync(temporary, file);
            previous = contents;
        } catch {
            clear();
            try { fs.rmSync(temporary, { force: true }); } catch { /* Read-only profile. */ }
        }
    }

    function owns(route) {
        return !disposed && route.host === process.pid && route.windowId === windowId &&
            current().roots.some(root => root.toLowerCase() === route.project.toLowerCase());
    }

    async function reveal(route) {
        if (!owns(route)) return;
        await vscode.commands.executeCommand('workbench.action.focusWindow');
        for (let i = 0; i < 30 && !vscode.window.state.focused; i++) await delay(50);
        if (!owns(route) || !vscode.window.state.focused) return;

        const session = route.session.toLowerCase();
        if (activeSession(vscode) !== session) {
            if (!vscode.extensions.getExtension('openai.chatgpt')) return;
            const uri = vscode.Uri.from({ scheme: 'openai-codex', authority: 'route', path: '/local/' + session });
            await vscode.commands.executeCommand('vscode.openWith', uri, editor, { preview: false, preserveFocus: false });
        }
        // openWith can resolve before the tab is active, or display an error page.
        for (let i = 0; i < 40 && !disposed && vscode.window.state.focused; i++) {
            if (activeSession(vscode) === session && owns(route)) {
                if (validRoute(route.previous)) previousRoute = route.previous;
                await onOpened(route.id);
                return;
            }
            await delay(50);
        }
    }

    function accept(route) {
        if (!validRoute(route) || !owns(route)) return false;
        // Acknowledge receipt immediately. Only a verified editor marks a notification read.
        reveal(route).catch(() => { /* The originating window remains the fallback. */ });
        return true;
    }

    async function open(route) {
        if (disposed || !validRoute(route)) return false;
        const owner = current();
        const session = owner.activeSession || owner.visibleSidebar;
        const previous = session && session !== route.session && owner.roots.length ? {
            host: owner.host, windowId, project: owner.roots[0], session, id: randomUUID()
        } : undefined;
        const request = { ...route, previous };
        return route.host === process.pid ? accept(request) : requestOpen(request);
    }

    async function back() {
        const route = previousRoute;
        previousRoute = undefined;
        if (route && await open(route)) return;
        await vscode.commands.executeCommand('workbench.action.navigateBack');
    }

    const server = net.createServer(socket => {
        socket.setTimeout(1500, () => socket.destroy());
        socket.on('error', () => socket.destroy());
        socket.setEncoding('utf8');
        let message = '';
        socket.on('data', chunk => {
            message += chunk;
            if (message.length > 65536) return socket.destroy();
            if (!message.includes('\n')) return;
            socket.pause();
            try { socket.end(accept(JSON.parse(message)) ? '1' : '0'); }
            catch { socket.end('0'); }
        });
    });
    server.on('error', () => { /* Project recognition still works without cross-window navigation. */ });
    server.listen(pipeName({ host: process.pid, windowId }));
    server.unref();
    update();
    try {
        for (const name of fs.readdirSync(hosts)) {
            if (!/^[1-9]\d*\.(txt|json)$/.test(name)) continue;
            try { process.kill(parseInt(name, 10), 0); }
            catch (error) {
                if (error.code === 'ESRCH') fs.rmSync(path.join(hosts, name), { force: true });
            }
        }
    } catch { /* The registry is optional. */ }
    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(update),
        vscode.window.onDidChangeWindowState(update),
        vscode.window.tabGroups.onDidChangeTabs(update),
        vscode.window.tabGroups.onDidChangeTabGroups(update),
        { dispose() {
            disposed = true;
            server.close();
            clear();
        } }
    );
    return { current, open, back };
}

// A background editor can own a resumed session whose original cwd is elsewhere.
// Directory-only ties are intentionally left unrouted, even if one window has focus.
function registrations(directory) {
    const folder = path.join(directory, 'workspaces');
    const result = [];
    let names;
    try { names = fs.readdirSync(folder); } catch { return result; }
    for (const name of names) {
        if (!/^[1-9]\d*\.json$/.test(name)) continue;
        try {
            const owner = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
            if (owner.host !== parseInt(name, 10) || !validId(owner.windowId) || !Array.isArray(owner.roots)) continue;
            process.kill(owner.host, 0);
            result.push(owner);
        } catch { /* Window closed, or registration still being written. */ }
    }
    return result;
}

function routeFor(owners, session, cwd, id, binding) {
    const directory = String(cwd || '').replaceAll('/', '\\').replace(/^\\\\\?\\/, '').replace(/\\+$/, '');
    const fallback = { session, project: directory, id, source: 'session' };
    if (!validId(session)) return fallback;
    const manual = owners.find(owner => owner.windowId === binding?.windowId && owner.roots.includes(binding?.project));
    if (binding && !manual) return { ...fallback, project: binding.project, ambiguous: true };
    const tabs = owners.filter(owner => owner.activeSession === session || owner.sessions?.includes(session));
    const sidebars = owners.filter(owner => owner.sidebar === session);
    const editors = manual ? [manual] : tabs.length ? tabs : sidebars;
    const candidates = [];
    for (const owner of editors.length ? editors : owners) {
        for (const root of owner.roots) {
            if (typeof root !== 'string' || !/^[a-z]:\\./i.test(root)) continue;
            const matches = (directory + '\\').toLowerCase().startsWith(root.toLowerCase() + '\\');
            if (manual ? root === binding.project : matches || (editors.length && owner.roots.length === 1)) {
                candidates.push({ owner, root });
            }
        }
    }
    if (editors.length > 1) return { ...fallback, ambiguous: true };
    candidates.sort((a, b) => b.root.length - a.root.length);
    if (!candidates.length) return fallback;
    if (candidates[0].root.length === candidates[1]?.root.length) return { ...fallback, ambiguous: true };
    const { owner, root } = candidates[0];
    const { host, windowId, focused, activeSession, name } = owner;
    const source = manual ? 'manual' : tabs.length ? 'editor' : sidebars.length ? 'sidebar' :
        owner.roots.length > 1 ? 'multi' : 'workspace';
    return { host, windowId, session, project: root, focused, name, id, source,
        activeSession: activeSession || owner.visibleSidebar || '' };
}

module.exports = { trackWorkspace, registrations, routeFor };

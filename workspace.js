const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { observeSidebar, validId, hasNotificationTarget } = require('./identity');
const { virtualId } = require('./remote-bridge');
const { createTurnProof } = require('./turn-origin');
const { setTimeout: delay } = require('node:timers/promises');

const editor = 'chatgpt.conversationEditor';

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
    const { host, windowId, session, project, id } = route;
    return new Promise(resolve => {
        const socket = net.createConnection(pipeName(route));
        socket.setTimeout(8000, () => socket.destroy());
        socket.on('error', () => resolve(false));
        socket.on('close', () => resolve(false));
        socket.once('data', reply => {
            resolve(reply[0] === 49);
            socket.destroy();
        });
        socket.write(JSON.stringify({ host, windowId, session, project, id, verify: true,
            remote: route.remote, sourceId: route.sourceId, remoteSession: route.remoteSession }) + '\n');
    });
}

// Derive every path from the host's own log directory. Registrations may
// name a window in this VS Code session, never an arbitrary log path.
function localTurnProof(context, directory) {
    const host = context.logUri?.fsPath && path.dirname(context.logUri.fsPath);
    const root = host && path.dirname(path.dirname(host));
    return createTurnProof(() => {
        if (!root || path.basename(host) !== 'exthost') return [];
        const rows = [];
        for (const owner of registrations(directory)) {
            if (owner.sourceId || owner.logSession !== path.basename(root) ||
                typeof owner.logWindow !== 'string' || !/^window[1-9]\d*$/.test(owner.logWindow)) continue;
            rows.push({ file: path.join(root, owner.logWindow, 'exthost', 'openai.chatgpt', 'Codex.log'),
                windowId: owner.windowId });
        }
        return rows;
    });
}

// Each activation owns a distinct endpoint, including after an extension host restart.
function trackWorkspace(context, vscode, directory) {
    const hosts = path.join(directory, 'workspaces');
    const windowId = randomUUID();
    const file = path.join(hosts, process.pid + '.json');
    let previous = '';
    let retryRegistration;
    let disposed = false;
    const visiting = new Set();
    const hint = observeSidebar(context, update);
    let remote;

    // Only restore visits that VS Code brought back with this workspace.
    const saved = context.workspaceState?.get('visiting');
    if (Array.isArray(saved)) {
        const open = new Set(current().sessions);
        for (const session of saved) if (open.has(session)) visiting.add(session);
        if (visiting.size !== saved.length) saveVisits();
    }

    function saveVisits() {
        if (!context.workspaceState) return;
        const ids = visiting.size ? [...visiting] : undefined;
        Promise.resolve(context.workspaceState.update('visiting', ids)).catch(() => {});
    }

    function current() {
        const folders = vscode.workspace.workspaceFolders || [];
        const groups = vscode.window.tabGroups.all || [];
        const originals = groups.flatMap(group =>
            group.tabs.map(tab => sessionId(vscode, tab.input)).filter(Boolean));
        const active = activeSession(vscode);
        const visible = new Set(groups.map(group => sessionId(vscode, group.activeTab?.input)).filter(Boolean));
        if (active) visible.add(active);
        if (remote) {
            return {
                ...remote, name: vscode.workspace.name || '', host: process.pid, windowId,
                focused: vscode.window.state.focused,
                sessions: originals.map(id => virtualId(remote.sourceId, id)),
                visibleSessions: [...visible].map(id => virtualId(remote.sourceId, id)),
                activeSession: active ? virtualId(remote.sourceId, active) : ''
            };
        }
        const sidebar = hint();
        const roots = folders.map(folder => folder.uri)
            .filter(uri => uri.scheme === 'file' && /^[a-z]:\\./i.test(uri.fsPath))
            .map(uri => uri.fsPath.replace(/\\+$/, ''));
        return {
            name: vscode.workspace.name || '',
            // A partially local multi-root workspace cannot be treated as single-root.
            roots: roots.length === folders.length ? roots : [],
            host: process.pid, windowId,
            focused: vscode.window.state.focused,
            sessions: originals,
            visibleSessions: [...visible],
            visiting: [...visiting],
            sidebar: sidebar.sidebar || '',
            visibleSidebar: sidebar.visible || '',
            visibleConversations: sidebar.multiple,
            activeSession: active
        };
    }

    function clear() {
        clearTimeout(retryRegistration);
        previous = '';
        try { fs.rmSync(file, { force: true }); } catch { /* Lifetime checks reject stale hosts. */ }
    }

    function update() {
        if (disposed) return;
        const registration = current();
        registration.editorPid = Number(process.env.VSCODE_PID || process.ppid);
        if (!remote && !vscode.env?.remoteName && context.logUri?.fsPath) {
            const folder = path.dirname(path.dirname(context.logUri.fsPath));
            if (/^window[1-9]\d*$/.test(path.basename(folder))) {
                registration.logWindow = path.basename(folder);
                registration.logSession = path.basename(path.dirname(folder));
            }
        }
        if (!registration.roots.length && !registration.logWindow) return clear();
        const contents = JSON.stringify(registration);
        clearTimeout(retryRegistration);
        if (contents !== previous) publishRegistration(contents);
    }

    function publishRegistration(contents, attempt = 0) {
        const temporary = file + '.tmp';
        try {
            fs.mkdirSync(hosts, { recursive: true });
            fs.writeFileSync(temporary, contents);
            fs.renameSync(temporary, file);
            previous = contents;
        } catch (error) {
            try { fs.rmSync(temporary, { force: true }); } catch { /* Read-only profile. */ }
            // A Windows reader can briefly block the rename. Keep the last
            // complete registration until the latest snapshot can replace it.
            if (attempt < 5 && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) {
                retryRegistration = setTimeout(() => publishRegistration(contents, attempt + 1), 50 * (attempt + 1));
            } else clear();
        }
    }

    function owns(route) {
        if (remote || route.remote) {
            if (!remote || !route.remote || route.sourceId !== remote.sourceId ||
                !validId(route.remoteSession) || virtualId(remote.sourceId, route.remoteSession) !== route.session) return false;
        }
        return !disposed && route.host === process.pid && route.windowId === windowId &&
            current().roots.some(root => root.toLowerCase() === route.project.toLowerCase());
    }

    async function reveal(route, localFallback = false) {
        const session = (route.remote ? route.remoteSession : route.session).toLowerCase();
        const available = () => !disposed && (localFallback || owns(route));
        if (!available()) return false;
        try {
            if (!localFallback || !vscode.window.state.focused) {
                await vscode.commands.executeCommand('workbench.action.focusWindow');
                for (let i = 0; i < 30 && !vscode.window.state.focused; i++) await delay(50);
            }
            if (!available() || !vscode.window.state.focused) return false;
            if (activeSession(vscode) !== session) {
                if (route.remote ? !remote?.codex : !vscode.extensions.getExtension('openai.chatgpt')) return false;
                // Viewing a task from a closed project must not rename it to this workspace.
                if (localFallback && !current().sessions.includes(session)) {
                    visiting.add(session);
                    saveVisits();
                }
                const uri = vscode.Uri.from({ scheme: 'openai-codex', authority: 'route', path: '/local/' + session });
                await vscode.commands.executeCommand('vscode.openWith', uri, editor, { preview: false, preserveFocus: false });
            }
            // openWith can resolve before VS Code publishes the active tab.
            for (let i = 0; i < 40 && !disposed && vscode.window.state.focused; i++) {
                if (activeSession(vscode) === session && available()) return true;
                await delay(50);
            }
        } catch {
            return false;
        } finally {
            if (localFallback && !disposed && !current().sessions.includes(session) && visiting.delete(session)) {
                saveVisits();
            }
        }
        return false;
    }

    async function open(route) {
        if (disposed || !validRoute(route)) return false;
        return route.host === process.pid ? reveal(route) : requestOpen(route);
    }

    async function openNotification(route) {
        if (disposed || !hasNotificationTarget(route)) return false;
        const owners = registrations(directory);
        const { session, id, project } = route;
        if (route.remote) {
            const fresh = remoteRoute(owners, route, id);
            if (fresh.ambiguous) {
                const options = matchingWindows(owners, route).map(owner => ({
                    label: owner.name || owner.hostLabel, description: owner.hostLabel + ' · PID ' + owner.host, owner
                }));
                const picked = await vscode.window.showQuickPick(options, { title: 'Codex Chime · SSH' });
                return !!picked && open(remoteRoute([picked.owner], route, id));
            }
            return validRoute(fresh) && open(fresh);
        }
        // A notification can outlive the window that published it.
        const fresh = routeFor(owners, session, project, id);
        if (validRoute(fresh)) return open(fresh);
        if (validRoute(route) && owners.some(owner => owner.host === route.host &&
            owner.windowId === route.windowId && owner.roots.includes(project))) return open(route);
        if (vscode.env?.remoteName) return false;
        return reveal({ session, id }, true);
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
            let route;
            try { route = JSON.parse(message); }
            catch { return socket.end('0'); }
            if (!validRoute(route) || !owns(route)) return socket.end('0');
            const opened = reveal(route);
            // Desktop cards still expect immediate acknowledgement within one second.
            if (!route.verify) return socket.end('1');
            socket.setTimeout(8000);
            opened.then(ok => socket.end(ok ? '1' : '0'));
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
        vscode.window.tabGroups.onDidChangeTabs(event => {
            if (visiting.size && event?.closed?.length) {
                const open = new Set(current().sessions);
                const before = visiting.size;
                for (const tab of event.closed) {
                    const session = sessionId(vscode, tab.input);
                    if (!open.has(session)) visiting.delete(session);
                }
                if (visiting.size !== before) saveVisits();
            }
            update();
        }),
        vscode.window.tabGroups.onDidChangeTabGroups(update),
        { dispose() {
            disposed = true;
            server.close();
            clear();
        } }
    );
    return { current, open, openNotification, windowId, setRemote(value) { remote = value; update(); } };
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
            const file = path.join(folder, name);
            const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (owner.host !== parseInt(name, 10) || !validId(owner.windowId) || !Array.isArray(owner.roots)) continue;
            process.kill(owner.host, 0);
            // A live PID can belong to a different incarnation of the extension host.
            if (owner.host === process.pid) {
                if (fs.statSync(file).mtimeMs + 2000 < performance.timeOrigin) continue;
            } else if (process.platform === 'win32' && !fs.existsSync(pipeName(owner))) continue;
            result.push(owner);
        } catch { /* Window closed, or registration still being written. */ }
    }
    return result;
}

function matchingWindows(owners, route) {
    const matches = owners.filter(owner => owner.sourceId === route.sourceId && owner.roots.includes(route.project));
    const tabs = matches.filter(owner => owner.sessions?.includes(route.session));
    return tabs.length ? tabs : matches;
}

function remoteRoute(owners, task, id) {
    const project = task.cwd || task.project;
    const session = task.threadId || task.session;
    const route = { id, project, session, remote: true, source: 'remote', sourceId: task.sourceId,
        remoteSession: task.remoteSession, hostLabel: task.hostLabel, projectName: task.projectName };
    const matches = matchingWindows(owners, route);
    if (matches.length !== 1) return { ...route, ambiguous: matches.length > 1 };
    const { host, windowId, focused, activeSession } = matches[0];
    return { ...route, host, windowId, focused, activeSession };
}

function routeFor(owners, session, cwd, id, originWindowId) {
    owners = owners.filter(owner => !owner.sourceId);
    const origin = originWindowId && owners.find(owner => owner.windowId === originWindowId);
    if (origin) owners = [origin];
    const directory = String(cwd || '').replaceAll('/', '\\').replace(/^\\\\\?\\/, '').replace(/\\+$/, '');
    const fallback = { session, project: directory, id, source: 'session' };
    if (!validId(session)) return fallback;
    const local = owners.filter(owner => !owner.visiting?.includes(session));
    const tabs = local.filter(owner => owner.activeSession === session || owner.sessions?.includes(session));
    const visible = local.filter(owner => owner.visibleSidebar === session);
    const sidebars = visible.length ? visible : local.filter(owner => owner.sidebar === session);
    const editors = tabs.length ? tabs : sidebars;
    const candidates = [];
    for (const owner of editors.length ? editors : owners) {
        for (const root of owner.roots) {
            if (typeof root !== 'string' || !/^[a-z]:\\./i.test(root)) continue;
            const matches = (directory + '\\').toLowerCase().startsWith(root.toLowerCase() + '\\');
            if (matches || (editors.length && owner.roots.length === 1)) {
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
    const source = tabs.length ? 'editor' : sidebars.length ? 'sidebar' :
        owner.roots.length > 1 ? 'multi' : 'workspace';
    return { host, windowId, session, project: root, focused, name, id, source,
        activeSession: activeSession || owner.visibleSidebar || '' };
}

module.exports = { trackWorkspace, localTurnProof, registrations, routeFor, remoteRoute };

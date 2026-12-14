const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const integration = require('./integration');
const { confirmHook, consentMessage } = require('./consent');
const { replay } = require('./replay');
const { readSettings, updateSettings, setPresentation, history, pendingEntries, reference, markRead, checkWave,
    signals, validPolicy, themes, builtins } = require('./settings');
const { packSounds, unpackSounds } = require('./soundpack');

const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const directory = path.join(home, 'codex-chime');
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const { trackWorkspace, registrations } = require('./workspace');
const { autoRead } = require('./auto-read');
const { clients, receiptClient, sourceEnabled } = require('./sources');
const { logService } = require('./log-service');
const { shareTasks, floatingPanel } = require('./live');
const { inspectAudio, diagnosticReport, setupMuted, systemQuiet, checkAudioFiles } = require('./diagnostics');
const { setupIssues } = require('./setup-health');
const { setupNotices } = require('./setup-notices');
const { remoteBridge } = require('./remote-bridge');
const { cardActions } = require('./remote-inbox');

function translatedIssue(message, language) {
    if (language !== 'en' || !message || !/[\u4e00-\u9fff]/.test(message)) return message;
    if (message.includes('其他 notify')) return 'A different notify command is configured. Review it before connecting.';
    if (message.includes('音频缺失')) return 'The existing player or sound files are missing. Check the configured path.';
    if (message.includes('运行文件有更新')) return 'An update to the local player is available.';
    if (message.includes('接入尚未完成')) return 'Connect Codex to add the missing notification handlers.';
    if (message.includes('试听失败')) return 'Preview failed. Check the audio file, output device and PowerShell.';
    if (message.includes('WAV')) return 'Choose a local 16-bit PCM WAV file, up to 3 seconds and 4 MB.';
    if (message.includes('音效包')) return 'Invalid Codex Chime sound pack.';
    if (message.includes('设置文件')) return 'Check your Codex Chime settings file.';
    if (message.includes('本地修改')) return 'The local player was modified. Check codex-chime/runtime.';
    if (message.includes('项目文件夹')) return 'Choose a local project folder.';
    return 'Check the Codex configuration, file permissions and TOML format.';
}

function webPage(context, webview) {
    const base = vscode.Uri.joinPath(context.extensionUri, 'media');
    const source = fs.readFileSync(path.join(base.fsPath, 'index.html'), 'utf8');
    return source.replaceAll('{{origin}}', webview.cspSource)
        .replaceAll('{{media}}', webview.asWebviewUri(base).toString());
}

async function pickMute(en) {
    const options = [15, 30, 60].map(minutes => ({
        label: en ? 'Mute for ' + minutes + ' minutes' : '静音 ' + minutes + ' 分钟', minutes
    }));
    options.unshift({ label: en ? 'Resume now' : '立即恢复', minutes: 0 });
    const picked = await vscode.window.showQuickPick(options, { title: en ? 'Codex Chime · Snooze' : 'Codex Chime · 临时静音' });
    return picked?.minutes;
}

async function preview(context, kind, project) {
    const player = path.join(context.extensionPath, 'codex-sound.ps1');
    const args = ['-NoProfile', '-NonInteractive', '-File', player, '-Signal', signals[kind], '-Preview'];
    if (project) args.push('-Project', project);
    try {
        await promisify(execFile)(powershell, args, { windowsHide: true, timeout: 9000 });
    } catch {
        throw new Error('试听失败，请检查 WAV 文件、音频设备和 Windows PowerShell。');
    }
}

async function testChannel(context, channel, language, selected, kind) {
    const script = path.join(context.extensionPath, 'chime-windows.ps1');
    const document = vscode.window.activeTextEditor?.document;
    const workspace = (document && vscode.workspace.getWorkspaceFolder(document.uri))
        || vscode.workspace.workspaceFolders?.find(folder => folder.uri.scheme === 'file');
    const project = selected || (workspace?.uri.scheme === 'file' ? workspace.uri.fsPath : '');
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-File', script,
        '-TestChannel', channel, '-TestLanguage', language];
    if (project) args.push('-TestProject', project);
    if (kind) args.push('-TestKind', kind);
    try {
        const { stdout } = await promisify(execFile)(powershell, args, { windowsHide: true, timeout: 95000 });
        if (channel === 'all') return 'channelsDone';
        if (channel === 'voice') return 'speechDone';
        const result = stdout.trim();
        if (result === 'activated') return 'activated';
        if (result === 'dismissed') return 'dismissed';
        return 'noTarget';
    } catch {
        if (channel === 'all') return 'allFailure';
        return channel === 'voice' ? 'speechFailure' : 'cardFailure';
    }
}

function activate(context) {
    if (process.platform !== 'win32') return;
    const workspace = trackWorkspace(context, vscode, directory, (id, view) => {
        markRead(directory, id);
        refresh({ view });
    }, view => refresh({ view }));
    const reads = autoRead(directory, (session, sourceId, id) => workspace.notice(session, sourceId, id));
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
    status.name = 'Codex Chime';
    status.command = 'codexChime.open';
    let panel;
    let settings;
    let connection = integration.inspect(home, context.extensionPath);
    let trust = {};
    let lastApproval;
    let reloadPending = false;
    let editingHooks = false;
    let disposed = false;
    let offered = false;
    let diagnostics;
    const notices = setupNotices(directory, workspace.windowId);
    const errorSince = new Map();
    const confirmedHealthy = new Set();
    let issues = [];
    let focusIssue;
    let checkingNotice = false;
    let quietUntil = 0;
    let nextFileCheck = 0;
    const tr = (zh, en) => settings?.language === 'en' ? en : zh;
    let activeTab = connection.issue ? 'check' : 'sounds';
    let scope = '';
    let busy = false;
    let testing = false;
    let checking = false;
    let pending = 0;
    let request = 0;
    let readRefresh;
    function onInteraction(event) {
        if (disposed || !settings?.autoRead || settings.presentation) return;
        reads.record(event);
        // One log scan or remote frame can contain several answers.
        readRefresh ??= setImmediate(() => {
            readRefresh = undefined;
            if (!disposed) refresh();
        });
    }
    const service = logService({
        directory, powershell, extensionPath: context.extensionPath,
        onInteraction,
        onDeliveryError: recheckFiles,
        connection: () => ({
            ...connection,
            approval: connection.approval && !['untrusted', 'disabled', 'modified'].includes(trust.approval)
        }),
        changed: refresh, includeSummary: () => settings?.showSummary
    });
    let live;
    const shared = shareTasks(directory);
    let snapshot;
    const remote = remoteBridge(vscode, directory, workspace.windowId, workspace.setRemote, refresh, onInteraction);
    const consumeCards = cardActions(directory, async action => {
        if (settings.presentation || Date.now() - action.at > 10000) return false;
        const ref = reference(directory, action.id);
        if (!sourceEnabled(settings.sources, receiptClient(action, ref))) return false;
        const route = ref?.route || action.route;
        if (action.kind === 'open') return workspace.openTask(route, settings.sessions[route?.session]?.binding);
        if (action.kind !== 'fallback' || !settings.enabled || settings.mode === 'silent' ||
            settings.muteUntil > Date.now()) return false;
        const openLabel = tr('查看', 'View');
        const job = ref?.kind || action.event;
        const label = job === 'approval' ? tr('审批请求', 'Approval requested')
            : job === 'question' ? tr('等待回复', 'Awaiting input') : tr('任务提醒', 'Task notification');
        void vscode.window.showInformationMessage('Codex Chime · ' + label, openLabel).then(choice => {
            if (choice === openLabel && !settings.presentation) {
                if (ref) return safeHandle({ type: 'openEntry', id: action.id });
                return open('history');
            }
        });
        return true;
    });
    const floating = floatingPanel({
        directory, powershell, extensionPath: context.extensionPath,
        action(action, id) {
            if (action === 'error' || action === 'close') {
                if (action === 'error') vscode.window.showWarningMessage(tr(
                    'Codex Chime 无法显示悬浮窗，请检查 Windows PowerShell 和 WPF。',
                    'Codex Chime could not show the floating panel. Check Windows PowerShell and WPF.'));
                return safeHandle({ type: 'policy', field: 'floating', value: false });
            }
            if (snapshot.tasks.some(task => task.id === id)) {
                if (action === 'open') return safeHandle({ type: 'openTask', id });
                if (action === 'read') return safeHandle({ type: 'read', id });
                return safeHandle({ type: 'task', action, id });
            }
        }
    });

    function dueKeys() {
        const cutoff = Date.now() - 15000;
        return [...errorSince].filter(([, since]) => since <= cutoff).map(([key]) => key);
    }

    function trackIssues() {
        const next = setupIssues({
            settings, monitor: snapshot.monitor, remote: remote.state, diagnostics, trust, reloadPending,
            connection: { ...connection, issue: translatedIssue(connection.issue, settings.language) }
        });
        // A reconnect attempt is not a recovery. Keep the existing incident until the host answers.
        if (settings.monitor && settings.sources.remote && remote.state?.status === 'starting') {
            const previous = issues.find(item => item.target === 'remoteMonitor' && item.severity === 'error' &&
                item.key.startsWith(remote.state.host + '/'));
            if (previous) next.unshift(previous);
        }
        issues = next;
        const keys = next.filter(item => item.severity === 'error').map(item => item.key);
        const previousCount = errorSince.size;
        for (const key of errorSince.keys()) {
            if (!keys.includes(key)) errorSince.delete(key);
        }
        if (errorSince.size < previousCount) notices.sync(dueKeys(), false);
        for (const key of keys) {
            if (!errorSince.has(key)) errorSince.set(key, Date.now());
        }
        const healthy = [];
        if (settings.monitor && ['listening', 'waiting'].includes(snapshot.monitor.status)) {
            healthy.push('Windows/log/error', 'Windows/log/format');
        }
        if (diagnostics?.powershell && !connection.bundledMissing) healthy.push('Windows/player');
        if (settings.monitor && snapshot.monitor.inboxError === null) healthy.push('Windows/inbox');
        if (connection.optional || connection.script) healthy.push('Windows/runtime');
        if (settings.monitor && ['listening', 'waiting'].includes(remote.state?.status) && !remote.state.partial) {
            healthy.push(remote.state.host);
        }
        for (const scope of confirmedHealthy) if (!healthy.includes(scope)) confirmedHealthy.delete(scope);
        for (const scope of healthy) {
            if (!confirmedHealthy.has(scope) && notices.recovered(scope)) confirmedHealthy.add(scope);
        }
    }

    // Check file repairs without querying Codex, starting PowerShell or playing a sound.
    function recheckFiles() {
        if (disposed || busy || editingHooks || !settings) return;
        nextFileCheck = Date.now() + 30000;
        connection = integration.inspect(home, context.extensionPath);
        diagnostics = { ...diagnostics, ...checkAudioFiles(settings, powershell) };
        refresh();
    }

    // Recheck quiet hours and the live incident before claiming the shared notification.
    async function pollNotices() {
        if (checkingNotice || disposed) return;
        const fileIssue = issues.some(item => (item.target === 'environment' && item.key !== 'Windows/inbox') ||
            (item.target === 'localHooks' && (item.severity === 'error' || connection.needsUpdate)));
        if (fileIssue && Date.now() >= nextFileCheck) recheckFiles();
        const due = notices.sync(dueKeys(), false);
        if (!due || !settings || busy || !vscode.workspace.isTrusted) return;
        checkingNotice = true;
        try {
            const prefs = readSettings(directory);
            if (setupMuted(prefs) || prefs.monitor !== settings.monitor) return;
            if (prefs.followDnd) {
                if (Date.now() < quietUntil) return;
                if (await systemQuiet(powershell)) {
                    quietUntil = Date.now() + 30000;
                    return;
                }
                if (disposed || busy || !vscode.workspace.isTrusted) return;
                const latest = readSettings(directory);
                if (setupMuted(latest) || latest.monitor !== settings.monitor) return;
            }
            if (fileIssue) recheckFiles();
            const keys = dueKeys();
            if (!keys.includes(due.key)) return;
            const ticket = notices.sync(keys, true);
            if (!ticket) return;
            const since = errorSince.get(ticket.key);
            const issue = issues.find(item => item.key === ticket.key);
            const review = tr('查看接入检查', 'Open setup');
            const later = tr('30 分钟后提醒', 'Remind in 30 min');
            const message = issue.title + tr('。', '. ') + issue.detail;
            void vscode.window.showErrorMessage(message, review, later).then(choice => {
                if (disposed || errorSince.get(ticket.key) !== since) return;
                if (choice === later) notices.snooze(ticket);
                if (choice === review && !settings.presentation) return open('check', issue.target);
            });
        } finally {
            checkingNotice = false;
        }
    }

    function refresh(readAction) {
        if (disposed) return;
        try {
            settings = readSettings(directory);
        } catch {
            errorSince.clear();
            notices.sync([], false);
            status.text = '$(warning) Chime';
            status.command = 'codexChime.check';
            status.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
            status.tooltip = tr('无法读取叮咚设置，请检查 JSON 格式和文件权限。', 'Check the JSON syntax and permissions of Chime settings.');
            status.show();
            panel?.webview.postMessage({ type: 'fault', message: status.tooltip, language: settings?.language });
            return;
        }
        remote.sync(settings.monitor && settings.sources.remote);
        live = service.sync(settings.monitor, settings.events.allDone.enabled, settings.sources);
        const muted = settings.presentation || settings.muteUntil > Date.now() || settings.mode === 'silent';
        const references = new Map();
        const entries = history(directory, references, settings.sources);
        reads.sync(settings, entries, references, readAction);
        const tracked = pendingEntries(directory, entries, references, settings.sources);
        snapshot = shared.sync(live, settings, tracked, references);
        if (settings.idleMinutes) service.checkIdle(snapshot, settings);
        floating.sync(live.leader && snapshot.floating && !settings.presentation);
        pending = tracked.filter(item => item.pending).length;
        const running = snapshot.tasks.filter(task => task.running && !task.stale && !task.offline).length;
        const waiting = snapshot.tasks.reduce((total, item) => total + (item.pendingCount || 0), 0);
        const suspected = snapshot.tasks.filter(task => task.suspected && !task.hidden).length;
        trackIssues();
        const issue = !settings.presentation && settings.enabled && issues[0]?.severity === 'error' && issues[0];
        status.command = issue ? 'codexChime.check' : waiting || running ? 'codexChime.history' : 'codexChime.open';
        status.backgroundColor = issue ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
        const icon = issue ? 'warning' : !settings.enabled || muted ? 'bell-slash' : 'bell';
        status.text = '$(' + icon + ') Chime';
        if (issue) status.text += tr(' · 接入异常', ' · Setup error');
        const presenting = tr('演示模式中', 'Presentation mode on');
        if (settings.presentation) status.text += ' · ' + presenting;
        if (running) status.text += ' · ' + running + tr(' 个运行中', ' running');
        if (waiting) status.text += ' · ' + waiting + tr(' 条待处理', ' pending');
        if (suspected && !settings.presentation) status.text += ' · ' + suspected + tr(' 个疑似待审批', ' possible approvals');
        const label = settings.presentation ? presenting : !settings.enabled ? tr('已关闭', 'Off') : muted ? tr('静音中', 'Muted')
            : issue ? tr('请检查接入', 'Check connection') : tr('已开启', 'Enabled');
        const hint = settings.presentation ? tr('点击查看演示状态或退出', 'View or exit presentation mode') :
            waiting || running ? tr('打开任务中心', 'Open tasks') :
            issue ? tr('打开接入检查', 'Open setup') : tr('点击调整声音和提醒', 'Open sounds and notifications');
        status.tooltip = 'Codex Chime · ' + (issue ? issue.title + '\n' + issue.detail : label) + '\n' +
            (issue ? tr('查看接入检查', 'Open setup') : hint);
        status.show();
        if (!offered && !panel && !busy && !issues.length && !muted && settings.enabled && settings.monitor &&
            vscode.window.state.focused && vscode.workspace.isTrusted && context.globalState) {
            const target = remote.state;
            if (target ? settings.sources.remote && target.supportsConsent && target.approval === 'off'
                : connection.optional && (settings.sources.vscode || settings.sources.desktop || settings.sources.cli)) {
                offered = true;
                void offerSetup(target?.host).catch(() => {});
            }
        }
        if (!panel) return;
        if (settings.presentation) {
            const { language, presentationUntil } = settings;
            panel.webview.postMessage({ type: 'state', settings: { presentation: true, language, presentationUntil },
                counts: { running, pending: waiting }, tasks: [] });
            return;
        }
        if (!settings.projects.some(project => project.path === scope)) scope = '';
        const { name, roots, focused } = workspace.current();
        panel.webview.postMessage({
            type: 'state', settings: { ...settings, sessions: undefined }, scope, trust, busy, tab: activeTab, workspace: { name, roots, focused },
            connection: { ...connection, reloadPending, issue: translatedIssue(connection.issue, settings.language),
                lastHookAt: entries.find(entry => entry.trigger === 'hook' && entry.event === 'approval')?.at },
            monitor: snapshot.monitor, remote: remote.state, tasks: snapshot.tasks, counts: { running, pending: waiting },
            issues, focusIssue,
            diagnostics, entries: activeTab === 'history' ? entries : []
        });
        focusIssue = undefined;
    }

    async function offerSetup(host) {
        const id = createHash('sha256').update(host || home).digest('hex');
        const key = 'approvalSetup.' + id;
        if (context.globalState.get(key)) return;
        await context.globalState.update(key, true);
        if (disposed || panel || !vscode.window.state.focused || settings.presentation) return;
        const review = tr('查看接入', 'Review setup');
        const later = tr('稍后', 'Later');
        const result = await vscode.window.showInformationMessage('Codex Chime · ' + (host || 'Windows') + '\n' +
            tr('已开启标准提醒。需要在会话隐藏时收到审批提醒，可选接入 PermissionRequest。',
                'Standard alerts are on. Optionally connect PermissionRequest for approvals in hidden chats.'), review, later);
        if (result === review && !disposed) open('check');
    }

    function readConnection() {
        const id = ++request;
        connection = integration.inspect(home, context.extensionPath);
        busy = true;
        refresh();
        return id;
    }

    async function diagnose(full = true) {
        const id = readConnection();
        if (full) void remote.checkTrust?.();
        const codex = vscode.extensions.getExtension('openai.chatgpt');
        const [checked, audio] = await Promise.all([
            integration.checkTrust(codex, context.extensionPath, home, connection),
            full ? inspectAudio(settings, directory, powershell).catch(() => diagnostics) : diagnostics
        ]);
        if (id !== request) return;
        trust = checked;
        const approval = connection.approval ? checked.approval : 'off';
        if (approval && lastApproval && approval !== lastApproval &&
            [approval, lastApproval].includes('trusted')) reloadPending = true;
        if (approval) lastApproval = approval;
        diagnostics = audio;
        busy = false;
        refresh();
    }

    async function edit(change) {
        await updateSettings(directory, change);
        refresh();
    }

    async function editTask(id, action) {
        const task = snapshot.tasks.find(row => row.id === id);
        const thread = snapshot.routes[id]?.session;
        if (!task || !thread) return;
        let value;
        if (action === 'rename') {
            const alias = await vscode.window.showInputBox({
                prompt: tr('会话别名，留空恢复原始标题', 'Session alias, leave blank to restore the original title'),
                value: settings.sessions[thread]?.alias || task.title
            });
            if (alias === undefined) return;
            value = alias.trim().slice(0, 60);
        } else if (action === 'bind') {
            if (task.hostLabel) return;
            const options = registrations(directory).filter(owner => !owner.sourceId).flatMap(owner => owner.roots.map(project => ({
                label: owner.name || path.basename(project),
                description: project,
                detail: (owner.host === process.pid ? tr('当前窗口 · ', 'Current window · ') : '') + 'PID ' + owner.host,
                windowId: owner.windowId, project
            })));
            if (!options.length) return vscode.window.showInformationMessage(tr(
                '请先打开本地项目窗口。', 'Open a local project window first.'));
            const picked = await vscode.window.showQuickPick(options, {
                title: tr('绑定至当前打开的项目窗口', 'Bind to an open workspace window'), matchOnDescription: true
            });
            if (!picked) return;
            value = { windowId: picked.windowId, project: picked.project };
        } else if (!['unbind', 'pin', 'dismiss', 'muteTurn', 'mute30', 'unmute'].includes(action)) return;
        const turn = task.round;
        await edit(next => {
            const pref = next.sessions[thread] ??= {};
            if (action === 'rename') pref.alias = value;
            if (action === 'bind') pref.binding = value;
            if (action === 'unbind') delete pref.binding;
            if (action === 'pin') pref.pinned = !pref.pinned;
            if (['muteTurn', 'mute30', 'unmute'].includes(action)) {
                delete pref.mutedTurn;
                delete pref.muteUntil;
                if (action === 'muteTurn' && turn) pref.mutedTurn = turn;
                if (action === 'mute30') pref.muteUntil = Date.now() + 1800000;
            }
            if (action === 'dismiss') pref.dismissed = pref.dismissed === task.round ? '' : task.round;
        });
    }

    async function changeEvent(message) {
        const { kind, field, scope: selected } = message;
        let value = message.value;
        if (kind === 'allDone' && selected) return;
        if (field === 'sound' && value === 'custom') {
            scoped(settings, selected);
            const paths = await vscode.window.showOpenDialog({
                title: tr('选择 3 秒内的 16 位 PCM 音效', 'Choose a 16-bit PCM sound, up to 3 seconds'),
                filters: { WAV: ['wav'] }, canSelectMany: false
            });
            if (!paths) return refresh();
            value = paths[0].fsPath;
            checkWave(value);
        } else if (field === 'sound' && !builtins.includes(value)) return;
        else if (field === 'volume' && (!Number.isInteger(value) || value < 0 || value > 100)) return;
        else if (field === 'enabled' && typeof value !== 'boolean') return;
        else if (['voice', 'desktop'].includes(field) && value !== null && typeof value !== 'boolean') return;
        if (!['volume', 'enabled', 'sound', 'voice', 'desktop'].includes(field)) return;
        await edit(next => {
            const target = scoped(next, selected);
            if (kind === 'timeout') delete target.inheritTimeout;
            if (value === null) delete target.events[kind][field];
            else target.events[kind][field] = value;
            if (field === 'enabled' && value) {
                if (kind === 'stalled' && !next.idleMinutes) next.idleMinutes = 5;
                if (kind === 'timeout' && !next.repeatSeconds) next.repeatSeconds = 60;
            }
        });
    }

    async function addProject() {
        if (remote.state) {
            const current = workspace.current();
            if (!current.sourceId || !current.roots.length) return open('check');
            const options = current.roots.map((folder, index) => ({
                label: current.names[index] + ' · ' + current.hostLabel, folder
            }));
            const picked = options.length === 1 ? options[0] : await vscode.window.showQuickPick(options);
            if (!picked) return refresh();
            return edit(next => {
                scope = picked.folder;
                if (!next.projects.some(item => item.path === scope)) {
                    next.projects.push({ path: scope, label: picked.label, events: next.events, inheritTimeout: next.inheritTimeout });
                }
            });
        }
        const selection = await vscode.window.showOpenDialog({
            title: tr('选择单独设置提示音的项目', 'Choose a project for separate sounds'), canSelectFolders: true,
            canSelectFiles: false, canSelectMany: false, openLabel: tr('选择此项目', 'Select project')
        });
        if (!selection) return refresh();
        const folder = selection[0].fsPath;
        if (selection[0].scheme !== 'file') throw new Error('请选择本机项目文件夹。');
        await edit(next => {
            const match = next.projects.find(item => item.path.toLowerCase() === folder.toLowerCase());
            scope = match?.path || folder;
            if (!match) {
                const project = { path: scope, events: next.events };
                if (next.inheritTimeout) project.inheritTimeout = true;
                next.projects.push(project);
            }
        });
    }

    function canEdit() {
        return !disposed && vscode.workspace.isTrusted && !!panel && !settings.presentation;
    }

    async function changeHooks(change) {
        if (!canEdit() || editingHooks) return;
        editingHooks = true;
        try {
            return await change();
        } finally {
            editingHooks = false;
            if (!disposed) refresh();
        }
    }

    async function reloadWindow() {
        if (canEdit()) await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }

    async function reviewLocal(action) {
        const codex = vscode.extensions.getExtension('openai.chatgpt');
        const review = await integration.reviewApproval(codex, context.extensionPath, home, action);
        const result = await confirmHook(vscode, review, { en: settings.language === 'en', connected: canEdit });
        if (!result.ok && result.reason !== 'cancelled') throw Object.assign(new Error(), { code: result.reason });
        if (result.ok) {
            reloadPending = true;
            trust.approval = result.trust;
            if (result.reload) return reloadWindow();
        }
        await diagnose(false);
    }

    async function connect(remove) {
        const approvalOnly = connection.optional || connection.approvalOnly;
        const action = remove ? tr('撤销接入', 'Disconnect') : tr('接入或更新', 'Connect or update');
        const description = remove ? tr('仅撤销本扩展添加的通知项，保留声音设置和历史。','Remove hooks added by Chime and keep preferences and history.')
            : approvalOnly ? tr('安装或更新本机 Windows 审批提醒。仅添加 PermissionRequest，修改前备份已有配置。接下来可核对命令并选择是否信任。',
                'Install or update approval alerts on Windows. Chime backs up settings before adding PermissionRequest. Review trust separately.')
            : tr('安装或更新本地运行文件。改动 config.toml 前会备份原文件，新增 Hook 需要你在 Codex 中信任。',
                'Install or update the player. Chime backs up config.toml before editing it. Review new hooks in Codex.');
        const choice = await vscode.window.showInformationMessage(description,
            { modal: true, detail: 'Windows · ' + os.hostname() + '\n' + path.join(home, 'config.toml') }, action);
        if (choice !== action || !canEdit()) return;
        if (remove) {
            integration.uninstall(home);
            reloadPending = true;
        } else integration.install(home, context.extensionPath, { approvalOnly });
        await diagnose(false);
        if (!remove && connection.approvalManaged && !connection.bundledMissing && !connection.needsUpdate &&
            ['untrusted', 'modified'].includes(trust.approval)) await reviewLocal('trust');
    }

    async function manageRemote(action) {
        if (!remote.manage || !['retry', 'test', 'installHook', 'removeHook', 'trustHook', 'revokeHook'].includes(action)) {
            panel?.webview.postMessage({ type: 'remoteResult', message: tr(
                '当前窗口无法执行远程操作。', 'Remote actions are unavailable in this window.') });
            return;
        }
        const options = { en: settings.language === 'en', reload: reloadWindow };
        let ok = await remote.manage(action, options).catch(() => false);
        if (ok && action === 'test') {
            try { await preview(context, 'complete', ''); }
            catch { ok = false; }
        }
        if (ok && action === 'installHook' && remote.state.supportsConsent && canEdit() &&
            ['untrusted', 'modified'].includes(remote.state.approvalTrust)) return manageRemote('trustHook');
        let message = ok ? tr('远程操作已完成', 'Remote action completed') :
            consentMessage(remote.state.reason, options.en) ||
            tr('远程操作未完成，请检查远端监听与 SSH 连接。', 'Check remote monitoring and the SSH connection.');
        if (ok && action === 'installHook' && remote.state.approvalTrust !== 'trusted') {
            message = tr('请在远端 Codex 的 /hooks 核对审批提醒。', 'Review the hook with /hooks in remote Codex.');
        }
        panel?.webview.postMessage({ type: 'remoteResult', message });
    }

    function scoped(data, selected) {
        const target = selected === '' ? data : data.projects.find(item => item.path === selected);
        if (selected !== scope || !target) {
            throw new Error(tr('设置范围已变化，请在当前范围重试。', 'The settings scope changed. Retry in the current scope.'));
        }
        return target;
    }

    async function transferSounds(exporting, selected) {
        scoped(settings, selected);
        const filters = { 'Codex Chime': ['json'] };
        if (exporting) {
            const output = await vscode.window.showSaveDialog({
                title: tr('导出当前音效包（包含自定义音频）', 'Export theme including custom audio'),
                defaultUri: vscode.Uri.file(path.join(os.homedir(), 'codex-chime-sounds.json')), filters
            });
            if (!output) return;
            const events = { ...scoped(readSettings(directory), selected).events };
            if (selected) delete events.allDone;
            const contents = packSounds(events);
            await vscode.workspace.fs.writeFile(output, Buffer.from(contents));
        } else {
            const files = await vscode.window.showOpenDialog({ filters, canSelectMany: false });
            if (!files) return;
            const confirm = tr('应用音效包', 'Apply theme');
            const answer = await vscode.window.showInformationMessage(
                tr('替换当前范围的音效、音量和事件开关？', 'Replace sounds, volumes and event switches for this scope?'),
                { modal: true }, confirm);
            if (answer !== confirm) return;
            await edit(next => {
                const target = scoped(next, selected);
                const events = unpackSounds(files[0].fsPath, directory);
                if (selected) delete events.allDone;
                if (events.timeout) delete target.inheritTimeout;
                Object.assign(target.events, events);
            });
        }
    }

    async function handle(message) {
        if (!message || typeof message.type !== 'string') return;
        if (message.type === 'openSettingsFile' && panel && vscode.workspace.isTrusted && !settings?.presentation) {
            return vscode.window.showTextDocument(vscode.Uri.file(path.join(directory, 'settings.json')));
        }
        if (settings?.presentation && !['ready','tab'].includes(message.type) &&
            !(message.type === 'policy' && message.field === 'presentation')) return refresh();
        if (message.kind !== undefined && !Object.hasOwn(signals, message.kind)) return;
        switch (message.type) {
            case 'remote':
                if (editingHooks || !canEdit()) {
                    panel?.webview.postMessage({ type: 'remoteResult', message: tr(
                        '另一个接入操作正在进行，请稍后重试。', 'Another setup action is in progress. Try again shortly.') });
                    return;
                }
                return changeHooks(() => manageRemote(message.action));
            case 'ready':
                return activeTab === 'check' ? diagnose() : refresh();
            case 'tab':
                if (['sounds', 'rules', 'history', 'check'].includes(message.tab)) activeTab = message.tab;
                if (activeTab === 'check') focusIssue = issues[0]?.target;
                return activeTab === 'check' ? diagnose() : refresh();
            case 'scope':
                if (message.value === 'add') return addProject();
                scope = message.value;
                return refresh();
            case 'reset': {
                const selected = message.scope;
                if (!selected) return;
                scoped(settings, selected);
                const action = tr('恢复继承', 'Reset project');
                const confirm = await vscode.window.showWarningMessage(
                    path.basename(selected) + tr(' 将恢复继承上级设置，是否继续？', ' will inherit settings again. Continue?'), { modal: true }, action);
                if (confirm === action) await edit(next => {
                    scoped(next, selected);
                    next.projects = next.projects.filter(p => p.path !== selected);
                });
                return;
            }
            case 'enabled':
                return edit(next => { next.enabled = !!message.value; });
            case 'project':
                if (!scope || scope !== message.scope || !['displayName', 'spokenName', 'color'].includes(message.field)
                    || typeof message.value !== 'string') return rejectEdit(message);
                if (message.field === 'color' && message.value && !/^#[0-9a-f]{6}$/i.test(message.value)) return refresh();
                return edit(next => {
                    const project = next.projects.find(item => item.path === message.scope);
                    if (project) project[message.field] = message.value.trim().slice(0, 40);
                });
            case 'policy':
                if (message.field === 'sources') {
                    if (!clients.includes(message.client) || typeof message.value !== 'boolean') return rejectEdit(message);
                    return edit(next => { next.sources[message.client] = message.value; });
                }
                if (!validPolicy(message.field, message.value)) return rejectEdit(message);
                if (message.field === 'presentation') {
                    return edit(next => setPresentation(next, message.value, message.minutes));
                }
                await edit(next => {
                    if (message.field === 'repeatSeconds' && message.value && !next.repeatSeconds) {
                        next.events.timeout.enabled = true;
                    }
                    next[message.field] = message.value;
                    if (message.field === 'settleSeconds' && message.value) next.batchSeconds = 0;
                    if (message.field === 'batchSeconds' && message.value) next.settleSeconds = 0;
                });
                if (message.field === 'language' && activeTab === 'check') await diagnose();
                return;
            case 'theme': {
                if (!Object.hasOwn(themes, message.value)) return;
                const [single, pair] = themes[message.value];
                return edit(next => {
                    const target = scoped(next, message.scope);
                    target.events.complete.sound = single;
                    target.events.approval.sound = pair;
                    target.events.question.sound = pair;
                });
            }
            case 'export': return transferSounds(true, message.scope);
            case 'import': return transferSounds(false, message.scope);
            case 'projectMute':
                if (!scope || scope !== message.scope || ![0, 30].includes(message.minutes)) return refresh();
                return edit(next => {
                    const project = next.projects.find(item => item.path === message.scope);
                    if (project) project.muteUntil = message.minutes ? Date.now() + 1800000 : 0;
                });
            case 'viewed':
                if (!canEdit() || !settings.autoRead || activeTab !== 'history' || !panel.active || !panel.visible ||
                    !vscode.window.state.focused || !Array.isArray(message.ids) || message.ids.length > 100) return;
                return refresh({ ids: new Set(message.ids) });
            case 'read':
                markRead(directory, message.id);
                return refresh();
            case 'readAll':
                for (const item of history(directory, undefined, settings.sources)) if (item.unread) markRead(directory, item.id);
                return refresh();
            case 'task': return editTask(message.id, message.action);
            case 'backTask': return workspace.back();
            case 'nextTask': {
                const current = workspace.current();
                const active = current.activeSession || current.visibleSidebar;
                const waiting = snapshot.tasks.filter(task => task.pendingCount && !task.hidden && !task.offline)
                    .sort((a, b) => a.waitingSince - b.waitingSince);
                if (!waiting.length) return open('history');
                const next = waiting.find(task => snapshot.routes[task.id].session !== active) || waiting[0];
                return handle({ type: 'openTask', id: next.id });
            }
            case 'replay': {
                const target = panel;
                let report;
                try {
                    report = await replay({ scenario: message.scenario, settings, scope, connection, trust,
                        monitor: snapshot.monitor });
                } catch {
                    report = tr('回放未完成，请检查 PowerShell 和临时目录。', 'Replay failed. Check PowerShell and temporary storage.');
                }
                if (target && target === panel) target.webview.postMessage({ type: 'replayResult', message: report });
                return;
            }
            case 'openTask':
            case 'openEntry': {
                const route = message.type === 'openTask' ? snapshot.routes[message.id] : reference(directory, message.id)?.route;
                const binding = settings.sessions[route?.session]?.binding;
                if (!await workspace.openTask(route, binding)) {
                    if (panel?.visible) panel.webview.postMessage({ type: 'testResult', result: 'openFailed' });
                    else vscode.window.showInformationMessage(tr(
                        '无法打开会话。请确认 Codex 扩展已启用且会话仍可用。',
                        'Could not open the conversation. Check that Codex is enabled and the conversation is available.'));
                }
                return;
            }
            case 'clear': {
                const action = tr('清空记录', 'Clear history');
                const prompt = tr('清空本机的提醒记录？未处理的请求会保留在实时任务中。',
                    'Clear local notification history? Pending requests will remain in live tasks.');
                if (await vscode.window.showWarningMessage(prompt, { modal: true }, action) === action) {
                    const script = path.join(context.extensionPath, 'chime-pending.ps1');
                    await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-File', script, '-ClearHistory'],
                        { windowsHide: true, timeout: 15000 });
                    refresh();
                }
                return;
            }
            case 'mute':
                if (![0, 15, 30, 60].includes(message.minutes)) return;
                return edit(next => {
                    next.muteUntil = message.minutes ? Date.now() + message.minutes * 60000 : 0;
                });
            case 'event':
                if (message.kind) return changeEvent(message);
                return;
            case 'preview':
                if (!message.kind) return;
                try { await preview(context, message.kind, scope); }
                finally { panel?.webview.postMessage({ type: 'played', kind: message.kind }); }
                return;
            case 'exportDiagnostics': {
                const file = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file(path.join(os.homedir(), 'codex-chime-diagnostics.json')),
                    filters: { JSON: ['json'] }
                });
                if (!file) return;
                await diagnose();
                const report = diagnosticReport({
                    version: context.extension.packageJSON.version, connection, trust, remote: remote.state,
                    diagnostics, settings, workspace: workspace.current(), monitor: snapshot.monitor
                });
                await vscode.workspace.fs.writeFile(file, Buffer.from(JSON.stringify(report, null, 2) + '\n'));
                return;
            }
            case 'testChannel': {
                if (!['desktop', 'voice', 'all'].includes(message.channel)) return;
                if (testing) return panel?.webview.postMessage({ type: 'testResult', result: 'testBusy' });
                testing = true;
                const source = panel;
                let result = 'needsRuntime';
                try {
                    result = await testChannel(context, message.channel, settings.language, message.kind ? scope : '', message.kind);
                } finally {
                    testing = false;
                    if (panel === source) panel?.webview.postMessage({ type: 'testResult', result });
                }
                return;
            }
            case 'check': return diagnose();
            case 'install': return changeHooks(() => connect(false));
            case 'uninstall': return changeHooks(() => connect(true));
            case 'trustHook': return changeHooks(() => reviewLocal('trust'));
            case 'revokeHook': return changeHooks(() => reviewLocal('revoke'));
            case 'reloadWindow': return changeHooks(async () => {
                if (!reloadPending && !remote.state?.reloadPending) return;
                const confirm = tr('重载当前窗口', 'Reload Window');
                const warning = tr('重载会重新启动当前窗口的 Codex，可能中断正在运行的任务。',
                    'Reloading restarts Codex in this window and may interrupt running tasks.');
                if (await vscode.window.showWarningMessage(warning, { modal: true }, confirm) === confirm) await reloadWindow();
            });
        }
    }

    function rejectEdit({ type, field, value, scope }) {
        if (type === 'policy' || type === 'project') {
            panel?.webview.postMessage({ type: 'saveFailed', field, value, scope });
        }
        refresh();
    }

    function safeHandle(message) {
        return handle(message).catch(error => {
            const reason = error instanceof SyntaxError ? '请检查 Codex Chime 的设置文件。' : error.message;
            const problem = consentMessage(error.code, settings?.language === 'en');
            if (problem && settings) void diagnose(false).catch(() => {});
            vscode.window.showErrorMessage('Codex Chime · ' + (problem || translatedIssue(reason, settings?.language)));
            rejectEdit(message);
        });
    }

    function open(tab, target) {
        activeTab = tab || (issues[0]?.severity === 'error' ? 'check' : 'sounds');
        focusIssue = activeTab === 'check' ? target || issues[0]?.target : undefined;
        if (panel) {
            panel.reveal();
            return safeHandle({ type: 'ready' });
        }
        const media = vscode.Uri.joinPath(context.extensionUri, 'media');
        panel = vscode.window.createWebviewPanel('codexChime', 'Codex Chime', vscode.ViewColumn.Active, {
            enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: true
        });
        panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
        panel.onDidDispose(() => { panel = undefined; });
        panel.webview.onDidReceiveMessage(safeHandle);
        panel.webview.html = webPage(context, panel.webview);
    }

    async function switchTask() {
        if (!snapshot || settings.presentation) return open('history');
        const items = snapshot.tasks.filter(task => !task.hidden && !task.offline).map(task => {
            const route = snapshot.routes[task.id];
            return { label: task.title || task.project, description: [task.project, task.hostLabel].filter(Boolean).join(' · '),
                detail: route.remote ? undefined : route.project, route };
        });
        if (!items.length) return open('history');
        const choice = await vscode.window.showQuickPick(items, {
            title: tr('切换 Codex 会话', 'Switch Codex conversation'), matchOnDescription: true, matchOnDetail: true
        });
        if (choice && !settings.presentation &&
            !await workspace.openTask(choice.route, settings.sessions[choice.route.session]?.binding)) open('history');
    }

    refresh();
    if (settings) {
        void diagnose().catch(() => {});
    }
    const files = ['settings.json', 'history.jsonl', 'receipts', 'workspaces'].map(file => path.join(directory, file));
    files.push(path.join(home, 'session_index.jsonl'));
    const stateFile = path.join(directory, 'live.json');
    const readPeer = () => { if (!live?.leader) refresh(); };
    fs.watchFile(stateFile, { persistent: false, interval: 600 }, readPeer);
    // The Hook may be added or removed in a different window than the
    // monitor leader. Invalidate even an in-flight trust result on change.
    const configFiles = ['config.toml', 'hooks.json'].map(name => path.join(home, name));
    const reloadConnection = () => {
        if (settings && !disposed && !editingHooks) void diagnose(false).catch(() => {});
    };
    for (const file of configFiles) fs.watchFile(file, { persistent: false, interval: 350 }, reloadConnection);
    const reload = () => refresh();
    for (const file of files) fs.watchFile(file, { persistent: false, interval: 1500 }, reload);
    const incoming = setInterval(() => {
        if (!live?.leader) return;
        try {
            service.poll(settings.approvalDelay);
            if (snapshot.reviewAt && snapshot.reviewAt <= Date.now()) refresh();
        } catch {
            status.tooltip = tr('请检查 Chime 事件目录', 'Check the Chime event directory');
        }
        try { consumeCards(); }
        catch { status.tooltip = tr('请检查卡片操作记录', 'Check Chime card actions'); }
    }, 350);
    const timer = setInterval(() => {
        void pollNotices().catch(() => {});
        if (live?.leader && pending && !checking) {
            checking = true;
            const script = path.join(context.extensionPath, 'chime-pending.ps1');
            execFile(powershell, ['-NoProfile', '-NonInteractive', '-File', script],
                { windowsHide: true, timeout: 9000 }, () => {
                    checking = false;
                    refresh();
                });
        }
        if (snapshot?.tasks.some(task => task.muted && !settings.sessions[snapshot.routes[task.id]?.session]?.mutedTurn)) refresh();
        if ((settings?.muteUntil && settings.muteUntil <= Date.now()) ||
            (settings?.presentationUntil && settings.presentationUntil <= Date.now())) {
            // updateSettings rechecks the latest presentation deadline under the shared lock.
            edit(next => {
                if (next.muteUntil <= Date.now()) next.muteUntil = 0;
            }).catch(() => refresh());
        }
        if (live?.leader && settings?.idleMinutes && snapshot.tasks.some(task => task.running && !task.pendingCount && !task.suspected &&
            !task.stale && Date.now() - task.lastActivity >= settings.idleMinutes * 60000)) refresh();
    }, 5000);
    context.subscriptions.push(
        status,
        notices,
        floating,
        shared,
        remote,
        service,
        vscode.commands.registerCommand('codexChime.switchTask', switchTask),
        vscode.commands.registerCommand('codexChime.open', () => open()),
        vscode.commands.registerCommand('codexChime.rules', () => open('rules')),
        vscode.commands.registerCommand('codexChime.history', () => open('history')),
        vscode.commands.registerCommand('codexChime.check', () => open('check')),
        vscode.commands.registerCommand('codexChime.nextTask', () => safeHandle({ type: 'nextTask' })),
        vscode.commands.registerCommand('codexChime.backTask', () => safeHandle({ type: 'backTask' })),
        vscode.commands.registerCommand('codexChime.floating', () => edit(next => { next.floating = !next.floating; })),
        vscode.commands.registerCommand('codexChime.presentation', () => edit(next => setPresentation(next, !next.presentation))),
        vscode.commands.registerCommand('codexChime.mute', async () => {
            const minutes = await pickMute(settings?.language === 'en');
            if (minutes !== undefined) return safeHandle({ type: 'mute', minutes });
        }),
        { dispose() {
            disposed = true;
            clearImmediate(readRefresh);
            request++;
            for (const file of configFiles) fs.unwatchFile(file, reloadConnection);
            for (const file of files) fs.unwatchFile(file, reload);
            fs.unwatchFile(stateFile, readPeer);
            clearInterval(timer);
            clearInterval(incoming);
            panel?.dispose();
        } }
    );
}

module.exports = { activate };

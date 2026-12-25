const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const integration = require('./integration');
const { confirmHook, consentMessage } = require('./consent');
const { readSettings, updateSettings, createMasterSwitch, retireLegacyData, recordReader, reference, checkWave,
    signals, validPolicy, themes, builtins, setEventRing } = require('./settings');
const { packSounds, unpackSounds } = require('./soundpack');

const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const directory = path.join(home, 'codex-chime');
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const { trackWorkspace, localTurnProof } = require('./workspace');
const { receiptClient, remoteMonitoring } = require('./sources');
const { logService } = require('./log-service');
const { shareLive, projectRule } = require('./live');
const { inspectAudio, diagnosticReport, setupMuted, systemQuiet, checkAudioFiles, recentDiagnostics } = require('./diagnostics');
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

async function pickMute(en, paused) {
    const options = [
        { label: en ? 'Pause for 15 min' : '暂停 15 分钟', minutes: 15 },
        { label: en ? 'Pause for 30 min' : '暂停 30 分钟', minutes: 30 },
        { label: en ? 'Pause for 1 hour' : '暂停 1 小时', minutes: 60 }
    ];
    if (paused) options.push({ label: en ? 'Resume alerts' : '恢复提醒', minutes: 0 });
    const picked = await vscode.window.showQuickPick(options, { title: en ? 'Codex Chime · Pause alerts' : 'Codex Chime · 暂停提醒' });
    return picked?.minutes;
}

async function preview(context, kind, project, signal) {
    const player = path.join(context.extensionPath, 'codex-sound.ps1');
    const args = ['-NoProfile', '-NonInteractive', '-File', player, '-Signal', signals[kind], '-Preview'];
    if (project) args.push('-Project', project);
    try {
        await promisify(execFile)(powershell, args, { windowsHide: true, timeout: 9000, signal });
    } catch {
        if (signal?.aborted) return;
        throw new Error('试听失败，请检查 WAV 文件、音频设备和 Windows PowerShell。');
    }
}

async function testChannel(context, channel, language, selected, kind, signal) {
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
        const { stdout } = await promisify(execFile)(powershell, args, { windowsHide: true, timeout: 95000, signal });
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
    void retireLegacyData(directory).catch(() => {});
    const workspace = trackWorkspace(context, vscode, directory);
    const records = recordReader(directory);
    let recordsUnavailable = false;
    let invalidRecords = 0;
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
    status.name = 'Codex Chime';
    status.command = 'codexChime.open';
    let panel;
    const setEnabled = createMasterSwitch(directory);
    let masterAck;
    let eventAck;
    let lastWrite;
    let previewing;
    let settings;
    let settingsUnavailable = false;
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
    let testing;
    let checking = false;
    let pending = 0;
    let request = 0;
    const service = logService({
        turnProof: localTurnProof(context, directory),
        directory, powershell, extensionPath: context.extensionPath,
        onDeliveryError: recheckFiles,
        connection: () => ({
            ...connection,
            approval: connection.approval && !['untrusted', 'disabled', 'modified'].includes(trust.approval)
        }),
        changed: refresh, includeSummary: () => settings?.showSummary
    });
    let live;
    const shared = shareLive(directory);
    let snapshot;
    const remote = remoteBridge(vscode, directory, workspace.windowId, workspace.setRemote, refresh);
    const consumeCards = cardActions(directory, async action => {
        if (action.turnVerified !== true || action.vscodeOnly !== true ||
            !Number.isSafeInteger(action.at) || Date.now() - action.at > 10000) return false;
        const ref = reference(directory, action.id);
        if (ref && ref.turnVerified !== true) return false;
        const client = receiptClient(action, ref);
        if (!client || (client === 'remote' && !remoteMonitoring(settings))) return false;
        const route = ref?.route || action.route;
        if (action.kind === 'open') return workspace.openNotification(route);
        if (action.kind !== 'fallback') return false;
        // Another window may have switched alerts off and back on since our
        // last refresh. Don't revive the old card as a VS Code notification.
        const current = readSettings(directory);
        if (!current.enabled || current.alertsSince !== (action.alertsSince ?? 0) ||
            current.mode === 'silent' || current.muteUntil > Date.now() ||
            (client === 'remote' && (!remoteMonitoring(current) ||
                (action.remoteAlertsSince ?? 0) !== (current.remoteAlertsSince ?? 0) ||
                action.at <= (current.remoteAlertsSince ?? 0)))) return false;
        if (!Object.hasOwn(signals, action.event)) return false;
        const folder = action.ruleDirectory || route?.project;
        const profile = action.event !== 'allDone' && typeof folder === 'string'
            ? projectRule(current, folder) || current : current;
        let rule = profile.events[action.event];
        if (!rule.enabled || ((action.event === 'complete' || route?.approvalProject) && profile.muteUntil > Date.now())) return false;
        if (action.event === 'timeout') {
            const prompt = profile.events[action.promptKind === 'approval' ? 'approval' : 'question'];
            if (!current.repeatSeconds || !prompt.enabled) return false;
            if (profile.inheritTimeout) rule = prompt;
        }
        if (!(rule.desktop ?? current.desktop)) return false;
        const openLabel = tr('查看', 'View');
        const job = ref?.kind || action.event;
        const label = job === 'approval' ? tr('审批请求', 'Approval requested')
            : job === 'question' ? tr('等待回复', 'Awaiting input') : tr('任务提醒', 'Task notification');
        void vscode.window.showInformationMessage('Codex Chime · ' + label, openLabel).then(choice => {
            if (choice === openLabel && !disposed) {
                if (ref) return safeHandle({ type: 'openEntry', id: action.id });
                return open('history');
            }
        });
        return true;
    });
    function dueKeys() {
        const cutoff = Date.now() - 15000;
        return [...errorSince].filter(([, since]) => since <= cutoff).map(([key]) => key);
    }

    function trackIssues() {
        const next = setupIssues({
            settings, monitor: snapshot.monitor, remote: remote.state, diagnostics, trust, reloadPending, recordsUnavailable, invalidRecords,
            connection: { ...connection, issue: translatedIssue(connection.issue, settings.language) }
        });
        // A reconnect attempt is not a recovery. Keep the existing incident until the host answers.
        if (remoteMonitoring(settings) && remote.state?.status === 'starting') {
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
        if (remoteMonitoring(settings) && snapshot.monitor.inboxError === null) healthy.push('Windows/inbox');
        if (connection.optional || connection.script) healthy.push('Windows/runtime');
        if (remoteMonitoring(settings) && ['listening', 'waiting'].includes(remote.state?.status) && !remote.state.partial) {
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
            if (setupMuted(prefs) || prefs.monitor !== settings.monitor || prefs.remoteMonitor !== settings.remoteMonitor) return;
            if (prefs.followDnd) {
                if (Date.now() < quietUntil) return;
                if (await systemQuiet(powershell)) {
                    quietUntil = Date.now() + 30000;
                    return;
                }
                if (disposed || busy || !vscode.workspace.isTrusted) return;
                const latest = readSettings(directory);
                if (setupMuted(latest) || latest.monitor !== settings.monitor || latest.remoteMonitor !== settings.remoteMonitor) return;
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
                if (choice === review) return open('check', issue.target);
            });
        } finally {
            checkingNotice = false;
        }
    }

    function refresh() {
        if (disposed) return;
        try {
            settings = readSettings(directory);
            settingsUnavailable = false;
        } catch {
            settingsUnavailable = true;
            previewing?.abort();
            testing?.controller.abort();
            errorSince.clear();
            notices.sync([], false);
            status.text = '$(warning) Chime';
            status.command = 'codexChime.check';
            status.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
            status.tooltip = tr('无法读取叮咚设置，请检查 JSON 格式和文件权限。', 'Check the JSON syntax and permissions of Chime settings.');
            status.show();
            panel?.webview.postMessage({ type: 'fault', message: status.tooltip, language: settings?.language, masterAck, eventAck });
            return;
        }
        const watchRemote = remoteMonitoring(settings);
        remote.sync(watchRemote, settings.remoteAlertsSince);
        live = service.sync(settings.monitor, settings.events.allDone.enabled, settings.remoteMonitor,
            settings.alertsSince, settings.remoteAlertsSince);
        const paused = settings.muteUntil > Date.now();
        const muted = paused || settings.mode === 'silent';
        const { entries, tracked, references, unavailable, invalidRecords: invalid } = records();
        recordsUnavailable = !!unavailable;
        invalidRecords = invalid || 0;
        if (diagnostics) Object.assign(diagnostics, recentDiagnostics(entries));
        snapshot = shared.sync(live, settings, tracked, references);
        if (settings.idleMinutes) service.checkIdle(snapshot);
        pending = tracked.filter(item => item.pending).length;
        const { pendingCount: waiting, suspectedCount: suspected } = snapshot;
        trackIssues();
        const issue = settings.enabled && issues[0]?.severity === 'error' && issues[0];
        // A clear removes visible rows, but leaves the underlying requests active.
        const hasWaitingRow = waiting && entries.some(item => item.pending && (item.client !== 'remote' || watchRemote));
        status.command = issue ? 'codexChime.check' : hasWaitingRow ? 'codexChime.history' : 'codexChime.open';
        status.backgroundColor = issue ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
        const icon = issue ? 'warning' : !settings.enabled || muted ? 'bell-slash' : 'bell';
        status.text = '$(' + icon + ') Chime';
        if (issue) status.text += tr(' · 接入异常', ' · Setup error');
        if (waiting) status.text += ' · ' + waiting + tr(' 条待处理', ' pending');
        if (suspected) status.text += ' · ' + suspected + tr(' 个疑似待审批', ' possible approvals');
        const label = !settings.enabled ? tr('已关闭', 'Off') : paused ? tr('已暂停提醒', 'Alerts paused')
            : muted ? tr('静音中', 'Muted') : tr('已开启', 'Enabled');
        const hint = hasWaitingRow ? tr('打开提醒记录', 'Open notification history') :
            waiting ? tr('待处理请求不在当前提醒记录中。点击调整提醒。', 'Pending requests are no longer in history. Click to adjust alerts.') :
                tr('点击调整声音和提醒', 'Open sounds and notifications');
        status.tooltip = 'Codex Chime · ' + (issue ? issue.title + '\n' + issue.detail : label) + '\n' +
            (issue ? tr('查看接入检查', 'Open setup') : hint);
        status.show();
        if (!offered && !panel && !busy && !issues.length && !muted && settings.enabled && settings.monitor &&
            vscode.window.state.focused && vscode.workspace.isTrusted && context.globalState) {
            const target = remote.state;
            if (target ? watchRemote && target.supportsConsent && target.approval === 'off'
                : connection.optional) {
                offered = true;
                void offerSetup(target?.host).catch(() => {});
            }
        }
        if (!panel) return;
        if (!settings.projects.some(project => project.path === scope)) scope = '';
        if (testing?.scope !== undefined && testing.scope !== scope) testing.controller.abort();
        const { name, roots, focused } = workspace.current();
        const history = activeTab === 'history' ? entries : [];
        panel.webview.postMessage({
            type: 'state', settings, masterAck, eventAck, scope, trust, busy, tab: activeTab, workspace: { name, roots, focused },
            connection: { ...connection, reloadPending, issue: translatedIssue(connection.issue, settings.language),
                lastHookAt: entries.find(entry => entry.trigger === 'hook' && entry.event === 'approval')?.at },
            monitor: snapshot.monitor, remote: remote.state,
            issues, focusIssue,
            diagnostics, entries: watchRemote ? history : history.map(entry =>
                entry.client === 'remote' && entry.pending ? { ...entry, pending: false } : entry)
        });
        focusIssue = undefined;
    }

    async function offerSetup(host) {
        const id = createHash('sha256').update(host || home).digest('hex');
        const key = 'approvalSetup.' + id;
        if (context.globalState.get(key)) return;
        await context.globalState.update(key, true);
        if (disposed || panel || !vscode.window.state.focused || setupMuted(settings)) return;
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

    // Enqueue a ready edit immediately. File dialogs never occupy the write queue.
    function save(change) {
        const write = updateSettings(directory, change);
        lastWrite = write.catch(() => {});
        return write;
    }

    async function edit(change) {
        await save(change);
        refresh();
    }

    async function changeEvent(message) {
        const { kind, field, scope: selected } = message;
        let value = message.value;
        if (kind === 'allDone' && selected) return;
        if (field === 'sound' && value === 'custom') {
            scoped(settings, selected);
            const origin = panel;
            const paths = await vscode.window.showOpenDialog({
                title: tr('选择 3 秒内的 16 位 PCM 音效', 'Choose a 16-bit PCM sound, up to 3 seconds'),
                filters: { WAV: ['wav'] }, canSelectMany: false
            });
            if (!paths?.length || origin !== panel || disposed) return;
            value = paths[0].fsPath;
            checkWave(value);
        } else if (field === 'sound' && !builtins.includes(value)) return;
        else if (field === 'volume' && (!Number.isInteger(value) || value < 1 || value > 100)) return;
        const channel = ['ring', 'voice', 'desktop'].includes(field);
        if (channel || field === 'enabled') {
            if (typeof value !== 'boolean') return;
        } else if (field !== 'sound' && field !== 'volume') return;
        await save(next => {
            const target = scoped(next, selected);
            const stored = target.events[kind];
            if (field !== 'enabled' && !stored.enabled) return;
            // The inherited editor previews the current question, not an old migration snapshot.
            const inherited = kind === 'timeout' && target.inheritTimeout && field !== 'enabled';
            const rule = inherited ? { ...target.events.question, enabled: stored.enabled } : stored;
            if ((field === 'sound' || field === 'volume') && !rule.volume) return;
            if (channel && !value) {
                const active = { ring: rule.volume > 0, voice: rule.voice ?? next.voice, desktop: rule.desktop ?? next.desktop };
                // Recheck the latest saved defaults under the lock. Pause without losing the last channel.
                if (active[field] && Object.values(active).filter(Boolean).length === 1) {
                    stored.enabled = false;
                    return;
                }
            }
            if (inherited) {
                delete target.inheritTimeout;
                target.events.timeout = rule;
            }
            if (field === 'ring') setEventRing(rule, value);
            else rule[field] = value;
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
        return !disposed && vscode.workspace.isTrusted && !!panel;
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
            const profile = scoped(readSettings(directory), selected);
            const events = { ...profile.events };
            if (selected) delete events.allDone;
            const contents = packSounds(events, profile.inheritTimeout);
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
                const { events, inheritTimeout } = unpackSounds(files[0].fsPath, directory);
                if (selected) delete events.allDone;
                if (inheritTimeout) target.inheritTimeout = true;
                else if (events.timeout) delete target.inheritTimeout;
                Object.assign(target.events, events);
            });
        }
    }

    async function handle(message) {
        if (!message || typeof message.type !== 'string') return;
        if (message.type === 'openSettingsFile' && panel && vscode.workspace.isTrusted) {
            return vscode.window.showTextDocument(vscode.Uri.file(path.join(directory, 'settings.json')));
        }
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
            case 'enabled': {
                if (typeof message.value !== 'boolean') return refresh();
                const origin = panel;
                try {
                    await setEnabled(message.value);
                } catch {
                    vscode.window.showErrorMessage('Codex Chime · ' + tr('无法保存提醒开关，请检查设置文件后重试。',
                        'Could not save the alert switch. Check the settings file and try again.'));
                }
                if (origin === panel) masterAck = message.request;
                return refresh();
            }
            case 'project':
                if (!scope || scope !== message.scope || !['displayName', 'spokenName'].includes(message.field)
                    || typeof message.value !== 'string') return rejectEdit(message);
                return edit(next => {
                    const project = next.projects.find(item => item.path === message.scope);
                    if (project) project[message.field] = message.value.trim().slice(0, 40);
                });
            case 'policy':
                if (!validPolicy(message.field, message.value)) return rejectEdit(message);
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
            case 'openEntry': {
                const ref = reference(directory, message.id);
                const route = ref && receiptClient(ref) ? ref.route : undefined;
                if (!await workspace.openNotification(route)) {
                    if (panel?.visible) panel.webview.postMessage({ type: 'testResult', result: 'openFailed' });
                    else vscode.window.showInformationMessage(tr(
                        '无法打开会话。请确认 Codex 扩展已启用且会话仍可用。',
                        'Could not open the conversation. Check that Codex is enabled and the conversation is available.'));
                }
                return;
            }
            case 'clear': {
                const action = tr('清空记录', 'Clear history');
                const prompt = tr('清空本机的提醒记录？这不会取消尚未处理的审批和提问。',
                    'Clear local notification history? Pending requests will stay active.');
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
                    if (!message.minutes) next.muteUntil = 0;
                    else if (next.enabled) next.muteUntil = Date.now() + message.minutes * 60000;
                });
            case 'event': {
                if (!message.kind) return;
                const origin = panel;
                try { await changeEvent(message); }
                finally {
                    if (origin === panel) eventAck = message.request;
                    refresh();
                }
                return;
            }
            case 'stopPreview':
                previewing?.abort();
                return;
            case 'preview': {
                if (!message.kind) return;
                previewing?.abort();
                const controller = previewing = new AbortController();
                try {
                    await lastWrite;
                    if (controller.signal.aborted) return;
                    const profile = scoped(readSettings(directory), message.scope);
                    const rule = profile.events[message.kind];
                    const sound = message.kind === 'timeout' && profile.inheritTimeout ? profile.events.question : rule;
                    if (rule.enabled && sound.volume > 0) await preview(context, message.kind, message.scope, controller.signal);
                } finally {
                    if (previewing === controller) {
                        previewing = undefined;
                        panel?.webview.postMessage({ type: 'played', kind: message.kind, request: message.request });
                    }
                }
                return;
            }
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
                if (message.kind && typeof message.scope !== 'string') return;
                const reply = { type: 'testResult', request: message.request, scope: message.scope };
                if (testing && !testing.controller.signal.aborted) {
                    return panel?.webview.postMessage({ ...reply, result: 'testBusy' });
                }
                const test = testing = { scope: message.scope, controller: new AbortController() };
                const source = panel;
                let result = 'needsRuntime';
                try {
                    await lastWrite;
                    if (test.controller.signal.aborted) return;
                    const current = readSettings(directory);
                    if (test.scope !== undefined) scoped(current, test.scope);
                    result = await testChannel(context, message.channel, current.language, test.scope || '', message.kind,
                        test.controller.signal);
                } finally {
                    if (testing === test) testing = undefined;
                    if (panel === source) panel?.webview.postMessage({ ...reply, result });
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
        panel.onDidDispose(() => {
            previewing?.abort();
            testing?.controller.abort();
            previewing = panel = masterAck = eventAck = undefined;
        });
        panel.webview.onDidReceiveMessage(safeHandle);
        panel.webview.html = webPage(context, panel.webview);
    }

    refresh();
    if (settings) {
        void diagnose().catch(() => {});
    }
    const files = ['settings.json', 'history.jsonl', 'receipts', 'workspaces'].map(file => path.join(directory, file));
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
        if (recordsUnavailable) refresh();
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
        if (settings?.muteUntil && settings.muteUntil <= Date.now()) {
            // Another window may already have extended the pause.
            edit(next => {
                if (next.muteUntil <= Date.now()) next.muteUntil = 0;
            }).catch(() => refresh());
        }
    }, 5000);
    context.subscriptions.push(
        status,
        notices,
        shared,
        remote,
        service,
        vscode.commands.registerCommand('codexChime.open', () => open()),
        vscode.commands.registerCommand('codexChime.rules', () => open('rules')),
        vscode.commands.registerCommand('codexChime.history', () => open('history')),
        vscode.commands.registerCommand('codexChime.check', () => open('check')),
        vscode.commands.registerCommand('codexChime.mute', async () => {
            if (settingsUnavailable) return open('check');
            if (settings?.enabled === false) {
                const review = tr('打开设置', 'Open settings');
                const choice = await vscode.window.showInformationMessage(
                    tr('Codex Chime 已关闭。请先打开「启用提醒」。', 'Codex Chime is off. Turn on “Enable alerts” first.'), review);
                if (choice === review && !disposed) return open();
                return;
            }
            const minutes = await pickMute(settings?.language === 'en', settings?.muteUntil > Date.now());
            if (minutes !== undefined) return safeHandle({ type: 'mute', minutes });
        }),
        { dispose() {
            disposed = true;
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

const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const integration = require('./integration');
const { checkHooks } = require('./hooks');
const { readSettings, updateSettings, history, checkWave, signals } = require('./settings');

const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const directory = path.join(home, 'codex-chime');
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function webPage(context, webview) {
    const base = vscode.Uri.joinPath(context.extensionUri, 'media');
    const source = fs.readFileSync(path.join(base.fsPath, 'index.html'), 'utf8');
    return source.replaceAll('{{origin}}', webview.cspSource)
        .replaceAll('{{media}}', webview.asWebviewUri(base).toString());
}

async function pickMute() {
    const options = [15, 30, 60].map(minutes => ({ label: '静音 ' + minutes + ' 分钟', minutes }));
    options.unshift({ label: '立即恢复', minutes: 0 });
    const picked = await vscode.window.showQuickPick(options, { title: 'Codex Chime · 临时静音' });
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

function activate(context) {
    if (process.platform !== 'win32') return;
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
    status.name = 'Codex Chime';
    status.command = 'codexChime.open';
    let panel;
    let settings;
    let connection = integration.inspect(home, context.extensionPath);
    let trust = {};
    let activeTab = connection.issue ? 'check' : 'sounds';
    let scope = '';
    let busy = false;
    let request = 0;

    function refresh() {
        try {
            settings = readSettings(directory);
        } catch {
            status.text = '$(warning) Chime';
            status.tooltip = '请检查 ' + path.join(directory, 'settings.json');
            status.show();
            panel?.webview.postMessage({ type: 'fault', message: status.tooltip });
            return;
        }
        const muted = settings.muteUntil > Date.now();
        const icon = !settings.enabled || muted ? 'bell-slash' : connection.issue ? 'warning' : 'bell';
        status.text = '$(' + icon + ') Chime';
        const label = !settings.enabled ? '已关闭' : muted ? '静音中' : connection.issue || '已开启';
        status.tooltip = 'Codex Chime · ' + label + '\n点击调整声音和提醒';
        status.show();
        if (!panel) return;
        if (!settings.projects.some(project => project.path === scope)) scope = '';
        panel.webview.postMessage({
            type: 'state', settings, connection, scope, trust, busy, tab: activeTab,
            entries: history(directory)
        });
    }

    async function diagnose() {
        const id = ++request;
        connection = integration.inspect(home, context.extensionPath);
        trust = {};
        busy = true;
        refresh();
        const codex = vscode.extensions.getExtension('openai.chatgpt');
        const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
        const executable = codex && path.join(codex.extensionPath, 'bin', 'windows-' + arch, 'codex.exe');
        const checked = await checkHooks(executable, home, connection.script);
        if (id !== request) return;
        trust = checked;
        busy = false;
        refresh();
    }

    async function edit(change) {
        await updateSettings(directory, change);
        refresh();
    }

    async function changeEvent(message) {
        const { kind, field } = message;
        let value = message.value;
        const selected = scope;
        if (field === 'sound' && value === 'custom') {
            const paths = await vscode.window.showOpenDialog({
                title: '选择 3 秒内的 16 位 PCM 音效',
                filters: { 'WAV 音频': ['wav'] }, canSelectMany: false
            });
            if (!paths) return refresh();
            value = paths[0].fsPath;
            checkWave(value);
        } else if (field === 'sound' && !['complete', 'approval'].includes(value)) return;
        else if (field === 'volume' && (!Number.isInteger(value) || value < 0 || value > 100)) return;
        else if (field === 'enabled' && typeof value !== 'boolean') return;
        if (!['volume', 'enabled', 'sound'].includes(field)) return;
        await edit(next => {
            const target = selected ? next.projects.find(item => item.path === selected) : next;
            if (target) target.events[kind][field] = value;
        });
    }

    async function addProject() {
        const selection = await vscode.window.showOpenDialog({
            title: '选择单独设置提示音的项目', canSelectFolders: true,
            canSelectFiles: false, canSelectMany: false, openLabel: '选择此项目'
        });
        if (!selection) return refresh();
        const folder = selection[0].fsPath;
        if (selection[0].scheme !== 'file') throw new Error('请选择本机项目文件夹。');
        await edit(next => {
            const match = next.projects.find(item => item.path.toLowerCase() === folder.toLowerCase());
            scope = match?.path || folder;
            if (!match) next.projects.push({ path: scope, events: next.events });
        });
    }

    async function connect(remove) {
        const action = remove ? '撤销接入' : '一键接入';
        const description = remove ? '仅撤销本扩展添加的通知项，保留声音设置和历史。'
            : '将备份 config.toml 并添加缺少的完成、审批和提问通知。新增 Hook 需要你在 Codex 中信任。';
        const choice = await vscode.window.showInformationMessage(description, { modal: true }, action);
        if (choice !== action) return;
        if (remove) integration.uninstall(home);
        else integration.install(home, context.extensionPath);
        await diagnose();
    }

    async function handle(message) {
        if (!message || typeof message.type !== 'string') return;
        if (message.kind !== undefined && !Object.hasOwn(signals, message.kind)) return;
        switch (message.type) {
            case 'ready':
                return activeTab === 'check' ? diagnose() : refresh();
            case 'tab':
                if (['sounds', 'history', 'check'].includes(message.tab)) activeTab = message.tab;
                return activeTab === 'check' ? diagnose() : refresh();
            case 'scope':
                if (message.value === 'add') return addProject();
                scope = message.value;
                return refresh();
            case 'reset': {
                const selected = scope;
                if (!selected) return;
                const confirm = await vscode.window.showWarningMessage(
                    '移除 ' + path.basename(selected) + ' 的独立设置并恢复继承？', { modal: true }, '恢复继承');
                if (confirm === '恢复继承') await edit(next => {
                    next.projects = next.projects.filter(p => p.path !== selected);
                });
                return;
            }
            case 'enabled':
                return edit(next => { next.enabled = !!message.value; });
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
            case 'check': return diagnose();
            case 'install': return connect(false);
            case 'uninstall': return connect(true);
        }
    }

    function safeHandle(message) {
        return handle(message).catch(error => {
            const reason = error instanceof SyntaxError ? '请检查 Codex Chime 的设置文件。' : error.message;
            vscode.window.showErrorMessage('Codex Chime · ' + reason);
            refresh();
        });
    }

    function open(tab) {
        activeTab = tab || (connection.issue ? 'check' : 'sounds');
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

    refresh();
    const files = ['settings.json', 'history.jsonl'].map(file => path.join(directory, file));
    const reload = () => refresh();
    for (const file of files) fs.watchFile(file, { persistent: false, interval: 1500 }, reload);
    const timer = setInterval(() => {
        if (settings?.muteUntil && settings.muteUntil <= Date.now()) {
            edit(next => {
                if (next.muteUntil <= Date.now()) next.muteUntil = 0;
            }).catch(() => refresh());
        }
    }, 5000);
    context.subscriptions.push(
        status,
        vscode.commands.registerCommand('codexChime.open', () => open()),
        vscode.commands.registerCommand('codexChime.history', () => open('history')),
        vscode.commands.registerCommand('codexChime.check', () => open('check')),
        vscode.commands.registerCommand('codexChime.mute', async () => {
            const minutes = await pickMute();
            if (minutes !== undefined) return safeHandle({ type: 'mute', minutes });
        }),
        { dispose() {
            for (const file of files) fs.unwatchFile(file, reload);
            clearInterval(timer);
            panel?.dispose();
        } }
    );
}

module.exports = { activate };

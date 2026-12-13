'use strict';

const vscode = require('vscode');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createCollector } = require('./collector');
const { hookState } = require('./approvals');
const { uuid } = require('./storage');
const { bundledCodex } = require(fs.existsSync(path.join(__dirname, 'hooks.js')) ? './hooks' : '../hooks');

function codexHome() {
    const override = vscode.workspace.getConfiguration('codexChimeRemote').get('codexHome');
    const selected = override || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    if (!path.isAbsolute(selected)) throw new Error('Expected an absolute Codex home directory');
    return fs.existsSync(selected) ? fs.realpathSync(selected) : path.resolve(selected);
}

function activate(context) {
    if (process.platform !== 'linux' || vscode.env.remoteName !== 'ssh-remote' || !vscode.workspace.isTrusted) return;
    let collector;
    const en = !vscode.env.language.startsWith('zh');

    function disconnect() {
        collector?.dispose();
        collector = undefined;
    }

    function connect(request) {
        if (!vscode.workspace.isTrusted || request?.protocol !== 1 ||
            !uuid.test(request.clientId) || !uuid.test(request.windowId) || !uuid.test(request.token) ||
            typeof request.enabled !== 'boolean') return { reason: 'unsupported' };
        disconnect();
        if (!request.enabled) return { protocol: 1, status: 'off' };
        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.some(folder => !['file', 'vscode-remote'].includes(folder.uri.scheme))) {
            return { protocol: 1, status: 'error', reason: 'unsupported' };
        }
        try {
            collector = createCollector({
                home: codexHome(), folders: folders.map(folder => folder.uri.path),
                clientId: request.clientId, token: request.token, enabled: request.enabled,
                codex: !!vscode.extensions.getExtension('openai.chatgpt'),
                send: message => vscode.commands.executeCommand('codexChime.receiveRemote', message)
            });
            return { ...collector.handshake(), supportsHookTrust: true };
        } catch (error) {
            return { protocol: 1, status: 'error', reason: error.code === 'EACCES' ? 'permission' : 'storage' };
        }
    }

    async function manage(request) {
        const current = collector;
        if (!vscode.workspace.isTrusted || !current || request?.token !== current.token) {
            return { ok: false, reason: 'unsupported' };
        }
        if (request.action === 'test') {
            current.heartbeat();
            return { ok: true };
        }
        if (request.action === 'checkTrust') {
            const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.path;
            if (!cwd) return { ok: false, reason: 'noWorkspace' };
            const codex = vscode.extensions.getExtension('openai.chatgpt');
            const state = hookState(current.directory);
            const trust = await state.checkTrust(bundledCodex(codex?.extensionPath), cwd);
            return { ok: current === collector, trust };
        }
        const remove = request.action === 'removeHook';
        if (!remove && request.action !== 'installHook') return { ok: false, reason: 'unsupported' };
        try {
            const state = hookState(current.directory);
            if (!remove && state.status === 'unavailable') return { ok: false, reason: 'python' };
            const action = remove ? (en ? 'Remove' : '撤销') : (en ? 'Install' : '接入');
            const name = path.basename(state.file);
            const message = en ? action + ' the Codex Chime PermissionRequest hook on this SSH host?' :
                '在当前 SSH 主机' + action + ' Codex Chime 的 PermissionRequest 提醒？';
            const detail = en ?
                'Chime backs up the existing ' + name + ' before editing it. The Python 3 observer stores only approval metadata. Review and trust the hook in remote Codex after installation.' :
                '修改前备份已有的 ' + name + '。Python 3 脚本仅记录审批事件元数据。接入后请在远端 Codex 的 Hooks 页面核对并信任命令。';
            const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, action);
            if (choice !== action || current !== collector || !vscode.workspace.isTrusted) {
                return { ok: false, reason: 'cancelled' };
            }
            const result = state.change(remove);
            current.heartbeat();
            return result;
        } catch (error) {
            return { ok: false, reason: error.code === 'EACCES' ? 'permission' : 'invalidConfig' };
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('codexChimeRemote.connect', connect),
        vscode.commands.registerCommand('codexChimeRemote.manage', manage),
        vscode.workspace.onDidChangeWorkspaceFolders(disconnect),
        { dispose: disconnect }
    );
}

module.exports = { activate };

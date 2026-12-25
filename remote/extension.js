'use strict';

const vscode = require('vscode');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createCollector } = require('./collector');
const { extensionTurnLogs } = require('./runtime');
const { hookState } = require('./approvals');
const { uuid } = require('./storage');
const { bundledCodex } = require(fs.existsSync(path.join(__dirname, 'hooks.js')) ? './hooks' : '../hooks');
const { confirmHook, consentMessage } = require(fs.existsSync(path.join(__dirname, 'consent.js')) ? './consent' : '../consent');

function codexHome() {
    const override = vscode.workspace.getConfiguration('codexChimeRemote').get('codexHome');
    const selected = override || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    if (!path.isAbsolute(selected)) throw new Error('Expected an absolute Codex home directory');
    return fs.existsSync(selected) ? fs.realpathSync(selected) : path.resolve(selected);
}

function activate(context) {
    if (process.platform !== 'linux' || vscode.env.remoteName !== 'ssh-remote' || !vscode.workspace.isTrusted) return;
    let collector;
    let editing = false;

    function disconnect() {
        collector?.dispose();
        collector = undefined;
    }

    function connect(request) {
        if (!vscode.workspace.isTrusted || request?.protocol !== 1 ||
            !uuid.test(request.clientId) || !uuid.test(request.windowId) || !uuid.test(request.token) ||
            typeof request.enabled !== 'boolean') return { reason: 'unsupported' };
        disconnect();
        // Report startup problems separately from incompatible collector versions.
        const capabilities = { protocol: 1, vscodeOnly: true, turnVerified: true };
        if (!request.enabled) return { ...capabilities, status: 'off' };
        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.some(folder => !['file', 'vscode-remote'].includes(folder.uri.scheme))) {
            return { ...capabilities, status: 'error', reason: 'unsupported' };
        }
        try {
            const codex = vscode.extensions.getExtension('openai.chatgpt');
            collector = createCollector({
                home: codexHome(), folders: folders.map(folder => folder.uri.path),
                clientId: request.clientId, token: request.token, enabled: request.enabled,
                codex: !!codex, executable: bundledCodex(codex?.extensionPath),
                turnLogs: () => extensionTurnLogs(context.logUri?.fsPath),
                send: message => vscode.commands.executeCommand('codexChime.receiveRemote', message)
            });
            return { ...collector.handshake(), supportsHookTrust: true, supportsConsent: true };
        } catch (error) {
            return { ...capabilities, status: 'error', reason: error.code === 'EACCES' ? 'permission' : 'storage' };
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
        const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.path;
        if (!cwd) return { ok: false, reason: 'noWorkspace' };
        if (request.action === 'checkTrust') {
            try {
                const trust = await current.checkTrust();
                return { ok: current === collector, trust };
            } catch { return { ok: false, reason: 'hookQueryFailed' }; }
        }
        const remove = request.action === 'removeHook';
        const reviewing = ['trustHook', 'revokeHook'].includes(request.action);
        if (editing || (!reviewing && !remove && request.action !== 'installHook')) return { ok: false, reason: 'unsupported' };
        editing = true;
        try {
            const en = typeof request.en === 'boolean' ? request.en : !vscode.env.language.startsWith('zh');
            const deadline = Date.now() + 150000;
            const connected = () => current === collector && current.connected() && vscode.workspace.isTrusted && Date.now() < deadline &&
                codexHome() === path.dirname(current.directory);
            const state = hookState(current.directory);
            if (!connected()) return { ok: false, reason: 'cancelled' };
            if (reviewing) {
                const executable = bundledCodex(vscode.extensions.getExtension('openai.chatgpt')?.extensionPath);
                const review = await state.reviewApproval(executable, cwd,
                    request.action === 'trustHook' ? 'trust' : 'revoke', connected);
                return await confirmHook(vscode, review, { en, remote: true, connected });
            }
            if (!remove && state.status === 'unavailable') return { ok: false, reason: 'python' };
            const action = remove ? (en ? 'Remove' : '撤销') : (en ? 'Install' : '接入');
            const name = path.basename(state.file);
            const message = en ? action + ' the Codex Chime PermissionRequest hook on ' + os.hostname() + '?' :
                '在 SSH 主机 ' + os.hostname() + ' ' + action + ' Codex Chime 的 PermissionRequest 提醒？';
            const detail = en ?
                'Chime backs up the existing ' + name + ' before editing it. The Python 3 observer stores only approval metadata. Trust is reviewed separately.' :
                '修改前备份已有的 ' + name + '。Python 3 脚本仅记录审批事件元数据。信任命令需要单独核对。';
            const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, action);
            if (choice !== action || !connected()) {
                return { ok: false, reason: 'cancelled' };
            }
            return state.change(remove);
        } catch (error) {
            if (consentMessage(error.code)) return { ok: false, reason: error.code };
            return { ok: false, reason: error.code === 'EACCES' ? 'permission' : 'invalidConfig' };
        } finally {
            editing = false;
            if (current === collector) current.heartbeat();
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

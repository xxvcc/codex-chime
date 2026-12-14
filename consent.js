'use strict';

const os = require('node:os');

const errors = {
    hookChanged: ['配置或脚本已变化，请重新检查后核对。', 'The configuration or script changed. Check it again.'],
    hookInvalid: ['无法唯一核对叮咚的原始 Hook 或安全移除它，请检查 Codex /hooks。', 'Could not verify a unique Chime hook or safely remove it. Check Codex /hooks.'],
    hookTimeout: ['Codex 检查超时，请重新检测。', 'Codex timed out. Check again.'],
    codexMissing: ['找不到此主机的官方 Codex，请在对应主机检查 /hooks。', 'Codex is unavailable on this host. Review /hooks there.'],
    hookQueryFailed: ['无法读取 Codex Hook 状态，请检查 /hooks。', 'Could not read hook status. Check /hooks in Codex.'],
    hookWriteFailed: ['保存失败，请检查配置权限和其他窗口的修改。', 'Could not save. Check file permissions and changes in other windows.'],
    hookVerifyFailed: ['无法核实保存结果，请在 Codex 的 /hooks 检查当前信任状态。', 'Could not verify the result. Review the current trust state in Codex /hooks.'],
    revokeFirst: ['此位置仍有 Hook 信任记录，请先在接入检查或 Codex /hooks 中核对并撤销。', 'An existing hook trust record was found. Review and revoke it in Setup or Codex /hooks first.'],
    invalidConfig: ['请检查此主机的配置格式和脚本。', 'Check configuration and scripts on this host.'],
    cancelled: ['已取消', 'Cancelled']
};

function consentMessage(code, en) {
    if (Object.hasOwn(errors, code)) return errors[code][en ? 1 : 0];
}

// Both hosts construct the review locally. The webview can request a review
// but has no access to RPC keys, command selection or the commit capability.
async function confirmHook(vscode, review, { en, remote, connected }) {
    const tr = (zh, english) => en ? english : zh;
    const grant = review.action === 'trust';
    const host = (remote ? 'Linux SSH' : 'Windows') + ' · ' + (remote && review.host || os.hostname());
    const title = grant ? tr('信任叮咚的审批提醒 Hook？', 'Trust the Chime approval alert hook?')
        : tr('撤销叮咚审批提醒 Hook 的信任？', 'Revoke trust for the Chime approval alert hook?');
    const action = grant ? tr('信任并重载窗口', 'Trust and Reload Window') : tr('撤销信任并重载窗口', 'Revoke and Reload Window');
    const later = grant ? tr('仅信任，稍后重载', 'Trust and Reload Later') : tr('仅撤销，稍后重载', 'Revoke and Reload Later');
    const detail = [
        host, review.sourcePath, 'PermissionRequest · ' + tr('异步', 'async') + ' · ' + review.timeoutSec + ' s',
        review.command, '',
        tr('范围为此主机当前用户的 Codex 配置，适用于共用该配置的所有项目。仅处理提醒，操作审批仍由你决定。',
            'Applies to all projects using this Codex user configuration on this host. You still decide each operation.'),
        grant ? tr('Codex 请求审批时将运行上面的提醒脚本。', 'Codex will run this alert command on permission requests.')
            : tr('移除此命令的信任记录，保留 Hook 声明。', 'Remove trust for this command and keep its hook definition.'),
        tr('保存前会备份已有配置。重载可能中断当前窗口的任务，其他窗口需分别重载。',
            'Existing settings are backed up. Reloading may interrupt active tasks. Reload other windows separately.')
    ].join('\n');
    const valid = () => vscode.workspace.isTrusted && connected();
    if (!valid()) return { ok: false, reason: 'cancelled' };
    const choice = await vscode.window.showWarningMessage(title, { modal: true, detail }, action, later);
    if (![action, later].includes(choice) || !valid()) return { ok: false, reason: 'cancelled' };
    const trust = await review.commit();
    if (trust !== (grant ? 'trusted' : 'untrusted') || !valid()) return { ok: false, reason: 'hookVerifyFailed' };
    return { ok: true, trust, reload: choice === action };
}

module.exports = { confirmHook, consentMessage };

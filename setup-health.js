const { remoteMonitoring } = require('./sources');

// One issue per affected setup control. Keys stay stable across language changes and retries.
function setupIssues({ settings, monitor, remote, connection, trust, diagnostics, reloadPending, recordsUnavailable, invalidRecords }) {
    const tr = (zh, en) => settings.language === 'en' ? en : zh;
    const errors = [];
    const warnings = [];
    const host = remote?.host || 'Remote-SSH';
    function error(target, cause, title, detail) {
        const owner = target === 'remoteMonitor' ? host : 'Windows';
        errors.push({ key: owner + '/' + cause, target, severity: 'error', title, detail });
    }
    function warn(target, title, detail) {
        warnings.push({ target, severity: 'warning', title, detail });
    }
    const needsTrust = value => value === 'untrusted' || value === 'modified';
    const remoteEnabled = remoteMonitoring(settings);
    if (remoteEnabled && remote) {
        const status = remote.status;
        if (status === 'error' && remote.partial) {
            warn('remoteMonitor', tr('部分远程日志暂时无法读取', 'Some remote logs are unavailable'),
                tr(host + ' 上其余会话仍在监听，请检查日志读取权限。', 'Check log permissions on ' + host + '. Other sessions are still monitored.'));
        } else if (status === 'offline') {
            error('remoteMonitor', 'offline', tr('远程监听已断开', 'Remote monitor disconnected'),
                tr(host + ' 的任务提醒可能延迟，正在尝试重连。', 'Alerts from ' + host + ' may be delayed while Chime reconnects.'));
        } else if (['incompatible', 'missing', 'error', 'format'].includes(status) && remote.reason !== 'noWorkspace') {
            const detail = status === 'incompatible'
                ? tr(host + ' 的采集器无法逐轮核验 VS Code 来源。请恢复内置监听或升级采集器。',
                    'Restore the built-in monitor or update the collector on ' + host + ' to verify VS Code submissions per turn.')
                : tr(host + ' 的任务提醒可能漏报，请检查远程监听。', 'Check the monitor for ' + host + '. You may miss alerts.');
            error('remoteMonitor', status + '/' + (remote.reason || ''), tr('远程监听异常', 'Remote monitoring failed'), detail);
        } else if (['listening', 'waiting', 'unverified'].includes(status) &&
            ['installed', 'verified'].includes(remote.approval) && needsTrust(remote.approvalTrust)) {
            warn('remoteHooks', tr('远端审批提醒脚本待信任', 'Remote approval hook needs review'),
                tr(host + ' 的隐藏会话可能漏报审批请求。', 'Hidden conversations on ' + host + ' may miss approval alerts.'));
        }
    }
    if (settings.monitor && monitor?.status === 'error' && monitor.partial) {
        warn('localMonitor', tr('部分本机日志暂时无法读取', 'Some local logs are unavailable'),
            tr('其余会话仍在监听，请检查日志读取权限。', 'Check log permissions. Other sessions are still monitored.'));
    } else if (settings.monitor && ['error', 'format'].includes(monitor?.status)) {
        error('localMonitor', 'log/' + monitor.status, tr('本机会话监听异常', 'Local monitoring failed'),
            monitor.status === 'format'
                ? tr('无法识别本机会话日志格式，部分提醒可能漏报。', 'Chime cannot recognize the local session log format. You may miss alerts.')
                : tr('请检查本机会话日志的读取权限，部分提醒可能漏报。', 'Check access to local session logs. You may miss alerts.'));
    }
    if (diagnostics?.powershell === false || connection.bundledMissing) {
        error('environment', 'player', tr('本机提醒组件不可用', 'Local notification components unavailable'),
            connection.bundledMissing
                ? tr('扩展缺少必要的运行文件，请重新安装叮咚。', 'Required files are missing. Reinstall Codex Chime.')
                : tr('找不到 Windows PowerShell，请检查系统组件。', 'Check your Windows PowerShell installation.'));
    } else if (remoteEnabled && monitor?.inboxError) {
        error('environment', 'inbox', tr('远程提醒记录异常', 'Remote alert storage error'),
            tr('部分远程提醒暂时无法核对。请检查本机叮咚数据目录的读取和写入权限。',
                'Some remote alerts could not be verified. Check access to the local Chime data folder.'));
    } else if (diagnostics?.missing > 0) {
        warn('environment', tr('自定义音效文件缺失', 'Custom sounds missing'),
            tr('请在声音设置中重新选择可用的音效文件。', 'Choose an available file in Sounds.'));
    }
    if (recordsUnavailable) {
        warn('environment', tr('提醒记录暂时无法读取', 'Notification history unavailable'),
            tr('记录与待办可能不完整，将自动重试。请检查 history.jsonl 和 receipts 目录的读取权限。',
                'History and pending counts may be incomplete. Retrying automatically. Check read access to history.jsonl and receipts.'));
    } else if (invalidRecords > 0) {
        warn('environment', tr('部分提醒记录不完整', 'Some notification records are incomplete'),
            tr('发现 ' + invalidRecords + ' 条无效记录或回执。其他记录仍可使用。',
                'Invalid records or receipts found (' + invalidRecords + '). Other records are still available.'));
    }
    if (!connection.optional) {
        if (!connection.script && (connection.approval || connection.question || connection.complete)) {
            error('localHooks', 'runtime', tr('本机接入文件缺失', 'Local integration files missing'),
                tr('已配置的提醒脚本或音频缺失，请检查接入路径或补齐运行文件。', 'Check the configured player path or restore the missing runtime files.'));
        } else if (connection.needsUpdate) {
            warn('localHooks', tr('运行文件可更新', 'Runtime update available'),
                tr('请更新本机运行文件，让 Hook 和 notify 逐轮核验 VS Code 来源。', 'Update the local runtime so hooks and notify can verify each VS Code turn.'));
        } else if (connection.issue) {
            warn('localHooks', tr('本机接入需要检查', 'Review local integration'), connection.issue);
        } else if (connection.approval && needsTrust(trust?.approval)) {
            warn('localHooks', tr('审批提醒脚本待信任', 'Approval hook needs review'),
                tr('会话隐藏时，审批提醒可能漏报。请核对本机的 PermissionRequest。', 'Hidden conversations may miss approval alerts. Review the local PermissionRequest hook.'));
        } else if (connection.question && needsTrust(trust?.question)) {
            warn('localHooks', tr('提问提醒脚本待信任', 'Question hook needs review'),
                tr('请在本机 Codex 的 /hooks 中核对 PreToolUse。', 'Review PreToolUse with /hooks in local Codex.'));
        }
    }
    if (reloadPending || (remoteEnabled && remote?.reloadPending)) {
        warn('reloadNotice', tr('接入变更待生效', 'Reload pending'),
            tr('任务结束后重载当前窗口，使最新设置生效。', 'Reload this window after your tasks finish to apply changes.'));
    }
    return errors.concat(warnings);
}

module.exports = { setupIssues };

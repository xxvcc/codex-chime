# Codex Chime Remote · 远程采集器

这是 [Windows 版 Codex Chime](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) 的可选 Linux Remote-SSH 采集器。Windows 主扩展已经内置远端监听。通常只需安装主扩展、打开受信任的 Linux 项目并在 **接入检查** 中开启 **自动监听会话日志** 和 **远程监听**。

## 1.12.0 源码与兼容性

**优先使用内置监听。** 在当前 SSH 窗口打开 **Chime → 接入检查**，确认主机和 **内置监听** 状态，选择 **测试远程通道**。在该窗口的 Codex 扩展中运行一次任务，检查 Windows 上的提醒。Linux 无需 PowerShell 或音频设备。

如果内置监听启动失败，主扩展可尝试已安装的独立采集器。从 1.10.0 起，主扩展要求采集器在握手和后续消息中同时声明 `vscodeOnly: true` 和 `turnVerified: true`。缺少标记的旧版采集器会被拒绝，接入页显示 **版本不兼容**。请检查远端终端、临时目录权限和 Node.js 环境，恢复内置监听后重新检测。

本目录的版本号表示源码版本。Windows 主扩展安装包包含内置监听程序，不会另行安装独立采集器。

## 远端设置

推荐在 Windows 用户设置 `codexChime.remoteHomes` 中按 SSH 别名指定 Linux 上包含 `sessions` 的绝对目录。为主机指定此设置后，该主机只使用内置监听。兼容模式下的独立采集器读取远端用户设置 `codexChimeRemote.codexHome`，默认使用远端扩展宿主的 `CODEX_HOME` 或 `~/.codex`。

## 默认提醒

采集器限定当前工作区目录，并逐轮核对主会话中的任务开始记录与远端 VS Code 的 Codex 发起日志。内置监听查找对应 Linux VS Code Server 的扩展宿主日志，独立采集器只查当前扩展宿主。只有查看记录、缺少发起日志或证据冲突时会跳过提醒。

采集器从会话日志识别完成、终止失败和提问，等待回复无需 `PreToolUse`。针对可能需要审批的工具调用，Windows 状态栏静默提示 **疑似待审批**。命令也可能已经在运行，请打开 Codex 核对。

默认模式下，采集器为符合条件的调用提供标识摘要。Windows 可以通过无障碍接口识别已显示的简体中文或英文 Codex 审批卡。会话空闲、卡片隐藏或迅速消失、窗口标题或布局变化都可能漏报。多个候选会话属于同一个单文件夹项目时，Chime 可以仅提醒项目，省略具体会话的跳转和待办。

## 可选审批提醒

1. 如需在会话隐藏时收到提醒，在对应 SSH 窗口选择 **接入检查 → 接入远端审批提醒**。采集器需要 Linux 系统 Python 3，修改前备份原配置，按当前布局将 `PermissionRequest` 添加到远端 `hooks.json` 或 `config.toml`。
2. 在 VS Code 对话框中核对主机、配置路径和命令，选择 **信任并重载窗口** 或 **仅信任，稍后重载**。如果取消，可稍后在这台主机上选择 **核对并信任 Hook**。已打开的其他窗口可能需要分别重载。信任适用于同一主机上共享该用户配置的所有项目。叮咚只请求信任自己的提醒脚本，任务审批策略仍由 Codex 管理。
3. 选择 **重新检测**。**已信任** 来自该主机的 Codex 信任状态。**最近收到审批事件** 显示上次收到请求的时间。自动审核也可能触发请求。并发调用难以匹配时，待办可能保留到本轮结束。
4. 如果检测失败或命令由你自行部署，请以同一 Linux 账户和同一 `CODEX_HOME` 进入远端 Codex 的 **设置 → Hooks** 或运行 `/hooks` 核对。

卸载前，在对应 SSH 窗口先 **撤销信任**，再选择 **移除远端接入**。如有手动修改，请在远端核对指向 `codex-chime-remote/approval.py` 的调用。按提示重载后再卸载采集器。

## 数据与恢复

采集器通过 VS Code 的 SSH 连接发送来源标识与项目键、会话和轮次标识、请求标识、调用摘要、事件类型、状态、计数及时间等元数据。事件数据排除聊天正文、标题、完整日志路径、工具参数、命令和输出。确认接入时，VS Code 对话框会显示供你核对的 Hook 信息。Windows 主扩展为同一来源的窗口去重。

远端 `CODEX_HOME/codex-chime-remote` 保存匿名来源 ID、项目键盐、审批脚本及短期事件元数据。待确认事件最多重试 60 秒，审批记录保留至多 24 小时，过期文件在后续接入或扫描时清理。断线期间无法实时送达。重新连接时恢复可识别的近期任务，旧日志默认静默。私有目录需归当前 Linux 用户所有且仅该用户可访问。

## English

Use the built-in Remote-SSH monitor in [Codex Chime](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) on Windows first. Open a trusted Linux project, enable session monitoring and Remote-SSH alerts, select **Setup → Test remote connection** and run a task using the Codex extension in that SSH window.

This directory contains the source for the optional collector, version 1.12.0. The Windows package includes the built-in monitor. The separate collector requires its own installation. If the built-in monitor fails to start, Chime can try an installed collector. Since 1.10.0, Chime requires both `vscodeOnly: true` and `turnVerified: true` in the handshake and subsequent messages. Older collectors missing this flag are rejected. For **Incompatible versions**, check the remote terminal, temporary directory permissions and Node.js runtime to restore built-in monitoring.

To choose a custom Codex directory, set `codexChime.remoteHomes` by SSH alias in Windows user settings. These hosts use only the built-in monitor. The standalone collector in compatibility mode reads `codexChimeRemote.codexHome` in remote settings, defaulting to `$CODEX_HOME` or `~/.codex` on Linux.

The collector matches main turns under the active workspace roots to submissions in the remote Codex extension logs. Built-in monitoring checks extension host logs on the Linux VS Code Server. A standalone collector checks its own extension host. Views alone, missing submit records or conflicting evidence cannot authorize alerts.

Session logs provide completion, question and terminal failure events without hooks. **Possible approval** is a silent hint. Windows can also alert on visible English and Simplified Chinese Codex approval cards. Idle sessions, hidden cards and changed layouts may prevent detection. When several candidates share a single-folder project, Chime can alert for the project alone without opening a guessed conversation.

For hidden chats, choose **Setup → Add remote approval hook** on the relevant host. This optional feature requires Linux system Python 3. Review the host, configuration path and command, then select **Trust and Reload Window** or **Trust and Reload Later**. If you cancel, return to **Review and trust hook** later. Other windows may need separate reloads. Trust applies to all projects sharing that user's Codex configuration on the selected host. Codex retains your approval policies. **Last approval event** refers to a past request. If the trust check fails, use `/hooks` on the same host with the same user and `CODEX_HOME`.

The collector sends scoped event metadata through the existing SSH connection. Linux retains source identity, project key material, short retry queues and optional approval records under `CODEX_HOME/codex-chime-remote`. Reconnection restores available task state and retries recent unacknowledged events for up to 60 seconds. Before uninstalling, select **Revoke trust**, then **Remove remote approval hook** on each host.

[GitHub](https://github.com/xxvcc/codex-chime) · [Privacy](https://github.com/xxvcc/codex-chime/blob/main/PRIVACY.md)

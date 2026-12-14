# Codex Chime Remote · 远程采集器

用于 Linux Remote-SSH 的工作区扩展。它在 VPS 上读取已打开项目的 Codex 会话事件，让 [Windows 版 Codex Chime](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) 负责铃声、语音、桌面卡片和任务中心。

## 开始使用 1.4.0 正式版

1. 在 Windows 的 VS Code 扩展视图搜索 `@id:Longlan.codex-chime`，安装主扩展。通过 Remote-SSH 连接 Linux 并打开受信任的项目目录。
2. 搜索 `@id:Longlan.codex-chime-remote`，在当前 SSH 主机上安装本采集器。两端均使用 1.4.0。离线安装可从 [GitHub 发行页](https://github.com/xxvcc/codex-chime/releases/tag/v1.4.0) 下载两个 VSIX，按需重载窗口。
3. 在 **Chime → 接入检查** 核对主机、版本和心跳，选择 **测试远程通道**。默认使用远端扩展宿主的 `CODEX_HOME` 或 `~/.codex`。如需调整，在远端用户设置中把 `codexChimeRemote.codexHome` 设为包含 `sessions` 的绝对路径，重新检测。
4. 在此项目发起一次 Codex 任务，检查日志读取和提醒。完成、终止失败和结构化提问的识别取决于 Codex 版本和落盘内容。Linux 无需 PowerShell、音频环境或额外启动器。

## 默认提醒

采集器从会话日志识别提问，等待回复无需 `PreToolUse`。针对可能需要审批的工具调用，任务中心静默显示 **疑似待审批**。命令也可能已经在运行，请打开 Codex 核对。

默认模式下，采集器为符合条件的调用提供标识摘要。Windows 可以通过无障碍接口识别已显示的简体中文或英文 Codex 审批卡。会话空闲、卡片隐藏或迅速消失、窗口标题或布局变化都可能漏报。多个候选会话属于同一个单文件夹项目时，Chime 可以仅提醒项目，省略具体会话的跳转和待办。

## 可选审批提醒

1. 如需在会话隐藏时收到提醒，在对应 SSH 窗口选择 **接入检查 → 接入远端审批提醒**。采集器需要 Linux 系统 Python 3，修改前备份原配置，按当前布局将 `PermissionRequest` 添加到远端 `hooks.json` 或 `config.toml`。
2. 在 VS Code 对话框中核对主机、配置路径和命令，选择 **信任并重载窗口** 或 **仅信任，稍后重载**。如果取消，可稍后在这台主机上选择 **核对并信任 Hook**。已打开的其他窗口可能需要分别重载。信任适用于同一主机上共享该用户配置的所有项目。叮咚只请求信任自己的提醒脚本，任务审批策略仍由 Codex 管理。
3. 选择 **重新检测**。**已信任** 来自该主机的 Codex 信任状态。**最近收到审批事件** 显示上次收到请求的时间。自动审核也可能触发请求。并发调用难以匹配时，待办可能保留到本轮结束。
4. 如果检测失败或命令由你自行部署，请以同一 Linux 账户和同一 `CODEX_HOME` 进入远端 Codex 的 **设置 → Hooks** 或 CLI 的 `/hooks` 核对。旧版采集器可继续发送完成、提问和失败事件。

卸载前，在对应 SSH 窗口先 **撤销信任**，再选择 **移除远端接入**。如有手动修改，请在远端核对指向 `codex-chime-remote/approval.py` 的调用。按提示重载后再卸载采集器。

## 数据与恢复

采集器通过 VS Code 的 SSH 连接发送来源标识与项目键、会话和轮次标识、请求标识、调用摘要、事件类型、状态、计数及时间等元数据。事件数据排除聊天正文、标题、完整日志路径、工具参数、命令和输出。确认接入时，VS Code 对话框会显示供你核对的 Hook 信息。每个 SSH 窗口仅上报其工作区根目录下的主会话。Windows 主扩展为同一来源的窗口去重。

远端 `CODEX_HOME/codex-chime-remote` 保存匿名来源 ID、项目键盐、审批脚本及短期事件元数据。待确认事件最多重试 60 秒，审批记录保留至多 24 小时，过期文件在后续接入或扫描时清理。断线期间无法实时送达。重新连接时恢复可识别的近期任务，旧日志默认静默。私有目录需归当前 Linux 用户所有且仅该用户可访问。

## English

Install [Codex Chime](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) on Windows and this collector on each Linux Remote-SSH host. Use 1.4.0 on both sides. For offline installation, download the [two VSIX files](https://github.com/xxvcc/codex-chime/releases/tag/v1.4.0). Open a trusted project, select **Setup → Test remote connection** and start a Codex task. If needed, set `codexChimeRemote.codexHome` to the absolute parent of `sessions` in remote user settings.

Session logs provide completion, question and terminal failure events without hooks. **Possible approval** is a silent hint. Windows can also alert on visible English and Simplified Chinese Codex approval cards. Idle sessions, hidden cards and changed layouts may prevent detection. When several candidates share a single-folder project, Chime can alert for the project alone without opening a guessed conversation.

For hidden chats, choose **Setup → Add remote approval hook** on the relevant host. This optional feature requires Linux system Python 3. Review the host, configuration path and command, then select **Trust and Reload Window** or **Trust and Reload Later**. If you cancel, return to **Review and trust hook** later. Other windows may need separate reloads. Trust applies to all projects sharing that user's Codex configuration on the selected host. Codex retains your approval policies. **Last approval event** refers to a past request. If the trust check fails, use `/hooks` on the same host with the same user and `CODEX_HOME`.

The collector sends scoped event metadata through the existing SSH connection. Linux retains source identity, project key material, short retry queues and optional approval records under `CODEX_HOME/codex-chime-remote`. Reconnection restores available task state and retries recent unacknowledged events for up to 60 seconds. Before uninstalling, select **Revoke trust**, then **Remove remote approval hook** on each host.

[GitHub](https://github.com/xxvcc/codex-chime) · [Privacy](https://github.com/xxvcc/codex-chime/blob/main/PRIVACY.md)

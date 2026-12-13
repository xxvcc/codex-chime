# Codex Chime Remote · 远程采集器

用于 Linux Remote-SSH 的工作区扩展。它在 VPS 上读取已打开项目的 Codex 会话事件，让 [Windows 版 Codex Chime](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) 负责铃声、语音、桌面卡片和任务中心。预览版请配套安装 1.3.0 主扩展。

## 开始使用

1. 在 Windows 的 VS Code 扩展视图搜索 `@id:Longlan.codex-chime`，切换到预发布版本。连接 Linux Remote-SSH，打开受信任的项目目录。
2. 搜索 `@id:Longlan.codex-chime-remote`，在当前 SSH 主机上安装采集器预览版，重新加载窗口。离线安装可从 [GitHub 预览版](https://github.com/xxvcc/codex-chime/releases/tag/v1.3.0-preview.1) 下载两个 VSIX。
3. 在 Chime 的接入检查中核对远端状态。默认使用远端扩展宿主的 `CODEX_HOME` 或 `~/.codex`。若与 Codex 实际环境不同，在远端用户设置中把 `codexChimeRemote.codexHome` 设为包含 `sessions` 的绝对路径，重载窗口。
4. 发起一次真实 Codex 任务，验证会话日志可读。完成、终止失败和结构化提问的覆盖范围取决于 Codex 版本和落盘内容。

## 疑似待审批

两端升级至 1.3.0 后，Chime 可根据结构化工具调用提示「疑似待审批」。这项提示无需 Hook，在任务中心静默显示。命令也可能已开始执行，请打开对应会话核对。采集器只传送判断所需的状态、数量、时间、日志标识摘要和读取位置等元数据。

## 可选审批提醒

Linux 采集器从会话日志识别结构化提问，等待回复提醒无需配置 `PreToolUse`。

在接入检查中选择远程审批接入。采集器使用系统 Python 3 和 `PermissionRequest`，在修改已有配置前保存备份。请使用同一 Linux 账户、同一 Codex 数据目录，前往远程 Codex 的 Hooks 设置或 CLI 的 `/hooks` 审核并信任命令。自动审核也可能触发请求，多个并发调用无法明确匹配时会等到本轮结束再解除。

两端使用 1.2.1 或更高版本时，**接入检查** 分别查询本机和远端的 Hook 信任。采集器调用 Linux 上 Codex 的 `hooks/list`，仅回传状态码。**待信任** 表示命令需要审核。若查询失败，信任状态未知，请在远端 `/hooks` 中核对。**已收到审批事件** 仅表示曾收到请求。

卸载采集器前请先在对应主机撤销审批接入。若修改过配置中的受管命令，请手动核对并移除指向 `codex-chime-remote/approval.py` 的调用。

## 数据与恢复

采集器通过 VS Code 的 SSH 连接传递匿名来源与项目键、会话和轮次标识、请求标识、事件类别、计数及时间。聊天正文、标题、完整路径、工具参数、命令和输出保留在远端。每个 SSH 窗口仅上报其工作区根目录下的主会话。相同来源的窗口由 Windows 主扩展统一去重。

远端 `CODEX_HOME/codex-chime-remote` 保存匿名来源 ID、项目键盐、审批脚本及短期事件元数据。待确认事件最多重试 60 秒，审批记录保留至多 24 小时，过期文件在后续接入或扫描时清理。断线期间无法实时送达。重新连接时恢复可识别的近期任务，旧日志默认静默。私有目录需归当前 Linux 用户所有且仅该用户可访问。

## English

Install the matching 1.3.0 UI extension on Windows and this companion in each trusted Linux Remote-SSH workspace. Reload the window, check the Chime connection panel, and start a Codex turn. Set `codexChimeRemote.codexHome` in remote user settings if the remote host's Codex home differs from the default.

Version 1.3.0 adds silent **Possible approval** indicators based on structured tool calls. Open the conversation to check whether Codex needs your input. No hook is required for this indicator.

With 1.2.1 or later on both sides, **Setup** checks local and remote hook trust separately. The collector calls Codex’s `hooks/list` on Linux and returns only the status code. **Awaiting trust** means the command needs review. If the check fails, trust is unknown. Verify it in remote Codex using `/hooks`. **Approval event received** records a past request only.

The collector sends scoped event metadata through VS Code commands over your existing SSH connection. Approval alerts require optional system Python 3 integration and trust in remote Codex. Remove that integration before uninstalling. Event detection depends on the recorded format. Reconnection restores available task state and retries recent unacknowledged events for up to 60 seconds.

[GitHub](https://github.com/xxvcc/codex-chime) · [Privacy](https://github.com/xxvcc/codex-chime/blob/main/PRIVACY.md)

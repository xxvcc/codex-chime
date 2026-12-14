# Codex Chime 更新日志

## 1.6.1 · 2026-12-14

- 在 **智能提醒 → 提醒来源** 分别控制 VS Code 本地、Remote-SSH、Codex 桌面版和 Codex CLI。新安装默认开启前两项。已有设置的用户升级后保留原有提醒范围。
- 关闭某个来源后，叮咚会隐藏相应任务和可识别的提醒记录，停止该来源的铃声、语音、卡片和催办，并从“全部任务完成”汇总中排除相关任务。重新开启时保留历史已读状态。
- 在任务中心和单个任务的桌面卡片上显示来源标识。同一项目的不同客户端分别合并完成提醒。
- 本地会话按最初创建会话的客户端归类。早期记录缺少来源时沿用原来的显示方式。使用本机托管 Hook 的用户，请在 **接入检查** 中更新运行文件，让 Hook 同样遵循来源开关。

## 1.6.0 · 2026-12-14

- 桌面卡片默认使用深色外观，可切换浅色或跟随 Windows。支持打开会话、悬停暂停和一键关闭。对仍在等待的提问或审批，**稍后提醒** 会在 5 分钟后再显示一次静音卡片。
- 减少启动期间和日志读取中断后的漏报。首次扫描时，时间戳明确的新任务可触发提醒。部分日志暂时无法读取时，其余会话继续监听，接入检查会提示检查权限。
- 改进 Remote-SSH 提醒。任务移出最近列表后仍可核对排队中的事件。窗口意外退出后，其他窗口可在有效期内接手尚未交给播放器的提醒。投递前再次检查会话状态，跳过已解除的请求。
- 修复远程任务分批结束时可能漏掉前一批完成提醒或最终汇总的问题。窗口重载后，收件箱检查成功才会清除故障提醒的延后设置。
- 修复环境上下文被当成答复、超长工具输出后仍催办、文件开始修改或任务失败后审批仍挂起等问题。暂时读不到日志时保留待办供后续核实。
- 跨窗口继续会话时，项目识别优先采用可见的侧边栏记录。**下一条待处理** 跳过离线会话。列表刷新时保留仍可见记录的阅读计时，送达前已解除的提醒跳过未读计数。
- **接入检查** 增加远程提醒存储异常提示。设置无法读取时，可直接打开叮咚的 `settings.json`。授予本机审批 Hook 信任前，叮咚会检查运行文件是否完整且版本匹配。已有的 1.5.4 远端审批脚本可继续使用。

### English

- Desktop cards support Dark, Light and Follow Windows. Open a conversation, hover to pause or dismiss the card. **Remind later** shows one silent card after five minutes if the question or approval is still pending.
- Chime checks for new events during the first scan and retries interrupted reads. **Setup** flags unavailable logs while other sessions continue running.
- Remote-SSH alerts can be verified after a task leaves the recent list. Another window can recover queued work if the first window exits before handing it to the player. Chime rechecks pending requests before delivery.
- Remote completions and final summaries now survive split batches. After a window reload, a snoozed inbox warning stays deferred until a successful check confirms recovery.
- Injected context keeps questions open. Chime stops reminders for resolved approvals after file changes, large tool results or terminal errors. Temporary gaps in the log leave requests open for verification.
- Visible sidebar activity takes priority when identifying a project. **Next pending** skips offline tasks. Visible alerts keep their reading time across list refreshes. Alerts resolved before delivery stay out of the unread count.
- **Setup** flags remote alert storage errors. If Chime cannot read its settings, you can open its `settings.json` directly. Chime verifies that all runtime files are present and up to date before granting trust to a local approval hook. Existing 1.5.4 remote approval scripts remain compatible.

## 1.5.4 · 2026-12-14

- 本机或 Remote-SSH 监听异常、必要运行文件缺失时，状态栏显示红色 **Chime · 接入异常**。故障持续至少 15 秒后，VS Code 右下角会弹出通知。
- 同一主机的同一故障跨窗口只提醒一次。可选择 **30 分钟后提醒**，检测到恢复后自动取消。静音、免打扰和演示期间暂停弹窗。
- 设置页新增异常横幅和接入检查角标。点击 **查看接入检查** 可定位问题，分别重新检测本机或远程监听。已安装的 Hook 待信任、运行文件可更新、窗口待重载时仅在设置页显示橙色提示。
- 修复会话日志恢复可读后仍显示异常的问题。单次播放失败会触发组件复查，避免误报监听故障。

### English

Local and Remote-SSH monitoring failures and missing runtime files now turn the status bar red. After at least 15 seconds, VS Code shows one notification per host and cause across windows. Choose **Open setup** to jump to the affected control or **Remind in 30 min** to defer the alert. Recovery cancels the reminder. Muting, quiet hours and presentation mode pause notifications.

Settings highlights issues and shows a count beside **Setup**. Amber notices cover pending hook trust, runtime updates and window reloads. Chime also clears stale errors when session logs become readable again and checks playback components separately after a delivery failure.

## 1.5.3 · 2026-12-14

- 修复在另一个项目窗口继续 Codex 会话后，长时间运行的任务和新提醒可能重新显示原项目名的问题。
- 叮咚按窗口增量读取侧边栏活动标记，遇到日志替换、截断或 Codex 重新激活时重新识别会话。重新识别期间避免误触发智能已读。
- 更新后，实时任务和新提醒使用新的识别逻辑。历史提醒保留当时记录的项目名。

### English

Fixed a problem where long-running tasks and new alerts could revert to the original project name after you resumed a conversation in another window. Chime now follows sidebar activity per window and resets its tracking when Codex restarts or the log is replaced or truncated. Rebuilding this state does not count as a conversation visit. Past alerts retain their recorded project names.

## 1.5.2 · 2026-12-14

- 演示模式入口移至右上角 **更多（•••）**。默认手动退出，可选 15、30 或 60 分钟后自动退出。
- 演示期间，状态栏和面板顶部显示 **演示模式中**。面板保留任务计数，定时演示会显示结束时间，可随时提前退出。
- 同一台电脑上使用相同配置的窗口共享演示状态。重载窗口后按原定时间退出，恢复原有提醒规则。
- 已在 Windows 接入可选 Hook 的用户，若 **接入检查** 提示运行文件有更新，请点击 **更新运行文件**，让独立运行的提醒脚本也能识别结束时间。

### English

Open **More (•••)** to start presentation mode. Choose **Until I exit** (the default) or set a timer for 15, 30, or 60 minutes. Click **Presentation mode on** in the status bar to see task counts, check the end time or exit early. VS Code windows that share settings keep the same end time across reloads. If you use the optional Windows hook and **Setup** offers **Update runtime**, use it so the standalone scripts also honor the timer.

## 1.5.1 · 2026-12-14

- 智能已读默认开启。成功跳转到会话或切回会话并停留 1.5 秒，自动标记该主机、该会话的已有提醒。
- 本机和内置 Remote-SSH 监听支持根据续聊和异步答题更新已读。剩余待办和催办独立跟踪。
- 在任务中心查看提醒记录 2 秒可自动标为已读。可在提醒记录旁关闭智能已读。

### English

Auto-read marks alerts for the matching conversation and host when you open it, return to its tab for 1.5 seconds, send a follow-up or answer a question. It also recognizes alerts viewed for two seconds in Tasks. Pending requests and reminders remain independent. Turn Auto-read off in Tasks under Alerts.

## 1.5.0 · 2026-12-14

- Remote-SSH 监听已内置。只需在 Windows 安装叮咚，打开受信任的 Linux SSH 文件夹即可自动接入。
- 接入检查显示内置监听状态、连接故障和修复提示。内置监听启动失败时，可使用已安装的 Codex Chime Remote 进入兼容模式。
- 在本机设置 `codexChime.remoteHomes` 可按 SSH 别名指定 Linux 上的 Codex 数据目录。已有远端审批 Hook 可继续使用。

### English

Install Chime once on Windows for local and Linux Remote-SSH projects. Opening a trusted SSH folder starts the built-in monitor. Setup shows connection issues and identifies compatibility mode when Chime falls back to an existing collector. Use `codexChime.remoteHomes` in local settings to specify a custom Codex home for each SSH alias. Existing remote approval hooks continue to work.

## 1.4.0 正式版 · 2026-12-14

- 本机与 Linux Remote-SSH 采集器同步进入正式版。默认使用会话日志识别完成、提问和终止失败，疑似审批保持静音。
- Windows 可以识别已显示的简体中文和英文 Codex 审批卡。连续两次确认后按审批规则提醒。多个候选会话属于同一单文件夹项目时，可只提醒项目，避免误跳转。隐藏或快速关闭的卡片可能漏报。
- 在 **接入检查** 中分主机核对并信任可选的 `PermissionRequest`，可立即重载当前窗口或稍后处理。信任状态和最近收到的审批事件分开显示。卸载前先撤销信任，再移除接入。
- 沿用 Codex 的权限与审批策略。旧版接入仍可使用，手动部署的 Hook 可通过对应主机的 `/hooks` 核对。

### English

Windows and the Linux Remote-SSH collector now share a stable release. Visible English and Simplified Chinese approval cards can trigger alerts without a hook. When several candidates share one single-folder project, Chime can alert for that project alone. Hidden or short-lived cards may be missed.

Review the optional `PermissionRequest` hook in **Setup** on each host and reload immediately or later. Trust and the last approval event are shown separately. Revoke trust before removing the integration. Codex keeps your current approval and permission policies.

## 1.3.0 预览版 · 2026-12-13

- 本机和 Linux Remote-SSH 新增「疑似待审批」静默提示与筛选。根据结构化权限申请和执行策略判断，保留原有审批提醒和去重。审批声音与桌面卡片仍需信任 `PermissionRequest`。
- 区分远端心跳、任务快照和事件，修复多窗口状态倒退、离线过早去重、同一次调用多份审批记录及后续命令让旧审批重新出现的问题。
- 改进异步多题的送达回执和重复调用处理。大日志恢复时，若旧问题状态不明确，暂缓该轮的完成提醒。
- Both extensions now show silent possible approvals, improve SSH reconnection and handle replayed questions and truncated session logs more conservatively.

## 1.2.1 预览版 · 2026-12-13

- 在接入检查中标明 Linux 的等待回复提醒来自会话日志。Windows 开启自动监听后，已有的 `PreToolUse` 作为备用。
- 修复 SSH 窗口中本机 Hook 信任检测失败的问题。接入检查分别调用 Windows 和 Linux 上 Codex 的 `hooks/list`，远端只回传查询状态。
- 区分查询失败、待信任和曾收到审批事件。远端信任查询需要两端都升级到 1.2.1，审批 Hook 仍需用户在远端 Codex 中审核并信任。1.2.0 采集器仍可发送完成、提问和失败提醒。

## 1.2.0 预览版 · 2026-12-13

- Windows 主扩展搭配 Codex Chime Remote 从 Linux Remote-SSH 接收主任务完成、结构化提问和失败提醒。审批按需在远端接入并信任 PermissionRequest。
- 任务中心显示主机、项目、连接状态与等待情况。命令面板提供“切换 Codex 会话”搜索。
- 支持单会话本轮或 30 分钟完成静音、审批复核状态、卡片点击重试和最近提醒说明。

## 1.1.0 · 2026-12-13

首个正式版，发布者为 Longlan，扩展 ID 为 `Longlan.codex-chime`。从预发布版升级时，请先卸载 `codex-chime-local.codex-chime`，再安装正式版并重新加载窗口。新版沿用本机 Chime 设置与已有的 Codex 接入。

- 任务完成、提问和可选审批提醒支持独立音效、离线语音与桌面卡片。可在任务中心返回会话。
- 主监听窗口退出时交接待发事件。快速追问后，上轮的短任务和迟到取消不会干扰当前轮次。
- 清空或轮转历史后仍可跟踪未处理的请求。临时打开其他项目的会话时，保留原项目的名称和声音。
- 修复跨窗口编辑、旧版再次提醒迁移、排队音量、停滞判断、并行汇总与同名项目分组。

### English

This is the first stable release. Uninstall the preview extension `codex-chime-local.codex-chime` before installing `Longlan.codex-chime`, then reload VS Code. Your local Chime preferences and Codex integration carry over.

- Set project sounds, offline speech and desktop cards for completions, questions and optional approval alerts.
- Keep pending reminders when the monitoring window closes. Ignore late events from superseded turns.
- Keep open requests in Tasks after clearing history. Preserve project identity when viewing conversations in other windows.
- Fix cross-window edits, legacy reminder settings, queued volume, idle alerts, parallel summaries and grouping of projects with the same name.

## 1.0.4

修复超长轮次、失效的项目配置、迟到回执和多行 TOML 的处理。明确全部任务完成提醒的默认状态。

## 1.0.3

修复播放前的规则复核、审批超时判断、项目分组、任务列表更新和审批接入撤销。

## 1.0.2

修复窗口交接、跨轮提醒、项目设置写入、历史清理与旧版超时规则迁移。

## 1.0.1

铃声音量调至 0% 即可单独关闭铃声，兼容旧版铃声开关。

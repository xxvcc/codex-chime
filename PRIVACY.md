# 隐私与本地数据 · Privacy and local data

## 中文

Codex Chime 在本机处理提醒。扩展不提供遥测、远程推送或云同步。VS Code、Codex 和其他通知程序各自遵循其配置。

**自动监听会话日志默认开启**，可在 **接入检查** 关闭。Chime 在本机增量读取 `CODEX_HOME/sessions` 下最近 24 小时内修改的会话日志，启动时读取文件头，并从末尾回查约 32 MiB 以内的记录以恢复任务状态。各窗口共享一个监听器。已配置的 `notify` 和 Hook 也会触发本地会话检查，PowerShell 核对单轮状态时最多回查末尾 32 MiB。

会话日志和 Codex 事件可能包含输入和回复。Chime 根据元数据和轮次记录判断任务来源、耗时和等待状态。**回复摘要默认关闭**。开启后，Chime 截取一小段回复用于完成卡片显示，摘要不写入提醒记录或实时任务快照。卡片、语音和悬浮窗可能透露项目名称及事件类型。Windows 审计策略可能记录进程命令行。

为识别会话，Chime 从 `CODEX_HOME/session_index.jsonl` 末尾最多 1 MiB 的内容中按会话 ID 查找标题。Chime 在本窗口扩展宿主的 `openai.chatgpt/Codex.log` 中识别侧边栏会话标识和活动标记。首次读取或日志不连续时，最多回看末尾 32 MiB，之后增量读取新记录，并核对读取位置附近的最多 256 字节。标题可能包含敏感信息。**同时朗读会话名称** 默认关闭。**演示模式** 暂停提醒并隐藏 Chime 界面的会话详情，本地状态与历史仍按原有规则保存。

**智能已读** 默认开启，可在任务中心的提醒记录中关闭。叮咚根据当前窗口焦点、会话标识、提醒记录可见时长和会话日志中的用户交互更新本机已读标记。内置 SSH 监听通过当前连接传送续聊和答题的事件类型、时间、项目键、会话和轮次标识及请求标识摘要。消息和答案正文留在来源设备。

### 审批提醒与 Hook 信任

首次提示后，VS Code 扩展本地状态会记住该主机标签或本机 Codex 数据目录的摘要，用于避免重复提示。

在启用会话监听且有符合条件的工具调用时，Windows 可使用 UI Automation 只读核对窗口标题、Codex 界面与审批按钮组。检测进程只返回匹配的窗口编号，不截图、不点击。关闭自动监听即可停止检测。识别到多个可能的会话时，项目提醒会使用候选调用标识摘要去重。

选择接入审批 Hook 后，Windows 在本机 `config.toml`、Linux 在远端的 `hooks.json` 或 `config.toml` 中登记提醒命令。信任由每台主机上的 Codex 分别管理。Chime 使用 `hooks/list` 核对 Hook，确认框会显示供你检查的命令及配置来源。确认信任或撤销时，Chime 通过 Codex 配置接口更新该主机 `config.toml` 中对应 Hook 的 `trusted_hash`，然后复查状态。修改前会备份已有配置。撤销信任保留 Hook 定义，移除接入需另行操作。

### Remote-SSH

启用自动监听并通过 Remote-SSH 打开受信任的 Linux 项目文件夹后，Chime 使用 VS Code 的专用隐藏终端启动临时 Node.js 进程。它通过现有 SSH 连接和 VS Code 工作区文件系统传送内置程序及小型事件文件。远端启动前会校验程序。窗口关闭或失联约 45 秒后，程序会尝试退出并清理专用的 `/tmp/codex-chime-*` 目录。异常中断可能留下临时文件。若内置监听启动失败，Chime 会尝试连接用户已安装的旧采集器。

日志在 Linux 上解析，只上报匹配当前 SSH 窗口工作区根目录的任务。Chime 发送来源、窗口、会话、轮次和请求标识、项目键、事件类别、任务状态、时间、计数及组件健康信息。项目键由远端目录和仅保存在该主机的随机值计算。聊天正文、会话标题、回复摘要、工具参数和输出、完整日志路径及凭据均排除在事件数据之外。主机与项目显示名来自 VS Code 窗口信息或本机设置，可能出现在语音、卡片与历史中。

可选的本机设置 `codexChime.remoteHomes` 保存 SSH 别名与远端 Codex 数据目录的对应关系。连接时，Chime 将匹配的目录传给该主机。你发起接入、移除或信任操作时，内置监听将相关主机名和配置路径发给本机原生确认框。核对信任或撤销信任时，确认框还会显示该 Hook 的提醒命令。

在会话所在设备上判断疑似审批。远端快照包含疑似待审批数量、起始时间、日志文件标识摘要、修改时间、已读位置和快照时间，用于去重、排序和重连恢复。符合审批卡检测条件时，远端还会发送由会话、轮次和调用标识生成的摘要。远端状态可包含 Hook 接入与信任状态、最近收到审批事件的时间。Linux 在内存中保留本轮已移出近期列表的工具调用摘要、类别和起止时间，供核对已解除的审批。原始工具命令、参数和日志正文留在来源设备。

Linux 在远端 `CODEX_HOME/codex-chime-remote/` 保存来源标识、项目键生成数据、监听时间和短期重试队列。可选的审批脚本从 Hook 输入中提取会话和请求标识、时间及轮次、工具等字段的摘要值。1.6.0 的审批脚本跳过超过 1 MiB 的输入，用空文件 `oversized` 的修改时间记录最近一次跳过的时间，并通过接入检查显示。远端程序扫描时清理超过 24 小时的审批记录。撤销接入并停止远端监听后，可移除该目录。配置备份保存在原配置旁，可能包含私有设置，请单独管理。

Windows 在本机数据目录的 `remote/` 下保存客户端标识、来源和窗口快照、待投递事件及去重记录，`actions/` 用于传递临时卡片操作和响应。工作区登记、任务快照、设置与历史可能包含主机标签、项目键和跳转所需的会话标识。断线后保留的快照会在超过 24 小时后的扫描中清理。清空提醒记录会保留这些独立的状态文件。

- `.batch` 保存待投递事件，投递有效期为 60 秒。任务移出最近列表后，窗口可额外提供核对该事件所需的会话、轮次、项目、日志位置、状态和请求标识摘要。这些额外记录在 60 秒内用于核对。
- `.lease` 的文件名包含事件摘要，内容为随机认领标识和时间戳。认领满 5 秒后，其他监听窗口可在后续扫描中接手。进入投递环节时，Chime 将标记改为 `.sent`，避免在结果不确定时重发。该标记只用于协调投递，实际播放结果见诊断记录。
- `claimed.json` 和镜像 `claimed.backup.json` 保存事件摘要和时间戳，处理批次时保留最近 24 小时内最多 8,192 项。主文件损坏时，Chime 尝试从有效镜像恢复。

### 本地存储与窗口跳转

数据保存在 `CODEX_HOME` 下的 `codex-chime` 目录，默认路径为 `%USERPROFILE%\.codex\codex-chime`。

| 文件或目录 | 数据及用途 |
|---|---|
| `settings.json` | 项目与音频路径、项目颜色和名称、声音、播报文案及规则。会话偏好按会话 ID 保存本地别名、置顶标记、收起轮次的摘要值和绑定的窗口标识及项目路径。导入音频和托管运行文件另存于本机。 |
| `setup-notices.json` | 本机各窗口用主机或本机组件摘要、故障原因与主机的组合摘要、窗口标识摘要、随机通知标识和时间戳协调弹窗与稍后提醒。所有相关窗口确认恢复时清除。窗口关闭后通常保留 2 分钟，已选稍后提醒时保留至提醒时间后 2 分钟。异常退出的窗口记录在心跳中断 2 分钟后失效，过期记录在下次同步故障时清理。 |
| `workspaces/<进程号>.json` | 扩展宿主进程号、随机窗口标识、工作区名称和根路径、前台状态、编辑器及侧边栏活动所对应的会话 ID。远端标签页列表使用按来源生成的虚拟会话 ID。正常退出时移除，下次启动时检查失效记录。 |
| `live.json` | 窗口间共享的本机快照，包含监听状态、项目名和归属依据、会话标题或别名、任务和提醒标识、状态、待办计数、时间戳，以及跳转所需的项目路径、工作区名称、前台状态、宿主、窗口和会话标识。开启并行汇总时，另保存最近 40 次结束事件的会话和轮次组合摘要值及汇总计数，用于与原生提醒去重。 |
| `float.json` | 显示器名称、窗口位置与偏移、置顶、折叠、透明度、筛选和分组等显示偏好。 |
| `history.jsonl` | 最近 100 条事件的标识、时间、项目显示名、名称来源、客户端类别（如可识别）、触发来源、事件类型、耗时和通道结果。 |
| `receipts/` | 按事件保存通道结果、已读和处理状态。用于跳转或检查待处理事项的引用可含项目路径、窗口和宿主信息、会话 ID、轮次 ID、工具调用 ID。审批缺少调用 ID 时可保存工具名称的哈希值。历史清理后，未处理的请求另存为 `.pending`，只保留跟踪所需的事件类型、时间、会话和调用标识、工具名称哈希及项目路径。解决后或满 24 小时后，在下次检查时移除。 |
| `recent-turns.txt`、`recent-prompts.txt`、`queue/` | 去重和排队用的哈希值、时间、临时标识与完成提醒汇总计数。 |

识别来源时，Chime 在本机核对进程名、父子关系和启动时间，必要时读取可见窗口标题。跨窗口跳转使用本机 Windows 命名管道传递宿主、窗口、会话和事件标识及项目路径。原宿主核对身份与工作区路径后才尝试打开对应会话。

监听窗口通过本机命名管道共享扫描进度和事件摘要值，用于窗口交接时去重。VS Code 工作区状态还记录临时查看的会话 ID，便于重载后保留原项目归属。关闭最后一个对应标签后清除该标记。

### 导出与清理

- **接入检查 → 导出诊断** 仅导出版本、开关、状态码和计数。项目名、路径、会话标识、消息正文、音色名称和原始错误文本均排除。另行导出的音效包包含自选音频。
- **任务中心 → 诊断记录 → 清空记录** 删除提醒历史和对应的回执、跳转引用、已读及处理标记。仍待处理的请求继续在实时任务中显示。实时任务快照、设置和去重缓存单独保存。
- 卸载前在每台对应主机的 **接入检查** 中先撤销信任，再移除 Chime 添加的 Hook 等接入。外部转发脚本需单独管理。卸载并停用各入口后，可移除 `codex-chime` 数据目录。原配置旁的备份可能包含私有配置。

## English

Codex Chime processes alerts locally without telemetry, remote push or cloud sync. VS Code, Codex and other notifiers follow their own settings.

**Monitor session logs** is on by default. You can turn it off in **Setup**. One monitor shared across windows reads incremental changes to local logs under `CODEX_HOME/sessions` modified in the past 24 hours. At startup it reads the file header and scans back roughly 32 MiB at most to restore task state. Configured `notify` and hook integrations can also trigger local session checks. PowerShell reads up to the last 32 MiB to check a turn.

Logs and Codex events may contain user input and replies. Chime reads session metadata and turn records to determine origin, duration and pending status. **Reply summaries are off by default.** When enabled, a short excerpt appears on the completion card only. Chime excludes it from alert history and the live snapshot. Cards, speech and the floating panel can reveal project names and event types. Windows audit policies may log process arguments.

Chime looks up conversation titles by ID in the last 1 MiB of `CODEX_HOME/session_index.jsonl`. It extracts sidebar session IDs and activity markers from the current extension host’s `openai.chatgpt/Codex.log`. On startup or after a gap, Chime reads up to the last 32 MiB. It then reads new records and checks up to 256 bytes at the previous read position for continuity. Titles may contain sensitive information. **Include conversation titles in speech** is off by default. **Presentation mode** pauses alerts and hides conversation details in Chime while local state and history continue to follow their usual retention rules.

**Auto-read** is on by default and can be turned off in Tasks under Alerts. Chime uses window focus, conversation identity, alert visibility time and user interactions in session logs to update local read markers. The built-in SSH monitor sends interaction types, timestamps, project keys, session and turn identifiers and request ID digests over the active connection. Messages and answer text stay on the source device.

### Approval alerts and hook trust

After the first setup prompt, the extension stores a digest of the host label or local Codex home in VS Code's local extension state to avoid repeating the prompt.

During eligible tool calls with monitoring enabled, Windows can check window titles, the Codex interface and approval buttons through read-only UI Automation. The helper returns matching window IDs without screenshots or clicks. Turning off monitoring stops these checks. Project alerts use candidate call digests to deduplicate events when multiple conversations are possible.

If you add the optional approval hook, Chime registers its command in the local `config.toml` on Windows or the remote `hooks.json` or `config.toml` on Linux. Each host’s Codex installation manages its own hook trust. Chime queries `hooks/list` and presents the command and configuration source for review. After confirmation, Chime uses the Codex configuration API to update that hook’s `trusted_hash` in the selected host’s `config.toml`, then checks the result. It backs up existing configuration before writing. Revoking trust keeps the hook definition until you remove the integration.

### Remote-SSH

With monitoring enabled, opening a trusted Linux project folder over Remote-SSH starts a temporary Node.js process in a dedicated hidden VS Code terminal. Chime transfers the bundled program and small event files through the VS Code workspace file system over the existing SSH connection. The host checks the program before running it. When the window closes or the connection has been lost for about 45 seconds, the process attempts to exit and clean up its private `/tmp/codex-chime-*` directory. An abrupt interruption can leave temporary files behind. If startup fails, Chime tries to connect to a previously installed collector.

Chime parses session logs on Linux and reports tasks under the current SSH window’s workspace roots. Chime sends source, window, session, turn and request identifiers, project keys, event types, task state, timestamps, counts and component health. Project keys use the remote directory and a random value stored only on that host. Events exclude conversation text, titles, summaries, tool arguments and output, full log paths and credentials. Host and project labels come from VS Code window information or local preferences and can appear in speech, cards and history.

The optional `codexChime.remoteHomes` setting maps SSH aliases to Codex directories in local VS Code settings. Chime sends the selected directory to the corresponding host when connecting. When you initiate hook installation, removal or a trust review, the built-in monitor sends the host name and configuration path to a native confirmation dialog on Windows. The dialog also shows the hook command when you review or revoke trust.

Chime evaluates possible approvals on the host running the session. Snapshots include a candidate count and timestamp, a digest identifying the log, its modification time, read position and snapshot time for ordering, deduplication and recovery. For eligible approval card checks, the collector also sends a digest of session, turn and call identifiers. Remote health data can include integration and trust status and the last approval event time. Linux keeps call and tool digests, the tool category and timestamps in memory for completed calls that leave the recent list during the turn. These help identify resolved approvals. Raw tool commands, arguments and log contents stay on the source device.

Linux stores the source identity, project key material, listener timestamp and short retry queue in the remote `CODEX_HOME/codex-chime-remote/` directory. The optional approval observer extracts session and request identifiers, timestamps and hashes of turn and tool fields from hook input. The 1.6.0 approval script skips inputs larger than 1 MiB. It records the latest skip using the modification time of an empty `oversized` file and reports this time in Setup. Remote scans remove approval records older than 24 hours. After removing the hook and stopping remote monitoring, you can delete this directory. Manage backups next to the original configuration separately as they can contain private settings.

Windows stores the client ID, source and window snapshots, pending events and deduplication records under `remote/` in its Chime data folder. The `actions/` folder holds temporary card actions and responses. Workspace registrations, task snapshots, settings and history can include host labels, project keys and identifiers used for navigation. Scans remove disconnected snapshots older than 24 hours. These independent state files survive clearing alert history.

- `.batch` files hold pending events for a 60-second delivery window. If a task leaves the recent list, a window can supply an extra record for verification. It includes session, turn and project identifiers, log position, status and request ID digests. Chime uses these records for 60 seconds.
- Each `.lease` file uses an event digest in its name and contains a random owner ID and timestamp. Another monitoring window can reclaim the event on a subsequent scan after five seconds. Chime renames the file to `.sent` when handing off the event to avoid a second attempt if the outcome is uncertain. Check the diagnostic log for playback results.
- `claimed.json` and its mirror `claimed.backup.json` store event digests and timestamps. When processing batches, Chime retains up to 8,192 entries from the last 24 hours. If the main file is damaged, Chime tries to restore it from a valid mirror.

### Local storage and navigation

Chime stores its data under `codex-chime` in `CODEX_HOME`, normally `%USERPROFILE%\.codex\codex-chime`.

| File or directory | Contents and purpose |
|---|---|
| `settings.json` | Project and audio paths, project colors and names, sounds, speech templates and rules. Preferences keyed by session ID include local aliases, pins, a digest of the dismissed turn and a bound window ID and project path. Imported audio and the managed player also reside locally. |
| `setup-notices.json` | Local windows coordinate setup notifications using hashes of hosts or local components, combined host and cause hashes, hashed window IDs, random notification IDs and timestamps. Records clear when all reporting windows recover. On close they normally remain for two minutes or until two minutes after a deferred reminder is due. A crashed window expires after two minutes without a heartbeat. Chime removes expired records at the next fault sync. |
| `workspaces/<pid>.json` | Extension host process ID, random window ID, workspace name and roots, focus state and session IDs from Codex editors and sidebar activity. Remote tab lists use virtual session IDs derived from the source. Chime removes entries on normal exit and checks for stale entries at startup. |
| `live.json` | Local snapshot shared across windows, including monitor state, project labels and sources, titles or aliases, task and notification IDs, status, pending counts, timestamps and navigation data such as project paths, workspace names, focus state and host, window and session IDs. With parallel summaries enabled, it also stores up to 40 combined conversation and turn ID hashes and summary counts for deduplication with native notifications. |
| `float.json` | Monitor name, window coordinates and offsets, pin, collapse, opacity, filtering and grouping preferences. |
| `history.jsonl` | The latest 100 events with ID, time, project label, name source, client type when known, trigger, event type, duration and channel results. |
| `receipts/` | Delivery results and read and resolution markers. References can contain project paths, window and host information, session IDs, turn IDs and tool call IDs. An approval without a call ID can include a hash of the tool name. When history is cleared or rotated, open requests keep a separate `.pending` record containing the event type, time, session and call identifiers, tool name hash and project path. The next check after resolution or 24 hours removes the record. |
| `recent-turns.txt`, `recent-prompts.txt`, `queue/` | Hashes, timing data, temporary IDs and completion counts for deduplication, playback and grouping. |

Chime checks local process names, parent relationships and start times and may inspect visible window titles. Cross-window navigation uses a local Windows named pipe to pass host, window, session and event identifiers and the project path. The original host checks its identity and workspace membership before attempting to open the conversation.

Local named pipes share scan progress and event digests to deduplicate alerts when the monitoring window changes. VS Code workspace state stores IDs of temporarily viewed conversations to preserve project identity after reload. Closing the last matching tab clears that marker.

### Export and cleanup

- **Setup → Export diagnostics** includes version, switches, status codes and counts. It excludes project names, paths, session IDs, message text, voice names and raw error text. Separately exported sound packs include selected audio.
- **Tasks → Diagnostic log → Clear history** removes history and the corresponding delivery receipts, navigation references, read and resolution markers. Open requests remain in live tasks. Chime stores the live snapshot, settings and deduplication caches separately.
- Before uninstalling, revoke trust and remove Chime-managed integrations under **Setup** on each host. Manage external forwarding scripts separately. Once you uninstall and stop all integrations, you can remove the `codex-chime` data directory. Backups alongside the original configuration may contain private settings.

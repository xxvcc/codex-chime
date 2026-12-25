# 隐私与本地数据 · Privacy and local data

## 中文

Codex Chime 在本机处理提醒。扩展不提供遥测、远程推送或云同步。VS Code、Codex 和其他通知程序各自遵循其配置。

**自动监听会话日志默认开启**，可在 **接入检查** 关闭。Chime 在本机增量读取 `CODEX_HOME/sessions` 下最近 24 小时内修改的会话日志，启动时读取文件头，并从末尾回查约 32 MiB 以内的记录以恢复任务状态。各窗口共享一个监听器。已配置的 `notify` 和 Hook 也会触发本地会话检查，PowerShell 核对单轮状态时最多回查末尾 32 MiB。

多个客户端共用目录时，监听器会读取其他客户端的会话头，识别可以在 VS Code 中续聊的主会话。每轮核对发起记录时，监听器在任务所在设备读取相应扩展宿主的 `openai.chatgpt/Codex.log`，首次读取或日志不连续时，从末尾最多回查 16 MiB。后续读取新增记录，并通过文件头和上次读取位置附近的字节核对日志是否连续。本机仅检查同一日志目录下已登记的本地窗口。内置 SSH 监听检查对应 Linux VS Code Server 的扩展宿主日志，另行安装的采集器只检查所在宿主。核验器在内存中匹配会话和轮次 ID、时间及窗口标识，不保留其中的摘要文本。若扩展尚未写出轮次 ID，可根据 UUIDv7 的时间戳辅助匹配。

本机原生 Hook 和 notify 会读取相关扩展进程的父子关系、启动时间、程序路径及 Codex 进程命令行，核实执行模式、登记窗口和任务轮次。Chime 不保存命令行。

会话日志和 Codex 事件可能包含输入和回复。Chime 根据元数据和轮次记录判断任务来源、耗时和等待状态。**回复摘要默认关闭**。开启后，Chime 截取一小段回复用于完成卡片显示，摘要不写入提醒记录或监听快照。卡片和语音可能透露项目名称及事件类型。Windows 审计策略可能记录进程命令行。

仅在开启会话名称播报时，Chime 从 `CODEX_HOME/session_index.jsonl` 末尾最多 1 MiB 的内容中按会话 ID 查找标题。Chime 在本窗口扩展宿主的 `openai.chatgpt/Codex.log` 中识别侧边栏会话标识和活动标记。首次读取或日志不连续时，最多回看末尾 32 MiB，之后增量读取新记录，并核对读取位置附近的最多 256 字节。标题可能包含敏感信息。**同时朗读会话名称** 默认关闭。

关闭 **启用提醒** 或选择 **暂停提醒** 后，项目名称、提醒记录和待处理数量仍然可见。监听设置和记录保留规则不变。共享屏幕前请留意面板和状态栏显示的信息。

叮咚不记录你是否查看过提醒，也不统计浏览时长。监听器在会话所在设备上判断请求是否仍待处理。内置 SSH 监听会同步请求状态，不再单独发送续聊和答题事件。消息与答案正文留在来源设备。

### 审批提醒与 Hook 信任

首次提示后，VS Code 扩展本地状态会记住该主机标签或本机 Codex 数据目录的摘要，用于避免重复提示。

在启用会话监听且有符合条件的工具调用时，Windows 可使用 UI Automation 只读核对窗口标题、Codex 界面与审批按钮组。检测进程只返回匹配的窗口编号，不截图、不点击。关闭自动监听即可停止检测。识别到多个可能的会话时，项目提醒会使用候选调用标识摘要去重。

选择接入审批 Hook 后，Windows 在本机 `config.toml`、Linux 在远端的 `hooks.json` 或 `config.toml` 中登记提醒命令。信任由每台主机上的 Codex 分别管理。Chime 使用 `hooks/list` 核对 Hook，确认框会显示供你检查的命令及配置来源。确认信任或撤销时，Chime 通过 Codex 配置接口更新该主机 `config.toml` 中对应 Hook 的 `trusted_hash`，然后复查状态。修改前会备份已有配置。撤销信任保留 Hook 定义，移除接入需另行操作。

### Remote-SSH

在 **接入检查** 中启用 **自动监听会话日志** 和 **远程监听** 后，通过 Remote-SSH 打开受信任的 Linux 项目文件夹时，Chime 使用 VS Code 的专用隐藏终端启动临时 Node.js 进程。它通过现有 SSH 连接和 VS Code 工作区文件系统传送内置程序及小型事件文件。远端启动前会校验程序。窗口关闭或失联约 45 秒后，程序会尝试退出并清理专用的 `/tmp/codex-chime-*` 目录。异常中断可能留下临时文件。若内置监听启动失败，Chime 可能尝试连接用户已安装的独立采集器。无法确认采集器已限定 VS Code 来源时，Chime 拒绝接入。

日志在 Linux 上解析，只上报匹配当前 SSH 窗口工作区根目录的 VS Code 扩展会话事件。Chime 发送来源、窗口、会话、轮次和请求标识、项目键、事件类别、任务状态、时间、计数及组件健康信息。项目键由远端目录和仅保存在该主机的随机值计算。聊天正文、会话标题、回复摘要、工具参数和输出、完整日志路径及凭据均排除在事件数据之外。主机与项目显示名来自 VS Code 窗口信息或本机设置，可能出现在语音、卡片与历史中。

可选的本机设置 `codexChime.remoteHomes` 保存 SSH 别名与远端 Codex 数据目录的对应关系。连接时，Chime 将匹配的目录传给该主机。你发起接入、移除或信任操作时，内置监听将相关主机名和配置路径发给本机原生确认框。核对信任或撤销信任时，确认框还会显示该 Hook 的提醒命令。

在会话所在设备上判断疑似审批。远端快照包含疑似待审批数量、起始时间、日志文件标识摘要、修改时间、读取偏移量和快照时间，用于去重、排序和重连恢复。符合审批卡检测条件时，远端还会发送由会话、轮次和调用标识生成的摘要。远端状态可包含 Hook 接入与信任状态、最近收到审批事件的时间。Linux 在内存中保留本轮移出近期列表的未完成和已完成工具的调用与工具名摘要、类别、起止时间和审批解除时间，供核对迟到的结果。记录随轮次结束清除，扫描时清理超过 24 小时的记录。原始工具命令、参数和日志正文留在来源设备。

Linux 在远端 `CODEX_HOME/codex-chime-remote/` 保存来源标识、项目键生成数据、监听时间和短期重试队列。

Linux 上的可选 `PermissionRequest` Hook 适用于共享该 Codex 配置的各个客户端。监听期间，`approval.py` 会先在远端 `approvals/` 暂存待核对的精简元数据，包括会话标识、时间、轮次标识与工具名称的哈希值，以及可用时的工具调用标识哈希值。其中可能包括其他客户端的审批请求。只有与已核实来源的 VS Code 会话及对应轮次匹配的请求，才可能触发审批提醒。

审批脚本跳过超过 1 MiB 的输入，用空文件 `oversized` 的修改时间记录最近一次跳过的时间，并通过接入检查显示。远端程序扫描时清理超过 24 小时的审批记录。撤销接入并停止远端监听后，可移除该目录。配置备份保存在原配置旁，可能包含私有设置，请单独管理。

Windows 在本机数据目录的 `remote/` 下保存客户端标识、来源和窗口快照、待投递事件及去重记录，`actions/` 用于传递临时卡片操作和响应。工作区登记、任务快照、设置与历史可能包含主机标签、项目键和跳转所需的会话标识。断线后保留的快照会在超过 24 小时后的扫描中清理。清空提醒记录会保留这些独立的状态文件。

- `.batch` 保存待投递事件，投递有效期为 60 秒。任务移出最近列表后，窗口可额外提供核对该事件所需的会话、轮次、项目、日志位置、状态和请求标识摘要。这些额外记录在 60 秒内用于核对。
- `.lease` 的文件名包含事件摘要，内容为随机认领标识和时间戳。认领满 5 秒后，其他监听窗口可在后续扫描中接手。进入投递环节时，Chime 将标记改为 `.sent`，避免在结果不确定时重发。该标记只用于协调投递，实际播放结果见提醒记录中的通道详情。
- `claimed.json` 和镜像 `claimed.backup.json` 保存事件摘要和时间戳，处理批次时保留最近 24 小时内最多 8,192 项。主文件损坏时，Chime 尝试从有效镜像恢复。

### 本地存储与窗口跳转

数据保存在 `CODEX_HOME` 下的 `codex-chime` 目录，默认路径为 `%USERPROFILE%\.codex\codex-chime`。

| 文件或目录 | 数据及用途 |
|---|---|
| `settings.json` | 项目与音频路径、项目名称、声音、播报文案及规则。旧版 Remote-SSH 的选择沿用为远程监听偏好。升级时移除废弃开关、空会话设置和旧版空白已读标记。保留旧版会话自定义项供回退，当前界面不使用。导入音频和托管运行文件另存于本机。 |
| `setup-notices.json` | 本机各窗口用主机或本机组件摘要、故障原因与主机的组合摘要、窗口标识摘要、随机通知标识和时间戳协调弹窗与稍后提醒。所有相关窗口确认恢复时清除。窗口关闭后通常保留 2 分钟，已选稍后提醒时保留至提醒时间后 2 分钟。异常退出的窗口记录在心跳中断 2 分钟后失效，过期记录在下次同步故障时清理。 |
| `workspaces/<进程号>.json` | 编辑器和扩展宿主进程号、日志会话与窗口目录名、随机窗口标识、工作区名称和根路径、前台状态、编辑器及侧边栏活动所对应的会话 ID。远端标签页列表使用按来源生成的虚拟会话 ID。正常退出时移除，下次启动时检查失效记录。 |
| `live.json` | 本机窗口间共享监听进程、健康状态、各来源待处理和疑似审批计数、忙碌或暂时不可读的项目路径、停滞时间、核对审批和远程请求所需的窗口、会话、轮次与请求标识。开启并行汇总时另保存最近 40 次结束事件的组合摘要值和计数，用于与原生提醒去重。 |
| `history.jsonl` | 最近 100 条事件的标识、时间、项目显示名、名称来源、会话来源、触发方式、事件类型、耗时和通道结果。新记录与回执还保存 VS Code 来源和轮次核验标记。其他来源和无法确认来源的旧记录会隐藏，直到清空或轮换。 |
| `receipts/` | 按事件保存通道结果和请求处理状态。用于跳转或检查待处理事项的引用可含项目路径、窗口和宿主信息、会话 ID、轮次 ID、工具调用 ID。审批缺少调用 ID 时可保存工具名称的哈希值。历史清理后，未处理的请求另存为 `.pending`，只保留跟踪所需的事件类型、时间、会话和调用标识、工具名称哈希、项目路径、来源和复核延迟。解决后或满 24 小时后，在下次检查时移除。 |
| `recent-turns.txt`、`recent-prompts.txt`、`queue/` | 去重和排队用的哈希值、时间、临时事件标识、工作进程 ID 及汇总成员的就绪状态。 |

定位窗口时，Chime 在本机核对进程名、父子关系和启动时间，必要时读取可见窗口标题。跨窗口跳转使用本机 Windows 命名管道传递宿主、窗口、会话和事件标识及项目路径。原宿主核对身份与工作区路径后才尝试打开对应会话。

监听窗口通过本机命名管道共享扫描进度和事件摘要值，用于窗口交接时去重。VS Code 工作区状态还记录临时查看的会话 ID，便于重载后保留原项目归属。关闭最后一个对应标签后清除该标记。

### 导出与清理

- **接入检查 → 导出诊断** 仅导出版本、开关、状态码和计数。项目名、路径、会话标识、消息正文、音色名称和原始错误文本均排除。另行导出的音效包包含自选音频。
- **提醒记录 → 清空记录** 删除历史和对应的回执、跳转引用、处理标记。未处理的请求保留复核所需的临时记录。监听快照、设置和去重缓存单独保存。
- 卸载前在每台对应主机的 **接入检查** 中先撤销信任，再移除 Chime 添加的 Hook 等接入。外部转发脚本需单独管理。卸载并停用各入口后，可移除 `codex-chime` 数据目录。原配置旁的备份可能包含私有配置。

## English

Codex Chime processes alerts locally without telemetry, remote push or cloud sync. VS Code, Codex and other notifiers follow their own settings.

**Monitor session logs** is on by default. You can turn it off in **Setup**. One monitor shared across windows reads incremental changes to local logs under `CODEX_HOME/sessions` modified in the past 24 hours. At startup it reads the file header and scans back roughly 32 MiB at most to restore task state. Configured `notify` and hook integrations can also trigger local session checks. PowerShell reads up to the last 32 MiB to check a turn.

With a shared sessions directory, the monitor also reads other clients' headers to identify main conversations that can resume in VS Code. For each relevant `openai.chatgpt/Codex.log` on the device running the task, it reads up to the last 16 MiB on startup or after a gap. It then reads new records and checks continuity at the beginning of the file and the previous read position. Local checks cover registered windows in the same logging session. Built-in SSH monitoring checks extension hosts on the corresponding Linux VS Code Server. A separate collector checks its own host only. The verifier matches thread and turn IDs, timestamps and window identifiers in memory and retains no summary text from these logs. It may use UUIDv7 creation times before the extension logs a turn ID.

Native Windows hooks and notify inspect process ancestry, start times, executable paths and the Codex process command line to check the execution mode, registered window and current turn. Chime does not store the command line.

Logs and Codex events may contain user input and replies. Chime reads session metadata and turn records to determine origin, duration and pending status. **Reply summaries are off by default.** When enabled, a short excerpt appears on the completion card only. Chime excludes it from alert history and the live snapshot. Cards and speech can reveal project names and event types. Windows audit policies may log process arguments.

When title narration is enabled, Chime looks up conversation titles by ID in the last 1 MiB of `CODEX_HOME/session_index.jsonl`. It extracts sidebar session IDs and activity markers from the current extension host’s `openai.chatgpt/Codex.log`. On startup or after a gap, Chime reads up to the last 32 MiB. It then reads new records and checks up to 256 bytes at the previous read position for continuity. Titles may contain sensitive information. **Include conversation titles in speech** is off by default.

Turning off **Enable alerts** or using **Pause alerts** leaves project names, alert history and pending counts visible. Monitoring and retention settings stay in effect. Check the panel and status bar before sharing your screen.

Chime does not track which alerts you view or how long you view them. The monitor checks for outstanding requests on the device running the session. The built-in SSH monitor syncs request status without sending separate events for follow-up messages or answers. Message and answer text stays on the source device.

### Approval alerts and hook trust

After the first setup prompt, the extension stores a digest of the host label or local Codex home in VS Code's local extension state to avoid repeating the prompt.

During eligible tool calls with monitoring enabled, Windows can check window titles, the Codex interface and approval buttons through read-only UI Automation. The helper returns matching window IDs without screenshots or clicks. Turning off monitoring stops these checks. Project alerts use candidate call digests to deduplicate events when multiple conversations are possible.

If you add the optional approval hook, Chime registers its command in the local `config.toml` on Windows or the remote `hooks.json` or `config.toml` on Linux. Each host’s Codex installation manages its own hook trust. Chime queries `hooks/list` and presents the command and configuration source for review. After confirmation, Chime uses the Codex configuration API to update that hook’s `trusted_hash` in the selected host’s `config.toml`, then checks the result. It backs up existing configuration before writing. Revoking trust keeps the hook definition until you remove the integration.

### Remote-SSH

With **Monitor session logs** and **Remote monitoring** enabled in **Setup**, opening a trusted Linux project folder over Remote-SSH starts a temporary Node.js process in a dedicated hidden VS Code terminal. Chime transfers the bundled program and small event files through the VS Code workspace file system over the existing SSH connection. The host checks the program before running it. When the window closes or the connection has been lost for about 45 seconds, the process attempts to exit and clean up its private `/tmp/codex-chime-*` directory. An abrupt interruption can leave temporary files behind. If startup fails, Chime may try a previously installed collector. Chime rejects collectors that cannot confirm they filter for VS Code sessions.

Chime parses session logs on Linux and only reports Codex extension sessions under the current SSH window’s workspace roots. Chime sends source, window, session, turn and request identifiers, project keys, event types, task state, timestamps, counts and component health. Project keys use the remote directory and a random value stored only on that host. Events exclude conversation text, titles, summaries, tool arguments and output, full log paths and credentials. Host and project labels come from VS Code window information or local preferences and can appear in speech, cards and history.

The optional `codexChime.remoteHomes` setting maps SSH aliases to Codex directories in local VS Code settings. Chime sends the selected directory to the corresponding host when connecting. When you initiate hook installation, removal or a trust review, the built-in monitor sends the host name and configuration path to a native confirmation dialog on Windows. The dialog also shows the hook command when you review or revoke trust.

Chime evaluates possible approvals on the host running the session. Snapshots include a candidate count and timestamp, a digest identifying the log, its modification time, read position and snapshot time for ordering, deduplication and recovery. For eligible approval card checks, the collector also sends a digest of session, turn and call identifiers. Remote health data can include integration and trust status and the last approval event time. For open and completed calls evicted from the recent list, Linux keeps call and tool digests, category, start, end and approval resolution times in memory to match late results. The turn ending clears these entries. Scans also discard entries older than 24 hours. Raw tool commands, arguments and log contents stay on the source device.

Linux stores the source identity, project key material, listener timestamp and short retry queue in the remote `CODEX_HOME/codex-chime-remote/` directory.

On Linux, the optional `PermissionRequest` hook applies to all clients sharing that Codex configuration. While monitoring is active, `approval.py` first saves limited metadata under `approvals/` on the host for verification. It stores the session ID, a timestamp, hashes of the turn ID and tool name, and a hash of the tool call ID if available. This can include requests from other clients. Only requests matching a verified VS Code session and its corresponding turn can trigger an approval alert.

The approval script skips inputs larger than 1 MiB. It records the latest skip using the modification time of an empty `oversized` file and reports this time in Setup. Remote scans remove approval records older than 24 hours. After removing the hook and stopping remote monitoring, you can delete this directory. Manage backups next to the original configuration separately as they can contain private settings.

Windows stores the client ID, source and window snapshots, pending events and deduplication records under `remote/` in its Chime data folder. The `actions/` folder holds temporary card actions and responses. Workspace registrations, task snapshots, settings and history can include host labels, project keys and identifiers used for navigation. Scans remove disconnected snapshots older than 24 hours. These independent state files survive clearing alert history.

- `.batch` files hold pending events for a 60-second delivery window. If a task leaves the recent list, a window can supply an extra record for verification. It includes session, turn and project identifiers, log position, status and request ID digests. Chime uses these records for 60 seconds.
- Each `.lease` file uses an event digest in its name and contains a random owner ID and timestamp. Another monitoring window can reclaim the event on a subsequent scan after five seconds. Chime renames the file to `.sent` when handing off the event to avoid a second attempt if the outcome is uncertain. Expand an entry in Alert history for playback results.
- `claimed.json` and its mirror `claimed.backup.json` store event digests and timestamps. When processing batches, Chime retains up to 8,192 entries from the last 24 hours. If the main file is damaged, Chime tries to restore it from a valid mirror.

### Local storage and navigation

Chime stores its data under `codex-chime` in `CODEX_HOME`, normally `%USERPROFILE%\.codex\codex-chime`.

| File or directory | Contents and purpose |
|---|---|
| `settings.json` | Project and audio paths, project names, sounds, speech templates and rules. Chime keeps your previous Remote-SSH choice as the remote monitoring preference. An upgrade removes obsolete switches, empty session settings and blank read markers. Existing session customizations remain on disk for rollback and are ignored by the current panel. Imported audio and the managed player also reside locally. |
| `setup-notices.json` | Local windows coordinate setup notifications using hashes of hosts or local components, combined host and cause hashes, hashed window IDs, random notification IDs and timestamps. Records clear when all reporting windows recover. On close they normally remain for two minutes or until two minutes after a deferred reminder is due. A crashed window expires after two minutes without a heartbeat. Chime removes expired records at the next fault sync. |
| `workspaces/<pid>.json` | Editor and extension host process IDs, log session and window directory names, random window ID, workspace name and roots, focus state and session IDs from Codex editors and sidebar activity. Remote tab lists use virtual session IDs derived from the source. Chime removes entries on normal exit and checks for stale entries at startup. |
| `live.json` | Monitor PID and health, pending and possible approval counts by source, busy or unreadable project paths, stalled activity timestamps and window, session, turn and request identifiers for approval and remote checks. Parallel summaries add the last 40 completion digests and counts to deduplicate native notifications. |
| `history.jsonl` | The latest 100 events with ID, time, project label, name source, session source, trigger, event type, duration and channel results. New events and receipts include flags for the VS Code filter and per-turn verification. Entries from other clients and older entries with unknown sources remain hidden until cleared or rotated. |
| `receipts/` | Channel results and request resolution markers. References can contain project paths, window and host information, session IDs, turn IDs and tool call IDs. An approval without a call ID can include a hash of the tool name. When history is cleared or rotated, open requests keep a separate `.pending` record containing the event type, time, session and call identifiers, tool name hash, project path, source and approval recheck delay. The next check after resolution or 24 hours removes the record. |
| `recent-turns.txt`, `recent-prompts.txt`, `queue/` | Hashes, timing data, temporary event IDs, worker process IDs and group member readiness for deduplication, playback and grouping. |

To locate a window, Chime checks local process names, parent relationships and start times and may inspect visible window titles. Cross-window navigation uses a local Windows named pipe to pass host, window, session and event identifiers and the project path. The original host checks its identity and workspace membership before attempting to open the conversation.

Local named pipes share scan progress and event digests to deduplicate alerts when the monitoring window changes. VS Code workspace state stores IDs of temporarily viewed conversations to preserve project identity after reload. Closing the last matching tab clears that marker.

### Export and cleanup

- **Setup → Export diagnostics** includes version, switches, status codes and counts. It excludes project names, paths, session IDs, message text, voice names and raw error text. Separately exported sound packs include selected audio.
- **Alert history → Clear history** removes history and the corresponding delivery receipts, navigation references and resolution markers. Pending requests retain temporary records for follow-up checks. Chime stores monitoring data, settings and deduplication caches separately.
- Before uninstalling, revoke trust and remove Chime-managed integrations under **Setup** on each host. Manage external forwarding scripts separately. Once you uninstall and stop all integrations, you can remove the `codex-chime` data directory. Backups alongside the original configuration may contain private settings.

# 隐私与本地数据 · Privacy and local data

## 中文

Codex Chime 在本机处理提醒。扩展不提供遥测、远程推送或云同步。VS Code、Codex 和其他通知程序各自遵循其配置。

**自动监听会话日志默认开启**，可在 **接入检查** 关闭。Chime 在本机增量读取 `CODEX_HOME/sessions` 下最近 24 小时内修改的会话日志，启动时读取有限内容恢复任务状态。各窗口共享一个监听器。已配置的 `notify` 和 Hook 也会触发本地会话检查。

会话日志和 Codex 事件可能包含输入和回复。Chime 根据元数据和轮次记录判断任务来源、耗时和等待状态。**回复摘要默认关闭**。开启后，Chime 截取一小段回复用于完成卡片显示，摘要不写入提醒记录或实时任务快照。卡片、语音和悬浮窗可能透露项目名称及事件类型。Windows 审计策略可能记录进程命令行。

### 本地存储与窗口跳转

数据保存在 `CODEX_HOME` 下的 `codex-chime` 目录，默认路径为 `%USERPROFILE%\.codex\codex-chime`。

| 文件或目录 | 数据及用途 |
|---|---|
| `settings.json` | 项目与音频路径、显示名和朗读名、声音、播报文案及提醒规则。导入的音频和扩展托管的运行文件也保存在本机。 |
| `workspaces/<进程号>.json` | 扩展宿主进程号、随机窗口标识、工作区名称和根路径、前台状态，以及当前和已打开的 Codex 会话编辑器标签所对应的会话 ID。正常退出时移除，下次启动时检查失效记录。 |
| `live.json` | 窗口间共享的本机快照，包含进程号、语言、监听状态、项目显示名、任务和提醒标识、状态、时间戳，以及跳转所需的项目路径、工作区名称、前台状态、宿主、窗口和会话标识。 |
| `float.json` | 桌面悬浮窗位置、置顶和折叠偏好。 |
| `history.jsonl` | 最近 100 条事件的标识、时间、项目显示名、名称来源、触发来源、事件类型、耗时和通道结果。 |
| `receipts/` | 按事件保存通道结果、已读和处理状态。用于跳转或检查待处理事项的引用文件可含项目路径、窗口和宿主信息、会话 ID、轮次 ID、工具调用 ID。待处理状态最多跟踪 24 小时，引用文件随对应历史记录清理。 |
| `recent-turns.txt`、`recent-prompts.txt`、`queue/` | 去重用的哈希值和时间信息，以及协调播放顺序的临时文件。 |

识别来源时，Chime 在本机核对进程名、父子关系和启动时间，必要时读取可见窗口标题。跨窗口跳转使用本机 Windows 命名管道传递宿主、窗口、会话和事件标识及项目路径。原宿主核对身份与工作区路径后才尝试打开对应会话。

### 导出与清理

- **接入检查 → 导出诊断** 仅导出版本、开关、状态码和计数。项目名、路径、会话标识、消息正文、音色名称和原始错误文本均排除。另行导出的音效包包含自选音频。
- **任务中心 → 诊断记录 → 清空记录** 删除提醒历史和对应的回执、跳转引用、已读及处理标记。实时任务快照、设置和去重缓存单独保存。
- 卸载前可在 **接入检查** 撤销扩展添加的 Hook 等接入。外部转发脚本需单独管理。卸载并停用各入口后，可移除 `codex-chime` 数据目录。配置备份与原 `config.toml` 同目录，可能包含私有配置。

## English

Codex Chime processes alerts locally without telemetry, remote push or cloud sync. VS Code, Codex and other notifiers follow their own settings.

**Monitor session logs** is on by default. You can turn it off in **Setup**. One monitor shared across windows reads incremental changes to local logs under `CODEX_HOME/sessions` modified in the past 24 hours. It reads a limited portion at startup to restore task state. Configured `notify` and hook integrations can also trigger local session checks.

Logs and Codex events may contain user input and replies. Chime reads session metadata and turn records to determine origin, duration and pending status. **Reply summaries are off by default.** When enabled, a short excerpt appears on the completion card only. Chime excludes it from alert history and the live snapshot. Cards, speech and the floating panel can reveal project names and event types. Windows audit policies may log process arguments.

### Local storage and navigation

Chime stores its data under `codex-chime` in `CODEX_HOME`, normally `%USERPROFILE%\.codex\codex-chime`.

| File or directory | Contents and purpose |
|---|---|
| `settings.json` | Project and audio paths, display and spoken names, sounds, speech templates and alert rules. Imported audio and the managed player also reside locally. |
| `workspaces/<pid>.json` | Extension host process ID, random window ID, workspace name and roots, focus state and session IDs from active and open Codex conversation editor tabs. Chime removes entries on normal exit and checks for stale entries at startup. |
| `live.json` | Local snapshot shared across windows, including process ID, language, monitor state, project labels, task and notification IDs, status, timestamps and navigation data such as project paths, workspace names, focus state and host, window and session IDs. |
| `float.json` | Floating panel position, pin and collapse preferences. |
| `history.jsonl` | The latest 100 events with ID, time, project label, name source, trigger, event type, duration and channel results. |
| `receipts/` | Per-event delivery results and read and resolution markers. References for navigation and pending checks may include project paths, window and host information, session IDs, turn IDs and tool call IDs. Pending checks last up to 24 hours. References are removed with their corresponding history entries. |
| `recent-turns.txt`, `recent-prompts.txt`, `queue/` | Hashes and timing data for deduplication, plus temporary playback coordination files. |

Chime checks local process names, parent relationships and start times and may inspect visible window titles. Cross-window navigation uses a local Windows named pipe to pass host, window, session and event identifiers and the project path. The original host checks its identity and workspace membership before attempting to open the conversation.

### Export and cleanup

- **Setup → Export diagnostics** includes version, switches, status codes and counts. It excludes project names, paths, session IDs, message text, voice names and raw error text. Separately exported sound packs include selected audio.
- **Tasks → Diagnostic log → Clear history** removes history and the corresponding delivery receipts, navigation references, read and resolution markers. Chime stores the live snapshot, settings and deduplication caches separately.
- Remove Chime-managed integrations in **Setup** before uninstalling. Manage external forwarding scripts separately. Once you uninstall and stop all integrations, you can remove the `codex-chime` data directory. Backups alongside `config.toml` may contain private settings.

# 隐私与本地数据 · Privacy and local data

## 中文

Codex Chime 在本机处理提醒。扩展不提供遥测、远程推送或云同步。VS Code、Codex 和其他通知程序各自遵循其配置。

Codex 传来的事件可能包含输入和回复。Chime 读取本机会话元数据和相关轮次记录，判断任务来源、耗时和等待状态。**回复摘要默认关闭**。开启后，Chime 截取一小段回复用于完成卡片显示，摘要不写入 Chime 提醒记录。卡片和语音可能透露项目名称及事件类型。Windows 审计策略可能记录进程命令行。

### 本地存储与窗口跳转

数据保存在 `CODEX_HOME` 下的 `codex-chime` 目录，默认路径为 `%USERPROFILE%\.codex\codex-chime`。

| 文件或目录 | 数据及用途 |
|---|---|
| `settings.json` | 项目与音频路径、显示名和朗读名、声音、播报文案及提醒规则。导入的音频和扩展托管的运行文件也保存在本机。 |
| `workspaces/<进程号>.json` | 扩展宿主进程号、随机窗口标识、工作区名称和根路径、前台状态，以及能识别到的活动 Codex 会话 ID。正常退出时移除，下次启动时检查失效记录。 |
| `history.jsonl` | 最近 100 条事件的标识、时间、项目显示名、名称来源、事件类型、耗时和通道结果。 |
| `receipts/` | 按事件保存通道结果、已读和处理状态。用于跳转或检查待处理事项的引用文件可含项目路径、窗口和宿主信息、会话 ID、轮次 ID、工具调用 ID。待处理状态最多跟踪 24 小时，引用文件随对应历史记录清理。 |
| `recent-turns.txt`、`recent-prompts.txt`、`queue/` | 去重用的哈希值和时间信息，以及协调播放顺序的临时文件。 |

识别来源时，Chime 在本机核对进程名、父子关系和启动时间，必要时读取可见窗口标题。跨窗口跳转使用本机 Windows 命名管道传递宿主、窗口、会话和事件标识及项目路径。原宿主核对身份与工作区路径后才尝试打开对应会话。

### 导出与清理

- **接入检查 → 导出诊断** 仅导出版本、开关、状态码和计数。项目名、路径、会话标识、消息正文、音色名称和原始错误文本均排除。另行导出的音效包包含自选音频。
- **任务中心 → 诊断记录 → 清空记录** 删除提醒历史和对应的回执、跳转引用、已读及处理标记。设置和用于防止重复播放的缓存单独保存。
- 卸载前在 **接入检查** 中撤销 Chime 新增的接入。外部转发脚本需单独管理。各入口停用后，可移除 `codex-chime` 数据目录。配置备份与原 `config.toml` 同目录，可能包含私有配置。

## English

Codex Chime processes alerts locally without telemetry, remote push or cloud sync. VS Code, Codex and other notifiers follow their own settings.

Codex events may contain user input and replies. Chime reads local session metadata and relevant turn records to determine origin, duration and pending status. **Reply summaries are off by default.** When enabled, a short excerpt appears on the completion card only. Chime excludes it from alert history. Cards and speech can reveal project names and event types. Windows audit policies may log process arguments.

### Local storage and navigation

Chime stores its data under `codex-chime` in `CODEX_HOME`, normally `%USERPROFILE%\.codex\codex-chime`.

| File or directory | Contents and purpose |
|---|---|
| `settings.json` | Project and audio paths, display and spoken names, sounds, speech templates and alert rules. Imported audio and the managed player also reside locally. |
| `workspaces/<pid>.json` | Extension host process ID, random window ID, workspace name and roots, focus state and the active Codex session ID when available. Chime removes entries on normal exit and checks for stale entries at startup. |
| `history.jsonl` | The latest 100 events with ID, time, project label, name source, event type, duration and channel results. |
| `receipts/` | Per-event delivery results and read and resolution markers. References for navigation and pending checks may include project paths, window and host information, session IDs, turn IDs and tool call IDs. Pending checks last up to 24 hours. References are removed with their corresponding history entries. |
| `recent-turns.txt`, `recent-prompts.txt`, `queue/` | Hashes and timing data for deduplication, plus temporary playback coordination files. |

Chime checks local process names, parent relationships and start times and may inspect visible window titles. Cross-window navigation uses a local Windows named pipe to pass host, window, session and event identifiers and the project path. The original host checks its identity and workspace membership before attempting to open the conversation.

### Export and cleanup

- **Setup → Export diagnostics** includes version, switches, status codes and counts. It excludes project names, paths, session IDs, message text, voice names and raw error text. Separately exported sound packs include selected audio.
- **Tasks → Diagnostic log → Clear history** removes history and the corresponding delivery receipts, navigation references, read and resolution markers. Settings and deduplication caches are stored separately.
- Disconnect from **Setup** before uninstalling. Manage external forwarding scripts separately. Once all integrations have stopped, you can remove the `codex-chime` data directory. Backups alongside `config.toml` may contain private settings.

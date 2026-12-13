# 隐私与本地数据 · Privacy and local data

## 中文

Codex Chime 在本机处理提醒。扩展本身不提供遥测、远程推送或云同步。VS Code、Codex 及用户已有的通知程序各自遵循其配置。

- **事件处理**。Codex 会向通知命令传递事件，其中可能有输入和回复。Chime 从会话首行及当前轮次的相关记录判断来源、耗时和等待状态，处理时可能读取提问及回复内容。程序在本机内存中解析，提醒历史仅保存时间、事件、目录名和结果。Windows 可按本机审计策略记录程序命令行。
- **存储**。默认目录为 `%USERPROFILE%\.codex`，设置 CODEX_HOME 后以该值为准。其下 `codex-chime` 目录保存 settings.json（包括项目与音频路径）、history.jsonl（最近 100 条）、recent-turns.txt 和 recent-prompts.txt（用于去重的摘要及时间）、导入的声音及托管运行文件。导出的音效包包含自选音频，请按需分享。
- **项目识别**。扩展在 `codex-chime/workspaces` 下按扩展宿主进程号临时保存本地单文件夹路径。提醒脚本在本机核对进程名、父子关系和启动时间，识别发起任务的窗口。正常退出时移除对应记录，异常退出的过期记录由后续启动清理。
- **可选提醒**。前台识别和点击跳转在本机检查可见窗口标题和对应进程。桌面卡片和语音可显示或读出项目目录名与事件类型。延时提醒使用短时后台进程，以事件标识重新核对等待状态。
- **移除**。在提醒记录中可以清空列表。要完全停止扩展接入，先在接入检查中撤销本扩展新增的配置，再卸载扩展。已有的外部接入需由原配置管理。确认已停止使用后可自行移除 codex-chime 数据目录。配置备份与原 config.toml 同目录，可能包含用户私有配置，请妥善保管。

## English

Chime handles notifications locally, without analytics or cloud sync. Codex, VS Code and separately configured notifiers follow their own settings. Codex may pass input and replies in event payloads. Chime reads session metadata and relevant current-turn records, including questions and replies, to check turn status in memory. Windows audit policies may log process arguments.

Data lives under `codex-chime` in CODEX_HOME, which defaults to `%USERPROFILE%\.codex`. Stored data includes preferences, project and audio paths, imported WAV files, the managed player, recent event digests and timestamps, and up to 100 history entries containing time, event, project folder name and result. Theme exports include selected audio.

For a single local folder, the extension temporarily stores its path in `codex-chime/workspaces` under the extension host process ID. The player checks local process names, parent IDs and start times to identify the originating window. The extension removes entries on normal exit and checks for abandoned entries on startup.

Optional focus features inspect local window titles and processes. Cards and speech can reveal project names and event types. A reminder worker temporarily passes event identifiers to recheck pending status.

Clear history in the panel. Disconnect before uninstalling. After retiring all integrations, you can remove the codex-chime data folder. Config backups next to config.toml may contain private settings. Keep them private.

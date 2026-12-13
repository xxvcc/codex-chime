# Codex Chime · 叮咚

Windows 本地版 VS Code 扩展。主任务完成时默认响一声，需要审批或回复时响两声。子任务结束、来源无法确认和重复的完成事件会静音。

## 使用

在 Windows 上使用 VS Code 1.95 或更新版本、Windows PowerShell 5.1 及支持 Hook 的 Codex。通过 VS Code 的“扩展 → 从 VSIX 安装”选择安装包，打开受信任的本地工作区后点击状态栏的 **Chime**。

- **声音设置** 可以分别设置三个事件的开关、音量与铃声。试听会绕过静音。自定义声音使用本机 WAV 文件的绝对路径，支持 3 秒以内、最大 4 MB 的单声道或双声道 16 位 PCM 文件。
- **应用范围** 可以选择全局或添加项目。新项目复制当前全局设置，独立保存。子目录优先采用最近一级项目的规则。选择“恢复继承”可取消独立配置。
- **临时静音** 在所有本机窗口共享，可选择 15 分钟、30 分钟或 1 小时。
- **提醒记录** 提供按播放结果筛选的最近 100 条本地记录。可查看时间、项目目录名、事件与处理结果。
- **接入检查** 可以查看通知配置及 Hook 信任状态。首次接入前会备份已有的全局配置。新增 Hook 须在 Codex 的“设置 → Hooks”或 CLI 的 `/hooks` 中逐条确认。检测信任状态依赖 VS Code 中安装的 OpenAI Codex 扩展。

## 接入与撤销

完成提醒使用 `notify`，审批和提问分别使用后台 `PermissionRequest`、`PreToolUse`。提问匹配 `request_user_input` 和 `request_user_input_async`。主任务识别依赖 Codex 的本机会话首行元数据。已有 Codex Chime 入口会被复用，其他自定义 notify 命令需要手动合并。

扩展把设置、历史与用于完成事件去重的摘要保存在 `%CODEX_HOME%\codex-chime`，未设置 CODEX_HOME 时使用 `%USERPROFILE%\.codex\codex-chime`。独立安装的运行文件放在该目录的 runtime 下。通知通过本机 PowerShell 播放，即使关闭 VS Code 也能响应 Codex 通知。

要移除本扩展添加的 Hook 和通知入口，先在“接入检查”中使用“撤销接入”，再卸载扩展。已有的外部接入由其原配置管理。需要暂时停用全部提醒时，可直接关闭面板顶部的开关。

## 本地开发

在项目根目录执行 `npm ci` 和 `npm run package` 生成 VSIX。仓库中的 `codex-sound.ps1` 与两份 WAV 是运行资源。使用转发脚本的开发环境会直接读取这些文件。改动扩展面板或宿主代码后需要重新打包并安装。

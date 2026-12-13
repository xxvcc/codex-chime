# Codex Chime · 叮咚

[English](README.en.md) · [下载 Windows 版](https://github.com/xxvcc/codex-chime/releases/tag/v0.5.2) · [隐私说明](PRIVACY.md)

在多个 VS Code 项目之间切换时，用声音分辨 Codex 的进度。默认主任务结束响一声，等待审批或回复响两声。子任务结束、重复通知和无法确认来源的完成事件会静音。

![Codex Chime 界面演示，使用示例数据](docs/preview.gif)

## 安装与接入

1. 在 Windows 10 或 11 上安装 VS Code 1.95 或更新版本、支持 Hook 的 Codex 和 Windows PowerShell 5.1。语音提醒需要对应的 Windows 本地语音包。
2. 从 [GitHub Releases](https://github.com/xxvcc/codex-chime/releases/tag/v0.5.2) 下载 VSIX。打开 VS Code 的“扩展”视图，在更多操作中选择“从 VSIX 安装”。升级后请在已打开的窗口中执行“开发人员: 重新加载窗口”。
3. 打开受信任的本地项目，点击状态栏 **Chime**，进入 **接入检查**。首次使用点击“一键接入”，升级时如有提示请点击“更新运行文件”。
4. 在 Codex 设置的 Hooks 页面或 CLI 的 `/hooks` 中核对并信任本扩展的 `PermissionRequest` 和 `PreToolUse`。新建会话验证提醒。

扩展复用已有的 Codex Chime 入口。首次接入会备份已有的 `config.toml`，并添加缺少的通知配置。若发现其他自定义 `notify` 命令，面板会提示先核对冲突。

## 按项目设置声音

在只打开一个本地文件夹的 VS Code 窗口里继续旧对话时，语音、卡片和新记录使用发起任务的窗口所打开的文件夹名。切到其他窗口后，后台任务和延时提醒仍归属原窗口。命令行、多根工作区和无法确认来源窗口的事件沿用 Codex 提供的工作目录。

在 **声音设置 → 应用范围** 添加项目，分别配置主任务、审批、回复的音量和音效。提供经典清铃、木琴、玻璃风铃三组单音和双音。自定义声音支持本机单声道或双声道、3 秒以内、最大 4 MB 的 16 位 PCM WAV。

新项目复制全局设置，之后独立保存。嵌套项目按最长匹配目录生效。“恢复继承”移除独立设置。导出的 JSON 音效包包含所选范围的事件开关、音量和自定义音频，可在另一台电脑导入。试听会绕过静音。

[声音设置截图](docs/sounds.png) · [智能提醒截图](docs/rules.png)

## 什么时候提醒

- 主任务结束由 `notify` 触发。通过本机会话元数据过滤子任务，按会话和轮次去重。任务结束音只表示这一轮结束，任务结果以实际回复为准。
- `PermissionRequest` 用于审批。提问由 `PreToolUse` 识别 `request_user_input` 和 `request_user_input_async`。普通聊天中的问号不会触发提问音。等待异步回复时抑制同轮完成音。
- **智能提醒** 可开启前台免打扰、短任务过滤、桌面弹窗、离线语音和一次超时提醒。这些功能默认关闭。30 秒、1 分钟、2 分钟或 5 分钟后会重新检查事件，仍在等待才再次提醒。
- 桌面卡片根据窗口标题中的项目目录名定位 VS Code。匹配到唯一窗口时可点击返回。同名项目、自定义窗口标题和远程环境可能影响定位。语音跟随面板语言。
- **提醒记录** 显示最近 100 条事件及处理原因。可筛选、清空。顶部的总开关和临时静音影响本机所有项目。

## 测试桌面通知与语音

打开 **Chime → 接入检查 → 运行环境**，点击“测试桌面通知”后再点击弹出的卡片，可检查是否能切回对应的项目窗口。若已打开多个同名项目、工作区标题被隐藏或原窗口已关闭，面板会提示无法匹配。点击“试听语音”会用界面所选语言朗读固定的测试文案。这两项测试独立运行，不会写入提醒记录或安排再次提醒。

自定义 WAV 丢失时，已开启的语音、桌面卡片和延时提醒仍可工作。记录中的“铃声播放失败”表示需要重新选择音效文件。

## 排查与卸载

听不到声音时，先在面板试听，再检查音量、静音、项目范围、记录原因和 Hook 信任状态。接入检查读取 OpenAI VS Code 扩展附带的 Codex 程序报告的信任状态；无法自动检查时可在 Codex 内确认。旧版 Codex 的事件字段可能影响等待状态识别。

提醒脚本随 Codex 在本机运行。要停止提醒，先关闭面板顶部总开关。要移除本扩展添加的配置，请在卸载前点击 **接入检查 → 撤销接入**。原先由其他方式部署的入口仍由原配置管理。运行文件、设置、备份及清理方法见 [隐私说明](PRIVACY.md)。

## 开发与参考

在 Windows 上使用 Node.js 24、npm 和 Windows PowerShell 5.1。运行 `npm ci`、`npm test`、`npm run package`。在 VS Code 中按 F5 可启动扩展开发宿主。测试请使用单独的 CODEX_HOME。

在异步提问和会话去重设计中参考了 [Codex Notifier](https://github.com/zis3c/Codex-notifier-vscode) 与 [AI CLI Complete Notify](https://github.com/ZekerTop/ai-cli-complete-notify)。多窗口提醒参考了 [Codex 会话通知](https://github.com/lengmo1996/codex-vscode-notifier)，短任务过滤参考了 [PeonPing](https://github.com/PeonPing/peon-ping)。

Codex Chime 是独立社区项目，使用 [MIT 许可证](LICENSE)。

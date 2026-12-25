const vscode = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const send = (type, args = {}) => vscode.postMessage({ type, ...args });
const events = {
    complete: { group: 'rows', hook: 'notify', symbol: '✓', icon: 'M5 12.4l4.7 4.7L19.6 6.8' },
    approval: { group: 'rows', hook: 'PermissionRequest', symbol: '◇', icon: 'M12 3l9 9-9 9-9-9z' },
    question: { group: 'rows', hook: 'PreToolUse', symbol: '?', icon: 'M7.7 8a4.3 4.3 0 0 1 8.6.2c0 3.9-4.3 3.9-4.3 7.1M12 19.7v.1' },
    failed: { group: 'rows', label: 'taskFailed', symbol: '!', icon: 'M12 4.8v9.6M12 19v.1' },
    allDone: { group: 'rows', symbol: '✓✓' },
    stalled: { group: 'exceptions', symbol: '…' },
    timeout: { group: 'exceptions', symbol: '◷' },
    disconnected: { group: 'exceptions', symbol: '↯' },
    quota: { group: 'exceptions', symbol: '⊘' },
    recovered: { group: 'exceptions', symbol: '↺' },
    started: { group: 'others', symbol: '▷' },
    cancelled: { group: 'others', label: 'taskCancelled', symbol: '■' }
};
const themes = {
    original: ['complete', 'approval'],
    wood: ['wood', 'wood-pair'],
    glass: ['glass', 'glass-pair']
};
const text = {
    sourceEditor: ['会话标签', 'Editor tab'],
    sourceSidebar: ['侧边栏', 'Sidebar'],
    sourceManual: ['手动指定', 'Manually assigned'],
    awaySeconds: ['离开后提醒', 'Alert after leaving'],
    awayHint: ['查看会话时暂缓审批和提问提醒。离开后仍有待办才提醒一次，5 分钟后失效。', 'Hold approvals and questions while you view a conversation. Alert once after leaving if still pending. Expires after 5 minutes.'],
    completionPolicy: ['完成提醒方式', 'Completion alerts'],
    immediate: ['逐轮提醒', 'Each turn'],
    immediateHint: ['每轮主任务完成时提醒。', 'Notify at the end of each main turn.'],
    settleSeconds: ['项目收尾', 'By project'],
    settleHint: ['等同一项目的任务全部结束，经过确认时间后提醒一次。', 'Notify once after all tasks in a project finish and the project stays quiet.'],
    batchSeconds: ['跨项目汇总', 'Across projects'],
    batchHint: ['同一来源的多个项目在这段时间内完成时，合并提醒一次。', 'Combine completions across projects within each source during this period.'],
    approvalDelay: ['审批复核延迟', 'Approval recheck delay'],
    approvalDelayHint: ['审批请求可能自动处理。稍后复核，已处理就跳过提醒。', 'Allow time for automatic review. Skip alerts for resolved requests.'],
    idleMinutes: ['长时间无新记录', 'No recent activity'],
    idleHint: ['在声音设置中开启“任务疑似卡住”后，运行中的会话超过这段时间没有新记录时提醒一次。', 'Enable “Possibly stalled” in Sounds to receive one alert when a running conversation has no new activity for this long.'],
    speakTitle: ['同时朗读会话名称', 'Include conversation titles in speech'],
    cardScreen: ['卡片显示位置', 'Display cards on'],
    primary: ['主屏幕', 'Primary monitor'],
    sourceScreen: ['来源窗口所在屏幕', 'Source window monitor'],
    offline: ['主机离线', 'Host offline'],
    reviewing: ['审批复核中', 'Checking approval'],
    monitorWaiting: ['等待会话日志', 'Waiting for logs'],
    monitorUnverified: ['未匹配到 VS Code 提交记录', 'No matching VS Code submission'],
    monitorFormat: ['日志格式可能有变化', 'Check log format'],
    monitorFiles: ['日志文件', 'Log files'],
    formatFiles: ['部分日志暂未识别', 'Unrecognized log files'],
    invalidProjects: ['已跳过路径无效的项目，请检查 settings.json', 'Skipped projects with invalid paths. Check settings.json'],
    monitorRead: ['最近读取', 'Last read'],
    monitorParsed: ['最近识别', 'Last parsed'],
    deferred: ['等待离开会话', 'Held until you leave'],
    nav: ['功能', 'Sections'],
    sounds: ['声音设置', 'Sounds'],
    rules: ['智能提醒', 'Rules'],
    history: ['提醒记录', 'Alert history'],
    check: ['接入检查', 'Setup'],
    master: ['启用提醒', 'Enable alerts'],
    masterHint: ['控制所有项目的任务提醒。关闭后需手动开启。', 'Control alerts for all projects. Turn them back on manually.'],
    masterSaving: ['正在保存提醒设置…', 'Saving alert settings…'],
    masterUnknown: ['提醒状态未知', 'Alert status unknown'],
    mute: ['暂停提醒', 'Pause alerts'],
    pauseMinutes: ['暂停 {value} 分钟', 'Pause for {value} min'],
    pauseHour: ['暂停 1 小时', 'Pause for 1 hour'],
    resumeAlerts: ['恢复提醒', 'Resume alerts'],
    resume: ['立即恢复', 'Resume now'],
    muted: ['已暂停', 'Paused'],
    until: ['暂停至', 'Paused until'],
    on: ['提醒已开启', 'Alerts on'],
    off: ['提醒已关闭', 'Alerts off'],
    setup: ['请检查接入', 'Check setup'],
    reviewIssue: ['查看接入检查', 'Open setup'],
    refreshLocal: ['重新检测本机', 'Check local setup'],
    refreshRemote: ['重新检测远程', 'Retry remote monitor'],
    setupCount: ['待处理的接入问题', 'Setup issues'],
    scope: ['应用范围', 'Scope'],
    global: ['全局默认', 'Global defaults'],
    add: ['＋ 添加项目…', '＋ Add project…'],
    reset: ['恢复继承', 'Use defaults'],
    displayName: ['项目显示名', 'Project display name'],
    spokenName: ['语音朗读名', 'Spoken name'],
    testName: ['试听项目名', 'Test name'],
    projectMute: ['暂停 30 分钟', 'Pause for 30 min'],
    projectMuteHint: ['暂停此项目的完成提醒，以及无法定位到具体会话的审批提醒', 'Pause completion alerts and approvals that cannot be linked to a conversation in this project'],
    projectMuted: ['此项目的完成提醒和无法定位到具体会话的审批提醒已暂停至', 'Completion alerts and approvals without a matching conversation are paused until'],
    cardLabel: ['卡片', 'Card'],
    voiceLabel: ['语音', 'Voice'],
    soundLabel: ['铃声', 'Sound'],
    workspace: ['当前工作区', 'Current workspace'],
    noFolder: ['未打开文件夹', 'No folder open'],
    foreground: ['前台', 'In focus'],
    background: ['后台', 'In background'],
    sourceWorkspace: ['窗口工作区', 'Workspace'],
    sourceMulti: ['多根工作区', 'Multi-root workspace'],
    sourceSession: ['会话目录', 'Session folder'],
    logSource: ['会话日志', 'Session log'],
    channelOk: ['成功', 'OK'],
    channelError: ['失败', 'Failed'],
    channelOff: ['关闭', 'Off'],
    channelPending: ['处理中', 'In progress'],
    channelSkipped: ['已跳过', 'Skipped'],
    channelUnknown: ['未确认', 'Unconfirmed'],
    channelFallback: ['已转到 VS Code', 'Shown in VS Code'],
    theme: ['声音主题', 'Sound theme'],
    themeHint: ['主题用于主任务完成、审批请求和等待回复。', 'Themes apply to turn completion, approval requests and questions.'],
    commonAlerts: ['常用提醒', 'Common alerts'],
    exceptionAlerts: ['异常提醒', 'Issues and recovery'],
    otherAlerts: ['其他提醒', 'Other alerts'],
    groupCount: ['已开启 {active} / {total}', '{active} of {total} on'],
    ring: ['铃声提醒', 'Chime'],
    eventOff: ['已关闭', 'Off'],
    onlyChannel: ['仅{value}', '{value} only'],
    noChannels: ['请选择提醒方式', 'Select an alert method'],
    inheritedTimeout: ['沿用审批和提问设置', 'Uses approval and question settings'],
    timeoutOptions: ['下方显示并试听等待回复的设置。修改后，审批和提问超时将统一使用这里的设置。', 'The controls below preview question alerts. Editing them applies the same timeout settings to approvals and questions.'],
    voiceInfo: ['默认朗读项目名称和任务状态', 'Reads the project name and task status by default'],
    summaryVoiceInfo: ['朗读任务汇总', 'Reads the task summary'],
    desktopInfo: ['在桌面显示{event}卡片', 'Shows a desktop card for “{event}”'],
    completeInfo: ['在桌面显示任务完成卡片', 'Shows a task completion card on the desktop'],
    summaryCardInfo: ['在桌面显示任务汇总卡片', 'Shows a task summary card on the desktop'],
    taskFailed: ['任务失败', 'Task failed'],
    allDone: ['全部任务完成', 'All tasks done'],
    allDoneHint: ['与日志监听同时开启时，逐轮提醒并用汇总替代最后一次完成提醒，暂时停用项目收尾和跨项目汇总。', 'With log monitoring on, alert each turn and summarize the final results in place of the last completion alert. Project and cross-project grouping pause.'],
    allDonePolicy: ['“全部任务完成”正在控制提醒方式。并行任务逐轮提醒，最后汇总。关闭该项后恢复原设置。', '“All tasks done” is active. Parallel tasks alert each turn and end with a summary. Turn it off to restore your previous setting.'],
    stalled: ['任务疑似卡住', 'Possibly stalled'],
    stalledDefault: ['开启时会将“长时间无新记录”设为全局 5 分钟。', 'Turning this on sets “No recent activity” to 5 minutes for all projects.'],
    stalledActive: ['运行中连续 {value} 分钟无新记录时提醒一次，等待审批或回复时跳过。', 'Alert once after {value} min without activity, except while waiting for approval or a reply.'],
    stalledOff: ['请在智能提醒中设置“长时间无新记录”的时长。', 'Set a duration for “No recent activity” in Rules.'],
    timeout: ['等待超时', 'Wait timeout'],
    timeoutDefault: ['开启时会将“再次提醒”设为全局 60 秒。', 'Turning this on sets “Remind me again” to 60 seconds for all projects.'],
    timeoutActive: ['等待审批或回复超过 {value} 秒时，再提醒一次。', 'Remind once more if an approval or reply is still pending after {value} sec.'],
    timeoutOff: ['请在智能提醒中设置“再次提醒”的时长。', 'Set a duration for “Remind me again” in Rules.'],
    disconnected: ['连接异常', 'Connection lost'],
    quota: ['额度不足', 'Quota limit'],
    recovered: ['会话恢复响应', 'Responding again'],
    recoveredHint: ['连接异常后，同一会话再次收到模型输出时提醒。', 'Alert when the same conversation receives model output again after a connection error.'],
    started: ['任务开始', 'Task started'],
    taskCancelled: ['任务取消', 'Task cancelled'],
    failedTone: ['低沉双音', 'Low double chime'],
    allDoneTone: ['上行四音', 'Rising four notes'],
    stalledTone: ['缓慢三音', 'Slow triple chime'],
    timeoutTone: ['明亮双音', 'Bright double chime'],
    disconnectedTone: ['短促降调', 'Short falling tone'],
    quotaTone: ['下行三音', 'Falling three notes'],
    recoveredTone: ['柔和单音', 'Soft single chime'],
    startedTone: ['轻快短音', 'Light ping'],
    cancelledTone: ['低声短音', 'Low ping'],
    original: ['经典清铃', 'Classic'],
    wood: ['木琴', 'Marimba'],
    glass: ['玻璃风铃', 'Glass chimes'],
    mixed: ['自定义', 'Custom'],
    import: ['导入', 'Import'],
    export: ['导出', 'Export'],
    complete: ['主任务完成', 'Turn complete'],
    approval: ['审批请求', 'Approval request'],
    setupApproval: ['接入审批提醒 →', 'Set up approval alerts →'],
    question: ['等待回复', 'Question'],
    voice: ['语音播报', 'Voice alerts'],
    voiceHint: ['未单独设置语音的事件沿用此开关。使用 Windows 本机语音。', 'Events without a voice preference use this setting. Uses an installed Windows voice.'],
    voiceOptions: ['音色、语速和播报文案', 'Voice, speed and phrases'],
    voiceName: ['朗读声音', 'Voice'],
    voiceDefault: ['跟随界面语言', 'Match interface language'],
    voiceRate: ['语速', 'Speed'],
    voiceVolume: ['朗读音量', 'Voice volume'],
    voiceTokens: ['可用变量为 {project} 项目、{event} 事件、{duration} 耗时、{time} 时间。留空恢复默认，每项最多 200 字。', 'Use {project}, {event}, {duration} and {time}. Leave empty for the default phrase. Limit 200 characters.'],
    tryVoice: ['试读', 'Test'],
    cardOptions: ['卡片大小和显示方式', 'Card size and behavior'],
    cardTheme: ['卡片外观', 'Card appearance'],
    dark: ['深色', 'Dark'],
    light: ['浅色', 'Light'],
    system: ['跟随 Windows', 'Follow Windows'],
    cardWidth: ['卡片宽度', 'Card width'],
    cardSeconds: ['显示时长', 'Display time'],
    keepWaiting: ['延长审批和回复卡片的显示时间', 'Keep approval and question cards visible for longer'],
    showSummary: ['完成卡片显示回复摘要', 'Show a summary on completion cards'],
    summaryHint: ['摘要可能包含项目内容，屏幕共享时其他人也能看到。', 'Summaries may reveal project details during screen sharing.'],
    preview: ['试听', 'Play'],
    stopPreview: ['停止', 'Stop'],
    single: ['单音', 'Single'],
    pair: ['双音', 'Double'],
    choose: ['选择 WAV 文件…', 'Choose WAV file…'],
    volume: ['音量', 'Volume'],
    alert: ['开启提醒', 'Enable alert'],
    globalHint: ['添加项目后可单独设置显示名、朗读名和声音。其余项目使用全局默认设置。', 'Add a project to customize its display name, spoken name and sounds. Other projects use global defaults.'],
    projectHint: ['设置仅应用于所选项目及其子目录。嵌套项目优先使用自己的设置。“全部任务完成”可在全局默认中设置。', 'Settings apply to this folder and its subfolders. Nested projects use their own settings. Set “All tasks done” under Global defaults.'],
    wav: ['支持 3 秒以内的 16 位 PCM WAV 文件。更改自动保存。', 'Choose a 16-bit PCM WAV up to 3 seconds long. Changes save automatically.'],
    clientVscode: ['VS Code 本地', 'Local VS Code'],
    clientRemote: ['Remote-SSH', 'Remote-SSH'],
    allProjects: ['所有项目的提醒规则', 'Rules for all projects'],
    mode: ['提醒模式', 'Alert mode'],
    normalMode: ['标准', 'Normal'],
    officeMode: ['办公', 'Office'],
    meetingMode: ['会议', 'Meeting'],
    focusMode: ['专注', 'Focus'],
    silentMode: ['静音', 'Silent'],
    normalHint: ['使用下方启用的提醒方式。', 'Use all enabled channels.'],
    officeHint: ['关闭语音播报，保留铃声和卡片。', 'Mute speech and keep enabled sounds and cards.'],
    meetingHint: ['仅显示已启用的桌面卡片。', 'Show desktop cards only, if enabled.'],
    focusModeHint: ['关闭完成铃声和语音，保留审批和回复提醒。', 'Mute completion audio and keep approval and question alerts.'],
    silentHint: ['暂停全部提醒。', 'Pause all alerts.'],
    followDnd: ['跟随 Windows 免打扰', 'Follow Windows Do Not Disturb'],
    followDndHint: ['在支持读取免打扰状态的 Windows 上，跟随系统暂停提醒。', 'Pause alerts when Windows reports Do Not Disturb is active.'],
    quietHours: ['定时免打扰', 'Quiet hours'],
    quietStart: ['免打扰开始时间', 'Start of quiet hours'],
    quietEnd: ['免打扰结束时间', 'End of quiet hours'],
    quietHint: ['设置起止时间可暂停全部提醒。清空任一时间或设为相同时间即可关闭。', 'Pause all alerts during this period. Clear either time or set both to the same time to disable.'],
    overnight: ['次日结束', 'Ends the next day'],
    mergeComplete: ['合并完成提醒', 'Group completion alerts'],
    mergeHint: ['合并同一来源、同一项目短时间内的完成提醒。', 'Group nearby completions from the same project and source.'],
    focusQuiet: ['前台免打扰', 'Quiet while focused'],
    focusHint: ['查看对应会话时暂停完成提醒。', 'Skip completion alerts while viewing their conversation.'],
    focusWait: ['同时暂停审批和回复提醒', 'Also silence approvals and questions'],
    minSeconds: ['短任务静音', 'Skip short turns'],
    shortHint: ['耗时少于设定秒数时跳过完成提醒。设为 0 可关闭，最长 300 秒。', 'Skip completion alerts for turns shorter than this. Set to 0 to disable, up to 300 seconds.'],
    seconds: ['秒', 'sec'],
    repeatSeconds: ['再次提醒', 'Remind me again'],
    repeatHint: ['到时若确认仍在等待审批或回复，再提醒一次。', 'Send one more alert if an approval or answer is still pending.'],
    timeoutDisabled: ['请在“声音设置 → 异常提醒”中开启“等待超时”。', 'Turn on “Wait timeout” in Sounds → Issues and recovery.'],
    noRepeat: ['关闭', 'Off'],
    desktop: ['桌面通知', 'Desktop alerts'],
    desktopHint: ['未单独设置桌面通知的事件沿用此开关。可从卡片返回会话，提问和审批可稍后再提醒。', 'Events without a desktop preference use this setting. Open a conversation from a card or snooze a question or approval for 5 minutes.'],
    flash: ['任务栏闪烁', 'Flash the taskbar'],
    flashHint: ['收到提醒时，闪烁对应项目窗口的任务栏图标。', 'Flash the matching project window on the Windows taskbar when an alert arrives.'],
    flashLabel: ['任务栏', 'Taskbar'],
    cancelled: ['已取消', 'Cancelled'],
    recent: ['最近提醒', 'Recent alerts'],
    waiting: ['待处理', 'Pending'],
    today: ['今天', 'Today'],
    deliveryDetails: ['投递详情', 'Delivery details'],
    wasMuted: ['已暂停', 'Paused'],
    openEntry: ['打开会话', 'Open conversation'],
    openFailed: ['无法打开会话。请确认 Codex 扩展已启用且会话仍可用。', 'Could not open the conversation. Check that Codex is enabled and the conversation is available.'],
    merged: ['已合并', 'Grouped'],
    expired: ['已过期', 'Expired'],
    resolved: ['已处理', 'Resolved'],
    invalid: ['事件无效', 'Invalid event'],
    quiet: ['免打扰', 'Quiet mode'],
    clear: ['清空记录', 'Clear history'],
    all: ['全部提醒', 'All alerts'],
    played: ['已送达', 'Delivered'],
    skipped: ['未送达', 'Undelivered'],
    processing: ['已排队', 'Queued'],
    filter: ['按投递结果筛选', 'Filter by delivery result'],
    child: ['子任务静音', 'Subagent'],
    unknown: ['来源未确认', 'Unknown source'],
    disabled: ['提醒已关闭', 'Alerts off'],
    duplicate: ['重复事件', 'Duplicate'],
    error: ['播放失败', 'Playback failed'],
    silent: ['通道静音', 'Channels muted'],
    pending: ['仍在等待回复', 'Awaiting input'],
    short: ['短任务静音', 'Short turn'],
    focus: ['前台静音', 'In focus'],
    repeat: ['再次提醒', 'Reminder'],
    unspecified: ['未指定项目', 'Unknown project'],
    empty: ['暂无符合条件的提醒记录', 'No matching alerts yet'],
    privacy: ['最近 100 条记录保存在本机。', 'The last 100 entries stay on this device.'],
    connection: ['Codex 接入', 'Codex integration'],
    remoteMonitor: ['远程监听', 'Remote monitoring'],
    remoteMonitoringHint: ['在所有受信任的 Linux Remote-SSH 工作区中读取远端 Codex 会话日志。', 'Read remote Codex session logs in all trusted Linux workspaces connected through Remote-SSH.'],
    enableLogMonitor: ['请先开启「自动监听会话日志」才能使用远程监听。', 'Turn on “Monitor session logs” to use remote monitoring.'],
    enableRemoteMonitor: ['在下方「Codex 接入」中开启「远程监听」即可监听此主机。', 'Turn on “Remote monitoring” under Codex integration below to monitor this host.'],
    partialMonitor: ['部分日志暂时无法读取，其余会话仍在监听。', 'Some logs are unavailable. Other sessions are still monitored.'],
    partialListening: ['部分会话监听中', 'Partially listening'],
    lastOversize: ['上次跳过超大审批消息', 'Last oversized approval message skipped'],
    remoteEmbedded: ['内置监听', 'Built-in monitor'],
    remoteLegacy: ['兼容模式 · Codex Chime Remote', 'Compatibility mode · Codex Chime Remote'],
    testRemote: ['测试远程通道', 'Test remote connection'],
    remoteHook: ['远端审批提醒', 'Remote approval alerts'],
    localHook: ['本机审批提醒', 'Local approval alerts'],
    trustHook: ['核对并信任 Hook', 'Review and trust hook'],
    revokeHook: ['撤销信任', 'Revoke trust'],
    trustScope: ['仅信任叮咚的提醒脚本。任务审批仍由 Codex 按原有策略处理。你可以稍后回到这里完成信任。', 'Trust only the Chime alert script. Codex still handles task approvals under your current policy. You can return here to review the hook later.'],
    trustLater: ['接入后可立即核对并信任 Hook，也可稍后处理。', 'Review and trust the hook after setup or return here later.'],
    trustActive: ['移除接入前，请先撤销信任。撤销信任会保留 Hook 配置。', 'Revoke trust before removing the integration. Revoking trust keeps the hook configured.'],
    reloadTitle: ['重载当前窗口以应用 Hook 设置', 'Reload this window to apply hook settings'],
    reloadHint: ['请先保存工作。其他已打开的窗口可能仍在使用旧配置，可分别重载。', 'Save your work first. Other open windows may still be using the previous settings. Reload them individually.'],
    reloadWindow: ['重载当前窗口', 'Reload this window'],
    lastHook: ['最近收到审批事件', 'Last approval event'],
    lastTrust: ['上次成功核对', 'Last successful check'],
    remoteUpgrade: ['当前兼容模式下，请在远端管理信任。', 'Manage trust on the host while using this compatibility mode.'],
    addRemoteHook: ['接入远端审批提醒', 'Add remote approval hook'],
    repairRemoteHook: ['检查并修复远端审批接入', 'Check and repair remote approval hook'],
    removeRemoteHook: ['移除远端接入', 'Remove remote approval hook'],
    hookVerified: ['已收到审批事件', 'Approval event received'],
    hookInstalled: ['已配置', 'Configured'],
    remoteQueryFailed: ['无法核实远端 Hook 状态。请检查远端 Codex 扩展，或在该主机的 Codex 中使用 /hooks 核对。', 'Could not verify hook trust. Check the remote Codex extension or run /hooks in Codex on that host.'],
    remoteTrust: ['在此主机用同一用户打开 Codex 的 /hooks，核对并信任 Chime 的 PermissionRequest。', 'On this host, open /hooks in Codex as the same user to review and trust Chime’s PermissionRequest hook.'],
    hookRequires: ['可选接入，需要远端 Python 3 和可信的 PermissionRequest。', 'Optional. Requires Python 3 and a trusted PermissionRequest hook on the host.'],
    heartbeat: ['最近心跳', 'Last heartbeat'],
    received: ['已收事件', 'Events received'],
    roundTrip: ['往返耗时', 'Round trip'],
    remoteMissing: ['远程监听未响应', 'Remote monitor unavailable'],
    remoteMissingHint: ['确认 SSH 已连接，打开受信任的 Linux 项目文件夹后重新检测。', 'Check the SSH connection, open a trusted Linux project folder and try again.'],
    remoteRuntime: ['远端需要 Node.js 18 或更高版本。请检查 VS Code Server 或系统的 Node.js。', 'Node.js 18 or later is required on Linux. Check the VS Code Server runtime or the system Node.js installation.'],
    remoteBootstrap: ['内置监听启动失败。请检查远端终端能否启动，以及临时目录是否可写。', 'The built-in monitor could not start. Check the remote terminal and write access to temporary storage.'],
    remoteTimeout: ['连接远程监听超时。请检查 SSH 连接后重新检测。', 'The remote monitor timed out. Check the SSH connection and try again.'],
    incompatible: ['版本不兼容', 'Incompatible versions'],
    incompatibleHint: ['请更新本机 Codex Chime，重载 SSH 窗口后重新检测。若使用独立采集器，请确认其支持逐轮核验 VS Code 来源，或恢复内置监听。', 'Update Codex Chime locally, reload the SSH window and try again. If you use a separate collector, check that it verifies each VS Code turn or restore the built-in monitor.'],
    unsupported: ['仅支持 Linux Remote-SSH', 'Requires Linux over Remote-SSH'],
    noWorkspace: ['请在远端打开项目文件夹。', 'Open a project folder on the remote host.'],
    permission: ['请检查远端用户读取 Codex 会话目录的权限。', 'Check that the remote user can read the Codex sessions directory.'],
    polling: ['文件监听不可用，正在轮询。', 'Polling while the file watcher is unavailable.'],
    invalidConfig: ['请检查远端 Codex 配置。codexChime.remoteHomes 中的目录需要使用 Linux 绝对路径。', 'Check the remote Codex configuration. Paths in codexChime.remoteHomes must be absolute Linux paths.'],
    storage: ['远端无法保存监听状态，请检查目录权限和可用空间。', 'Could not save monitor state. Check storage permissions and free space on the host.'],
    python: ['请在远端安装 Python 3 以使用审批提醒。', 'Install Python 3 on the host for approval alerts.'],
    overload: ['事件积压，正在等待重新同步。', 'Waiting for the event backlog to sync.'],
    remoteLog: ['任务完成与终止失败', 'Completion and terminal errors'],
    sessionLog: ['会话日志', 'Session logs'],
    remoteLogHint: ['请确认远端 Codex 正在当前项目写入日志。自定义数据目录可在本机设置 codexChime.remoteHomes。', 'Check that remote Codex is writing logs for this project. For a custom data directory, set codexChime.remoteHomes locally.'],
    remoteCodexMissing: ['未找到远端 Codex 扩展，Hook 信任状态可在远端 Codex 的 /hooks 中核对。', 'Remote Codex extension not found. Review hook trust with /hooks on the host.'],
    remoteOffline: ['请确认 VS Code 已连接到该主机，再检测远程监听。', 'Check that VS Code is connected to this host, then retry the remote monitor.'],
    reconnecting: ['正在自动重连', 'Reconnecting automatically'],
    monitor: ['自动监听会话日志', 'Monitor session logs'],
    monitorHint: ['识别 VS Code 中的 Codex 任务、提问和异常。关闭后会同时停止本机和远程日志监听。', 'Detect Codex tasks, questions and errors in VS Code. Turning this off stops both local and remote log monitoring.'],
    starting: ['启动中', 'Starting'],
    listening: ['监听中', 'Listening'],
    monitorOff: ['监听已关闭', 'Monitor off'],
    monitorError: ['监听异常', 'Monitor error'],
    monitorHelp: ['请检查会话日志读取权限，并在下方测试提醒。', 'Check read access to the session logs and test alerts below.'],
    monitorLast: ['最近的日志事件', 'Last log event'],
    enhancements: ['可选接入 · Windows', 'Optional integration · Windows'],
    questionBackup: ['等待回复（备用）', 'Question (backup)'],
    approvalHint: ['可自动识别已显示的中英文 Codex 审批卡。隐藏会话或多任务窗口建议接入并信任 PermissionRequest。', 'Detects visible English and Simplified Chinese Codex approval cards. Use a trusted PermissionRequest hook for hidden chats or multiple active tasks.'],
    approvalCard: ['Codex 审批卡', 'Codex approval card'],
    installApproval: ['接入审批提醒', 'Add approval alerts'],
    removeApproval: ['移除本机接入', 'Remove local approval hook'],
    refresh: ['重新检测', 'Check again'],
    checking: ['检测中…', 'Checking…'],
    available: ['可用', 'Available'],
    unavailable: ['不可用', 'Unavailable'],
    missing: ['缺少运行文件', 'Missing files'],
    installed: ['已接入', 'Connected'],
    notConnected: ['未接入', 'Not connected'],
    review: ['状态未知', 'Unknown'],
    hookNotFound: ['Codex 返回的本机 Hook 列表中未找到对应命令。', 'The matching command was missing from the local Codex hook list.'],
    codexMissing: ['找不到本机 Codex 程序，请检查 Windows 上的 Codex 扩展。', 'Local Codex executable unavailable. Check the Codex extension on Windows.'],
    hookTimeout: ['本机 Codex 检测超时，请稍后重试。', 'Local Codex timed out. Try again later.'],
    hookQueryFailed: ['暂时无法读取本机 Codex 的 Hook 状态，请稍后重试。', 'Could not query the local Codex hook status. Try again later.'],
    untrusted: ['待信任', 'Awaiting trust'],
    modified: ['待重新信任', 'Review changes'],
    trusted: ['已信任', 'Trusted'],
    managed: ['由管理员管理', 'Managed'],
    hookOff: ['已停用', 'Disabled'],
    trustHint: ['请在 Windows 本机 Codex 的「设置 → Hooks」中核对并信任本扩展的命令。', 'Review and trust the Chime commands in local Windows Codex under Settings → Hooks.'],
    update: ['更新运行文件', 'Update runtime'],
    install: ['补齐接入', 'Repair integration'],
    uninstall: ['撤销接入', 'Disconnect'],
    environment: ['运行环境', 'Runtime'],
    testDesktop: ['测试桌面通知', 'Test desktop alert'],
    testSpeech: ['试听语音', 'Test voice'],
    testAll: ['完整测试', 'Test all channels'],
    allRunning: ['正在测试铃声、语音和桌面卡片…', 'Testing sound, speech and desktop card…'],
    channelsDone: ['完整测试已结束。', 'Channel test finished.'],
    allFailure: ['完整测试未通过，请分别检查各提醒方式。', 'Check each channel separately to identify the issue.'],
    exportDiagnostics: ['导出诊断', 'Export diagnostics'],
    output: ['音频输出', 'Audio output'],
    queue: ['待播放数量', 'Queued alerts'],
    lastEvent: ['最近事件', 'Last event'],
    lastError: ['最近错误', 'Last error'],
    none: ['暂无', 'None'],
    cardRunning: ['请点击测试卡片，检查能否回到当前项目。', 'Click the test card to return to this project.'],
    speechRunning: ['正在播放测试语音…', 'Playing the test voice…'],
    testBusy: ['上一项测试进行中，稍后再试。', 'A test is already running. Try again shortly.'],
    saveTimeout: ['未能确认设置已保存，请重试。', 'Could not confirm the save. Please try again.'],
    saveFailed: ['未能保存设置，请检查后重试。', 'Could not save the settings. Check the values and try again.'],
    activated: ['已返回项目窗口。', 'The project window is in front.'],
    dismissed: ['卡片已关闭。再次测试时可点击卡片检查窗口跳转。', 'Card dismissed. Click the card during a test to check window switching.'],
    noTarget: ['已显示卡片，但无法定位或切换到唯一的项目窗口。', 'Card shown. A unique project window could not be activated.'],
    speechDone: ['测试语音播放结束。', 'Voice test finished.'],
    speechFailure: ['语音测试失败，请检查当前语言的 Windows 语音包。', 'Check the installed Windows voice for this language.'],
    cardFailure: ['桌面通知测试失败，请检查 PowerShell 和运行文件。', 'Desktop test failed. Check PowerShell and the installed player.'],
    needsRuntime: ['无法启动内置播放器，请重试。', 'Could not start the built-in player. Try again.'],
    partial: ['部分渠道失败', 'Partial delivery'],
    audioError: ['铃声播放失败', 'Sound failed'],
    soundsCheck: ['音效文件', 'Sound files'],
    broken: ['缺少文件', 'Missing files'],
    runtime: ['可选接入脚本', 'Integration script']
};

let language;
let testStatus;
let testOutput = 'testResult';
let projectPath = '';
const pendingEdits = new Map();
const pendingEvents = new Map();
let eventRequest = 0;
let masterRequest = 0;
let pendingMaster;
let pendingTest;
let activeTest;
let testRequest = 0;
let entries = [];
let activePreview;
let previewRequest = 0;
let lastHistory;
const t = key => text[key][language === 'en' ? 1 : 0];
const eventName = kind => t(events[kind]?.label || kind);
const modes = ['normal', 'office', 'meeting', 'focus', 'silent'];
const templates = ['voiceComplete', 'voiceApproval', 'voiceQuestion'];
const switches = ['desktop', 'focusQuiet', 'voice', 'focusWait', 'followDnd', 'mergeComplete', 'showSummary', 'keepWaiting',
    'monitor', 'flash', 'speakTitle'];
const timings = { repeatSeconds: [30, 60, 120, 300], approvalDelay: [1, 2, 3], awaySeconds: [15, 30, 60], idleMinutes: [3, 5, 10, 15, 30] };
const clientNames = { vscode: 'clientVscode', remote: 'clientRemote' };
const projectSources = {
    workspace: 'sourceWorkspace', multi: 'sourceMulti', session: 'sourceSession', editor: 'sourceEditor',
    sidebar: 'sourceSidebar', manual: 'sourceManual' // Older history records can still carry this source.
};
const clock = at => new Date(at).toLocaleTimeString(document.documentElement.lang,
    { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function setOptions(select, options, selected) {
    // Keep native dropdowns open across history updates.
    const unchanged = select.options.length === options.length &&
        options.every(([key, label], index) => select.options[index].value === key && select.options[index].text === label);
    if (!unchanged) select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    select.value = selected;
}

function localize(locale) {
    if (locale === language) return;
    language = locale;
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
    setOptions(byId('mode'), modes.map(mode => [mode, t(mode + 'Mode')]), 'normal');
    byId('language').value = language;
    for (const node of document.querySelectorAll('[data-text]')) node.textContent = t(node.dataset.text);
    for (const node of document.querySelectorAll('[data-label]')) node.setAttribute('aria-label', t(node.dataset.label));
    byId('enabled').closest('label').title = t('masterHint');
    const minute = value => value + (language === 'en' ? ' min' : ' 分钟');
    const pause = byId('mute');
    setOptions(pause, [['', t('mute')], ['15', t('pauseMinutes').replace('{value}', '15')],
        ['30', t('pauseMinutes').replace('{value}', '30')], ['60', t('pauseHour')], ['0', t('resumeAlerts')]], '');
    pause.options[0].disabled = true;
    pause.options[0].hidden = true;
    const seconds = value => value >= 60 ? minute(value / 60) : value + ' ' + t('seconds');
    for (const [field, values] of Object.entries(timings)) {
        const format = field === 'idleMinutes' ? minute : seconds;
        setOptions(byId(field), [['0', t('noRepeat')], ...values.map(value => [String(value), format(value)])], '0');
    }
    const grouping = ['settleSeconds', 'batchSeconds'].flatMap(field =>
        [5, 10].map(value => [field + '-' + value, t(field) + ' · ' + seconds(value)]));
    setOptions(byId('completionPolicy'), [['immediate', t('immediate')], ...grouping], 'immediate');
    setOptions(byId('cardTheme'), ['dark', 'light', 'system'].map(key => [key, t(key)]), 'dark');
    setOptions(byId('cardScreen'), [['primary', t('primary')], ['source', t('sourceScreen')]], 'primary');
    for (const kind of Object.keys(events)) {
        const row = byId(kind);
        const title = eventName(kind);
        row.querySelector('.eventExpand').textContent = title;
        row.querySelector('.sound select').setAttribute('aria-label', title + ' · ' + t('soundLabel'));
        row.querySelector('[type=range]').setAttribute('aria-label', title + ' · ' + t('volume'));
        showPreview(kind, activePreview === kind);
        row.querySelector('.voiceInfo').textContent = t(kind === 'allDone' ? 'summaryVoiceInfo' : 'voiceInfo');
        const card = kind === 'allDone' ? 'summaryCardInfo' : kind === 'complete' ? 'completeInfo' : 'desktopInfo';
        row.querySelector('.desktopInfo').textContent = t(card).replace('{event}', title);
        row.querySelector('.eventHeader .toggle').title = title + ' · ' + t('alert');
        for (const input of row.querySelectorAll('[data-field]')) {
            const field = input.dataset.field;
            input.setAttribute('aria-label', title + ' · ' + t(field === 'enabled' ? 'alert' : field));
        }
    }
    for (const field of templates) {
        byId(field).placeholder = language === 'en' ? '{project}, {event}' : '{project}，{event}';
    }
    for (const button of document.querySelectorAll('#voiceOptions [data-kind]')) {
        button.setAttribute('aria-label', t('tryVoice') + ' · ' + t(button.dataset.kind));
    }
}

// Keep drafts intact while the host sends new notification or diagnostic data.
function syncText(field, value, changedScope = false) {
    const input = byId(field);
    if (changedScope || pendingEdits.get(field) === value) pendingEdits.delete(field);
    if (changedScope || (input !== document.activeElement && !pendingEdits.has(field))) input.value = value;
}

function previewNames() {
    const display = byId('displayName').value.trim() || byId('displayName').placeholder;
    byId('spokenName').placeholder = display;
    const spoken = byId('spokenName').value.trim() || display;
    byId('namePreview').textContent = [t('cardLabel') + ' · ' + display, t('voiceLabel') + ' · ' + spoken].join('    /    ');
}

for (const field of ['displayName', 'spokenName']) {
    const input = byId(field);
    input.oninput = previewNames;
    onScopedEdit(input, scope => {
        const value = input.value.replace(/[\x00-\x1f]/g, '').trim();
        pendingEdits.set(field, value);
        send('project', { scope, field, value });
    });
}

// A refresh from another window can reset the scope mid-drag or while a menu is open.
function onScopedEdit(control, action) {
    let startedIn;
    const capture = () => { startedIn = projectPath; };
    // Clicking the text of a label activates its checkbox without a pointerdown on the input.
    (control.closest('label') || control).addEventListener('pointerdown', capture);
    control.onkeydown = capture;
    control.addEventListener(control.tagName === 'BUTTON' ? 'click' : 'change', () => {
        const scope = startedIn ?? projectPath;
        startedIn = undefined;
        if (scope !== projectPath) return send('ready');
        action(scope);
    });
}

function showPreview(kind, playing) {
    const button = byId(kind).querySelector('.play');
    const label = t(playing ? 'stopPreview' : 'preview');
    button.classList.toggle('playing', playing);
    button.querySelector('span').textContent = label;
    button.setAttribute('aria-label', label + ' · ' + eventName(kind));
}

function stopPreview() {
    if (!activePreview) return;
    showPreview(activePreview, false);
    activePreview = undefined;
    send('stopPreview');
}

function createRow(kind, { group, symbol, icon }) {
    const row = byId('eventRow').content.firstElementChild.cloneNode(true);
    row.id = kind;
    if (icon) row.querySelector('.glyph path').setAttribute('d', icon);
    else row.querySelector('.glyph').textContent = symbol;
    const sendEdit = (scope, field, value) => {
        const request = ++eventRequest;
        pendingEvents.set(kind, { scope, request });
        send('event', { scope, kind, field, value, request });
    };
    const sound = row.querySelector('.sound select');
    const volume = row.querySelector('[type=range]');
    const enabled = row.querySelector('[data-field=enabled]');
    const play = row.querySelector('.play');
    const options = row.querySelector('.eventExpand');
    const summary = row.querySelector('.eventSummary');
    const channels = row.querySelector('.eventChannels');
    const hint = row.querySelector('.eventHint');
    hint.id = kind + 'Hint';
    summary.id = kind + 'Summary';
    options.id = kind + 'Expand';
    options.setAttribute('aria-describedby', summary.id);
    enabled.setAttribute('aria-describedby', summary.id + ' ' + hint.id);
    channels.id = kind + 'Channels';
    channels.setAttribute('aria-labelledby', options.id);
    options.setAttribute('aria-controls', channels.id);
    options.onclick = () => {
        channels.hidden = !channels.hidden;
        options.setAttribute('aria-expanded', String(!channels.hidden));
        if (channels.hidden && activePreview === kind) stopPreview();
    };
    for (const input of row.querySelectorAll('[data-field]')) {
        onScopedEdit(input, scope => {
            const value = input.checked;
            // Turning off the last channel pauses the event and keeps that channel for next time.
            if (input !== enabled && !value && !channels.querySelector('input:checked')) {
                input.checked = true;
                enabled.checked = false;
            }
            updateChannels(row);
            if (input === enabled && value && row.classList.contains('needsChannel') && channels.hidden) options.click();
            sendEdit(scope, input.dataset.field, value);
        });
    }
    onScopedEdit(sound, scope => {
        if (activePreview === kind) stopPreview();
        sendEdit(scope, 'sound', sound.value);
    });
    volume.oninput = () => { row.querySelector('output').textContent = volume.value + '%'; };
    onScopedEdit(volume, scope => sendEdit(scope, 'volume', Number(volume.value)));
    onScopedEdit(play, scope => {
        const stopping = activePreview === kind;
        stopPreview();
        if (stopping) return;
        activePreview = kind;
        showPreview(kind, true);
        send('preview', { kind, scope, request: ++previewRequest });
    });
    byId(group).append(row);
}
for (const [kind, event] of Object.entries(events)) createRow(kind, event);
for (const group of document.querySelectorAll('.eventGroup')) {
    group.addEventListener('toggle', () => {
        if (!group.open && activePreview && group.contains(byId(activePreview))) stopPreview();
    });
}

function eventHint(kind, settings, enabled) {
    if (kind === 'allDone' || kind === 'recovered') return t(kind + 'Hint');
    if (kind !== 'stalled' && kind !== 'timeout') return '';
    const duration = kind === 'stalled' ? settings.idleMinutes : settings.repeatSeconds;
    if (!duration) return t(kind + (enabled ? 'Off' : 'Default'));
    return t(kind + 'Active').replace('{value}', duration);
}

function updateChannels(row) {
    const enabled = row.querySelector('[data-field=enabled]').checked;
    row.classList.toggle('inactive', !enabled);
    const labels = [];
    for (const input of row.querySelectorAll('.eventChannels [data-field]')) {
        input.disabled = !enabled;
        if (input.checked) labels.push(t(input.dataset.field === 'ring' ? 'soundLabel' : input.dataset.field));
    }
    const muted = !enabled || !row.querySelector('[data-field=ring]').checked;
    if (muted && activePreview === row.id) stopPreview();
    for (const control of row.querySelectorAll('.sound select, .sound input, .play')) control.disabled = muted;
    if (row.dataset.flash) labels.push(t('flash'));
    row.classList.toggle('needsChannel', enabled && !labels.length && !row.dataset.inherited);
    let summary = labels.join(' · ') || t('noChannels');
    if (labels.length === 1) summary = t('onlyChannel').replace('{value}', labels[0]);
    if (row.dataset.inherited) summary = t('inheritedTimeout');
    if (!enabled) summary = t('eventOff');
    const output = row.querySelector('.eventSummary');
    if (output.textContent !== summary) output.textContent = summary;
}

function timeoutSettings(rules, settings, sounds) {
    const lines = ['approval', 'question'].map(kind => {
        const rule = rules[kind];
        const labels = [eventName(kind)];
        if (!rule.enabled) return labels.concat(t('eventOff')).join(' · ');
        if (rule.volume) {
            const sound = sounds.find(([id]) => id === rule.sound)?.[1] || rule.sound.split(/[\\/]/).pop();
            labels.push(sound, rule.volume + '%');
        }
        if (rule.voice ?? settings.voice) labels.push(t('voice'));
        if (rule.desktop ?? settings.desktop) labels.push(t('desktop'));
        if (settings.flash) labels.push(t('flash'));
        if (labels.length === 1) labels.push(t('noChannels'));
        return labels.join(' · ');
    });
    return [...lines, t('timeoutOptions')].join('\n');
}

function updateSounds(settings, scope) {
    const projects = settings.projects.map(p => {
        const label = p.path.startsWith('ssh:') ? p.label || 'SSH' : p.path;
        return [p.path, p.displayName && p.displayName !== label ? p.displayName + ' · ' + label : label];
    });
    setOptions(byId('scope'), [['', t('global')], ...projects, ['add', t('add')]], scope);
    byId('scope').title = byId('scope').selectedOptions[0]?.text || t('global');
    byId('reset').hidden = !scope;
    byId('scopeHint').textContent = t(scope ? 'projectHint' : 'globalHint');
    const project = settings.projects.find(item => item.path === scope);
    const changedScope = scope !== projectPath;
    if (changedScope) stopPreview();
    projectPath = scope;
    byId('project').hidden = !project;
    if (changedScope && testOutput === 'projectResult') {
        finishTest();
    }
    for (const field of ['displayName', 'spokenName']) syncText(field, project?.[field] || '', changedScope);
    if (project) {
        byId('displayName').placeholder = scope.startsWith('ssh:') ? project.label || 'SSH' : scope.split(/[\\/]/).filter(Boolean).pop() || scope;
        previewNames();
        const muted = project.muteUntil > Date.now();
        byId('projectMuteStatus').textContent = muted ? t('projectMuted') + ' ' + clock(project.muteUntil) : t('projectMuteHint');
        byId('projectMute').textContent = t(muted ? 'resume' : 'projectMute');
        byId('projectMute').dataset.minutes = muted ? '0' : '30';
    }
    const rules = project?.events || settings.events;
    const activeTheme = Object.keys(themes).find(key => {
        const [single, pair] = themes[key];
        return rules.complete.sound === single && rules.approval.sound === pair && rules.question.sound === pair;
    });
    const choices = Object.keys(themes).map(key => [key, t(key)]);
    if (!activeTheme) choices.unshift(['', t('mixed')]);
    setOptions(byId('theme'), choices, activeTheme || '');
    byId('theme').options[0].disabled = !activeTheme;
    const builtins = Object.entries(themes).flatMap(([key, [single, pair]]) => [
        [single, t(key) + ' · ' + t('single')], [pair, t(key) + ' · ' + t('pair')]
    ]);
    for (const [kind, event] of Object.entries(events)) {
        if (!event.hook) builtins.push([kind, t(kind + 'Tone')]);
    }
    for (const kind of Object.keys(events)) {
        const row = byId(kind);
        row.hidden = !rules[kind] || (kind === 'allDone' && !!project);
        if (row.hidden) continue;
        if (!changedScope && pendingEvents.get(kind)?.scope === scope) continue;
        const inherited = kind === 'timeout' && (project || settings).inheritTimeout;
        const rule = inherited ? rules.question : rules[kind];
        const sounds = [...builtins];
        if (!sounds.some(([key]) => key === rule.sound)) sounds.push([rule.sound, rule.sound.split(/[\\/]/).pop()]);
        sounds.push(['custom', t('choose')]);
        const select = row.querySelector('.sound select');
        setOptions(select, sounds, rule.sound);
        select.title = select.selectedOptions[0].text;
        const volume = row.querySelector('[type=range]');
        if (!volume.matches(':active')) {
            volume.value = rule.volume || rule.lastVolume || 100;
            row.querySelector('output').textContent = volume.value + '%';
        }
        row.querySelector('[data-field=enabled]').checked = rules[kind].enabled;
        row.querySelector('[data-field=ring]').checked = rule.volume > 0;
        row.querySelector('[data-field=voice]').checked = rule.voice ?? settings.voice;
        row.querySelector('[data-field=desktop]').checked = rule.desktop ?? settings.desktop;
        row.dataset.flash = settings.flash && kind !== 'allDone' ? 'yes' : '';
        row.dataset.inherited = inherited ? 'yes' : '';
        updateChannels(row);
        const hint = row.querySelector('.eventHint');
        hint.textContent = eventHint(kind, settings, rules[kind].enabled);
        if (inherited) hint.textContent += '\n' + timeoutSettings(rules, settings, builtins);
        hint.hidden = !hint.textContent;
    }
    for (const group of document.querySelectorAll('.eventGroup')) {
        const rows = group.querySelectorAll('.event:not([hidden])');
        const active = [...rows].filter(row => rules[row.id].enabled).length;
        group.querySelector('.groupCount').textContent = t('groupCount').replace('{active}', active).replace('{total}', rows.length);
    }
}

function updateRules(settings, diagnostics) {
    for (const key of switches) byId(key).checked = settings[key] ?? (key === 'monitor');
    byId('focusWaitRule').hidden = !settings.focusQuiet;
    const mode = settings.mode || 'normal';
    byId('mode').value = mode;
    byId('modeHint').textContent = t(mode === 'focus' ? 'focusModeHint' : mode + 'Hint');
    for (const field of ['quietStart', 'quietEnd']) {
        if (byId(field) !== document.activeElement) byId(field).value = settings[field] || '';
    }
    const overnight = settings.quietStart && settings.quietEnd && settings.quietStart > settings.quietEnd;
    byId('scheduleHint').textContent = t('quietHint') + (overnight ? ' · ' + t('overnight') : '');
    if (document.activeElement !== byId('minSeconds')) byId('minSeconds').value = settings.minSeconds || 0;
    for (const field of Object.keys(timings)) byId(field).value = settings[field] || 0;
    byId('repeatHint').textContent = t(settings.repeatSeconds && !settings.events.timeout?.enabled ? 'timeoutDisabled' : 'repeatHint');
    byId('cardTheme').value = settings.cardTheme || 'dark';
    byId('cardScreen').value = settings.cardScreen || 'primary';
    const grouping = settings.settleSeconds ? 'settleSeconds' : settings.batchSeconds ? 'batchSeconds' : '';
    const summarize = settings.monitor !== false && settings.events.allDone?.enabled === true;
    const policy = byId('completionPolicy');
    policy.disabled = summarize;
    policy.value = grouping && !summarize ? grouping + '-' + settings[grouping] : 'immediate';
    const hint = grouping === 'settleSeconds' ? 'settleHint' : grouping ? 'batchHint' : 'immediateHint';
    byId('completionHint').textContent = t(summarize ? 'allDonePolicy' : hint);
    byId('mergeRule').hidden = summarize || !!grouping;
    policy.onchange = event => {
        const value = event.target.value;
        if (value === 'immediate') return send('policy', { field: grouping, value: 0 });
        const [field, amount] = value.split('-');
        send('policy', { field, value: Number(amount) });
    };
    for (const field of ['cardWidth', 'cardSeconds']) {
        if (document.activeElement !== byId(field)) byId(field).value = settings[field];
    }
    const voices = [['', t('voiceDefault')]];
    for (const voice of diagnostics?.voices || []) {
        voices.push([voice.name, [voice.name, voice.language].filter(Boolean).join(' · ')]);
    }
    const selected = settings.voiceName || '';
    if (selected && !voices.some(([name]) => name === selected)) {
        voices.push([selected, selected + ' · ' + t('unavailable')]);
    }
    setOptions(byId('voiceName'), voices, selected);
    byId('voiceName').title = byId('voiceName').selectedOptions[0].text;
    for (const field of ['voiceRate', 'voiceVolume']) {
        const control = byId(field);
        if (!control.matches(':active')) {
            control.value = settings[field];
            updateVoiceLevel(control);
        }
    }
    for (const field of ['voiceRate', 'voiceVolume', 'voiceName']) {
        if (pendingEdits.get(field) === settings[field]) pendingEdits.delete(field);
    }
    for (const field of templates) syncText(field, settings[field] || '');
}

function updateVoiceLevel(control) {
    control.nextElementSibling.textContent = control.value + (control.id === 'voiceVolume' ? '%' : '');
}

function appendRow(parent, values, status) {
    const row = document.createElement('div');
    row.className = 'line ' + status;
    for (const value of values) {
        const span = document.createElement('span');
        span.textContent = value;
        span.title = value;
        row.append(span);
    }
    parent.append(row);
}

function element(tag, className, value) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = value;
    return node;
}

const monitorLabels = {
    starting: 'starting', off: 'monitorOff', listening: 'listening', error: 'monitorError',
    waiting: 'monitorWaiting', unverified: 'monitorUnverified', format: 'monitorFormat'
};

function triggerLabel(entry) {
    const trigger = entry.trigger || entry.source;
    if (trigger === 'remote') return 'Remote-SSH';
    if (trigger === 'log') return t('logSource');
    if (trigger === 'card') return t('approvalCard');
    if (trigger === 'repeat') return t('repeat');
    if (trigger === 'hook' || trigger === 'notify') return events[entry.event]?.hook;
}

function deliveryState(entry) {
    // A prompt can already have been delivered while still requiring a reply.
    if (entry.reviewing || entry.reason === 'deferred') return 'processing';
    if (!['played', 'repeat', 'partial'].includes(entry.reason)) return 'skipped';
    return Object.values(entry.channels || {}).includes('pending') ? 'processing' : 'played';
}

function deliveryLabel(entry, state) {
    if (entry.reviewing) return t('reviewing');
    if (entry.reason === 'deferred') return t('deferred');
    if (state === 'processing') return t('processing');
    if (entry.reason === 'muted') return t('wasMuted');
    if (entry.reason === 'error' && Object.values(entry.channels || {}).includes('unknown')) return t('channelUnknown');
    if (state === 'played' && entry.reason !== 'partial') return t('played');
    return Object.hasOwn(text, entry.reason) ? t(entry.reason) : t('skipped');
}

function deliveryDetails(entry, date) {
    const details = document.createElement('div');
    details.className = 'entryDetails';
    const source = Object.hasOwn(projectSources, entry.source) && t(projectSources[entry.source]);
    const client = Object.hasOwn(clientNames, entry.client) && t(clientNames[entry.client]);
    const trigger = triggerLabel(entry);
    const info = [date.toLocaleString(document.documentElement.lang, { hourCycle: 'h23' }),
        client, trigger !== client && trigger, source].filter(Boolean);
    details.append(element('div', 'entrySource', info.join(' · ')));
    const states = { ok: 'channelOk', off: 'channelOff', error: 'channelError', pending: 'channelPending',
        skipped: 'channelSkipped', fallback: 'channelFallback' };
    const channels = document.createElement('div');
    channels.className = 'channels';
    for (const [key, label] of [['sound', 'soundLabel'], ['voice', 'voiceLabel'], ['desktop', 'cardLabel'], ['flash', 'flashLabel']]) {
        const state = entry.channels?.[key];
        if (!state) continue;
        const result = Object.hasOwn(states, state) ? t(states[state]) : t('channelUnknown');
        channels.append(element('span', ['error', 'unknown'].includes(state) ? 'failed' : '', t(label) + ' · ' + result));
    }
    if (channels.childElementCount) details.append(channels);
    return details;
}

function historyRow(entry, date, time, state, index, expanded) {
    const row = document.createElement('article');
    row.className = 'entry ' + entry.event;
    const canOpen = entry.canOpen && entry.id;
    const main = document.createElement(canOpen ? 'button' : 'div');
    main.className = 'entryMain';
    const project = entry.project || t('unspecified');
    const event = eventName(entry.event);
    const reason = deliveryLabel(entry, state);
    const stamp = element('time', '', time);
    stamp.dateTime = date.toISOString();
    const glyph = element('span', 'glyph', events[entry.event].symbol);
    glyph.setAttribute('aria-hidden', 'true');
    const name = element('span', 'entryEvent', event);
    if (entry.pending) name.append(element('span', 'pending', t('waiting')));
    const failed = ['partial', 'error', 'audioError'].includes(entry.reason);
    const result = element('span', 'entryResult', reason);
    if (failed) result.classList.add('failed');
    else if (state === 'played') result.classList.add('success');
    main.append(stamp, glyph, element('strong', 'entryProject', project), name, result);
    const description = [time, project, event, entry.pending && t('waiting'), reason].filter(Boolean).join(' · ');
    if (canOpen) {
        main.classList.add('openEntry');
        main.title = t('openEntry') + ' · ' + project;
        main.setAttribute('aria-label', t('openEntry') + ' · ' + description);
        main.onclick = () => {
            byId('openResult').textContent = '';
            send('openEntry', { id: entry.id });
        };
    }
    const details = deliveryDetails(entry, date);
    details.id = 'delivery-' + index;
    const toggle = document.createElement('button');
    toggle.className = 'entryToggle';
    toggle.title = t('deliveryDetails');
    toggle.setAttribute('aria-label', toggle.title + ' · ' + description);
    toggle.setAttribute('aria-controls', details.id);
    function showDetails(value) {
        details.hidden = !value;
        toggle.setAttribute('aria-expanded', value);
    }
    showDetails(expanded);
    toggle.onclick = () => showDetails(details.hidden);
    row.append(main, toggle, details);
    return row;
}

function renderHistory() {
    const log = byId('log');
    const selector = byId('historyFilter');
    const filter = selector.value || 'all';
    // A receipt can change after its first appearance. Preserve an expanded
    // row and keyboard focus when a result arrives or another alert is added.
    const expanded = new Set([...log.querySelectorAll('[aria-expanded=true]')].map(button => button.parentElement.dataset.key));
    const active = document.activeElement;
    const focusedKey = active?.closest('#log .entry')?.dataset.key;
    const content = document.createDocumentFragment();
    let focusTarget;
    const locale = document.documentElement.lang;
    const now = new Date();
    const day = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const counts = { all: entries.length, played: 0, processing: 0, skipped: 0 };
    let lastDay;
    for (const [index, entry] of entries.entries()) {
        const state = deliveryState(entry);
        counts[state]++;
        if (filter !== 'all' && filter !== state) continue;
        const date = new Date(entry.at);
        if (lastDay !== date.toDateString()) {
            lastDay = date.toDateString();
            let heading = date.getFullYear() === now.getFullYear() ? day.format(date) : date.toLocaleDateString(locale);
            if (lastDay === now.toDateString()) heading = t('today') + ' · ' + heading;
            content.append(element('h3', 'logDay', heading));
        }
        const key = entry.id || JSON.stringify([entry.at, entry.event, entry.project]);
        const row = historyRow(entry, date, time.format(date), state, index, expanded.has(key));
        row.dataset.key = key;
        content.append(row);
        if (key === focusedKey) {
            focusTarget = row.querySelector(active.classList.contains('openEntry') ? '.openEntry' : '.entryToggle');
        }
    }
    setOptions(selector, Object.entries(counts).map(([key, count]) =>
        [key, t(key === 'processing' ? 'channelPending' : key) + ' (' + count + ')']), filter);
    byId('clear').disabled = !entries.length;
    log.replaceChildren(content.childElementCount ? content : t('empty'));
    if (focusedKey) (focusTarget || selector).focus({ preventScroll: true });
}

const remoteLabels = {
    ...monitorLabels, missing: 'remoteMissing', offline: 'offline', incompatible: 'incompatible', unsupported: 'unsupported'
};
const remoteHints = {
    missing: 'remoteMissingHint', offline: 'remoteOffline', incompatible: 'incompatibleHint',
    waiting: 'remoteLogHint', unverified: 'remoteLogHint', error: 'remoteLogHint', format: 'remoteLogHint'
};
const remoteReasons = {
    runtime: 'remoteRuntime', bootstrap: 'remoteBootstrap', timeout: 'remoteTimeout', missing: 'remoteLogHint',
    noWorkspace: 'noWorkspace', permission: 'permission', polling: 'polling', invalidConfig: 'invalidConfig',
    storage: 'storage', python: 'python', cancelled: 'cancelled', overload: 'overload', unsupported: 'unsupported'
};
const remoteApprovals = {
    off: 'notConnected', installed: 'hookInstalled', verified: 'hookInstalled', unavailable: 'unavailable', unknown: 'review'
};
const remoteButton = action => document.querySelector('[data-remote="' + action + '"]');
const needsTrust = status => status === 'untrusted' || status === 'modified';

function hookLabel(status) {
    if (status === 'disabled') return 'hookOff';
    return ['trusted', 'managed', 'untrusted', 'modified', 'checking'].includes(status) ? status : 'review';
}

function renderApprovalHook(host, { label, editable, hint, lastHookAt, verified, canRevoke = editable && label === 'trusted' }) {
    const action = host === 'remote' ? remoteButton : byId;
    const status = byId(host + 'HookStatus');
    status.textContent = t(label);
    status.classList.toggle('success', label === 'trusted' || label === 'managed');
    status.classList.toggle('warning', needsTrust(label) || label === 'review' || label === 'missing');
    action('trustHook').hidden = !editable || !needsTrust(label);
    action('revokeHook').hidden = !canRevoke;
    if (editable && needsTrust(label)) hint = t('trustScope');
    if (canRevoke) hint = t('trustActive');
    byId(host + 'HookHint').textContent = hint || '';
    let received = verified ? t('hookVerified') : '';
    if (lastHookAt) {
        const time = new Date(lastHookAt).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' });
        received = t('lastHook') + ' · ' + time;
    }
    byId(host + 'HookEvent').textContent = received;
}

function renderRemote(remote, issue) {
    byId('remote').hidden = !remote;
    if (!remote) return;
    byId('remoteTitle').textContent = remote.host || 'Remote-SSH';
    const { status, reason, approval, transport } = remote;
    const transportLabel = transport === 'embedded' ? 'remoteEmbedded' :
        transport === 'legacy' ? 'remoteLegacy' : 'remoteMonitor';
    byId('remoteTransport').textContent = issue?.title || t(transportLabel);
    const indicator = byId('remoteStatus');
    const active = ['listening', 'waiting', 'format', 'unverified'].includes(status) || remote.partial === true;
    indicator.textContent = t(remote.partial ? 'partialListening' : remoteLabels[status] || 'remoteMissing');
    indicator.classList.toggle('success', status === 'listening');
    indicator.classList.toggle('failed', ['missing', 'incompatible', 'error', 'offline', 'format'].includes(status));
    const info = [];
    if (status === 'offline') info.push(t('reconnecting'));
    if (remote.version) info.push('v' + remote.version);
    if (remote.lastHeartbeat) info.push(t('heartbeat') + ' ' + clock(remote.lastHeartbeat));
    if (remote.lastOversizeAt) info.push(t('lastOversize') + ' ' + new Date(remote.lastOversizeAt).toLocaleString(document.documentElement.lang));
    if (Number.isFinite(remote.rtt)) info.push(t('roundTrip') + ' ' + Math.round(remote.rtt) + ' ms');
    if (Number.isInteger(remote.received)) info.push(t('received') + ' ' + remote.received);
    byId('remoteInfo').textContent = info.join(' · ');
    const hint = Object.hasOwn(remoteReasons, reason) ? remoteReasons[reason] : remoteHints[status];
    const hints = new Set();
    if (transport === 'legacy' && Object.hasOwn(remoteReasons, remote.fallbackReason)) hints.add(remoteReasons[remote.fallbackReason]);
    if (remote.partial) hints.add('partialMonitor');
    else if (hint) hints.add(hint);
    if (active && remote.codex === false) hints.add('remoteCodexMissing');
    byId('remoteHint').textContent = [...hints].map(key => t(key)).join(' ');
    remoteButton('test').hidden = !active;
    const retry = remoteButton('retry');
    retry.hidden = ['unsupported', 'off', 'starting'].includes(status);
    retry.textContent = t('refreshRemote');
    retry.classList.toggle('primary', !!issue);
    const container = issue ? byId('remoteMonitor') : byId('remoteTitle').parentElement;
    if (retry.parentElement !== container) container.append(retry);
    const events = byId('remoteEvents');
    events.hidden = !active;
    events.replaceChildren();
    if (active) {
        const details = [];
        if (remote.lastRead) details.push(t('monitorRead') + ' ' + clock(remote.lastRead));
        if (remote.lastParsed) details.push(t('monitorParsed') + ' ' + clock(remote.lastParsed));
        appendRow(events, [t('remoteLog'), details.join(' · ') || t(remoteLabels[status])], '');
        appendRow(events, [t('question'), t('sessionLog') + ' · ' + t(remoteLabels[status])], '');
    }
    byId('remoteHooks').hidden = !active;
    const installed = approval === 'installed' || approval === 'verified';
    const label = remote.approvalTrust ? hookLabel(remote.approvalTrust) : remoteApprovals[approval] || 'review';
    const supportsTrust = remote.supportsConsent === true;
    let hookHint;
    if (!installed) hookHint = t('hookRequires') + (supportsTrust && approval === 'off' ? ' ' + t('trustLater') : '');
    else if (!remote.approvalTrust) hookHint = t('remoteTrust');
    else if (label === 'review') {
        hookHint = t('remoteQueryFailed');
        if (remote.lastTrustAt) {
            const time = new Date(remote.lastTrustAt).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' });
            hookHint += ' ' + t('lastTrust') + ' · ' + time;
        }
    }
    else if (!supportsTrust && needsTrust(label)) hookHint = t('remoteUpgrade') + ' ' + t('remoteTrust');
    else if (remote.approvalManaged === false && needsTrust(label)) hookHint = t('remoteTrust');
    renderApprovalHook('remote', {
        label, editable: active && installed && supportsTrust && remote.approvalManaged !== false,
        canRevoke: active && supportsTrust && remote.approvalManaged && label === 'trusted',
        hint: hookHint, lastHookAt: remote.lastHookAt, verified: approval === 'verified'
    });
    remoteButton('installHook').hidden = approval !== 'off' && approval !== 'unknown';
    remoteButton('installHook').textContent = t(approval === 'unknown' ? 'repairRemoteHook' : 'addRemoteHook');
    remoteButton('removeHook').hidden = !installed && approval !== 'unknown';
}

function renderCheck({ remote, connection, busy, trust, diagnostics, workspace, monitor, settings, issues = [], focusIssue }, remoteOff) {
    const byTarget = new Map(issues.map(item => [item.target, item]));
    const remoteMonitoring = byId('remoteMonitoring');
    remoteMonitoring.checked = settings.remoteMonitor !== false;
    remoteMonitoring.disabled = settings.monitor === false;
    byId('remoteMonitoringHint').textContent = t(remoteMonitoring.disabled ? 'enableLogMonitor' : 'remoteMonitoringHint');
    if (remoteOff && remote) {
        renderRemote({ host: remote.host, status: 'off' });
        byId('remoteHint').textContent = t(remoteMonitoring.disabled ? 'enableLogMonitor' : 'enableRemoteMonitor');
        byId('remoteResult').textContent = '';
    } else {
        renderRemote(remote, byTarget.get('remoteMonitor'));
    }
    byId('reloadNotice').hidden = !connection.reloadPending && (remoteOff || !remote?.reloadPending);
    if (settings.monitor === false) monitor = { status: 'off' };
    const monitorStatus = byId('monitorStatus');
    const status = monitor?.status || 'starting';
    monitorStatus.textContent = t(monitor?.partial ? 'partialListening' : monitorLabels[status]);
    monitorStatus.classList.toggle('success', status === 'listening');
    monitorStatus.classList.toggle('failed', status === 'error' || status === 'format');
    const details = [];
    if (status === 'error') details.push(t(monitor.partial ? 'partialMonitor' : 'monitorHelp'));
    if (Number.isInteger(monitor?.files)) details.push(t('monitorFiles') + ' ' + monitor.files);
    if (monitor?.formatFiles) details.push(t('formatFiles') + ' ' + monitor.formatFiles);
    for (const [field, name] of [['lastRead', 'monitorRead'], ['lastParsed', 'monitorParsed'], ['lastEvent', 'monitorLast']]) {
        if (monitor?.[field]) details.push(t(name) + ' ' + clock(monitor[field]));
    }
    byId('monitorDetails').textContent = details.join(' · ');
    const workspaceName = workspace?.name || workspace?.roots?.[0] || t('noFolder');
    byId('workspace').textContent = workspace ? [t('workspace'), workspaceName,
        t(workspace.focused ? 'foreground' : 'background')].join(' · ') : '';
    byId('workspace').title = workspace?.roots?.join('\n') || '';
    const results = byId('results');
    results.replaceChildren();
    const approvalOnly = connection.optional || connection.approvalOnly;
    function integrationStatus(kind) {
        if (!connection[kind]) return 'notConnected';
        if (!connection.script) return 'missing';
        if (kind === 'complete') return 'installed';
        return busy ? 'checking' : hookLabel(trust[kind]);
    }
    const approval = integrationStatus('approval');
    const managed = connection.approvalManaged === true;
    const localIssue = byTarget.get('localHooks');
    byId('localHookTitle').textContent = localIssue && !needsTrust(approval) ? localIssue.title : t('localHook');
    let hookHint;
    if (connection.optional) hookHint = t('approvalHint') + ' ' + t('trustLater');
    else if (!managed && needsTrust(approval)) hookHint = t('trustHint');
    renderApprovalHook('local', {
        label: approval, editable: managed && connection.script && !connection.needsUpdate && !connection.bundledMissing,
        canRevoke: managed && !busy && trust.approval === 'trusted',
        hint: hookHint, lastHookAt: connection.lastHookAt
    });
    for (const kind of approvalOnly ? [] : ['complete', 'question']) {
        const status = integrationStatus(kind);
        const ok = ['installed', 'trusted', 'managed'].includes(status);
        const label = kind === 'question' && settings.monitor ? 'questionBackup' : kind;
        appendRow(results, [t(label), events[kind].hook, t(status)], ok ? 'ok' : 'warning');
    }
    const question = integrationStatus('question');
    byId('notice').textContent = [settings?.invalidProjectCount && t('invalidProjects') + ' (' + settings.invalidProjectCount + ')',
        connection.issue, needsTrust(question) && t('trustHint'),
        [approval, question].includes('review') && t(trust.reason || 'hookNotFound')].filter(Boolean).join('\n');
    byId('install').hidden = !connection.issue && !connection.optional;
    byId('install').textContent = t(connection.needsUpdate ? 'update' : approvalOnly ? 'installApproval' : 'install');
    byId('uninstall').hidden = !connection.managed;
    byId('uninstall').textContent = t(approvalOnly ? 'removeApproval' : 'uninstall');
    byId('refresh').disabled = busy;
    byId('refresh').textContent = t(busy ? 'checking' : remote ? 'refreshLocal' : 'refresh');
    byId('diagnostics').hidden = false;
    const env = byId('environment');
    env.replaceChildren();
    if (diagnostics) {
        for (const [name, ok] of [['Windows PowerShell', diagnostics.powershell], [t('voice'), diagnostics.voice]]) {
            appendRow(env, [name, t(ok ? 'available' : 'unavailable')], ok ? 'ok' : 'warning');
        }
        const missing = diagnostics.missing;
        appendRow(env, [t('soundsCheck'), missing ? t('broken') + ' (' + missing + ')' : t('available')], missing ? 'warning' : 'ok');
        appendRow(env, [t('output'), t(diagnostics.output ? 'available' : 'unavailable')], diagnostics.output ? 'ok' : 'warning');
        appendRow(env, [t('queue'), String(diagnostics.queue ?? 0)], '');
        const { lastEvent, lastError } = diagnostics;
        const eventLabel = lastEvent && [clock(lastEvent.at), lastEvent.project, eventName(lastEvent.event), triggerLabel(lastEvent)].filter(Boolean).join(' · ');
        const errorLabel = lastError && [clock(lastError.at), Object.hasOwn(text, lastError.reason) ? t(lastError.reason) : lastError.reason].join(' · ');
        appendRow(env, [t('lastEvent'), eventLabel || t('none')], 'details');
        appendRow(env, [t('lastError'), errorLabel || t('none')], lastError ? 'details warning' : 'details');
    }
    const environment = byTarget.get('environment');
    if (environment) env.prepend(element('p', 'environmentIssue', environment.detail));
    env.hidden = !diagnostics && !environment;
    byId('runtime').textContent = connection.runtimeScript ? t('runtime') + ' · ' + connection.runtimeScript : '';
    for (const node of document.querySelectorAll('#check [data-severity]')) {
        if (!byTarget.has(node.id)) {
            delete node.dataset.severity;
            node.removeAttribute('aria-label');
            node.removeAttribute('tabindex');
        }
    }
    for (const item of issues) {
        const node = byId(item.target);
        node.dataset.severity = item.severity;
        node.setAttribute('aria-label', item.title);
        node.tabIndex = -1;
    }
    if (focusIssue && byTarget.has(focusIssue)) {
        const target = byId(focusIssue);
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
    }
}

function renderSetupBanner(issues, tab) {
    const first = issues[0];
    const badge = byId('issueCount');
    const banner = byId('setupBanner');
    badge.hidden = !first;
    banner.hidden = !first || tab === 'check';
    if (!first) return;
    badge.textContent = issues.length;
    badge.dataset.severity = first.severity;
    badge.setAttribute('aria-label', t('setupCount') + ' ' + issues.length);
    banner.dataset.severity = first.severity;
    // Avoid repeating an assistive announcement on every heartbeat.
    if (byId('issueTitle').textContent !== first.title) byId('issueTitle').textContent = first.title;
    if (byId('issueDetail').textContent !== first.detail) byId('issueDetail').textContent = first.detail;
}

function updateMaster({ settings, issues, masterAck, type }) {
    if (pendingMaster?.request === masterAck) pendingMaster = undefined;
    const toggle = byId('enabled');
    const state = byId('state');
    const pause = byId('mute');
    const unknown = type === 'fault';
    toggle.disabled = toggle.indeterminate = unknown;
    toggle.checked = !unknown && (pendingMaster?.value ?? settings.enabled);
    pause.disabled = unknown || !!pendingMaster || !settings.enabled;
    delete state.dataset.severity;
    if (unknown || pendingMaster) {
        state.textContent = t(unknown ? 'masterUnknown' : 'masterSaving');
        state.classList.remove('on');
        pause.classList.remove('paused');
        return;
    }
    const muted = settings.muteUntil > Date.now();
    const mode = settings.mode || 'normal';
    const issue = issues?.[0];
    state.textContent = !settings.enabled ? t('off') :
        muted ? t('until') + ' ' + clock(settings.muteUntil) : issue ? t('setup') :
        mode === 'normal' ? t('on') : t(mode + 'Mode');
    if (issue && settings.enabled && !muted) state.dataset.severity = issue.severity;
    state.classList.toggle('on', settings.enabled && !muted && mode !== 'silent' && !issue);
    pause.value = '';
    pause.options[0].textContent = t(muted ? 'muted' : 'mute');
    pause.options[pause.options.length - 1].disabled = !muted;
    pause.classList.toggle('paused', muted && settings.enabled);
}

function finishTest(result) {
    activeTest = pendingTest = undefined;
    testStatus = result;
    byId(testOutput).textContent = result ? t(result) : '';
    for (const button of document.querySelectorAll('[data-channel]')) button.disabled = false;
}

window.addEventListener('message', ({ data }) => {
    if (data.type === 'remoteResult') {
        byId('remoteResult').textContent = data.message;
        for (const button of document.querySelectorAll('[data-remote]')) button.disabled = false;
        return;
    }
    if (data.type === 'saveFailed') {
        if (!pendingEdits.has(data.field) || pendingEdits.get(data.field) !== data.value) return;
        if (data.scope !== undefined && data.scope !== projectPath) return;
        pendingEdits.delete(data.field);
        if (!pendingTest) testOutput = data.scope ? 'projectResult' : 'voiceResult';
        finishTest('saveFailed');
        return;
    }
    if (data.type === 'testResult' && data.result === 'openFailed') {
        byId('openResult').textContent = t('openFailed');
        return;
    }
    if (data.type === 'testResult') {
        if (activeTest && data.request === activeTest.request && data.scope === activeTest.scope) finishTest(data.result);
        return;
    }
    if (data.type === 'played') {
        if (activePreview !== data.kind || data.request !== previewRequest) return;
        activePreview = undefined;
        showPreview(data.kind, false);
        return;
    }
    if (data.type !== 'state' && data.type !== 'fault') return;
    for (const [kind, pending] of pendingEvents) {
        if (pending.request === data.eventAck) pendingEvents.delete(kind);
    }
    if (data.type === 'fault' || (data.type === 'state' && data.tab !== 'sounds')) stopPreview();
    byId('error').hidden = data.type !== 'fault';
    byId('openSettingsFile').hidden = data.type !== 'fault';
    byId('language').disabled = data.type === 'fault';
    for (const button of document.querySelectorAll('[data-tab]')) button.disabled = data.type === 'fault';
    if (data.type === 'fault') {
        localize(data.language || 'zh');
        updateMaster(data);
        finishTest();
        pendingEdits.clear();
        pendingEvents.clear();
        byId('host').hidden = true;
        for (const section of document.querySelectorAll('main > section')) section.hidden = true;
        byId('setupBanner').hidden = true;
        byId('issueCount').hidden = true;
        byId('error').textContent = data.message;
        byId('openSettingsFile').textContent = data.language === 'en' ? 'Open settings.json' : '打开 settings.json';
        lastHistory = undefined;
        return;
    }
    const { settings, tab, scope = '' } = data;
    localize(settings.language || 'zh');
    if (activeTest?.scope !== undefined && activeTest.scope !== scope) finishTest();
    if (tab !== 'history') {
        lastHistory = undefined;
        byId('openResult').textContent = '';
    }
    if (testStatus) byId(testOutput).textContent = t(testStatus);
    for (const button of document.querySelectorAll('[data-tab]')) {
        const active = button.dataset.tab === tab;
        button.setAttribute('aria-pressed', active);
        byId(button.dataset.tab).hidden = !active;
    }
    const issues = data.issues || [];
    const issue = issues[0];
    renderSetupBanner(issues, tab);
    updateMaster(data);
    const host = byId('host');
    host.hidden = !data.remote || tab === 'check' || issue?.target === 'remoteMonitor' || issue?.target === 'remoteHooks';
    const remoteOff = settings.monitor === false || settings.remoteMonitor === false;
    if (data.remote) {
        const status = remoteOff ? 'off' : data.remote.status;
        host.textContent = [data.remote.host || 'Remote-SSH', t(remoteLabels[status] || 'remoteMissing')].join(' · ');
        host.title = t('check') + ' · ' + host.textContent;
    }
    const setupApproval = data.remote ? data.remote.approval === 'off' || needsTrust(data.remote.approvalTrust) || data.remote.reloadPending
        : data.connection.optional || needsTrust(data.trust?.approval) || data.connection.reloadPending;
    byId('setupApproval').hidden = !setupApproval || (!!data.remote && remoteOff);
    if (tab === 'sounds' || pendingEdits.size || scope !== projectPath) updateSounds(settings, scope);
    updateRules(settings, data.diagnostics);
    if (tab === 'check') renderCheck(data, remoteOff);
    if (tab === 'history') {
        entries = (data.entries || []).map(entry => {
            if (entry.event !== 'approval' || !entry.pending) return entry;
            const reviewing = entry.at + (entry.approvalDelay ?? settings.approvalDelay) * 1000 > Date.now();
            return reviewing ? { ...entry, reviewing, pending: false } : entry;
        });
        const revision = language + new Date().toDateString() + JSON.stringify(entries);
        if (revision !== lastHistory) renderHistory();
        lastHistory = revision;
    }
    if (pendingTest && !pendingEdits.size) {
        send('testChannel', pendingTest);
        pendingTest = undefined;
    }
});

for (const button of document.querySelectorAll('[data-channel]')) {
    onScopedEdit(button, scope => {
        for (const item of document.querySelectorAll('[data-channel]')) item.disabled = true;
        const { channel, kind } = button.dataset;
        byId(testOutput).textContent = '';
        testOutput = button.closest('#project') ? 'projectResult' : button.closest('#voiceOptions') ? 'voiceResult' : 'testResult';
        testStatus = { desktop: 'cardRunning', voice: 'speechRunning', all: 'allRunning' }[channel];
        byId(testOutput).textContent = t(testStatus);
        const test = activeTest = { channel, kind, request: ++testRequest };
        if (kind) test.scope = scope;
        if (!pendingEdits.size) return send('testChannel', test);
        pendingTest = test;
        setTimeout(() => {
            if (pendingTest !== test) return;
            pendingEdits.clear();
            finishTest('saveTimeout');
        }, 4000);
    });
}
for (const button of document.querySelectorAll('[data-tab]')) {
    button.onclick = () => {
        send('tab', { tab: button.dataset.tab });
    };
}
byId('historyFilter').onchange = renderHistory;
for (const field of [...switches, ...Object.keys(timings), 'language', 'minSeconds', 'mode', 'cardScreen', 'quietStart', 'quietEnd',
    'voiceName', 'voiceRate', 'voiceVolume', ...templates, 'cardTheme', 'cardWidth', 'cardSeconds']) {
    const control = byId(field);
    if (control.type === 'range') control.oninput = () => updateVoiceLevel(control);
    control.onchange = () => {
        let value = control.value;
        if (control.type === 'checkbox') value = control.checked;
        if (Object.hasOwn(timings, field)) value = Number(value);
        if (control.type === 'number' || control.type === 'range') {
            value = Math.min(Number(control.max), Math.max(Number(control.min), Math.round(Number(value))));
            control.value = value;
        }
        if (templates.includes(field)) {
            value = value.replace(/[\x00-\x1f]+/g, ' ').trim();
            control.value = value;
        }
        if (field.startsWith('voice') && field !== 'voice') pendingEdits.set(field, value);
        send('policy', { field, value });
    };
}
byId('remoteMonitoring').onchange = event => send('policy', { field: 'remoteMonitor', value: event.target.checked });
byId('mute').onchange = event => {
    const { value, disabled } = event.target;
    if (!disabled && value) send('mute', { minutes: Number(value) });
};
byId('enabled').onchange = event => {
    if (event.target.disabled) return;
    pendingMaster = { value: event.target.checked, request: ++masterRequest };
    updateMaster({});
    send('enabled', pendingMaster);
};
byId('scope').onchange = event => send('scope', { value: event.target.value });
onScopedEdit(byId('projectMute'), scope => send('projectMute', { scope, minutes: Number(byId('projectMute').dataset.minutes) }));
onScopedEdit(byId('theme'), scope => send('theme', { scope, value: byId('theme').value }));
byId('refresh').onclick = () => send('check');
byId('openSettingsFile').onclick = () => send('openSettingsFile');
byId('reviewIssue').onclick = () => {
    send('tab', { tab: 'check' });
};
byId('host').onclick = () => send('tab', { tab: 'check' });
for (const button of document.querySelectorAll('[data-remote]')) {
    button.onclick = () => {
        for (const control of document.querySelectorAll('[data-remote]')) control.disabled = true;
        byId('remoteResult').textContent = t('checking');
        send('remote', { action: button.dataset.remote });
    };
}
byId('setupApproval').onclick = () => send('tab', { tab: 'check' });
for (const id of ['reset', 'import', 'export']) onScopedEdit(byId(id), scope => send(id, { scope }));
for (const id of ['install', 'uninstall', 'trustHook', 'revokeHook', 'reloadWindow', 'clear', 'exportDiagnostics']) {
    byId(id).onclick = () => send(id);
}
send('ready');

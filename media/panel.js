const vscode = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const send = (type, args = {}) => vscode.postMessage({ type, ...args });
const events = {
    complete: { group: 'rows', hook: 'notify', symbol: '✓' },
    approval: { group: 'rows', hook: 'PermissionRequest', symbol: '◇' },
    question: { group: 'rows', hook: 'PreToolUse', symbol: '?' },
    failed: { group: 'rows', label: 'taskFailed', symbol: '!' },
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
    more: ['更多', 'More'],
    presentation: ['演示模式', 'Presentation mode'],
    presentationHint: ['暂停提醒，隐藏悬浮窗和会话详情。退出后恢复原有设置。', 'Pause alerts and hide the floating panel and conversation details until you exit.'],
    presentationDuration: ['演示时长', 'Duration'],
    manualExit: ['手动退出', 'Until I exit'],
    startPresentation: ['开启演示模式', 'Start presentation mode'],
    presenting: ['演示模式中', 'Presentation mode on'],
    presentationEnd: ['将于 {time} 自动退出', 'Ends automatically at {time}'],
    exitPresentation: ['退出演示模式', 'Exit presentation mode'],
    color: ['项目颜色', 'Project color'],
    sourceEditor: ['会话标签', 'Editor tab'],
    sourceSidebar: ['侧边栏', 'Sidebar'],
    sourceManual: ['手动绑定', 'Manual binding'],
    sourceAmbiguous: ['窗口待确认', 'Check window'],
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
    idleHint: ['超过设定时间，在任务中心标记需要查看的会话。在声音设置中开启“任务疑似卡住”可同时收到提醒。', 'Flag inactive conversations for review. Turn on “Possibly stalled” in Sounds to receive an alert too.'],
    speakTitle: ['同时朗读会话名称', 'Include conversation titles in speech'],
    cardScreen: ['卡片显示位置', 'Display cards on'],
    primary: ['主屏幕', 'Primary monitor'],
    sourceScreen: ['来源窗口所在屏幕', 'Source window monitor'],
    nextTask: ['下一条待处理', 'Next pending'],
    backTask: ['返回上一会话', 'Go back'],
    searchTasks: ['搜索项目、会话或主机', 'Search projects, conversations or hosts'],
    hostFilter: ['按主机筛选', 'Filter by host'],
    allHosts: ['全部主机', 'All hosts'],
    localHost: ['本机', 'Local'],
    liveFilter: ['筛选实时任务', 'Filter live tasks'],
    groupTasks: ['按项目分组', 'Group by project'],
    visible: ['全部任务', 'All tasks'],
    hidden: ['已收起', 'Dismissed'],
    noMatch: ['没有符合条件的会话', 'No matching conversations'],
    stale: ['状态待确认', 'Check status'],
    offline: ['主机离线', 'Host offline'],
    reviewing: ['审批复核中', 'Checking approval'],
    suspected: ['疑似待审批', 'Possible approval'],
    suspectedHint: ['会话日志显示可能需要审批，请打开 Codex 核对。此状态仅在界面提示。', 'Session activity suggests a possible approval. Open Codex to check. This indicator is visual only.'],
    suspectedSource: ['日志推断 · 仅界面提示', 'Session logs · visual only'],
    upgradeSuspected: ['当前兼容模式不支持疑似审批检测', 'Possible approvals unavailable in this compatibility mode'],
    longCommand: ['等待命令结束', 'Awaiting command result'],
    activityAgo: ['距上次活动', 'Since last activity'],
    remaining: ['题待答', 'unanswered'],
    waitTime: ['已等待', 'Waiting'],
    taskMenu: ['会话操作', 'Conversation actions'],
    pin: ['置顶会话', 'Pin'],
    unpin: ['取消置顶', 'Unpin'],
    dismiss: ['本轮收起', 'Dismiss this turn'],
    restore: ['恢复显示', 'Restore'],
    rename: ['设置会话别名', 'Set local alias'],
    bind: ['绑定项目窗口', 'Bind to a window'],
    unbind: ['解除绑定', 'Remove binding'],
    muteTurn: ['本轮完成时静音', 'Mute completion this turn'],
    mute30: ['完成提醒静音 30 分钟', 'Mute completions for 30 min'],
    unmute: ['恢复会话完成提醒', 'Resume completion alerts'],
    sessionMuted: ['会话完成提醒已静音', 'Completion alerts muted'],
    monitorWaiting: ['等待会话日志', 'Waiting for logs'],
    monitorUnverified: ['等待识别事件', 'Waiting for events'],
    monitorFormat: ['日志格式可能有变化', 'Check log format'],
    monitorFiles: ['日志文件', 'Log files'],
    formatFiles: ['部分日志暂未识别', 'Unrecognized log files'],
    invalidProjects: ['已跳过路径无效的项目，请检查 settings.json', 'Skipped projects with invalid paths. Check settings.json'],
    monitorRead: ['最近读取', 'Last read'],
    monitorParsed: ['最近识别', 'Last parsed'],
    replay: ['模拟事件回放', 'Simulate an event'],
    scenario: ['模拟场景', 'Scenario'],
    runReplay: ['检查规则', 'Check rules'],
    replayHint: ['用模拟事件检查提醒规则，实际测试声音请使用下方的完整测试。', 'Check your rules with a simulated event. Use the full channel test below to hear an alert.'],
    deferred: ['等待离开会话', 'Held until you leave'],
    nav: ['功能', 'Sections'],
    sounds: ['声音设置', 'Sounds'],
    rules: ['智能提醒', 'Rules'],
    history: ['任务中心', 'Tasks'],
    check: ['接入检查', 'Setup'],
    master: ['启用全部提醒', 'Enable alerts'],
    mute: ['临时静音', 'Snooze'],
    resume: ['立即恢复', 'Resume now'],
    muted: ['静音中', 'Snoozed'],
    until: ['静音至', 'Snoozed until'],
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
    projectMuteHint: ['暂停此项目的完成提醒', 'Pause completion alerts for this project'],
    projectMuted: ['此项目的完成提醒已暂停至', 'Completion alerts paused until'],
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
    eventChannels: ['语音与卡片', 'Voice & card'],
    useGlobal: ['跟随全局', 'Use global'],
    channelOn: ['开启', 'On'],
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
    voiceHint: ['用 Windows 本机语音朗读项目提醒。', 'Read alerts aloud with an installed Windows voice.'],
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
    single: ['单音', 'Single'],
    pair: ['双音', 'Double'],
    choose: ['选择 WAV 文件…', 'Choose WAV file…'],
    volume: ['音量', 'Volume'],
    alert: ['开启提醒', 'Enable alert'],
    globalHint: ['添加项目后可单独设置显示名、朗读名和声音。其余项目使用全局默认设置。', 'Add a project to customize its display name, spoken name and sounds. Other projects use global defaults.'],
    projectHint: ['设置仅应用于所选项目及其子目录。嵌套项目优先使用自己的设置。“全部任务完成”可在全局默认中设置。', 'Settings apply to this folder and its subfolders. Nested projects use their own settings. Set “All tasks done” under Global defaults.'],
    wav: ['支持 3 秒以内的 16 位 PCM WAV 文件。更改自动保存。', 'Choose a 16-bit PCM WAV up to 3 seconds long. Changes save automatically.'],
    alertSources: ['提醒来源', 'Alert sources'],
    clientVscode: ['VS Code 本地', 'Local VS Code'],
    clientRemote: ['Remote-SSH', 'Remote-SSH'],
    clientDesktop: ['Codex 桌面版', 'Codex Desktop'],
    clientCli: ['Codex CLI', 'Codex CLI'],
    sourcesHint: ['关闭来源后，叮咚会隐藏该来源的任务并停止提醒。跨端续聊按最初创建会话的客户端归类。', 'Turning a source off hides its tasks and stops its alerts. Sessions are grouped by the client that created them.'],
    remoteSourceOff: ['远程提醒已关闭，可在「智能提醒」的「提醒来源」中开启 Remote-SSH。', 'Remote alerts are off. Enable Remote-SSH under Rules → Alert sources.'],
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
    desktopHint: ['从卡片返回会话。提问和审批可选择 5 分钟后再提醒。', 'Open a conversation from a card or snooze a question or approval for 5 minutes.'],
    flash: ['任务栏闪烁', 'Flash the taskbar'],
    flashHint: ['收到提醒时，闪烁对应项目窗口的任务栏图标。', 'Flash the matching project window on the Windows taskbar when an alert arrives.'],
    flashLabel: ['任务栏', 'Taskbar'],
    live: ['实时任务', 'Live tasks'],
    floating: ['桌面悬浮窗', 'Floating panel'],
    noLive: ['暂无实时任务', 'No live tasks yet'],
    running: ['运行中', 'Running'],
    completed: ['已完成', 'Completed'],
    failed: ['失败', 'Failed'],
    cancelled: ['已取消', 'Cancelled'],
    recent: ['提醒记录', 'Alerts'],
    tasksFilter: ['按任务状态筛选', 'Filter by task status'],
    allTasks: ['全部提醒', 'All alerts'],
    waiting: ['待处理', 'Pending'],
    unread: ['未读', 'Unread'],
    autoRead: ['智能已读', 'Auto-read'],
    autoReadHint: ['查看会话、回复或在此浏览提醒时自动标为已读，待处理事项继续保留。', 'Mark alerts as read when you view a conversation, reply or read an alert here. Pending tasks stay open.'],
    read: ['标为已读', 'Mark read'],
    seen: ['已读', 'Read'],
    readAll: ['全部已读', 'Mark all read'],
    openEntry: ['打开会话', 'Open conversation'],
    openFailed: ['无法打开会话。请确认 Codex 扩展已启用且会话仍可用。', 'Could not open the conversation. Check that Codex is enabled and the conversation is available.'],
    logTitle: ['诊断记录', 'Diagnostic log'],
    merged: ['已合并', 'Grouped'],
    expired: ['已过期', 'Expired'],
    resolved: ['已处理', 'Resolved'],
    invalid: ['事件无效', 'Invalid event'],
    quiet: ['免打扰', 'Quiet mode'],
    noTasks: ['暂无符合条件的提醒', 'No matching alerts'],
    clear: ['清空记录', 'Clear history'],
    all: ['全部事件', 'Total'],
    lastAlert: ['最近一次提醒结果', 'Latest alert outcome'],
    played: ['已送达', 'Delivered'],
    skipped: ['未送达', 'Undelivered'],
    processing: ['已排队', 'Queued'],
    filter: ['按播放结果筛选', 'Filter by result'],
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
    localConnection: ['本机 Codex 接入', 'Local Codex integration'],
    remoteMonitor: ['远程监听', 'Remote monitoring'],
    partialMonitor: ['部分日志暂时无法读取，其余会话仍在监听。', 'Some logs are unavailable. Other sessions are still monitored.'],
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
    incompatibleHint: ['请更新本机 Codex Chime，重载 SSH 窗口后重新检测。', 'Update Codex Chime locally, reload the SSH window and try again.'],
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
    monitorHint: ['在本机和已连接的 Linux SSH 主机上读取会话日志，识别任务进度、提问和异常。疑似待审批只在界面提示。', 'Read session logs on Windows and connected Linux SSH hosts for progress, questions and errors. Possible approvals are shown silently.'],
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
let pendingTest;
let entries = [];
let filter = 'all';
let taskFilter = 'all';
let activePreview;
let taskTimer;
let lastHistory;
let openResult = 'openResult';
const t = key => text[key][language === 'en' ? 1 : 0];
const eventName = kind => t(events[kind]?.label || kind);
const modes = ['normal', 'office', 'meeting', 'focus', 'silent'];
const templates = ['voiceComplete', 'voiceApproval', 'voiceQuestion'];
const switches = ['desktop', 'focusQuiet', 'voice', 'focusWait', 'followDnd', 'mergeComplete', 'showSummary', 'keepWaiting',
    'monitor', 'flash', 'floating', 'autoRead', 'speakTitle'];
const timings = { repeatSeconds: [30, 60, 120, 300], approvalDelay: [1, 2, 3], awaySeconds: [15, 30, 60], idleMinutes: [3, 5, 10, 15, 30] };
const clientNames = { vscode: 'clientVscode', remote: 'clientRemote', desktop: 'clientDesktop', cli: 'clientCli' };
const sources = {
    workspace: 'sourceWorkspace', multi: 'sourceMulti', session: 'sourceSession', editor: 'sourceEditor',
    sidebar: 'sourceSidebar', ambiguous: 'sourceAmbiguous', manual: 'sourceManual'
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
    byId('more').title = t('more');
    const minute = value => value + (language === 'en' ? ' min' : ' 分钟');
    const durations = [15, 30, 60].map(value => [String(value), minute(value)]);
    setOptions(byId('mute'), [['', t('mute')], ...durations, ['0', t('resume')]], '');
    setOptions(byId('presentationMinutes'), [['0', t('manualExit')], ...durations], '0');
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
    const choices = ['complete', 'question', 'approval', 'pending', 'duplicate', 'failed'];
    setOptions(byId('scenario'), choices.map(key => [key, eventName(key)]), byId('scenario').value || 'complete');
    const filters = ['visible', 'waiting', 'suspected', 'running', 'hidden'];
    setOptions(byId('liveFilter'), filters.map(key => [key, t(key)]), byId('liveFilter').value || 'visible');
    byId('searchTasks').placeholder = t('searchTasks');
    byId('readOption').title = t('autoReadHint');
    for (const kind of Object.keys(events)) {
        const row = byId(kind);
        const title = eventName(kind);
        row.querySelector('h2').textContent = title;
        row.querySelector('.sound select').setAttribute('aria-label', title + ' · ' + t('soundLabel'));
        row.querySelector('[type=range]').setAttribute('aria-label', title + ' · ' + t('volume'));
        row.querySelector('.toggle input').setAttribute('aria-label', title + ' · ' + t('alert'));
        row.querySelector('.play').setAttribute('aria-label', t('preview') + ' · ' + title);
        row.querySelector('.channelOptions').setAttribute('aria-label', title + ' · ' + t('eventChannels'));
        for (const select of row.querySelectorAll('[data-field]')) {
            select.setAttribute('aria-label', title + ' · ' + t(select.dataset.field));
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
    input.onchange = () => {
        const value = input.value.replace(/[\x00-\x1f]/g, '').trim();
        pendingEdits.set(field, value);
        send('project', { scope: projectPath, field, value });
    };
}

// A refresh from another window can reset the scope mid-drag or while a menu is open.
function onScopedEdit(control, action) {
    let startedIn;
    const capture = () => { startedIn = projectPath; };
    control.onpointerdown = capture;
    control.onkeydown = capture;
    control.addEventListener(control.tagName === 'BUTTON' ? 'click' : 'change', () => {
        const scope = startedIn ?? projectPath;
        startedIn = undefined;
        action(scope);
    });
}

function createRow(kind, { group, symbol }) {
    const row = byId('eventRow').content.firstElementChild.cloneNode(true);
    row.id = kind;
    row.querySelector('.glyph').textContent = symbol;
    const sendEdit = (scope, field, value) => send('event', { scope, kind, field, value });
    const sound = row.querySelector('.sound select');
    const volume = row.querySelector('[type=range]');
    const enabled = row.querySelector('.toggle input');
    const play = row.querySelector('.play');
    const options = row.querySelector('.channelOptions');
    const channels = row.querySelector('.eventChannels');
    const hint = row.querySelector('.eventHint');
    hint.id = kind + 'Hint';
    enabled.setAttribute('aria-describedby', hint.id);
    channels.id = kind + 'Channels';
    options.setAttribute('aria-controls', channels.id);
    options.onclick = () => {
        channels.hidden = !channels.hidden;
        options.setAttribute('aria-expanded', String(!channels.hidden));
    };
    for (const select of channels.querySelectorAll('select')) {
        onScopedEdit(select, scope => sendEdit(scope, select.dataset.field, select.value === '' ? null : select.value === 'on'));
    }
    onScopedEdit(sound, scope => sendEdit(scope, 'sound', sound.value));
    onScopedEdit(enabled, scope => sendEdit(scope, 'enabled', enabled.checked));
    volume.oninput = () => { row.querySelector('output').textContent = volume.value + '%'; };
    onScopedEdit(volume, scope => sendEdit(scope, 'volume', Number(volume.value)));
    play.onclick = () => {
        if (activePreview) return;
        activePreview = kind;
        play.classList.add('playing');
        send('preview', { kind });
    };
    byId(group).append(row);
}
for (const [kind, event] of Object.entries(events)) createRow(kind, event);

function eventHint(kind, settings, enabled) {
    if (kind === 'allDone' || kind === 'recovered') return t(kind + 'Hint');
    if (kind !== 'stalled' && kind !== 'timeout') return '';
    const duration = kind === 'stalled' ? settings.idleMinutes : settings.repeatSeconds;
    if (!duration) return t(kind + (enabled ? 'Off' : 'Default'));
    return t(kind + 'Active').replace('{value}', duration);
}

function updateChannels(row, rule, settings) {
    const button = row.querySelector('.channelOptions');
    button.classList.toggle('customized', rule.voice != null || rule.desktop != null);
    for (const select of row.querySelectorAll('[data-field]')) {
        const field = select.dataset.field;
        const inherited = t('useGlobal') + ' · ' + t(settings[field] ? 'channelOn' : 'channelOff');
        const selected = rule[field] == null ? '' : rule[field] ? 'on' : 'off';
        setOptions(select, [['', inherited], ['on', t('channelOn')], ['off', t('channelOff')]], selected);
    }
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
    projectPath = scope;
    byId('project').hidden = !project;
    if (changedScope && testOutput === 'projectResult') {
        testStatus = undefined;
        byId('projectResult').textContent = '';
    }
    for (const field of ['displayName', 'spokenName']) syncText(field, project?.[field] || '', changedScope);
    if (project) {
        byId('color').value = project.color || '#65e5bd';
        byId('displayName').placeholder = scope.startsWith('ssh:') ? project.label || 'SSH' : scope.split(/[\\/]/).filter(Boolean).pop() || scope;
        previewNames();
        const muted = project.muteUntil > Date.now();
        byId('projectMuteStatus').textContent = muted ? t('projectMuted') + ' ' + clock(project.muteUntil) : t('projectMuteHint');
        byId('projectMute').textContent = t(muted ? 'resume' : 'projectMute');
        byId('projectMute').onclick = () => send('projectMute', { scope, minutes: muted ? 0 : 30 });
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
        const rule = rules[kind];
        const row = byId(kind);
        row.hidden = !rule || (kind === 'allDone' && !!project);
        if (row.hidden) continue;
        const sounds = [...builtins];
        if (!sounds.some(([key]) => key === rule.sound)) sounds.push([rule.sound, rule.sound.split(/[\\/]/).pop()]);
        sounds.push(['custom', t('choose')]);
        const select = row.querySelector('.sound select');
        setOptions(select, sounds, rule.sound);
        select.title = select.selectedOptions[0].text;
        const volume = row.querySelector('[type=range]');
        if (!volume.matches(':active')) {
            volume.value = rule.volume;
            row.querySelector('output').textContent = rule.volume + '%';
        }
        row.querySelector('.play').disabled = rule.volume === 0;
        row.querySelector('.toggle input').checked = rule.enabled;
        row.classList.toggle('inactive', !rule.enabled);
        updateChannels(row, rule, settings);
        const hint = row.querySelector('.eventHint');
        hint.textContent = eventHint(kind, settings, rule.enabled);
        hint.hidden = !hint.textContent;
    }
    for (const group of document.querySelectorAll('.eventGroup')) {
        const rows = group.querySelectorAll('.event:not([hidden])');
        const active = [...rows].filter(row => rules[row.id].enabled).length;
        group.querySelector('.groupCount').textContent = t('groupCount').replace('{active}', active).replace('{total}', rows.length);
    }
}

function updateRules(settings, diagnostics) {
    for (const key of switches) byId(key).checked = settings[key] ?? (key === 'monitor' || key === 'autoRead');
    for (const client of Object.keys(clientNames)) byId('source-' + client).checked = settings.sources?.[client] !== false;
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

function elapsed(start, end) {
    if (!start || !end) return '–';
    const seconds = Math.max(0, Math.floor((end - start) / 1000));
    const hours = Math.floor(seconds / 3600);
    const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
    if (hours) parts.unshift(hours);
    return parts.map(part => String(part).padStart(2, '0')).join(':');
}

function updateTimers() {
    const now = Date.now();
    for (const timer of byId('history').querySelectorAll('[data-start]')) {
        const value = elapsed(Number(timer.dataset.start), now);
        if (timer.textContent !== value) timer.textContent = value;
    }
}

function scheduleTimers() {
    clearInterval(taskTimer);
    if (document.hidden || byId('app').hidden || byId('history').hidden || !byId('history').querySelector('[data-start]')) return;
    updateTimers();
    taskTimer = setInterval(updateTimers, 1000);
}
document.addEventListener('visibilitychange', scheduleTimers);

const monitorLabels = {
    starting: 'starting', off: 'monitorOff', listening: 'listening', error: 'monitorError',
    waiting: 'monitorWaiting', unverified: 'monitorUnverified', format: 'monitorFormat'
};
let liveTasks = [];
let liveMonitor;

function taskAction(action, id) {
    byId(openResult).textContent = '';
    openResult = action === 'openEntry' || action === 'read' ? 'openResult' : 'openLiveResult';
    send(action, id ? { id } : {});
}

function requests(task) {
    return task.pendingCount ?? Number(task.status === 'question' || task.status === 'approval');
}

function isRunning(task) {
    return !task.offline && !task.stale && (task.running ?? task.status === 'running');
}

function liveSummary(tasks, counts) {
    const running = counts?.running ?? tasks.filter(isRunning).length;
    const pending = counts?.pending ?? tasks.reduce((sum, task) => sum + requests(task), 0);
    return t('running') + ' ' + running + ' · ' + t('waiting') + ' ' + pending;
}

function setSourceLine(line, client, details) {
    const name = Object.hasOwn(clientNames, client) && t(clientNames[client]);
    if (name) line.dataset.client = client;
    else delete line.dataset.client;
    line.textContent = [name, ...details].filter(Boolean).join(' · ');
}

function createTaskRow(id) {
    const row = element('div', 'liveRow', '');
    row.dataset.id = id;
    const open = element('button', 'liveTask', '');
    open.onclick = () => taskAction('openTask', id);
    const info = element('span', 'taskInfo', '');
    info.append(element('strong', 'projectName', ''), element('small', 'taskSource', ''));
    open.append(info, element('span', 'taskStatus', ''), element('span', 'elapsed', ''));
    const actions = element('select', 'rowMenu', '');
    actions.onchange = () => {
        const action = actions.value;
        actions.value = '';
        if (action) send('task', { id, action });
    };
    row.append(open, actions);
    return row;
}

function updateTaskRow(row, task, grouped) {
    const [open, menu] = row.children;
    const [info, status, timer] = open.children;
    const project = task.project || t('unspecified');
    const name = task.title || project;
    const source = sources[task.source];
    info.firstElementChild.textContent = (task.pinned ? '★ ' : '') + name;
    const host = task.hostLabel;
    setSourceLine(info.lastElementChild, task.client, [!grouped && task.title && project, !grouped && host,
        !host && source && t(source), task.muted && t('sessionMuted')]);
    if (task.stale && task.lastActivity && !task.offline && !requests(task)) {
        const ago = element('span', 'elapsed', '');
        ago.dataset.start = task.lastActivity;
        const sourceLine = info.lastElementChild;
        sourceLine.append((sourceLine.textContent ? ' · ' : '') + t('activityAgo') + ' ', ago);
    }
    open.className = 'liveTask ' + task.status;
    open.classList.toggle('offline', !!task.offline);
    open.classList.toggle('suspected', !!task.suspected);
    status.title = task.suspected ? t('suspectedHint') : '';
    open.classList.toggle('unread', !!task.unread);
    open.title = [t('openEntry'), host, project, task.title].filter(Boolean).join(' · ');
    row.style.borderLeftColor = /^#[\da-f]{6}$/i.test(task.color) ? task.color : '';
    const pending = requests(task);
    const labels = [];
    if (task.offline) {
        labels.push(t('offline'), t('stale'));
    } else {
        if (isRunning(task) && task.status !== 'running') labels.push(t('running'));
        if (task.reviewing) labels.push(t('reviewing') + (task.reviewing > 1 ? ' ×' + task.reviewing : ''));
        if (task.suspected) labels.push(t('suspected'));
        else if (task.longCommand && !pending && !task.reviewing) labels.push(t('longCommand'));
        else if (task.stale && task.status === 'running') labels.push(t('stale'));
        else if (!task.reviewing || pending) labels.push(t(task.status) + (pending > 1 ? ' ×' + pending : ''));
        if (task.remaining > 0) labels.push(task.remaining + ' ' + t('remaining'));
    }
    status.textContent = labels.join(' · ');
    const waitingSince = pending && task.waitingSince;
    timer.title = waitingSince ? t('waitTime') : t(task.status);
    if (task.offline) {
        delete timer.dataset.start;
        timer.textContent = '–';
    } else if (pending || isRunning(task)) {
        timer.dataset.start = waitingSince || task.startedAt;
    } else {
        delete timer.dataset.start;
        timer.textContent = elapsed(task.startedAt, task.updatedAt);
    }
    menu.setAttribute('aria-label', t('taskMenu') + ' · ' + name);
    menu.title = t('taskMenu');
    setOptions(menu, [
        ['', '•••'], ['pin', t(task.pinned ? 'unpin' : 'pin')], ['rename', t('rename')],
        ...(host ? [] : [task.bound ? ['unbind', t('unbind')] : ['bind', t('bind')]]),
        ...(task.muted ? [['unmute', t('unmute')]] : [['muteTurn', t('muteTurn')], ['mute30', t('mute30')]]),
        ['dismiss', t(task.hidden ? 'restore' : 'dismiss')]
    ], '');
    menu.options[0].disabled = true;
}

function renderLive(holdOrder = false) {
    const list = byId('liveTasks');
    const filter = byId('liveFilter').value;
    const query = byId('searchTasks').value.trim().toLowerCase();
    const grouped = byId('groupTasks').checked;
    const hosts = new Set(liveTasks.map(task => task.hostLabel || ''));
    const select = byId('hostFilter');
    select.hidden = hosts.size < 2;
    const options = [...hosts].sort().map(host => ['host:' + host, host || t('localHost')]);
    const selected = !select.hidden && options.some(([id]) => id === select.value) ? select.value : '';
    setOptions(select, [['', t('allHosts')], ...options], selected);
    const tasks = liveTasks.filter(task => {
        if (!!task.hidden !== (filter === 'hidden')) return false;
        if (selected && selected !== 'host:' + (task.hostLabel || '')) return false;
        if (filter === 'waiting' && !requests(task)) return false;
        if (filter === 'suspected' && !task.suspected) return false;
        if (filter === 'running' && !isRunning(task)) return false;
        return [task.project, task.title, task.hostLabel].some(value => (value || '').toLowerCase().includes(query));
    });
    if (!tasks.length) {
        const status = liveMonitor?.status;
        const setup = !liveTasks.length && status && status !== 'listening';
        const message = setup ? t(monitorLabels[status]) : t(liveTasks.length ? 'noMatch' : 'noLive');
        const empty = element(setup ? 'button' : 'p', 'empty', message);
        if (setup) empty.onclick = () => send('tab', { tab: 'check' });
        list.replaceChildren(empty);
        return;
    }
    // Keep existing tasks in place while hovered. New tasks still join their own group.
    const existing = new Map([...list.children].map(row => [row.dataset.id, row]));
    if (holdOrder && list.matches(':hover')) {
        const order = new Map([...existing.keys()].map((id, index) => [id, index]));
        tasks.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
    }
    const groups = new Map();
    for (const task of tasks) {
        const key = grouped ? JSON.stringify([task.hostLabel, task.projectKey || task.project]) : '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(task);
    }
    let index = 0;
    function place(id, node) {
        existing.delete(id);
        if (list.children[index] !== node) {
            list.insertBefore(node, list.children[index] || null);
        }
        index++;
    }
    for (const [key, group] of groups) {
        if (grouped) {
            const id = 'group:' + key;
            const title = existing.get(id) || element('h3', 'groupName', '');
            title.dataset.id = id;
            const first = group[0];
            title.textContent = [first.hostLabel, first.project || t('unspecified'), group.length].filter(Boolean).join(' · ');
            place(id, title);
        }
        for (const task of group) {
            const row = existing.get(task.id) || createTaskRow(task.id);
            updateTaskRow(row, task, grouped);
            place(task.id, row);
        }
    }
    for (const row of existing.values()) row.remove();
}

function refreshList() {
    renderLive();
    scheduleTimers();
}
byId('searchTasks').oninput = refreshList;
byId('liveFilter').onchange = refreshList;
byId('hostFilter').onchange = refreshList;
byId('groupTasks').onchange = refreshList;
byId('liveTasks').onmouseleave = refreshList;
byId('nextTask').onclick = () => taskAction('nextTask');
byId('backTask').onclick = () => taskAction('backTask');

function triggerLabel(entry) {
    const trigger = entry.trigger || entry.source;
    if (trigger === 'remote') return 'Remote-SSH';
    if (trigger === 'log') return t('logSource');
    if (trigger === 'card') return t('approvalCard');
    if (trigger === 'repeat') return t('repeat');
    if (trigger === 'hook' || trigger === 'notify') return events[entry.event]?.hook;
}

// Keep auto-read rows in place until the user leaves this filter. Removing them
// immediately would pull more unread alerts into view without scrolling.
const viewedHere = new Set();
const viewDeadlines = new Map();
const visibleFraction = 0.6;
let viewTimer;
const viewObserver = new IntersectionObserver(reportViewed, { threshold: visibleFraction });

function canRead() {
    return byId('autoRead').checked && !byId('app').hidden && !byId('history').hidden &&
        byId('error').hidden && !document.hidden && document.hasFocus();
}

function reportViewed(changes = viewObserver.takeRecords()) {
    clearTimeout(viewTimer);
    if (!canRead()) return;
    const now = performance.now();
    for (const change of changes) {
        const id = change.target.dataset.receipt;
        if (change.intersectionRatio < visibleFraction) viewDeadlines.delete(id);
        else if (!viewDeadlines.has(id)) viewDeadlines.set(id, now + 2000);
    }
    const ids = [];
    for (const [id, deadline] of viewDeadlines) {
        if (deadline > now) continue;
        viewDeadlines.delete(id);
        const row = byId('tasks').querySelector('[data-receipt="' + id + '"]');
        if (!row) continue;
        viewObserver.unobserve(row);
        viewedHere.add(id);
        ids.push(id);
    }
    if (ids.length) send('viewed', { ids });
    if (viewDeadlines.size) viewTimer = setTimeout(reportViewed, Math.min(...viewDeadlines.values()) - now);
}

function stopReading() {
    clearTimeout(viewTimer);
    viewObserver.disconnect();
    viewObserver.takeRecords();
    viewDeadlines.clear();
}

function watchUnread(preserve = false) {
    if (preserve !== true || !canRead()) stopReading();
    if (!canRead()) return;
    const rows = byId('tasks').querySelectorAll('[data-receipt]');
    if (preserve === true) {
        // Receipt updates rebuild the DOM. Keep elapsed time only for rows
        // that remain in the filter and are still visible after layout.
        clearTimeout(viewTimer);
        viewObserver.disconnect();
        viewObserver.takeRecords();
        const present = new Set([...rows].map(row => row.dataset.receipt));
        for (const id of viewDeadlines.keys()) if (!present.has(id)) viewDeadlines.delete(id);
    }
    for (const row of rows) {
        // A focus change can make the host reject a read. Retry unread rows on return.
        if (preserve !== true || !viewedHere.has(row.dataset.receipt)) viewObserver.observe(row);
    }
}
window.addEventListener('blur', stopReading);
window.addEventListener('focus', watchUnread);
document.addEventListener('visibilitychange', watchUnread);
byId('autoRead').addEventListener('change', watchUnread);

function historyRow(entry, time, result, task = false) {
    const row = document.createElement('article');
    row.className = 'entry ' + entry.event;
    const info = document.createElement('div');
    info.className = 'entryInfo';
    info.append(element('strong', '', entry.project || t('unspecified')), element('span', '', eventName(entry.event)));
    const source = sources[entry.source];
    const remote = entry.client === 'remote' && (entry.trigger || entry.source) === 'remote';
    const details = [time, !remote && triggerLabel(entry), source && t(source)];
    if (Number.isFinite(entry.durationMs) && entry.durationMs >= 0) {
        details.push((entry.durationMs / 1000).toFixed(1) + ' ' + t('seconds'));
    }
    const line = element('small', '', '');
    setSourceLine(line, entry.client, details);
    info.append(line);
    let reason = Object.hasOwn(text, entry.reason) ? t(entry.reason) : t('skipped');
    if (result === 'processing') reason = t(entry.reviewing ? 'reviewing' : 'processing');
    if (entry.reason === 'error' && Object.values(entry.channels || {}).includes('unknown')) reason = t('channelUnknown');
    const failed = ['partial', 'error', 'audioError'].includes(entry.reason);
    row.append(element('div', 'glyph', events[entry.event]?.symbol || '!'), info);
    if (task) {
        row.classList.toggle('unread', !!entry.unread);
        if (entry.unread && entry.id) row.dataset.receipt = entry.id;
        if (entry.reviewing) {
            info.append(element('span', '', t('reviewing')));
        } else if (entry.pending) {
            const label = element('span', 'pending', t('waiting') + ' · ');
            const timer = element('span', 'elapsed', elapsed(entry.at, Date.now()));
            timer.dataset.start = entry.at;
            label.append(timer);
            info.append(label);
        }
        if (failed) info.append(element('span', 'failed', reason));
        const actions = document.createElement('div');
        actions.className = 'actions';
        for (const action of ['read', 'openEntry']) {
            if (!entry.id || !(action === 'read' ? entry.unread || viewedHere.has(entry.id) : entry.canOpen)) continue;
            const button = element('button', action, t(action));
            if (action === 'read' && !entry.unread) {
                button.disabled = true;
                button.textContent = t('seen');
            } else button.onclick = () => taskAction(action, entry.id);
            actions.append(button);
        }
        if (actions.childElementCount) row.append(actions);
        return row;
    }
    row.append(element('span', failed ? 'failed' : result === 'played' ? 'success' : '', reason));
    if (entry.channels) {
        const channels = document.createElement('div');
        channels.className = 'channels';
        const states = { ok: 'channelOk', off: 'channelOff', error: 'channelError', pending: 'channelPending',
            skipped: 'channelSkipped', fallback: 'channelFallback' };
        const labels = { sound: 'soundLabel', voice: 'voiceLabel', desktop: 'cardLabel' };
        if (entry.channels.flash) labels.flash = 'flashLabel';
        for (const [key, label] of Object.entries(labels)) {
            const state = entry.channels[key];
            const result = t(states[state] || 'channelUnknown');
            channels.append(element('span', state === 'error' ? 'failed' : '', t(label) + ' · ' + result));
        }
        row.append(channels);
    }
    return row;
}

function renderHistory() {
    for (const id of viewedHere) if (!entries.some(entry => entry.id === id)) viewedHere.delete(id);
    const log = byId('log');
    log.replaceChildren();
    const tasks = byId('tasks');
    tasks.replaceChildren();
    const taskCounts = { all: 0, unread: 0, pending: 0 };
    const counts = { all: entries.length, played: 0, skipped: 0, processing: 0 };
    byId('lastAlert').hidden = !entries.length;
    byId('lastDelivery').replaceChildren();
    const timeFormat = new Intl.DateTimeFormat(document.documentElement.lang, {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    for (const entry of entries) {
        const played = ['played', 'repeat', 'partial'].includes(entry.reason);
        // A worker can be queued before its channel receipts arrive.
        const processing = entry.reviewing || played && Object.values(entry.channels || {}).includes('pending');
        const result = processing ? 'processing' : played ? 'played' : 'skipped';
        const time = timeFormat.format(entry.at);
        if (entry === entries[0]) byId('lastDelivery').append(historyRow(entry, time, result));
        counts[result]++;
        const retained = viewedHere.has(entry.id);
        if (!entry.cancelledBeforeDelivery && (entry.event === 'failed' || entry.pending || entry.unread || retained ||
            played || ['merged', 'error', 'audioError', 'resolved'].includes(entry.reason))) {
            taskCounts.all++;
            if (entry.unread) taskCounts.unread++;
            if (entry.pending) taskCounts.pending++;
            if (taskFilter === 'all' || entry[taskFilter] || taskFilter === 'unread' && retained) {
                tasks.append(historyRow(entry, time, result, true));
            }
        }
        if (filter !== 'all' && filter !== result) continue;
        log.append(historyRow(entry, time, result));
    }
    for (const item of byId('taskStats').querySelectorAll('button')) {
        item.setAttribute('aria-pressed', item.dataset.task === taskFilter);
        item.querySelector('strong').textContent = taskCounts[item.dataset.task];
    }
    byId('readAll').disabled = !taskCounts.unread;
    if (!tasks.childElementCount) tasks.textContent = t('noTasks');
    for (const item of byId('stats').querySelectorAll('button')) {
        item.setAttribute('aria-pressed', item.dataset.filter === filter);
        item.querySelector('strong').textContent = counts[item.dataset.filter];
    }
    byId('clear').disabled = !entries.length;
    if (!log.childElementCount) log.textContent = t('empty');
    watchUnread(true);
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
    byId('integrationTitle').textContent = t(remote ? 'localConnection' : 'connection');
    if (!remote) return;
    byId('remoteTitle').textContent = remote.host || 'Remote-SSH';
    const { status, reason, approval, transport } = remote;
    const transportLabel = transport === 'embedded' ? 'remoteEmbedded' :
        transport === 'legacy' ? 'remoteLegacy' : 'remoteMonitor';
    byId('remoteTransport').textContent = issue?.title || t(transportLabel);
    const indicator = byId('remoteStatus');
    const active = ['listening', 'waiting', 'format', 'unverified'].includes(status) || remote.partial === true;
    const [major, minor] = (remote.version || '').split('.').map(Number);
    indicator.textContent = t(remoteLabels[status] || 'remoteMissing');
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
        const supported = transport === 'embedded' || major > 1 || (major === 1 && minor >= 3);
        appendRow(events, [t('suspected'), t(supported ? 'suspectedSource' : 'upgradeSuspected')], '');
    }
    byId('remoteHooks').hidden = !active;
    const installed = approval === 'installed' || approval === 'verified';
    const label = remote.approvalTrust ? hookLabel(remote.approvalTrust) : remoteApprovals[approval] || 'review';
    const supportsTrust = remote.supportsConsent === true;
    let hookHint;
    if (!installed) hookHint = t('hookRequires') + (supportsTrust && approval === 'off' ? ' ' + t('trustLater') : '');
    else if (!remote.approvalTrust) hookHint = t('remoteTrust');
    else if (label === 'review') hookHint = t('remoteQueryFailed');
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

function renderCheck({ remote, connection, busy, trust, diagnostics, workspace, monitor, settings, issues = [], focusIssue }) {
    const byTarget = new Map(issues.map(item => [item.target, item]));
    const remoteOff = settings.sources?.remote === false;
    if (remoteOff && remote) {
        renderRemote({ host: remote.host, status: 'off' });
        byId('remoteHint').textContent = t('remoteSourceOff');
        byId('remoteResult').textContent = '';
    } else {
        renderRemote(remote, byTarget.get('remoteMonitor'));
    }
    byId('reloadNotice').hidden = !connection.reloadPending && (remoteOff || !remote?.reloadPending);
    const monitorStatus = byId('monitorStatus');
    const status = monitor?.status || 'starting';
    monitorStatus.textContent = t(monitorLabels[status]);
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
        if (pendingTest) {
            pendingTest = undefined;
            for (const button of document.querySelectorAll('[data-channel]')) button.disabled = false;
        } else {
            testOutput = data.scope ? 'projectResult' : 'voiceResult';
        }
        testStatus = 'saveFailed';
        byId(testOutput).textContent = t(testStatus);
        return;
    }
    if (data.type === 'replayResult') {
        byId('replay').disabled = false;
        byId('scenario').disabled = false;
        byId('replayResult').textContent = data.message;
        return;
    }
    if (data.type === 'testResult' && data.result === 'openFailed') {
        byId(openResult).textContent = t('openFailed');
        return;
    }
    if (data.type === 'testResult') {
        testStatus = data.result;
        byId(testOutput).textContent = t(testStatus);
        for (const item of document.querySelectorAll('[data-channel]')) item.disabled = false;
        return;
    }
    if (data.type === 'played') {
        activePreview = undefined;
        byId(data.kind).querySelector('.play').classList.remove('playing');
        return;
    }
    byId('error').hidden = data.type !== 'fault';
    byId('openSettingsFile').hidden = data.type !== 'fault';
    if (data.type === 'fault') {
        byId('setupBanner').hidden = true;
        byId('issueCount').hidden = true;
        byId('error').textContent = data.message;
        byId('openSettingsFile').textContent = data.language === 'en' ? 'Open settings.json' : '打开 settings.json';
        stopReading();
        lastHistory = undefined;
        return;
    }
    if (data.type !== 'state') return;
    const { settings, tab, scope } = data;
    localize(settings.language || 'zh');
    const summary = liveSummary(data.tasks || [], data.counts);
    const wasPresenting = !byId('presenter').hidden;
    byId('app').hidden = !!settings.presentation;
    byId('presenter').hidden = !settings.presentation;
    if (tab !== 'history' || settings.presentation) {
        lastHistory = undefined;
        viewedHere.clear();
        stopReading();
    }
    if (settings.presentation) {
        for (const button of document.querySelectorAll('[data-remote]')) button.disabled = false;
        if (byId('moreOptions').matches(':popover-open')) byId('moreOptions').hidePopover();
        byId('privateCounts').textContent = summary;
        byId('presentationEnd').textContent = settings.presentationUntil
            ? t('presentationEnd').replace('{time}', clock(settings.presentationUntil)) : '';
        if (!wasPresenting) byId('exitPresentation').focus();
        clearInterval(taskTimer);
        pendingTest = undefined;
        for (const button of document.querySelectorAll('[data-channel]')) button.disabled = false;
        return;
    }
    if (wasPresenting) byId('more').focus();
    if (testStatus) byId(testOutput).textContent = t(testStatus);
    for (const button of document.querySelectorAll('[data-tab]')) {
        const active = button.dataset.tab === tab;
        button.setAttribute('aria-pressed', active);
        byId(button.dataset.tab).hidden = !active;
    }
    const muted = settings.muteUntil > Date.now();
    const mode = settings.mode || 'normal';
    const issues = data.issues || [];
    const issue = issues[0];
    renderSetupBanner(issues, tab);
    byId('enabled').checked = settings.enabled;
    byId('state').textContent = !settings.enabled ? t('off') :
        muted ? t('until') + ' ' + clock(settings.muteUntil) : issue ? t('setup') :
        mode === 'normal' ? t('on') : t(mode + 'Mode');
    if (issue && settings.enabled && !muted) byId('state').dataset.severity = issue.severity;
    else delete byId('state').dataset.severity;
    byId('state').classList.toggle('on', settings.enabled && !muted && mode !== 'silent' && !issue);
    const host = byId('host');
    host.hidden = !data.remote || tab === 'check' || issue?.target === 'remoteMonitor' || issue?.target === 'remoteHooks';
    const remoteOff = settings.sources?.remote === false;
    if (data.remote) {
        const status = remoteOff ? 'off' : data.remote.status;
        host.textContent = [data.remote.host || 'Remote-SSH', t(remoteLabels[status] || 'remoteMissing')].join(' · ');
        host.title = t('check') + ' · ' + host.textContent;
    }
    const setupApproval = data.remote ? data.remote.approval === 'off' || needsTrust(data.remote.approvalTrust) || data.remote.reloadPending
        : data.connection.optional || needsTrust(data.trust?.approval) || data.connection.reloadPending;
    byId('setupApproval').hidden = !setupApproval || (data.remote ? remoteOff : ['vscode', 'desktop', 'cli'].every(client => settings.sources?.[client] === false));
    byId('mute').value = '';
    byId('mute').options[0].textContent = t(muted ? 'muted' : 'mute');
    if (tab === 'sounds' || pendingEdits.size) updateSounds(settings, scope);
    updateRules(settings, data.diagnostics);
    if (tab === 'check') renderCheck(data);
    if (tab === 'history') {
        liveTasks = data.tasks || [];
        liveMonitor = data.monitor;
        byId('liveCounts').textContent = summary;
        byId('nextTask').disabled = !liveTasks.some(task => !task.hidden && !task.offline && requests(task));
        renderLive(true);
        entries = (data.entries || []).map(entry => {
            if (entry.event !== 'approval' || !entry.pending) return entry;
            const reviewing = entry.reviewing ?? (entry.at + settings.approvalDelay * 1000 > Date.now());
            return reviewing ? { ...entry, reviewing, pending: false } : entry;
        });
        const revision = language + byId('autoRead').checked + JSON.stringify(entries);
        if (revision !== lastHistory) renderHistory();
        lastHistory = revision;
    }
    scheduleTimers();
    if (pendingTest && !pendingEdits.size) {
        send('testChannel', pendingTest);
        pendingTest = undefined;
    }
});

for (const button of document.querySelectorAll('[data-channel]')) {
    button.onclick = () => {
        for (const item of document.querySelectorAll('[data-channel]')) item.disabled = true;
        const { channel, kind } = button.dataset;
        byId(testOutput).textContent = '';
        testOutput = button.closest('#project') ? 'projectResult' : button.closest('#voiceOptions') ? 'voiceResult' : 'testResult';
        testStatus = { desktop: 'cardRunning', voice: 'speechRunning', all: 'allRunning' }[channel];
        byId(testOutput).textContent = t(testStatus);
        if (!pendingEdits.size) return send('testChannel', { channel, kind });
        const test = { channel, kind };
        pendingTest = test;
        setTimeout(() => {
            if (pendingTest !== test) return;
            pendingTest = undefined;
            pendingEdits.clear();
            testStatus = 'saveTimeout';
            byId(testOutput).textContent = t(testStatus);
            for (const item of document.querySelectorAll('[data-channel]')) item.disabled = false;
        }, 4000);
    };
}
for (const button of document.querySelectorAll('[data-tab]')) {
    button.onclick = () => {
        if (button.dataset.tab !== 'history') stopReading();
        send('tab', { tab: button.dataset.tab });
    };
}
for (const button of document.querySelectorAll('[data-filter]')) {
    button.onclick = () => {
        filter = button.dataset.filter;
        renderHistory();
    };
}
for (const button of document.querySelectorAll('[data-task]')) {
    button.onclick = () => {
        viewedHere.clear();
        stopReading();
        taskFilter = button.dataset.task;
        renderHistory();
        scheduleTimers();
    };
}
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
for (const client of Object.keys(clientNames)) {
    const control = byId('source-' + client);
    control.onchange = () => send('policy', { field: 'sources', client, value: control.checked });
}
byId('mute').onchange = event => send('mute', { minutes: Number(event.target.value) });
byId('enabled').onchange = event => send('enabled', { value: event.target.checked });
byId('scope').onchange = event => send('scope', { value: event.target.value });
onScopedEdit(byId('theme'), scope => send('theme', { scope, value: byId('theme').value }));
byId('refresh').onclick = () => send('check');
byId('openSettingsFile').onclick = () => send('openSettingsFile');
byId('reviewIssue').onclick = () => {
    stopReading();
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
onScopedEdit(byId('color'), scope => send('project', { scope, field: 'color', value: byId('color').value }));
byId('moreOptions').onbeforetoggle = event => {
    if (event.newState === 'open') byId('presentationMinutes').value = '0';
};
byId('presentation').onclick = () => {
    stopReading();
    send('policy', { field: 'presentation', value: true, minutes: Number(byId('presentationMinutes').value) });
};
byId('exitPresentation').onclick = () => send('policy', { field: 'presentation', value: false });
byId('scenario').onchange = () => { byId('replayResult').textContent = t('replayHint'); };
byId('replay').onclick = () => {
    byId('replay').disabled = true;
    byId('scenario').disabled = true;
    byId('replayResult').textContent = t('checking');
    send('replay', { scenario: byId('scenario').value });
};
byId('setupApproval').onclick = () => send('tab', { tab: 'check' });
for (const id of ['reset', 'import', 'export']) onScopedEdit(byId(id), scope => send(id, { scope }));
for (const id of ['install', 'uninstall', 'trustHook', 'revokeHook', 'reloadWindow', 'clear', 'readAll', 'exportDiagnostics']) {
    byId(id).onclick = () => {
        if (id === 'readAll' || id === 'clear') viewedHere.clear();
        send(id);
    };
}
send('ready');

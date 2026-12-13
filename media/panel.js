const vscode = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const send = (type, args = {}) => vscode.postMessage({ type, ...args });
const events = {
    complete: { hook: 'notify', symbol: '✓' },
    approval: { hook: 'PermissionRequest', symbol: '◇' },
    question: { hook: 'PreToolUse', symbol: '?' }
};
const themes = {
    original: ['complete', 'approval'],
    wood: ['wood', 'wood-pair'],
    glass: ['glass', 'glass-pair']
};
const text = {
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
    channelOk: ['成功', 'OK'],
    channelError: ['失败', 'Failed'],
    channelOff: ['关闭', 'Off'],
    channelPending: ['处理中', 'In progress'],
    channelUnknown: ['未确认', 'Unconfirmed'],
    theme: ['声音主题', 'Sound theme'],
    original: ['经典清铃', 'Classic'],
    wood: ['木琴', 'Marimba'],
    glass: ['玻璃风铃', 'Glass chimes'],
    mixed: ['自定义', 'Custom'],
    import: ['导入', 'Import'],
    export: ['导出', 'Export'],
    complete: ['主任务完成', 'Turn complete'],
    approval: ['等待审批', 'Approval'],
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
    ring: ['响铃', 'Play chime'],
    cardOptions: ['卡片大小和显示方式', 'Card size and behavior'],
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
    projectHint: ['设置仅应用于所选项目及其子目录。嵌套项目优先使用自己的设置。', 'These settings apply to this folder and its subfolders. Nested projects use their own settings.'],
    wav: ['支持 3 秒以内的 16 位 PCM WAV 文件。更改自动保存。', 'Choose a 16-bit PCM WAV up to 3 seconds long. Changes save automatically.'],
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
    mergeHint: ['短时间内完成多项任务时合并提醒。', 'Group alerts when several tasks finish close together.'],
    focusQuiet: ['前台免打扰', 'Quiet while focused'],
    focusHint: ['项目窗口在前台时暂停完成提醒。', 'Skip completion alerts when the project window is in front.'],
    focusWait: ['同时暂停审批和回复提醒', 'Also silence approvals and questions'],
    minSeconds: ['短任务静音', 'Skip short turns'],
    shortHint: ['耗时少于设定秒数时跳过完成提醒。设为 0 可关闭，最长 300 秒。', 'Skip completion alerts for turns shorter than this. Set to 0 to disable, up to 300 seconds.'],
    seconds: ['秒', 'sec'],
    repeatSeconds: ['再次提醒', 'Remind me again'],
    repeatHint: ['到时若确认仍在等待审批或回复，再提醒一次。', 'Send one more alert if an approval or answer is still pending.'],
    noRepeat: ['关闭', 'Off'],
    desktop: ['桌面通知', 'Desktop alerts'],
    desktopHint: ['点击 Windows 通知，返回对应的项目窗口。', 'Click a Windows notification to return to the project window.'],
    recent: ['最近任务', 'Recent tasks'],
    tasksFilter: ['按任务状态筛选', 'Filter by task status'],
    allTasks: ['全部任务', 'All tasks'],
    waiting: ['待处理', 'Pending'],
    unread: ['未读', 'Unread'],
    read: ['标为已读', 'Mark read'],
    readAll: ['全部已读', 'Mark all read'],
    openEntry: ['前往项目', 'Go to project'],
    openFailed: ['未找到可切换的项目窗口。', 'Could not switch to the project window.'],
    logTitle: ['诊断记录', 'Diagnostic log'],
    merged: ['已合并', 'Grouped'],
    expired: ['已过期', 'Expired'],
    resolved: ['已处理', 'Resolved'],
    invalid: ['事件无效', 'Invalid event'],
    quiet: ['免打扰', 'Quiet mode'],
    noTasks: ['暂无符合条件的任务', 'No matching tasks'],
    clear: ['清空记录', 'Clear history'],
    all: ['全部事件', 'Total'],
    played: ['已播放', 'Played'],
    skipped: ['未播放', 'Skipped'],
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
    refresh: ['重新检测', 'Check again'],
    checking: ['检测中…', 'Checking…'],
    available: ['可用', 'Available'],
    unavailable: ['不可用', 'Unavailable'],
    missing: ['缺少运行文件', 'Missing files'],
    installed: ['已接入', 'Connected'],
    disconnected: ['未接入', 'Not connected'],
    review: ['需核对信任', 'Review trust'],
    untrusted: ['待信任', 'Awaiting trust'],
    modified: ['待重新信任', 'Review changes'],
    trusted: ['已信任', 'Trusted'],
    hookOff: ['已停用', 'Disabled'],
    trustHint: ['请在 Codex 的「设置 → Hooks」中核对并信任本扩展的命令。', 'Review and trust the Chime commands in Codex under Settings → Hooks.'],
    update: ['更新运行文件', 'Update runtime'],
    install: ['一键接入', 'Connect Codex'],
    uninstall: ['撤销接入', 'Disconnect'],
    environment: ['运行环境', 'Runtime'],
    testDesktop: ['测试桌面通知', 'Test desktop alert'],
    testSpeech: ['试听语音', 'Test voice'],
    testAll: ['完整测试', 'Test all channels'],
    allRunning: ['正在测试铃声、语音和桌面卡片…', 'Testing sound, speech and desktop card…'],
    allDone: ['完整测试已结束。', 'Channel test finished.'],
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
    activated: ['已返回项目窗口。', 'The project window is in front.'],
    dismissed: ['卡片已关闭。再次测试时可点击卡片检查窗口跳转。', 'Card dismissed. Click the card during a test to check window switching.'],
    noTarget: ['已显示卡片，但无法定位或切换到唯一的项目窗口。', 'Card shown. A unique project window could not be activated.'],
    speechDone: ['测试语音播放结束。', 'Voice test finished.'],
    speechFailure: ['语音测试失败，请检查当前语言的 Windows 语音包。', 'Check the installed Windows voice for this language.'],
    cardFailure: ['桌面通知测试失败，请检查 PowerShell 和运行文件。', 'Desktop test failed. Check PowerShell and the installed player.'],
    needsRuntime: ['请先接入 Codex 或更新运行文件。', 'Connect Codex or update the player first.'],
    partial: ['部分渠道失败', 'Partial delivery'],
    audioError: ['铃声播放失败', 'Sound failed'],
    soundsCheck: ['音效文件', 'Sound files'],
    broken: ['缺少文件', 'Missing files'],
    runtime: ['运行脚本', 'Runtime script']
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
const t = key => text[key][language === 'en' ? 1 : 0];
const modes = ['normal', 'office', 'meeting', 'focus', 'silent'];
const templates = ['voiceComplete', 'voiceApproval', 'voiceQuestion'];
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
    const minute = value => value + (language === 'en' ? ' min' : ' 分钟');
    setOptions(byId('mute'), [
        ['', t('mute')], ['15', minute(15)], ['30', minute(30)], ['60', minute(60)], ['0', t('resume')]
    ], '');
    setOptions(byId('repeatSeconds'), [
        ['0', t('noRepeat')], ['30', '30 ' + t('seconds')], ['60', minute(1)], ['120', minute(2)], ['300', minute(5)]
    ], '0');
    for (const kind of Object.keys(events)) {
        const row = byId(kind);
        row.querySelector('h2').textContent = t(kind);
        row.querySelector('select').setAttribute('aria-label', t(kind) + ' · ' + t('sounds'));
        row.querySelector('[type=range]').setAttribute('aria-label', t(kind) + ' · ' + t('volume'));
        row.querySelector('.toggle input').setAttribute('aria-label', t(kind) + ' · ' + t('alert'));
        row.querySelector('.ring input').setAttribute('aria-label', t(kind) + ' · ' + t('ring'));
        row.querySelector('.play').setAttribute('aria-label', t('preview') + ' · ' + t(kind));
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

function createRow(kind, symbol) {
    const row = byId('eventRow').content.firstElementChild.cloneNode(true);
    row.id = kind;
    row.querySelector('.glyph').textContent = symbol;
    const sendEdit = (field, value) => send('event', { kind, field, value });
    const sound = row.querySelector('select');
    const volume = row.querySelector('[type=range]');
    const enabled = row.querySelector('.toggle input');
    const ring = row.querySelector('.ring input');
    const play = row.querySelector('button');
    sound.onchange = () => sendEdit('sound', sound.value);
    enabled.onchange = () => sendEdit('enabled', enabled.checked);
    ring.onchange = () => sendEdit('ring', ring.checked);
    volume.oninput = () => { row.querySelector('output').textContent = volume.value + '%'; };
    volume.onchange = () => sendEdit('volume', Number(volume.value));
    play.onclick = () => {
        if (activePreview) return;
        activePreview = kind;
        play.classList.add('playing');
        send('preview', { kind });
    };
    byId('rows').append(row);
}
for (const [kind, event] of Object.entries(events)) createRow(kind, event.symbol);

function updateSounds(settings, scope) {
    const projects = settings.projects.map(p => [p.path, p.displayName ? p.displayName + ' · ' + p.path : p.path]);
    setOptions(byId('scope'), [['', t('global')], ...projects, ['add', t('add')]], scope);
    byId('scope').title = scope || t('global');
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
        byId('displayName').placeholder = scope.split(/[\\/]/).filter(Boolean).pop() || scope;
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
    for (const [kind, rule] of Object.entries(rules)) {
        const row = byId(kind);
        const sounds = Object.entries(themes).flatMap(([key, [single, pair]]) => [
            [single, t(key) + ' · ' + t('single')], [pair, t(key) + ' · ' + t('pair')]
        ]);
        if (!sounds.some(([key]) => key === rule.sound)) sounds.push([rule.sound, rule.sound.split(/[\\/]/).pop()]);
        sounds.push(['custom', t('choose')]);
        const select = row.querySelector('select');
        setOptions(select, sounds, rule.sound);
        select.title = select.selectedOptions[0].text;
        const volume = row.querySelector('[type=range]');
        if (!volume.matches(':active')) {
            volume.value = rule.volume;
            row.querySelector('output').textContent = rule.volume + '%';
        }
        row.querySelector('.play').disabled = rule.volume === 0;
        row.querySelector('.toggle input').checked = rule.enabled;
        row.querySelector('.ring input').checked = rule.ring !== false;
        row.classList.toggle('inactive', !rule.enabled);
    }
}

function updateRules(settings, diagnostics) {
    for (const key of ['desktop', 'focusQuiet', 'voice', 'focusWait', 'followDnd', 'mergeComplete', 'showSummary', 'keepWaiting']) {
        byId(key).checked = settings[key] || false;
    }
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
    byId('repeatSeconds').value = settings.repeatSeconds || 0;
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

function historyRow(entry, time, played, task = false) {
    const row = document.createElement('article');
    row.className = 'entry ' + entry.event;
    const info = document.createElement('div');
    info.className = 'entryInfo';
    info.append(element('strong', '', entry.project || t('unspecified')), element('span', '', t(entry.event)));
    const source = { workspace: 'sourceWorkspace', multi: 'sourceMulti', session: 'sourceSession' }[entry.source];
    const details = [time, source && t(source)];
    if (Number.isFinite(entry.durationMs) && entry.durationMs >= 0) {
        details.push((entry.durationMs / 1000).toFixed(1) + ' ' + t('seconds'));
    }
    info.append(element('small', '', details.filter(Boolean).join(' · ')));
    const reason = Object.hasOwn(text, entry.reason) ? t(entry.reason) : t('skipped');
    const failed = ['partial', 'error', 'audioError'].includes(entry.reason);
    row.append(element('div', 'glyph', events[entry.event].symbol), info);
    if (task) {
        row.classList.toggle('unread', !!entry.unread);
        if (entry.pending) {
            const minutes = Math.max(0, Math.floor((Date.now() - entry.at) / 60000));
            const en = document.documentElement.lang === 'en';
            const elapsed = minutes ? minutes + (en ? ' min' : ' 分钟') : (en ? '<1 min' : '不足 1 分钟');
            info.append(element('span', 'pending', t('waiting') + ' · ' + elapsed));
        }
        if (failed) info.append(element('span', 'failed', reason));
        const actions = document.createElement('div');
        actions.className = 'actions';
        for (const action of ['read', 'openEntry']) {
            if (!entry.id || !(action === 'read' ? entry.unread : entry.canOpen)) continue;
            const button = element('button', action, t(action));
            button.onclick = () => {
                byId('openResult').textContent = '';
                send(action, { id: entry.id });
            };
            actions.append(button);
        }
        if (actions.childElementCount) row.append(actions);
        return row;
    }
    row.append(element('span', failed ? 'failed' : played ? 'success' : '', reason));
    if (entry.channels) {
        const channels = document.createElement('div');
        channels.className = 'channels';
        const states = { ok: 'channelOk', off: 'channelOff', error: 'channelError', pending: 'channelPending' };
        for (const [key, label] of [['sound', 'soundLabel'], ['voice', 'voiceLabel'], ['desktop', 'cardLabel']]) {
            const state = entry.channels[key];
            const result = t(states[state] || 'channelUnknown');
            channels.append(element('span', state === 'error' ? 'failed' : '', t(label) + ' · ' + result));
        }
        row.append(channels);
    }
    return row;
}

function renderHistory() {
    const log = byId('log');
    log.replaceChildren();
    const tasks = byId('tasks');
    tasks.replaceChildren();
    const taskCounts = { all: 0, unread: 0, pending: 0 };
    const counts = { all: entries.length, played: 0, skipped: 0 };
    const timeFormat = new Intl.DateTimeFormat(document.documentElement.lang, {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    for (const entry of entries) {
        const played = ['played', 'repeat', 'partial'].includes(entry.reason);
        const result = played ? 'played' : 'skipped';
        counts[result]++;
        if (entry.pending || entry.unread || played || ['merged', 'error', 'audioError', 'resolved'].includes(entry.reason)) {
            taskCounts.all++;
            if (entry.unread) taskCounts.unread++;
            if (entry.pending) taskCounts.pending++;
            if (taskFilter === 'all' || entry[taskFilter]) {
                tasks.append(historyRow(entry, timeFormat.format(entry.at), played, true));
            }
        }
        if (filter !== 'all' && filter !== result) continue;
        log.append(historyRow(entry, timeFormat.format(entry.at), played));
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
}

function renderCheck({ connection, busy, trust, diagnostics, workspace }) {
    const workspaceName = workspace?.name || workspace?.roots?.[0] || t('noFolder');
    byId('workspace').textContent = workspace ? [t('workspace'), workspaceName,
        t(workspace.focused ? 'foreground' : 'background')].join(' · ') : '';
    byId('workspace').title = workspace?.roots?.join('\n') || '';
    const results = byId('results');
    results.replaceChildren();
    for (const [kind, { hook }] of Object.entries(events)) {
        let status = 'disconnected';
        if (connection[kind]) {
            if (!connection.script) status = 'missing';
            else if (kind === 'complete') status = 'installed';
            else if (busy) status = 'checking';
            else if (trust[kind] === 'disabled') status = 'hookOff';
            else if (['trusted', 'untrusted', 'modified'].includes(trust[kind])) status = trust[kind];
            else status = 'review';
        }
        const ok = ['installed', 'trusted'].includes(status);
        appendRow(results, [t(kind), hook, t(status)], ok ? 'ok' : 'warning');
    }
    const needsTrust = !busy && ['approval', 'question'].some(k => connection[k] && trust[k] !== 'trusted');
    byId('notice').textContent = [connection.issue, needsTrust && t('trustHint')].filter(Boolean).join('\n');
    byId('install').hidden = !connection.issue;
    byId('install').textContent = t(connection.needsUpdate ? 'update' : 'install');
    byId('uninstall').hidden = !connection.managed;
    byId('refresh').disabled = busy;
    byId('refresh').textContent = t(busy ? 'checking' : 'refresh');
    byId('diagnostics').hidden = !diagnostics && !connection.runtimeScript;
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
        const eventLabel = lastEvent && [clock(lastEvent.at), lastEvent.project, t(lastEvent.event)].filter(Boolean).join(' · ');
        const errorLabel = lastError && [clock(lastError.at), Object.hasOwn(text, lastError.reason) ? t(lastError.reason) : lastError.reason].join(' · ');
        appendRow(env, [t('lastEvent'), eventLabel || t('none')], 'details');
        appendRow(env, [t('lastError'), errorLabel || t('none')], lastError ? 'details warning' : 'details');
    }
    env.hidden = !diagnostics;
    byId('runtime').textContent = connection.runtimeScript ? t('runtime') + ' · ' + connection.runtimeScript : '';
}

window.addEventListener('message', ({ data }) => {
    if (data.type === 'testResult' && data.result === 'openFailed') {
        byId('openResult').textContent = t('openFailed');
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
    if (data.type === 'fault') {
        byId('error').textContent = data.message;
        return;
    }
    if (data.type !== 'state') return;
    const { settings, tab, scope } = data;
    localize(settings.language || 'zh');
    if (testStatus) byId(testOutput).textContent = t(testStatus);
    for (const button of document.querySelectorAll('[data-tab]')) {
        const active = button.dataset.tab === tab;
        button.setAttribute('aria-pressed', active);
        byId(button.dataset.tab).hidden = !active;
    }
    const muted = settings.muteUntil > Date.now();
    const mode = settings.mode || 'normal';
    byId('enabled').checked = settings.enabled;
    byId('state').textContent = !settings.enabled ? t('off') :
        muted ? t('until') + ' ' + clock(settings.muteUntil) : data.connection.issue ? t('setup') :
        mode === 'normal' ? t('on') : t(mode + 'Mode');
    byId('state').classList.toggle('on', settings.enabled && !muted && mode !== 'silent' && !data.connection.issue);
    byId('mute').value = '';
    byId('mute').options[0].textContent = t(muted ? 'muted' : 'mute');
    updateSounds(settings, scope);
    updateRules(settings, data.diagnostics);
    if (tab === 'check') renderCheck(data);
    if (tab === 'history') {
        entries = data.entries;
        renderHistory();
    }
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
    button.onclick = () => send('tab', { tab: button.dataset.tab });
}
for (const button of document.querySelectorAll('[data-filter]')) {
    button.onclick = () => {
        filter = button.dataset.filter;
        renderHistory();
    };
}
for (const button of document.querySelectorAll('[data-task]')) {
    button.onclick = () => {
        taskFilter = button.dataset.task;
        renderHistory();
    };
}
for (const field of ['language', 'voice', 'desktop', 'focusQuiet', 'minSeconds', 'repeatSeconds',
    'mode', 'focusWait', 'followDnd', 'mergeComplete', 'quietStart', 'quietEnd',
    'voiceName', 'voiceRate', 'voiceVolume', ...templates, 'cardWidth', 'cardSeconds', 'keepWaiting', 'showSummary']) {
    const control = byId(field);
    if (control.type === 'range') control.oninput = () => updateVoiceLevel(control);
    control.onchange = () => {
        let value = control.value;
        if (control.type === 'checkbox') value = control.checked;
        if (field === 'repeatSeconds') value = Number(value);
        if (control.type === 'number' || control.type === 'range') {
            value = Math.min(Number(control.max), Math.max(Number(control.min), Math.round(Number(value))));
            control.value = value;
        }
        if (templates.includes(field)) value = value.trim();
        if (field.startsWith('voice') && field !== 'voice') pendingEdits.set(field, value);
        send('policy', { field, value });
    };
}
byId('mute').onchange = event => send('mute', { minutes: Number(event.target.value) });
byId('enabled').onchange = event => send('enabled', { value: event.target.checked });
byId('scope').onchange = event => send('scope', { value: event.target.value });
byId('theme').onchange = event => send('theme', { value: event.target.value });
byId('refresh').onclick = () => send('check');
for (const id of ['reset', 'install', 'uninstall', 'clear', 'readAll', 'import', 'export', 'exportDiagnostics']) byId(id).onclick = () => send(id);
send('ready');

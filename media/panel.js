const vscode = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const send = (type, args = {}) => vscode.postMessage({ type, ...args });
const events = {
    complete: ['主任务完成', 'notify', '✓'],
    approval: ['等待审批', 'PermissionRequest', '◇'],
    question: ['等待回复', 'PreToolUse', '?']
};
const reasons = {
    played: '已播放', child: '子任务静音', unknown: '来源未确认', muted: '临时静音',
    disabled: '提醒已关闭', duplicate: '重复事件', error: '播放失败', silent: '音量为零'
};
const trustLabels = { trusted: '已信任', disabled: '已停用', untrusted: '待信任', modified: '待重新信任' };
let entries = [];
let activePreview;

function setOptions(select, options, selected) {
    select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    select.value = selected;
}

function createRow(kind, name, symbol) {
    const row = byId('eventRow').content.firstElementChild.cloneNode(true);
    row.id = kind;
    row.querySelector('.glyph').textContent = symbol;
    row.querySelector('h2').textContent = name;
    const sendEdit = (field, value) => send('event', { kind, field, value });
    const sound = row.querySelector('select');
    const volume = row.querySelector('[type=range]');
    const enabled = row.querySelector('[type=checkbox]');
    const play = row.querySelector('button');
    sound.setAttribute('aria-label', name + '的声音');
    volume.setAttribute('aria-label', name + '的音量');
    enabled.setAttribute('aria-label', '启用' + name + '提醒');
    play.setAttribute('aria-label', '试听' + name);
    sound.onchange = () => sendEdit('sound', sound.value);
    enabled.onchange = () => sendEdit('enabled', enabled.checked);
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
for (const [kind, [name, , symbol]] of Object.entries(events)) createRow(kind, name, symbol);

function updateSounds(settings, scope) {
    const options = [['', '全局默认'], ...settings.projects.map(p => [p.path, p.path]), ['add', '＋ 添加项目…']];
    setOptions(byId('scope'), options, scope);
    byId('reset').hidden = !scope;
    byId('scopeHint').textContent = scope
        ? '这些设置适用于所选项目及其子目录。嵌套项目按最具体的目录匹配。'
        : '默认适用于所有项目。子任务结束时自动静音。';
    const rules = settings.projects.find(item => item.path === scope)?.events || settings.events;
    for (const [kind, rule] of Object.entries(rules)) {
        const row = byId(kind);
        const sounds = [['complete', '清铃 · 单音'], ['approval', '叮咚 · 双音']];
        if (!sounds.some(([key]) => key === rule.sound)) {
            sounds.push([rule.sound, rule.sound.split(/[\\/]/).pop()]);
        }
        sounds.push(['custom', '选择 WAV 文件…']);
        setOptions(row.querySelector('select'), sounds, rule.sound);
        const volume = row.querySelector('[type=range]');
        if (!volume.matches(':active')) {
            volume.value = rule.volume;
            row.querySelector('output').textContent = rule.volume + '%';
        }
        row.querySelector('.play').disabled = rule.volume === 0;
        row.querySelector('[type=checkbox]').checked = rule.enabled;
        row.classList.toggle('inactive', !rule.enabled);
    }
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

function renderHistory() {
    const log = byId('log');
    log.replaceChildren();
    const filter = byId('filter').value;
    for (const entry of entries) {
        const played = entry.reason === 'played';
        if ((filter === 'skipped' && played) || (filter === 'played' && !played)) continue;
        const time = new Date(entry.at).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        });
        appendRow(log, [time, entry.project || '未指定项目', events[entry.event][0],
            reasons[entry.reason] || '已跳过'], played ? 'ok' : entry.reason === 'error' ? 'warning' : '');
    }
    if (!log.childElementCount) log.textContent = '暂无符合条件的提醒记录';
}

function renderCheck({ connection, busy, trust }) {
    const results = byId('results');
    results.replaceChildren();
    for (const [kind, [name, hook]] of Object.entries(events)) {
        let result = '未接入';
        if (connection[kind]) {
            if (!connection.script) result = '缺少运行文件';
            else if (kind === 'complete') result = '已接入';
            else result = busy ? '检测中…' : trustLabels[trust[kind]] || '需核对信任';
        }
        appendRow(results, [name, hook, result], ['已接入', '已信任'].includes(result) ? 'ok' : 'warning');
    }
    const needsTrust = !busy && ['approval', 'question'].some(k => connection[k] && trust[k] !== 'trusted');
    const note = needsTrust ? '请在 Codex 的「设置 → Hooks」中核对并信任本扩展的命令。' : '';
    byId('notice').textContent = [connection.issue, note, connection.runtimeScript].filter(Boolean).join('\n');
    byId('install').hidden = !connection.issue;
    byId('install').textContent = connection.needsUpdate ? '更新运行文件' : '一键接入';
    byId('uninstall').hidden = !connection.managed;
    byId('refresh').disabled = busy;
}

window.addEventListener('message', ({ data }) => {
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
    for (const button of document.querySelectorAll('[data-tab]')) {
        const active = button.dataset.tab === tab;
        button.setAttribute('aria-pressed', active);
        byId(button.dataset.tab).hidden = !active;
    }
    const muted = settings.muteUntil > Date.now();
    const until = new Date(settings.muteUntil).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    byId('enabled').checked = settings.enabled;
    byId('state').textContent = !settings.enabled ? '提醒已关闭' :
        muted ? '静音至 ' + until : data.connection.issue ? '请检查接入' : '提醒已开启';
    byId('state').classList.toggle('on', settings.enabled && !muted && !data.connection.issue);
    byId('mute').value = '';
    byId('mute').options[0].textContent = muted ? '静音中' : '临时静音';
    if (tab === 'sounds') updateSounds(settings, scope);
    if (tab === 'check') renderCheck(data);
    if (tab === 'history') {
        entries = data.entries;
        renderHistory();
    }
});

for (const button of document.querySelectorAll('[data-tab]')) {
    button.onclick = () => send('tab', { tab: button.dataset.tab });
}
byId('mute').onchange = event => send('mute', { minutes: Number(event.target.value) });
byId('enabled').onchange = event => send('enabled', { value: event.target.checked });
byId('scope').onchange = event => send('scope', { value: event.target.value });
byId('filter').onchange = renderHistory;
byId('refresh').onclick = () => send('check');
for (const id of ['reset', 'install', 'uninstall']) byId(id).onclick = () => send(id);
send('ready');

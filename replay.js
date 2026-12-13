const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');

const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const scenarios = ['complete', 'question', 'approval', 'pending', 'duplicate', 'failed'];

// Load the same decision functions as the player. Keep the playback boundary
// inert and all deduplication writes inside this invocation's temporary home.
const simulate = `
$ErrorActionPreference = 'Stop'
$env:CODEX_HOME = $env:CHIME_REPLAY_HOME
. $env:CHIME_REPLAY_SCRIPT -Signal CheckOnly
function Start-ChimeNotification {}
$FromLog = $true
$fixture = [IO.File]::ReadAllText((Join-Path $codexDirectory 'fixture.json')) | ConvertFrom-Json
if ($fixture.duplicate) { [void](Register-ChimeTurn $fixture.event) }
$reason = Invoke-ChimeEvent $fixture.event $fixture.kind $fixture.event.cwd
@{reason=$reason; channels=$delivery} | ConvertTo-Json -Depth 3 -Compress
`;

async function simulateRules(scenario, settings, project) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chime-replay-'));
    try {
        const directory = path.join(root, 'codex-chime');
        const sessions = path.join(root, 'sessions');
        await fs.mkdir(directory);
        await fs.mkdir(sessions);
        const session = randomUUID();
        const turn = randomUUID();
        const kind = ['duplicate', 'pending'].includes(scenario) ? 'complete' : scenario;
        const event = {
            type: 'agent-turn-complete', 'thread-id': session, 'turn-id': turn, cwd: root,
            session_id: session, turn_id: turn, tool_use_id: 'sample'
        };
        const logs = [
            { type: 'session_meta', payload: { id: session, source: 'vscode' } },
            { type: 'event_msg', payload: { type: 'task_started', turn_id: turn } }
        ];
        if (scenario === 'pending') {
            logs.push({ type: 'response_item', payload: {
                type: 'function_call', name: 'request_user_input_async', call_id: 'sample'
            } });
        }
        if (kind === 'complete') {
            logs.push({ type: 'event_msg', payload: { type: 'task_complete', turn_id: turn, duration_ms: 30000 } });
        }
        const records = logs.map(item => JSON.stringify(item)).join('\n') + '\n';
        await fs.writeFile(path.join(sessions, 'rollout-sample-' + session + '.jsonl'), records);
        await fs.writeFile(path.join(root, 'fixture.json'), JSON.stringify({ kind, event, duplicate: scenario === 'duplicate' }));

        // Use a synthetic project path. Names, speech templates, WAV paths and
        // conversation preferences are unnecessary for determining the channels.
        const rule = (project || settings).events[kind === 'failed' ? 'complete' : kind];
        const profile = { events: { [kind === 'failed' ? 'complete' : kind]: {
            enabled: rule.enabled, ring: rule.ring, volume: rule.volume
        } } };
        const { enabled, mode, muteUntil, minSeconds, followDnd, quietStart, quietEnd,
            presentation, desktop, flash, voice, voiceVolume, failureSound } = settings;
        const config = { enabled, mode, muteUntil, minSeconds, followDnd, quietStart, quietEnd,
            presentation, desktop, flash, voice, voiceVolume, failureSound, ...profile };
        if (project) config.projects = [{ path: root, muteUntil: project.muteUntil, ...profile }];
        await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify(config));
        const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', simulate], {
            windowsHide: true, timeout: 7000, cwd: root,
            env: { ...process.env, CHIME_REPLAY_HOME: root, CHIME_REPLAY_SCRIPT: path.join(__dirname, 'codex-sound.ps1') }
        });
        return JSON.parse(stdout);
    } finally {
        await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
}

async function replay({ scenario, settings, scope, connection = {}, trust = {}, monitor = {} }) {
    const en = settings.language === 'en';
    const tr = (zh, english) => en ? english : zh;
    if (!scenarios.includes(scenario)) return tr('未知场景', 'Unknown scenario');
    const project = settings.projects.find(item => item.path === scope);
    const scopeName = project?.displayName || (project ? path.win32.basename(project.path) : tr('全局默认', 'Global defaults'));
    const result = [scopeName, tr('后台模拟 · 30 秒', 'Background simulation · 30 sec')];
    const { reason, channels } = await simulateRules(scenario, settings, project);
    const skipped = {
        pending: tr('仍有问题待答，跳过完成音', 'Unanswered question, completion suppressed'),
        duplicate: tr('已去重', 'Duplicate suppressed'),
        muted: tr('临时静音中', 'Snoozed'),
        quiet: tr('免打扰或静音中', 'Quiet hours or silent mode'),
        disabled: tr('提醒已关闭', 'Alerts disabled'),
        silent: tr('无可用提醒通道', 'All channels muted'),
        short: tr('短任务静音', 'Short turn suppressed')
    };
    if (reason === 'played') {
        const labels = { sound: tr('铃声', 'Sound'), voice: tr('语音', 'Voice'),
            desktop: tr('桌面卡片', 'Desktop card'), flash: tr('任务栏闪烁', 'Taskbar') };
        const active = Object.keys(labels).filter(key => channels[key] === 'pending').map(key => labels[key]);
        result.push(tr('规则允许 ', 'Rules allow ') + active.join(' + '));
    } else {
        result.push(skipped[reason] || tr('无法确认规则结果', 'Unable to verify rules'));
    }
    if (scenario === 'approval') {
        if (settings.approvalDelay) result.push(settings.approvalDelay + tr(' 秒后复核', ' sec before recheck'));
        if (!connection.approval || trust.approval !== 'trusted') {
            result.push(tr('实际接收需确认审批 Hook 已受信任', 'Check approval hook trust for live events'));
        }
    } else if (monitor.status !== 'listening') {
        const fallback = scenario === 'question' ? trust.question === 'trusted' : scenario !== 'failed' && connection.complete;
        if (!fallback) result.push(tr('请核对会话监听状态', 'Check session monitoring for live events'));
    }
    return result.join(' · ');
}

module.exports = { replay };

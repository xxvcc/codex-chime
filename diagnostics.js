const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { builtins, history, signals, validPolicy } = require('./settings');

const failures = ['error', 'partial', 'audioError', 'expired'];
const { trustStates } = require('./hooks');

function setupMuted(settings) {
    if (!settings.enabled || settings.mode === 'silent' || settings.muteUntil > Date.now()) {
        return true;
    }
    // Match Test-ChimeQuietHours in local time, including the start but excluding the end.
    const { quietStart: start, quietEnd: end } = settings;
    if (start && end && validPolicy('quietStart', start) && validPolicy('quietEnd', end)) {
        const now = new Date().toTimeString().slice(0, 5);
        return start > end ? now >= start || now < end : now >= start && now < end;
    }
    return false;
}

async function systemQuiet(powershell) {
    try {
        const { stdout } = await promisify(execFile)(powershell, [
            '-NoProfile', '-NonInteractive', '-Command', '. .\\chime-modes.ps1; Test-ChimeSystemQuiet'
        ], { cwd: __dirname, windowsHide: true, timeout: 5000 });
        return stdout.trim() === 'True';
    } catch {
        // Windows versions without a notification mode query use Chime's local rules.
        return false;
    }
}

// Query the default render endpoint without opening it or returning its device ID.
const audioProbe = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$output = $false
try {
    $role = [Windows.Media.Devices.AudioDeviceRole, Windows.Media.Devices, ContentType=WindowsRuntime]::Default
    $output = [bool][Windows.Media.Devices.MediaDevice, Windows.Media.Devices, ContentType=WindowsRuntime]::GetDefaultAudioRenderId($role)
} catch {}
$voices = @()
try {
    Add-Type -AssemblyName System.Speech
    $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $voices = @($synth.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {
        $info = $_.VoiceInfo
        @{name=$info.Name; language=$info.Culture.TwoLetterISOLanguageName; gender=[string]$info.Gender}
    })
} catch {} finally {
    if ($synth) { $synth.Dispose() }
}
@{output=$output; voices=$voices} | ConvertTo-Json -Depth 3 -Compress
`;

function checkAudioFiles(settings, powershell) {
    const localFiles = new Set();
    for (const group of [settings, ...settings.projects]) {
        for (const { sound } of Object.values(group.events)) {
            if (!builtins.includes(sound)) localFiles.add(sound);
        }
    }
    const missing = [...localFiles].filter(file => !fs.existsSync(file)).length;
    return { powershell: fs.existsSync(powershell), missing };
}

function recentDiagnostics(entries) {
    const failure = entries.find(item => failures.includes(item.reason));
    const latest = entries[0];
    const lastEvent = latest ? { at: latest.at, event: latest.event,
        project: typeof latest.project === 'string' ? latest.project : '' } : null;
    if (latest?.trigger) lastEvent.trigger = latest.trigger;
    return { lastEvent, lastError: failure ? { at: failure.at, reason: failure.reason } : null };
}

async function inspectAudio(settings, directory, powershell) {
    const result = {
        ...checkAudioFiles(settings, powershell), voice: false, voices: [], output: false,
        queue: 0, lastError: null, lastEvent: null
    };
    try {
        const waiting = fs.readdirSync(path.join(directory, 'queue'), { withFileTypes: true });
        result.queue = waiting.filter(file => file.isFile() && file.name.endsWith('.wait')).length;
    } catch { /* The queue is created on first playback. */ }
    try {
        Object.assign(result, recentDiagnostics(history(directory)));
    } catch { /* History may have been cleared by another window. */ }
    if (!result.powershell) return result;
    try {
        const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', audioProbe],
            { windowsHide: true, timeout: 5000 });
        const audio = JSON.parse(stdout.trim());
        result.output = audio.output === true;
        if (Array.isArray(audio.voices)) result.voices = audio.voices;
        result.voice = result.voices.some(item => settings.voiceName
            ? item.name === settings.voiceName : item.language === settings.language);
    } catch { /* Keep the local checks available if the probe cannot run. */ }
    return result;
}

// Build a new object from known status codes and counts. Paths, IDs, voice names,
// project labels, timestamps and free-form error messages stay in the local panel.
function diagnosticReport({ version, connection = {}, trust = {}, diagnostics, settings = {}, workspace = {}, monitor, remote }) {
    const event = diagnostics?.lastEvent?.event;
    const failure = diagnostics?.lastError?.reason;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const size = list => Array.isArray(list) ? list.length : 0;
    return {
        version: typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : 'unknown',
        connection: {
            monitor: ['starting', 'listening', 'off', 'error', 'format', 'waiting', 'unverified'].includes(monitor?.status) ? monitor.status : 'unknown',
            formatFiles: count(monitor?.formatFiles),
            partial: monitor?.partial === true,
            inboxError: ['state', 'batch', 'ledger'].includes(monitor?.inboxError) ? monitor.inboxError : null,
            bundledMissing: connection.bundledMissing === true,
            complete: connection.complete === true,
            approval: connection.approval === true,
            question: connection.question === true,
            managed: connection.managed === true,
            needsUpdate: connection.needsUpdate === true,
            issue: Boolean(connection.issue || connection.bundledMissing)
        },
        remote: remote ? {
            status: ['listening', 'starting', 'waiting', 'unverified', 'error', 'offline', 'missing', 'off',
                'incompatible', 'unsupported', 'format'].includes(remote.status) ? remote.status : 'unknown',
            reason: ['runtime', 'bootstrap', 'timeout', 'missing', 'noWorkspace', 'permission', 'polling', 'invalidConfig',
                'storage', 'python', 'overload', 'unsupported'].includes(remote.reason) ? remote.reason : null,
            partial: remote.partial === true,
            oversizedHook: Number.isSafeInteger(remote.lastOversizeAt)
        } : null,
        trust: {
            approval: trustStates.includes(trust.approval) ? trust.approval : 'unknown',
            question: trustStates.includes(trust.question) ? trust.question : 'unknown'
        },
        diagnostics: diagnostics ? {
            powershell: diagnostics.powershell === true,
            output: diagnostics.output === true,
            voice: diagnostics.voice === true,
            voices: size(diagnostics.voices),
            missing: count(diagnostics.missing),
            queue: count(diagnostics.queue),
            lastError: failures.includes(failure) ? failure : null,
            lastEvent: typeof event === 'string' && Object.hasOwn(signals, event) ? event : null
        } : null,
        settings: {
            language: validPolicy('language', settings.language) ? settings.language : 'unknown',
            mode: validPolicy('mode', settings.mode) ? settings.mode : 'normal',
            enabled: settings.enabled === true,
            desktop: settings.desktop === true,
            flash: settings.flash === true,
            voice: settings.voice === true,
            focusQuiet: settings.focusQuiet === true,
            focusWait: settings.focusWait === true,
            mergeComplete: settings.mergeComplete === true,
            followDnd: settings.followDnd === true,
            muted: Number.isFinite(settings.muteUntil) && settings.muteUntil > Date.now(),
            projects: size(settings.projects),
            invalidProjects: count(settings.invalidProjectCount)
        },
        workspace: { roots: size(workspace.roots), focused: workspace.focused === true }
    };
}

module.exports = { inspectAudio, diagnosticReport, setupMuted, systemQuiet, checkAudioFiles, recentDiagnostics };

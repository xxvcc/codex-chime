param(
    [string]$Signal,
    [string]$EventJson,
    [switch]$Preview,
    [string]$Project
)

$ErrorActionPreference = 'Stop'
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$chimeDirectory = Join-Path $codexDirectory 'codex-chime'

function Test-CodexMainTurn {
    param($Payload, [ref]$Reason)

    if ($Reason) { $Reason.Value = 'unknown' }
    try {
        if ($Payload -is [string]) { $Payload = ConvertFrom-Json -InputObject $Payload }
        if ($Payload.type -ne 'agent-turn-complete') { return $false }
        $threadId = ([guid]$Payload.'thread-id').ToString()

        # Read only the session header. A missing header must not generate a chime.
        $sessions = Join-Path $codexDirectory 'sessions'
        $rollout = Get-ChildItem -LiteralPath $sessions -Filter "rollout-*-$threadId.jsonl" -File -Recurse |
            Select-Object -First 1
        if (-not $rollout) { return $false }

        $header = Get-Content -LiteralPath $rollout.FullName -TotalCount 1 -Encoding UTF8 | ConvertFrom-Json
        $meta = $header.payload
        if ($header.type -ne 'session_meta' -or $meta.id -ne $threadId) { return $false }
        if ($meta.parent_thread_id -or $meta.source.subagent -or $meta.thread_source -eq 'subagent' -or
            ($meta.agent_path -and $meta.agent_path -ne '/root')) {
            if ($Reason) { $Reason.Value = 'child' }
            return $false
        }

        if ($meta.thread_source) { return $meta.thread_source -eq 'user' }
        return $meta.source -in @('vscode', 'cli', 'exec', 'mcp')
    } catch {
        return $false
    }
}

function Get-ChimeRule {
    param($Settings, [string]$Kind, [string]$Directory)

    $rule = $Settings.events.$Kind
    $longest = 0
    foreach ($entry in $Settings.projects) {
        $path = ([string]$entry.path).Replace('/', '\').TrimEnd('\')
        if ($path.Length -gt $longest -and
            ($Directory -eq $path -or $Directory.StartsWith("$path\", [StringComparison]::OrdinalIgnoreCase))) {
            $rule = $entry.events.$Kind
            $longest = $path.Length
        }
    }
    return $rule
}

function Add-ChimeEntry {
    param([string]$Name, [string]$Line, [switch]$Unique)

    # Concurrent Codex windows share the same history and completion cache.
    $mutex = [Threading.Mutex]::new($false, 'Local\CodexChimeHistory')
    $locked = $false
    try {
        try { $locked = $mutex.WaitOne(1000) }
        catch [Threading.AbandonedMutexException] { $locked = $true }
        if (-not $locked) { throw 'History is busy.' }

        [void][IO.Directory]::CreateDirectory($chimeDirectory)
        $path = Join-Path $chimeDirectory $Name
        $lines = @()
        if ([IO.File]::Exists($path)) {
            $lines = [IO.File]::ReadAllLines($path)
            if ($Unique -and $lines -contains $Line) { return $false }
        }
        $lines = @($lines | Select-Object -Last 99) + $Line
        $temp = Join-Path $chimeDirectory ([IO.Path]::GetRandomFileName())
        try {
            [IO.File]::WriteAllLines($temp, [string[]]$lines, [Text.UTF8Encoding]::new($false))
            if ([IO.File]::Exists($path)) {
                [IO.File]::Replace($temp, $path, [System.Management.Automation.Language.NullString]::Value)
            } else {
                [IO.File]::Move($temp, $path)
            }
        } finally {
            if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
        }
        return $true
    } finally {
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Register-ChimeTurn {
    param($Notification)

    if (-not $Notification.'turn-id') { return $true }
    $key = $Notification.'thread-id' + '/' + $Notification.'turn-id'
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($key))
        return Add-ChimeEntry 'recent-turns.txt' ([Convert]::ToBase64String($digest)) -Unique
    } finally {
        $sha.Dispose()
    }
}

function Play-ChimeSound {
    param([string]$Sound, [int]$Volume)

    if ($Sound -in @('complete', 'approval')) {
        $Sound = Join-Path $PSScriptRoot "codex-sound-$Sound.wav"
    } elseif ($Sound -notmatch '^[A-Za-z]:[\\/].+\.wav$') {
        throw 'Select a local WAV file.'
    }
    if ((Get-Item -LiteralPath $Sound).Length -gt 4MB) { throw 'Audio file too large.' }
    $bytes = [IO.File]::ReadAllBytes($Sound)
    if ([Text.Encoding]::ASCII.GetString($bytes, 0, 4) -ne 'RIFF' -or
        [Text.Encoding]::ASCII.GetString($bytes, 8, 4) -ne 'WAVE') { throw 'Invalid WAV header.' }

    # WAV may have optional metadata chunks. Adjust only the PCM samples in memory.
    $rate = 0
    $sampleBytes = 0
    $offset = 12
    while ($offset + 8 -le $bytes.Length) {
        $chunk = [Text.Encoding]::ASCII.GetString($bytes, $offset, 4)
        $size = [BitConverter]::ToUInt32($bytes, $offset + 4)
        $offset += 8
        if ($offset + $size -gt $bytes.Length) { throw 'Invalid WAV chunk.' }
        if ($chunk -eq 'fmt ') {
            if ($size -lt 16 -or [BitConverter]::ToUInt16($bytes, $offset) -ne 1 -or
                [BitConverter]::ToUInt16($bytes, $offset + 14) -ne 16) { throw 'Expected 16-bit PCM.' }
            $channels = [BitConverter]::ToUInt16($bytes, $offset + 2)
            $rate = [BitConverter]::ToUInt32($bytes, $offset + 4)
        }
        if ($chunk -eq 'data') {
            $sampleBytes = $size
            break
        }
        $offset += $size + ($size % 2)
    }
    if ($channels -notin @(1, 2) -or $rate -le 0 -or $sampleBytes -le 0 -or
        $sampleBytes % ($channels * 2) -ne 0 -or $sampleBytes -gt 3 * $rate * $channels * 2) {
        throw 'Expected a mono or stereo WAV of up to three seconds.'
    }
    if ($Volume -lt 100) {
        $samples = [int16[]]::new($sampleBytes / 2)
        [Buffer]::BlockCopy($bytes, $offset, $samples, 0, $sampleBytes)
        $gain = $Volume / 100.0
        for ($i = 0; $i -lt $samples.Length; $i++) {
            $samples[$i] = $samples[$i] * $gain
        }
        [Buffer]::BlockCopy($samples, 0, $bytes, $offset, $sampleBytes)
    }

    $stream = [IO.MemoryStream]::new($bytes, $false)
    $player = [System.Media.SoundPlayer]::new($stream)
    try {
        $player.PlaySync()
    } finally {
        $player.Dispose()
        $stream.Dispose()
    }
}

function Invoke-ChimeEvent {
    param($Notification, [string]$Kind, [string]$Directory)

    if ($Kind -eq 'complete' -and -not $Preview) {
        $skipReason = 'unknown'
        if (-not (Test-CodexMainTurn $Notification ([ref]$skipReason))) { return $skipReason }
        if (-not (Register-ChimeTurn $Notification)) { return 'duplicate' }
    }
    $settingsPath = Join-Path $chimeDirectory 'settings.json'
    $settings = $null
    if (Test-Path -LiteralPath $settingsPath) {
        $settings = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    $rule = Get-ChimeRule $settings $Kind $Directory
    if (-not $Preview) {
        if ($settings.enabled -eq $false -or $rule.enabled -eq $false) { return 'disabled' }
        if ($settings.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'muted' }
    }

    $volume = if ($null -eq $rule.volume) { 100 } else { [int]$rule.volume }
    if ($volume -le 0) { return 'silent' }
    $sound = $rule.sound
    if (-not $sound) {
        $sound = if ($Kind -eq 'complete') { 'complete' } else { 'approval' }
    }
    Play-ChimeSound $sound $volume
    return 'played'
}

switch ($Signal) {
    'TurnComplete'      { $kind = 'complete' }
    'PermissionRequest' { $kind = 'approval' }
    'Question'          { $kind = 'question' }
    default             { return }
}

$notification = $null
if (-not $Preview) {
    # Existing PreToolUse and PermissionRequest hooks invoke the same command.
    if ($kind -ne 'complete' -and -not $EventJson -and [Console]::IsInputRedirected) {
        $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
        try { $EventJson = $reader.ReadToEnd() } finally { $reader.Dispose() }
    }
    if ($EventJson) {
        try { $notification = ConvertFrom-Json -InputObject $EventJson }
        catch { $notification = $null }
    }
    if ($kind -eq 'approval' -and $notification.hook_event_name -eq 'PreToolUse') {
        $kind = 'question'
    }
    $Project = [string]$notification.cwd
}
$Project = $Project.Replace('/', '\').TrimEnd('\') -replace '^\\\\\?\\', ''

try {
    $reason = Invoke-ChimeEvent $notification $kind $Project
} catch {
    if ($Preview) { throw }
    $reason = 'error'
}
if (-not $Preview) {
    try {
        $entry = [ordered]@{
            at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            event = $kind
            project = [IO.Path]::GetFileName($Project)
            reason = $reason
        }
        [void](Add-ChimeEntry 'history.jsonl' (ConvertTo-Json -InputObject $entry -Compress))
    } catch {
        # A log failure must not change hook behavior.
    }
}

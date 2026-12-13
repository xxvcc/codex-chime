param(
    [string]$Signal,
    [string]$EventJson,
    [switch]$Preview,
    [string]$Project
)

$ErrorActionPreference = 'Stop'
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$chimeDirectory = Join-Path $codexDirectory 'codex-chime'
$delivery = @{ id = [guid]::NewGuid().ToString(); sound = 'off'; voice = 'off'; desktop = 'off' }
. (Join-Path $PSScriptRoot 'chime-events.ps1')
. (Join-Path $PSScriptRoot 'chime-windows.ps1')

function Test-CodexMainTurn {
    param($Payload, [ref]$Reason, [ref]$SessionPath)

    if ($Reason) { $Reason.Value = 'unknown' }
    try {
        if ($Payload -is [string]) { $Payload = ConvertFrom-Json -InputObject $Payload }
        if ($Payload.type -ne 'agent-turn-complete') { return $false }
        $threadId = ([guid]$Payload.'thread-id').ToString()

        $rollout = Get-ChimeSessionPath $threadId
        if (-not $rollout) { return $false }
        if ($SessionPath) { $SessionPath.Value = $rollout }

        $header = Get-Content -LiteralPath $rollout -TotalCount 1 -Encoding UTF8 | ConvertFrom-Json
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

function Get-ChimeProfile {
    param($Settings, [string]$Directory)

    $profile = $Settings
    $longest = 0
    foreach ($entry in $Settings.projects) {
        $path = ([string]$entry.path).Replace('/', '\').TrimEnd('\')
        if ($path.Length -gt $longest -and
            ($Directory -eq $path -or $Directory.StartsWith("$path\", [StringComparison]::OrdinalIgnoreCase))) {
            $profile = $entry
            $longest = $path.Length
        }
    }
    return $profile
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
            if ($Unique) {
                $key = $Line.Split('|')[0]
                foreach ($existing in $lines) {
                    if ($existing.Split('|')[0] -ceq $key) { return $false }
                }
            }
        }
        if ($Name -eq 'history.jsonl' -and $lines.Count -ge 100) {
            try {
                $old = [guid](ConvertFrom-Json -InputObject $lines[0]).id
                [IO.File]::Delete((Join-Path $chimeDirectory "receipts\$old.json"))
            } catch { }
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
    return Add-ChimeEntry 'recent-turns.txt' (Get-ChimeDigest $key) -Unique
}

function Play-ChimeSound {
    param([string]$Sound, [int]$Volume)

    if ($Sound -in @('complete', 'approval')) {
        $Sound = Join-Path $PSScriptRoot "codex-sound-$Sound.wav"
    } elseif ($Sound -in @('wood', 'wood-pair', 'glass', 'glass-pair')) {
        $Sound = Join-Path $PSScriptRoot "sounds\$Sound.wav"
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

    $settingsPath = Join-Path $chimeDirectory 'settings.json'
    $settings = $null
    if (Test-Path -LiteralPath $settingsPath) {
        $settings = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    # A nested project may have its own sounds inside the originating workspace.
    $ruleDirectory = $Directory
    $cwd = ([string]$Notification.cwd).Replace('/', '\').TrimEnd('\') -replace '^\\\\\?\\', ''
    if ($Directory -and $cwd.StartsWith("$Directory\", [StringComparison]::OrdinalIgnoreCase)) {
        $ruleDirectory = $cwd
    }
    $profile = Get-ChimeProfile $settings $ruleDirectory
    $rule = $profile.events.$Kind
    if ($profile.displayName) { $delivery.label = $profile.displayName }
    if ($profile.spokenName) { $delivery.spoken = $profile.spokenName }
    $repeat = $Signal -eq 'Repeat'
    if (-not $Preview) {
        if ($Kind -eq 'complete') {
            $skipReason = 'unknown'
            $path = $null
            if (-not (Test-CodexMainTurn $Notification ([ref]$skipReason) ([ref]$path))) { return $skipReason }
            $turn = $Notification.'turn-id'
            $state = Get-ChimeTurnState $path $turn
            $delivery.durationMs = $state.duration
            if ($state.questions.Count -or (-not $state.asked -and
                (Test-ChimeRecentQuestion $Notification.'thread-id' $turn))) { return 'pending' }
            if (-not (Register-ChimeTurn $Notification)) { return 'duplicate' }
            if ($settings.minSeconds -gt 0 -and $null -ne $state.duration -and
                $state.duration -ge 0 -and $state.duration -lt 1000 * $settings.minSeconds) { return 'short' }
        } else {
            if (-not $Notification -or -not ($Notification.session_id -or $Notification.tool_use_id -or
                $Notification.tool_name -or $Notification.tool_input)) { return 'invalid' }
            if ($repeat) {
                $elapsed = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $Notification.at
                if ($settings.repeatSeconds -notin @(30, 60, 120, 300) -or
                    $elapsed -lt 1000 * $settings.repeatSeconds -or $elapsed -gt 360000 -or
                    -not (Test-ChimePending $Notification $Kind)) { return }
            }
            if (-not (Register-ChimePrompt $Notification $Kind $repeat)) { return 'duplicate' }
        }
        if ($settings.enabled -eq $false -or $rule.enabled -eq $false) { return 'disabled' }
        if ($settings.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'muted' }
        if ($settings.focusQuiet) {
            $focused = $delivery.route.focused
            if ($null -eq $focused) { $focused = Test-ChimeFocused -Directory $Directory }
            if ($focused -and (-not $delivery.route.activeSession -or
                $delivery.route.activeSession -eq $delivery.route.session)) { return 'focus' }
        }
    }

    $volume = if ($null -eq $rule.volume) { 100 } else { [int]$rule.volume }
    $sound = $rule.sound
    if (-not $sound) {
        $sound = if ($Kind -eq 'complete') { 'complete' } else { 'approval' }
    }
    # Local audio failures must not prevent the card, speech or pending reminder.
    $audioFailed = $false
    if ($volume -gt 0) {
        try {
            Play-ChimeSound $sound $volume
            $delivery.sound = 'ok'
        }
        catch {
            if ($Preview) { throw }
            $delivery.sound = 'error'
            $audioFailed = $true
        }
    }
    if (-not $Preview) {
        if ($settings.desktop) { $delivery.desktop = 'pending' }
        if ($settings.voice -and $volume -gt 0) { $delivery.voice = 'pending' }
        try {
            Start-ChimeNotification -Kind $Kind -Directory $Directory -Settings $settings -Volume $volume -Repeat $repeat -Notification $Notification
        } catch {
            foreach ($channel in 'desktop','voice') {
                if ($delivery[$channel] -eq 'pending') { $delivery[$channel] = 'error' }
            }
            if ($volume -gt 0 -and -not $audioFailed) { return 'partial' }
            return 'error'
        }
    }
    if ($audioFailed) { return 'audioError' }
    if ($volume -le 0) { return 'silent' }
    if ($repeat) { return 'repeat' }
    return 'played'
}

switch ($Signal) {
    'TurnComplete'      { $kind = 'complete' }
    'PermissionRequest' { $kind = 'approval' }
    'Question'          { $kind = 'question' }
    'Repeat'            { $kind = 'repeat' }
    default             { return }
}

$notification = $null
if (-not $Preview) {
    # Existing PreToolUse and PermissionRequest hooks invoke the same command.
    if ($kind -ne 'complete' -and -not $EventJson -and [Console]::IsInputRedirected) {
        $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
        $read = $reader.ReadToEndAsync()
        if (-not $read.Wait(2000)) { return }
        try { $EventJson = $read.Result } finally { $reader.Dispose() }
    }
    if ($EventJson) {
        try { $notification = ConvertFrom-Json -InputObject $EventJson }
        catch { $notification = $null }
    }
    if ($kind -eq 'approval' -and $notification.hook_event_name -eq 'PreToolUse') {
        $kind = 'question'
    }
    if ($kind -eq 'repeat') {
        $kind = $notification.kind
        if ($kind -notin @('approval', 'question')) { return }
    }
    $Project = [string]$notification.cwd
    if ($Signal -eq 'Repeat') {
        if ($notification.chimeProject) { $Project = $notification.chimeProject }
        $delivery.route = $notification.route
        if ($delivery.route) { $delivery.route.id = $delivery.id }
        Refresh-ChimeRouteFocus $delivery.route
    } else {
        $session = if ($kind -eq 'complete') { $notification.'thread-id' } else { $notification.session_id }
        $delivery.route = Resolve-ChimeRoute $Project $session $delivery.id
        $Project = $delivery.route.project
    }
}
$Project = $Project.Replace('/', '\').TrimEnd('\') -replace '^\\\\\?\\', ''
$delivery.label = [IO.Path]::GetFileName($Project)

try {
    $reason = Invoke-ChimeEvent $notification $kind $Project
} catch {
    if ($Preview) { throw }
    $reason = 'error'
}
if (-not $Preview -and $reason) {
    try {
        $entry = [ordered]@{
            id = $delivery.id
            at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            event = $kind
            project = $delivery.label
            source = $delivery.route.source
            reason = $reason
            durationMs = $delivery.durationMs
            channels = @{ sound = $delivery.sound; voice = $delivery.voice; desktop = $delivery.desktop }
        }
        [void](Add-ChimeEntry 'history.jsonl' (ConvertTo-Json -InputObject $entry -Compress))
    } catch {
        # A log failure must not change hook behavior.
    }
}

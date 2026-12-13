param(
    [string]$Signal,
    [string]$EventJson,
    [switch]$FromLog,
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
                foreach ($suffix in 'json','read','done','ref') {
                    [IO.File]::Delete((Join-Path $chimeDirectory "receipts\$old.$suffix"))
                }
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

. (Join-Path $PSScriptRoot 'chime-audio.ps1')
. (Join-Path $PSScriptRoot 'chime-modes.ps1')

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
            if ($state.aborted -or ($state.started -and $state.stale)) { return 'invalid' }
            $delivery.durationMs = $state.duration
            if ($state.questions.Count -or (-not $state.asked -and
                (Test-ChimeRecentQuestion $Notification.'thread-id' $turn))) { return 'pending' }
            if (-not (Register-ChimeTurn $Notification)) { return 'duplicate' }
            if ($settings.minSeconds -gt 0 -and $null -ne $state.duration -and
                $state.duration -ge 0 -and $state.duration -lt 1000 * $settings.minSeconds) { return 'short' }
        } else {
            if (-not $Notification -or -not ($Notification.session_id -or $Notification.tool_use_id -or
                $Notification.tool_name -or $Notification.tool_input)) { return 'invalid' }
            if (-not $FromLog -and -not $repeat -and $Notification.session_id) {
                $origin = @{ type = 'agent-turn-complete'; 'thread-id' = $Notification.session_id }
                $skipReason = 'unknown'
                if (-not (Test-CodexMainTurn $origin ([ref]$skipReason)) -and $skipReason -eq 'child') { return 'child' }
            }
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
        $delivery.mode = Get-ChimeMode $settings $profile $Kind
        if ($delivery.mode -in @('quiet','silent')) { return 'quiet' }
        if ($settings.focusQuiet -and ($Kind -eq 'complete' -or $settings.focusWait -ne $false)) {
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
    if ($Preview) {
        if ($volume -gt 0) { Play-ChimeSound $sound $volume }
        return
    }

    $delivery.clip = $sound
    if ($volume -gt 0 -and $delivery.mode -ne 'meeting' -and $rule.ring -ne $false) { $delivery.sound = 'pending' }
    if ($settings.desktop) { $delivery.desktop = 'pending' }
    if ($settings.flash -and $delivery.mode -ne 'meeting') { $delivery.flash = 'pending' }
    $delivery.voiceVolume = if ($null -ne $settings.voiceVolume) { [int]$settings.voiceVolume } else { $volume }
    if ($settings.voice -and $delivery.voiceVolume -gt 0 -and $delivery.mode -eq 'normal') { $delivery.voice = 'pending' }
    try {
        Start-ChimeNotification -Kind $Kind -Directory $Directory -Settings $settings -Volume $volume -Repeat $repeat -Notification $Notification
    } catch {
        foreach ($channel in 'sound','desktop','voice','flash') {
            if ($delivery[$channel] -eq 'pending') { $delivery[$channel] = 'error' }
        }
        return 'error'
    }
    if ($delivery.sound -eq 'off' -and $delivery.voice -eq 'off' -and $delivery.desktop -eq 'off' -and
        -not $delivery.flash) { return 'silent' }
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
    if (($FromLog -or $kind -ne 'complete') -and -not $EventJson -and [Console]::IsInputRedirected) {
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
    if ($FromLog) {
        if ($kind -notin @('complete','question') -or -not $notification.route) { return }
        $delivery.route = $notification.route
        $delivery.route.id = $delivery.id
        $Project = $delivery.route.project
        Refresh-ChimeRouteFocus $delivery.route
    } elseif ($Signal -eq 'Repeat') {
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
    if ($FromLog -and $reason -eq 'duplicate') { return }
    try {
        $entry = [ordered]@{
            id = $delivery.id
            at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            event = $kind
            project = $delivery.label
            source = $delivery.route.source
            trigger = if ($FromLog) { 'log' } elseif ($Signal -eq 'Repeat') { 'repeat' } elseif ($kind -eq 'complete') { 'notify' } else { 'hook' }
            reason = $reason
            durationMs = $delivery.durationMs
            channels = @{ sound = $delivery.sound; voice = $delivery.voice; desktop = $delivery.desktop }
        }
        if ($delivery.flash) { $entry.channels.flash = $delivery.flash }
        $waiting = $kind -in @('question','approval') -and $Signal -ne 'Repeat' -and
            $reason -in @('played','silent','error','muted','quiet','focus')
        if ($waiting -or ($kind -eq 'complete' -and $reason -in @('played','error'))) {
            $folder = Join-Path $chimeDirectory 'receipts'
            [void][IO.Directory]::CreateDirectory($folder)
            $reference = @{
                route = $delivery.route
                waiting = $waiting
                kind = $kind
                session_id = $notification.session_id
                turn_id = if ($kind -eq 'complete') { $notification.'turn-id' } else { $notification.turn_id }
                tool_use_id = $notification.tool_use_id
            }
            [IO.File]::WriteAllText((Join-Path $folder "$($delivery.id).ref"), (ConvertTo-Json $reference -Compress -Depth 4))
        }
        [void](Add-ChimeEntry 'history.jsonl' (ConvertTo-Json -InputObject $entry -Compress))
    } catch {
        # A log failure must not change hook behavior.
    }
}

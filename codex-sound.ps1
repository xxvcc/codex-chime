param(
    [string]$Signal,
    [string]$EventJson,
    [switch]$FromLog,
    [switch]$FromRemote,
    [switch]$FromCard,
    [switch]$Preview,
    [string]$Project
)

$ErrorActionPreference = 'Stop'
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$chimeDirectory = Join-Path $codexDirectory 'codex-chime'
$delivery = @{ id = [guid]::NewGuid().ToString(); sound = 'off'; voice = 'off'; desktop = 'off' }
. (Join-Path $PSScriptRoot 'chime-events.ps1')
. (Join-Path $PSScriptRoot 'chime-history.ps1')
. (Join-Path $PSScriptRoot 'chime-windows.ps1')

function Get-ChimeSessionClient($Meta) {
    if ($Meta.originator -ceq 'codex_work_desktop') { return 'desktop' }
    if ($Meta.originator -ceq 'codex_vscode') { return 'vscode' }
    if ($Meta.source -cin @('cli', 'exec')) { return 'cli' }
    if (-not $Meta.originator -and $Meta.source -ceq 'vscode') { return 'vscode' }
}

function Test-CodexMainTurn {
    param($Payload, [ref]$Reason, [ref]$SessionPath, [ref]$Client)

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
        if ($Client) { $Client.Value = Get-ChimeSessionClient $meta }
        if ($meta.parent_thread_id -or $meta.source.subagent -or $meta.thread_source -eq 'subagent' -or
            ($meta.agent_path -and $meta.agent_path -ne '/root')) {
            if ($Reason) { $Reason.Value = 'child' }
            return $false
        }

        if ($meta.thread_source -eq 'implement_todo') { return $meta.source -eq 'vscode' }
        if ($meta.thread_source) { return $meta.thread_source -eq 'user' }
        return $meta.source -in @('vscode', 'cli', 'exec', 'mcp')
    } catch {
        return $false
    }
}

function Add-ChimeEntry {
    param([string]$Name, [string[]]$Line, [switch]$Unique)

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
                $keys = foreach ($item in $Line) { $item.Split('|')[0] }
                foreach ($existing in $lines) {
                    if ($keys -ccontains $existing.Split('|')[0]) { return $false }
                }
            }
        }
        if ($Name -eq 'history.jsonl' -and $lines.Count -ge 100) {
            try { $old = ConvertFrom-Json -InputObject $lines[0] } catch { $old = $null }
            if ($old) { Remove-ChimeHistoryItem $old }
        }
        $lines = @($lines | Select-Object -Last ([Math]::Max(0, 100 - $Line.Count))) + $Line
        $temp = Join-Path $chimeDirectory ([IO.Path]::GetRandomFileName())
        try {
            [IO.File]::WriteAllLines($temp, [string[]]$lines, [Text.UTF8Encoding]::new($false))
            Publish-ChimeFile $temp $path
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

function Get-ChimeFinishCounts($Notification) {
    # Native notify and the session monitor race. Only wait for a decision
    # when the monitor is alive and the user enabled the final group alert.
    $key = Get-ChimeDigest ($Notification.'thread-id' + '/' + $Notification.'turn-id')
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $live = Read-ChimeLive
        if (-not $live) { return }
        foreach ($finish in $live.finishes) {
            if ($finish.key -ceq $key) { return $finish.counts }
        }
        Start-Sleep -Milliseconds 100
    } while ($clock.ElapsedMilliseconds -lt 1600)
}

. (Join-Path $PSScriptRoot 'chime-audio.ps1')
. (Join-Path $PSScriptRoot 'chime-modes.ps1')

# The Windows extension constructs the route, including the source-specific session ID.
# Never accept a remote marker supplied by native notify/Hook input as a local log exemption.
function Test-ChimeRemoteEvent($Notification, [string]$Kind) {
    $route = $Notification.route
    $source = $Notification.sourceId
    if ($Notification.remote -ne $true -or $route.remote -ne $true -or
        -not (Test-ChimeRouteId $source) -or $route.sourceId -cne $source -or
        $route.project -cnotlike "ssh:$source/*" -or -not (Test-ChimeRouteId $route.session)) { return $false }
    if ($Kind -in @('approval','question')) {
        return $route.session -ceq $Notification.session_id -and (Test-ChimeRouteId $Notification.turn_id) -and
            (Test-ChimeRouteId $Notification.tool_use_id)
    }
    return $route.session -ceq $Notification.'thread-id' -and (Test-ChimeRouteId $Notification.'turn-id')
}

function Invoke-ChimeEvent {
    param($Notification, [string]$Kind, [string]$Directory)

    $settings = Read-ChimePolicy
    $delivery.approvalDelay = if ($FromCard) { 0 } else { $settings.approvalDelay }
    # A nested project may have its own sounds inside the originating workspace.
    $ruleDirectory = $Directory
    $cwd = ([string]$Notification.cwd).Replace('/', '\').TrimEnd('\') -replace '^\\\\\?\\', ''
    if ($Directory -and $cwd.StartsWith("$Directory\", [StringComparison]::OrdinalIgnoreCase)) {
        $ruleDirectory = $cwd
    }
    $repeat = $Signal -eq 'Repeat'
    if (-not $Preview) {
        # Only Chime can supply a client via the log, card or repeat path.
        # For native notify and Hooks read the validated rollout header once.
        $client = $null
        $skipReason = 'unknown'
        $path = $null
        $session = if ($Kind -in @('question','approval','timeout')) { $Notification.session_id } else { $Notification.'thread-id' }
        if ($FromRemote -or (($repeat -or $FromCard) -and $Notification.route.remote)) {
            $client = 'remote'
        } elseif ($FromCard) {
            $client = 'vscode'
        } elseif ($Kind -eq 'complete') {
            # Preserve a known log source if the rollout vanished before dispatch.
            if ($FromLog -and $Notification.client -cin @('desktop','vscode','cli')) { $client = $Notification.client }
            $main = Test-CodexMainTurn $Notification ([ref]$skipReason) ([ref]$path) ([ref]$client)
        } elseif (($FromLog -or $repeat) -and $Notification.client -cin @('desktop','vscode','cli')) {
            $client = $Notification.client
        } elseif ($session) {
            $origin = @{ type = 'agent-turn-complete'; 'thread-id' = $session }
            [void](Test-CodexMainTurn $origin ([ref]$skipReason) ([ref]$path) ([ref]$client))
        }
        if (Test-ChimeSourceDisabled $settings $client) { return }
        $delivery.client = $client
        if ($skipReason -eq 'child') { return 'child' }

        if ($Kind -eq 'complete' -and $FromRemote) {
            # The collector has already validated the main turn. Its rollout exists only on Linux.
            $task = Get-ChimeRemoteTask $delivery.route
            if (-not $task) { return 'expired' }
            if ($task.turnId -ceq $Notification.'turn-id' -and $task.questionIds.Count) { return 'pending' }
            $delivery.durationMs = $Notification.durationMs
        } elseif ($Kind -eq 'complete') {
            if (-not $main) { return $skipReason }
            $turn = $Notification.'turn-id'
            $state = Get-ChimeTurnState $path $turn
            if ($state.aborted -or $state.stale) { return 'invalid' }
            $delivery.durationMs = $state.duration
            if ($state.questions.Count -or (-not $state.asked -and
                (Test-ChimeRecentQuestion $Notification.'thread-id' $turn))) { return 'pending' }
            if (-not $FromLog -and (Test-ChimeAllDone $settings)) {
                $delivery.counts = Get-ChimeFinishCounts $Notification
                if ($delivery.counts) { $Kind = 'allDone' }
            }
        } elseif ($Kind -in @('approval','question','timeout')) {
            if (-not $Notification -or -not ($Notification.session_id -or $Notification.tool_use_id -or
                $Notification.tool_name -or $Notification.tool_input)) { return 'invalid' }
            $promptKind = $Kind
            if ($repeat) {
                $promptKind = $Notification.kind
                $elapsed = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $Notification.at
                if ($settings.repeatSeconds -notin @(30, 60, 120, 300) -or
                    $elapsed -lt 1000 * $settings.repeatSeconds -or $elapsed -gt 360000 -or
                    -not (Test-ChimePending $Notification $promptKind)) { return }
            }
            if ($FromCard -and $Notification.route.approvalProject) {
                $group = Get-ChimeApprovalProject $Notification
                if (-not $group) { return }
                # Claim every possible call atomically so a reload or a later
                # transition to an exact thread cannot deliver the card again.
                $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $keys = [Collections.Generic.List[string]]::new()
                foreach ($item in $group.candidates) {
                    if (Test-ChimeSessionMuted $settings $item.threadId $item.turnId) { return 'muted' }
                    $turn = Get-ChimeDigest ($item.threadId + '/' + $item.turnId)
                    $call = Get-ChimeDigest $item.callId
                    $keys.Add("$turn/approval/$call|$now")
                }
                if (-not (Add-ChimeEntry 'recent-prompts.txt' $keys -Unique)) { return 'duplicate' }
            } elseif (-not (Register-ChimePrompt $Notification $promptKind $repeat)) { return 'duplicate' }
        } else {
            if (-not ($FromLog -or $FromRemote) -or -not $Notification.'turn-id' -or -not $Notification.'thread-id') { return 'invalid' }
            if ($Kind -eq 'allDone') { $delivery.counts = $Notification.counts }
        }
        if ($Kind -eq 'allDone' -and -not (Test-ChimeCounts $delivery.counts)) { return 'invalid' }
        if ($Kind -in @('complete','failed','allDone') -or
            ($Kind -in @('disconnected','quota') -and $Notification.terminal -eq $true)) {
            if (-not (Register-ChimeTurn $Notification)) { return 'duplicate' }
        }
        if ($Kind -eq 'complete') {
            if (Test-ChimeSessionMuted $settings $Notification.'thread-id' $Notification.'turn-id') { return 'muted' }
            if ($settings.minSeconds -gt 0 -and $null -ne $delivery.durationMs -and
                $delivery.durationMs -ge 0 -and $delivery.durationMs -lt 1000 * $settings.minSeconds) { return 'short' }
        }
    }
    if ($Kind -eq 'allDone') {
        $ruleDirectory = $Directory = ''
        $delivery.label = (Get-ChimeTitles $settings.language).allDone
        $delivery.route = $null
        $delivery.durationMs = $null
    }
    $delivery.kind = $Kind
    $profile = Get-ChimeProfile $settings $ruleDirectory
    $delivery.ruleDirectory = $ruleDirectory
    $rule = Get-ChimeRule $settings $profile $Kind $Notification.kind
    # Remote labels already combine the project override and local SSH alias.
    if ($profile.displayName -and -not $delivery.route.hostLabel) { $delivery.label = $profile.displayName }
    if ($profile.spokenName) { $delivery.spoken = $profile.spokenName }
    if (-not $Preview) {
        if ($settings.enabled -eq $false -or $rule.enabled -eq $false) { return 'disabled' }
        if ($repeat -and $profile.events.($Notification.kind).enabled -eq $false) { return 'disabled' }
        if ($settings.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'muted' }
        if ($delivery.route.approvalProject -and $profile.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'muted' }
        $delivery.mode = Get-ChimeMode $settings $profile $Kind
        if ($delivery.mode -in @('quiet','silent')) { return 'quiet' }
        if ($Kind -in @('approval','question') -and -not $repeat -and
            $settings.awaySeconds -in @(15,30,60) -and (Test-ChimeViewing $delivery.route)) {
            $delivery.awaySeconds = $settings.awaySeconds
        } elseif (Test-ChimeFocusQuiet $settings $delivery.route $Kind) { return 'focus' }
    }

    $volume = $rule.volume
    if ($Preview) {
        if ($volume -gt 0) { Play-ChimeSound $rule.sound $volume }
        return
    }

    $delivery.clip = $rule.sound
    if ($volume -gt 0 -and $delivery.mode -ne 'meeting') { $delivery.sound = 'pending' }
    if ($rule.desktop) { $delivery.desktop = 'pending' }
    if ($settings.flash -and $Kind -ne 'allDone' -and $delivery.mode -ne 'meeting') { $delivery.flash = 'pending' }
    $delivery.voiceVolume = $rule.voiceVolume
    if ($rule.voice -and $delivery.voiceVolume -gt 0 -and $delivery.mode -eq 'normal') { $delivery.voice = 'pending' }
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
    if ($delivery.awaySeconds) { return 'deferred' }
    return 'played'
}

switch ($Signal) {
    'TurnComplete'      { $kind = 'complete' }
    'Failed'            { $kind = 'failed' }
    'Stalled'           { $kind = 'stalled' }
    'Timeout'           { $kind = 'timeout' }
    'AllDone'           { $kind = 'allDone' }
    'Disconnected'      { $kind = 'disconnected' }
    'Quota'             { $kind = 'quota' }
    'Recovered'         { $kind = 'recovered' }
    'Started'           { $kind = 'started' }
    'Cancelled'         { $kind = 'cancelled' }
    'PermissionRequest' { $kind = 'approval' }
    'Question'          { $kind = 'question' }
    'Repeat'            { $kind = 'repeat' }
    default             { return }
}

$notification = $null
if (-not $Preview) {
    # Existing PreToolUse and PermissionRequest hooks invoke the same command.
    if (($FromLog -or $FromRemote -or $kind -ne 'complete') -and -not $EventJson -and [Console]::IsInputRedirected) {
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
    if ($kind -eq 'timeout') { return }
    if ($kind -eq 'repeat') {
        if ($notification.kind -notin @('approval', 'question')) { return }
        $kind = 'timeout'
    }
    $Project = [string]$notification.cwd
    if ($notification.route.approvalProject -and (-not $FromCard -or $FromRemote)) { return }
    if ($FromCard) {
        if ($FromLog -or $kind -ne 'approval' -or -not $notification.route -or
            $notification.route.session -cne $notification.session_id -or
            -not (Test-ChimeRouteId $notification.tool_use_id) -or
            -not (Test-ChimeCard $notification)) { return }
        $notification.route | Add-Member -NotePropertyName approvalCard -NotePropertyValue $true -Force
    }
    if ($FromRemote) {
        if ($FromLog -or $Signal -eq 'Repeat' -or -not (Test-ChimeRemoteEvent $notification $kind)) { return }
        $delivery.route = $notification.route
        $delivery.route | Add-Member -NotePropertyName id -NotePropertyValue $delivery.id -Force
        $delivery.route | Add-Member -NotePropertyName remoteLabel -NotePropertyValue $notification.remoteLabel -Force
        $Project = $delivery.route.project
        Refresh-ChimeRouteFocus $delivery.route
    } elseif ($FromLog -or $FromCard) {
        if (($FromLog -and $kind -in @('approval','timeout')) -or -not $notification.route) { return }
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
if ($delivery.route.remote -or $Project -like 'ssh:*') {
    $delivery.label = $delivery.route.remoteLabel
} else {
    $Project = $Project.Replace('/', '\').TrimEnd('\') -replace '^\\\\\?\\', ''
    $delivery.label = [IO.Path]::GetFileName($Project)
}

try {
    $reason = Invoke-ChimeEvent $notification $kind $Project
} catch {
    if ($Preview) { throw }
    $reason = 'error'
}
if (-not $Preview -and $reason) {
    if (($FromLog -or $FromRemote -or $FromCard) -and $reason -eq 'duplicate') { return }
    if ($delivery.kind) { $kind = $delivery.kind }
    try {
        $entry = [ordered]@{
            id = $delivery.id
            at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            event = $kind
            project = $delivery.label
            source = $delivery.route.source
            trigger = if ($FromCard) { 'card' } elseif ($FromRemote) { 'remote' } elseif ($FromLog) { 'log' } elseif ($Signal -eq 'Repeat') { 'repeat' } elseif ($Signal -eq 'TurnComplete') { 'notify' } else { 'hook' }
            reason = $reason
            durationMs = $delivery.durationMs
            channels = @{ sound = $delivery.sound; voice = $delivery.voice; desktop = $delivery.desktop }
        }
        if ($delivery.client) { $entry.client = $delivery.client }
        if ($delivery.flash) { $entry.channels.flash = $delivery.flash }
        $waiting = -not $delivery.route.approvalProject -and $kind -in @('question','approval') -and $Signal -ne 'Repeat' -and
            $reason -in @('played','silent','error','muted','quiet','focus','deferred')
        if ($waiting -or ($delivery.route.session -and $reason -in @('played','error','repeat'))) {
            $folder = Join-Path $chimeDirectory 'receipts'
            [void][IO.Directory]::CreateDirectory($folder)
            $reference = @{
                route = $delivery.route
                waiting = $waiting
                kind = $kind
                session_id = $notification.session_id
                turn_id = if ($notification.'turn-id') { $notification.'turn-id' } else { $notification.turn_id }
                tool_use_id = $notification.tool_use_id
                toolNameHash = if ($kind -eq 'approval' -and -not $notification.tool_use_id -and $notification.tool_name) {
                    Get-ChimeDigest $notification.tool_name
                }
            }
            if ($delivery.client) { $reference.client = $delivery.client }
            if ($kind -eq 'approval') { $reference.approvalDelay = $delivery.approvalDelay }
            [IO.File]::WriteAllText((Join-Path $folder "$($delivery.id).ref"), (ConvertTo-Json $reference -Compress -Depth 4))
        }
        [void](Add-ChimeEntry 'history.jsonl' (ConvertTo-Json -InputObject $entry -Compress))
    } catch {
        # A log failure must not change hook behavior.
    }
}

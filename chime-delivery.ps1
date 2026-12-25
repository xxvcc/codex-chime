# Background-only work runs before entering the shared playback queue.
function Read-ChimeJson([string]$Name, [switch]$RequireObject) {
    $file = Join-Path $chimeDirectory $Name
    if (-not [IO.File]::Exists($file)) { return }
    # Polling workers should not block the settings editor's atomic rename.
    $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite, Delete')
    try {
        $reader = [IO.StreamReader]::new($stream)
        try {
            $json = $reader.ReadToEnd()
            # Windows PowerShell can unwrap a singleton array on return and
            # report a wrapped scalar as PSCustomObject. Check the envelope first.
            if ($RequireObject -and $json -notmatch '^\s*\{') { throw 'Expected a JSON object.' }
            return ConvertFrom-Json -InputObject $json -ErrorAction Stop
        }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Read-ChimePolicy {
    $settings = Read-ChimeJson 'settings.json' -RequireObject
    if ($null -eq $settings -and -not [IO.File]::Exists((Join-Path $chimeDirectory 'settings.json'))) { return }
    if ($settings -isnot [PSCustomObject] -or
        (($settings.PSObject.Properties['enabled'] -or $settings.alertsSince) -and $settings.enabled -isnot [bool])) {
        throw 'Invalid alert settings.'
    }
    return $settings
}

function Test-ChimeTurnVerified($Record) {
    return $Record.vscodeOnly -is [bool] -and $Record.vscodeOnly -and
        $Record.turnVerified -is [bool] -and $Record.turnVerified
}

function Read-ChimeLive([switch]$Remote) {
    try {
        $live = Read-ChimeJson 'live.json'
        if (-not (Test-ChimeTurnVerified $live)) { return }
        $partial = $live.monitor.status -eq 'error' -and $live.monitor.partial -eq $true
        if (($Remote -or $live.monitor.status -eq 'listening' -or $partial) -and $live.monitorPid -and
            (Get-Process -Id $live.monitorPid -ErrorAction SilentlyContinue)) { return $live }
    } catch { return }
}

function Test-ChimeStalled($Notice, $Settings) {
    if ($Settings.monitor -eq $false -or $Settings.idleMinutes -notin @(3,5,10,15,30)) { return $false }
    $cutoff = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 60000 * $Settings.idleMinutes
    if (-not $Notice.route.session -or -not $Notice.activityAt -or $Notice.activityAt -gt $cutoff) { return $false }
    $live = Read-ChimeLive -Remote:([bool]$Notice.route.remote)
    return $live.stalled.($Notice.route.session) -eq $Notice.activityAt
}

function Test-ChimeRemoteMonitorOff($Settings) {
    if ($Settings.monitor -is [bool] -and -not $Settings.monitor) { return $true }
    $remote = $Settings.remoteMonitor
    # A worker can run before the extension's first settings save after upgrade.
    if ($remote -isnot [bool]) { $remote = $Settings.sources.remote }
    return $remote -is [bool] -and -not $remote
}

function Test-ChimeSourceBlocked($Settings, $Notice) {
    $client = $Notice.client
    if ($client -isnot [string] -or $client -cnotin @('vscode','remote')) { return $true }
    if (-not (Test-ChimeTurnVerified $Notice)) { return $true }
    # A global summary has no single conversation to open.
    if (($Notice.kind -ne 'allDone' -or $Notice.route) -and
        ([bool]$Notice.route.remote -ne ($client -ceq 'remote'))) { return $true }
    return $client -ceq 'remote' -and (Test-ChimeRemoteMonitorOff $Settings)
}

# A worker keeps the switch timestamp it started under, including through a
# snooze or repeat. A quick off/on must still invalidate the old worker.
function Test-ChimeSwitchBlocked($Settings, $Notice) {
    if ($Settings.enabled -eq $false -or [long]$Settings.alertsSince -ne [long]$Notice.alertsSince) { return $true }
    if ($Notice.client -ceq 'remote' -and [long]$Settings.remoteAlertsSince -ne [long]$Notice.remoteAlertsSince) { return $true }
    # A fresh installation can run before its first settings save. Once an
    # explicit switch was observed, losing the file must not turn it back on.
    return $Notice.hasSwitch -and $Settings.enabled -isnot [bool]
}

function Test-ChimeNoticeBlocked($Settings, $Notice) {
    return (Test-ChimeSourceBlocked $Settings $Notice) -or (Test-ChimeSwitchBlocked $Settings $Notice)
}

function Test-ChimeWorkerCancelled($Notice) {
    try { return Test-ChimeNoticeBlocked (Read-ChimePolicy) $Notice }
    catch { return $true }
}

# A snooze or repeat can last five minutes. Stop the idle worker early on a
# switch change without holding a playback lock or polling at audio speed.
function Wait-ChimeReminder($Notice, [long]$Milliseconds) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        if (Test-ChimeWorkerCancelled $Notice) { return $false }
        $left = $Milliseconds - $clock.ElapsedMilliseconds
        if ($left -le 0) { return $true }
        Start-Sleep -Milliseconds ([Math]::Min(2000L, $left))
    }
}

function Get-ChimePromptBlock($Notice) {
    if ($Notice.route.approvalProject) {
        if (-not (Get-ChimeApprovalProject $Notice)) { return 'resolved' }
    } elseif ($Notice.route.remote) {
        $kind = if ($Notice.kind -eq 'timeout') { $Notice.promptKind } else { $Notice.kind }
        $remote = Get-ChimeRemotePrompt $Notice $kind
        if ($remote -eq 'offline') { return 'expired' }
        if ($remote -eq 'resolved') { return 'resolved' }
    } elseif ($Notice.kind -eq 'timeout') {
        if (-not (Test-ChimePending $Notice $Notice.promptKind)) { return 'resolved' }
    } elseif (Test-ChimeResolved $Notice) { return 'resolved' }
}

function Test-ChimeOutputBlocked($Notice, [switch]$Preview, [string]$Channel, [string]$RuleDirectory, [switch]$BeforeStart) {
    try {
        if ($Preview) { return $false }
        # Window lookup, WAV loading and voice initialization may outlast a
        # request. Keep the session scan out of the frequent audio/card poll,
        # and read the switches *after* the scan in case it took a while.
        if ($BeforeStart -and $Notice.kind -in @('approval','question','timeout')) {
            if ((Test-ChimeNoticeBlocked (Read-ChimePolicy) $Notice) -or (Get-ChimePromptBlock $Notice)) { return $true }
        }
        $settings = Read-ChimePolicy
        if ((Test-ChimeNoticeBlocked $settings $Notice) -or $settings.mode -eq 'silent' -or
            $settings.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return $true }
        if (-not $Channel -or -not $Notice.kind -or -not $settings) { return $false }

        # Recheck the original project even when a batch card no longer has
        # a chat route. Switching off one output must not stop its siblings.
        if (-not $RuleDirectory) { $RuleDirectory = $Notice.chimeProject }
        $profile = Get-ChimeProfile $settings $RuleDirectory
        if ($Notice.route.approvalProject -and $profile.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return $true }
        $rule = Get-ChimeRule $settings $profile $Notice.kind $Notice.promptKind
        if (-not $rule.enabled) { return $true }
        if ($Notice.kind -eq 'timeout' -and ($profile.events.($Notice.promptKind).enabled -eq $false -or
            $settings.repeatSeconds -notin @(30,60,120,300) -or
            ($Notice.repeatSeconds -and $settings.repeatSeconds -ne $Notice.repeatSeconds))) { return $true }
        $mode = Get-ChimeMode $settings $profile $Notice.kind
        if ($mode -in @('quiet','silent')) { return $true }
        switch ($Channel) {
            'sound'   { return $mode -eq 'meeting' -or $rule.volume -le 0 }
            'voice'   { return $mode -ne 'normal' -or -not $rule.voice -or $rule.voiceVolume -le 0 }
            'desktop' { return -not $rule.desktop }
            'flash'   { return $mode -eq 'meeting' -or -not $settings.flash -or $Notice.kind -eq 'allDone' }
        }
        return $true
    } catch { return $true }
}

function Test-ChimeDelayMuted($Settings, $Job) {
    if (Test-ChimeNoticeBlocked $Settings $Job.notice) { return $true }
    $profile = Get-ChimeProfile $Settings $Job.ruleDirectory
    $kind = $Job.notice.kind
    if ($profile.events.$kind.enabled -eq $false -or
        $Settings.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return $true }
    return (Get-ChimeMode $Settings $profile $kind) -in @('quiet', 'silent')
}

function Wait-ChimeAway($Job) {
    $notice = $Job.notice
    $route = $notice.route
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $away = $null
    while ($clock.Elapsed.TotalMinutes -lt 5) {
        $settings = Read-ChimePolicy
        if ($settings.awaySeconds -ne $Job.awaySeconds -or (Test-ChimeDelayMuted $settings $Job)) { return 'quiet' }
        if ([IO.File]::Exists((Join-Path $chimeDirectory "receipts\$($Job.id).done"))) { return 'resolved' }
        Refresh-ChimeRouteFocus $route
        if (Test-ChimeViewing $route) {
            # Returning during the configured grace period cancels a transient tab switch.
            $away = $null
        } else {
            if (-not $away) { $away = [Diagnostics.Stopwatch]::StartNew() }
            if ($away.Elapsed.TotalSeconds -ge $Job.awaySeconds) {
                if ($notice.route.remote -and (Get-ChimeRemotePrompt $notice $notice.kind) -eq 'offline') { return 'expired' }
                if (Test-ChimePending $notice $notice.kind) { return }
                if (Test-ChimeResolved $notice) { return 'resolved' }
                return 'expired'
            }
        }
        Start-Sleep -Milliseconds 750
    }
    return 'focus'
}

function Test-ChimeProjectBusy([string]$Directory) {
    # A disconnected monitor or an older snapshot cannot confirm idle state.
    $live = Read-ChimeLive -Remote:($Directory -like 'ssh:*')
    if ($live.busyProjects -isnot [array]) { return $true }
    if ($Directory -notlike 'ssh:*' -and $live.monitor.partial) {
        if (-not $live.unavailableProjects) { return $true }
        foreach ($project in $live.unavailableProjects) {
            if (-not $project -or $project -eq $Directory) { return $true }
        }
    }
    if ($Directory -like 'ssh:*') { return $live.busyProjects -ccontains $Directory }
    return $live.busyProjects -contains $Directory
}

# Keep only temporary IDs and timing on disk. Each worker holds its own route
# and policy, so muting a project can withdraw just its own members.
function Update-ChimeBatch($Job, [string]$Directory, [switch]$Join, [switch]$Withdraw, [int]$DelaySeconds) {
    $group = 'all'
    if ($Job.settleSeconds) { $group = $Directory.TrimEnd('\').ToUpperInvariant() }
    # Keep older workers and other clients out of a verified completion count.
    $hash = (Get-ChimeDigest ($chimeDirectory + '/turn/' + $Job.notice.client + '/' +
        (Get-ChimeAlertStamp $Job.notice) + '/' + $group)).Replace('/', '-').Substring(0, 24)
    $mutex = [Threading.Mutex]::new($false, "Local\CodexChimeBatch-$hash")
    $owned = $false
    try {
        try { $owned = $mutex.WaitOne(1500) } catch [Threading.AbandonedMutexException] { $owned = $true }
        if (-not $owned) { throw 'Batch counter busy.' }
        $queue = Join-Path $chimeDirectory 'queue'
        [void][IO.Directory]::CreateDirectory($queue)
        $file = Join-Path $queue "$hash.batch"
        $last = $null
        if ([IO.File]::Exists($file)) {
            try { $last = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file)) } catch { }
        }
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $members = @(foreach ($member in $last.members) {
            if ($member.at -le $now - 60000 -or $member.at -gt $now) { continue }
            if (($Join -or $Withdraw) -and $member.id -eq $Job.id) { continue }
            if ($member.pid -ne $PID -and -not (Get-Process -Id $member.pid -ErrorAction SilentlyContinue)) { continue }
            if ($Join) { $member.ready = $false }
            $member
        })
        if ($Join) {
            $members += @{ id = $Job.id; at = $now; pid = $PID; ready = $false }
        } elseif ($Withdraw) {
            if (-not $members.Count) { [IO.File]::Delete($file); return }
        } else {
            # A new join restarts the shared deadline. Every worker must recheck
            # its own settings after that deadline before the last one can claim.
            $self = $members | Where-Object id -eq $Job.id
            if (-not $self) { return 0 } # already claimed
            if ($now - $members[-1].at -lt 1000 * $DelaySeconds) { return -1 }
            $ready = $self.ready
            $self.ready = $true
            if ($members[-1].id -eq $Job.id -and $members.ready -notcontains $false) {
                [IO.File]::Delete($file)
                return $members.Count
            }
            if ($ready) { return -1 }
        }
        $temp = "$file.$PID.tmp"
        try {
            $record = @{ members = $members }
            [IO.File]::WriteAllText($temp, (ConvertTo-Json $record -Depth 3 -Compress))
            Publish-ChimeFile $temp $file
        } finally { [IO.File]::Delete($temp) }
        if (-not $Join -and -not $Withdraw) { return -1 } # peers still checking
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Wait-ChimeBatch($Job, [string]$Directory) {
    $seconds = if ($Job.settleSeconds) { $Job.settleSeconds } else { $Job.batchSeconds }
    Update-ChimeBatch $Job $Directory -Join
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $quietStart = 0
    $finished = $false
    try {
        while ($clock.Elapsed.TotalSeconds -lt 60) {
            Start-Sleep -Milliseconds 500
            $settings = Read-ChimePolicy
            if ((Test-ChimeDelayMuted $settings $Job) -or (Test-ChimeAllDone $settings) -or
                ($Job.settleSeconds -and $settings.settleSeconds -ne $Job.settleSeconds) -or
                ($Job.batchSeconds -and $settings.batchSeconds -ne $Job.batchSeconds)) { return 'quiet' }
            if ($Job.settleSeconds -and (Test-ChimeProjectBusy $Directory)) {
                $quietStart = $clock.Elapsed.TotalSeconds
            }
            if ($clock.Elapsed.TotalSeconds - $quietStart -lt $seconds) { continue }
            $count = Update-ChimeBatch $Job $Directory -DelaySeconds $seconds
            if ($count -lt 0) { continue }
            $finished = $true
            $Job.batchCount = $count
            if (-not $count) { return 'merged' }
            return
        }
        return 'expired'
    } finally {
        if (-not $finished) { Update-ChimeBatch $Job $Directory -Withdraw }
    }
}

function Start-ChimeCardAction($Job, [ValidateSet('open','fallback')][string]$Kind) {
    $folder = Join-Path $chimeDirectory 'actions'
    [void][IO.Directory]::CreateDirectory($folder)
    $base = Join-Path $folder ([guid]::NewGuid().ToString())
    $request = @{
        at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        id = $Job.id
        kind = $Kind
        alertsSince = [long]$Job.notice.alertsSince
        remoteAlertsSince = [long]$Job.notice.remoteAlertsSince
        event = $Job.notice.kind
        client = $Job.notice.client
        vscodeOnly = $Job.notice.vscodeOnly
        turnVerified = $Job.notice.turnVerified
        route = $Job.notice.route
    }
    if ($Kind -eq 'fallback') {
        $request.ruleDirectory = if ($Job.ruleDirectory) { $Job.ruleDirectory } else { $Job.notice.chimeProject }
        $request.promptKind = $Job.notice.promptKind
    }
    try {
        [IO.File]::WriteAllText("$base.tmp", (ConvertTo-Json $request -Compress -Depth 4))
        [IO.File]::Move("$base.tmp", "$base.json")
    } finally { [IO.File]::Delete("$base.tmp") }
    return @{ path = $base; elapsed = [Diagnostics.Stopwatch]::StartNew() }
}

function Get-ChimeActionResult($Request) {
    $result = $Request.path + '.result'
    try {
        if ([IO.File]::Exists($result)) {
            $ok = [IO.File]::ReadAllText($result) -ceq 'ok'
            [IO.File]::Delete($result)
            if ($ok) { return 'ok' }
            return 'failed'
        }
        if ($Request.elapsed.Elapsed.TotalSeconds -lt 8) { return 'pending' }
        [IO.File]::Delete($Request.path + '.json')
    } catch { }
    return 'failed'
}

# A slot holds one small record. A newer completion for the same session
# replaces its lease; a waiting request can displace the oldest completion.
function Set-ChimeCardSlot($Job, [int]$Slots, $Release) {
    $lock = [Threading.Mutex]::new($false, 'Local\CodexChimeCardSlots')
    $owned = $false
    try {
        try { $owned = $lock.WaitOne(1200) } catch [Threading.AbandonedMutexException] { $owned = $true }
        if (-not $owned) { return }
        if ($Release) {
            if ((Read-ChimeJson $Release.name).id -eq $Release.id) {
                [IO.File]::Delete((Join-Path $chimeDirectory $Release.name))
            }
            return
        }
        $session = $Job.notice.route.session
        $kind = $Job.notice.kind
        $selected = $null
        $oldest = $null
        [void][IO.Directory]::CreateDirectory((Join-Path $chimeDirectory 'queue'))
        for ($i = 0; $i -lt $Slots; $i++) {
            $current = Read-ChimeJson "queue\$i.card"
            if (-not $current -or -not (Get-Process -Id $current.pid -ErrorAction SilentlyContinue)) {
                if ($null -eq $selected) { $selected = $i }
                continue
            }
            if ($current.kind -ne 'complete') { continue }
            if ($kind -eq 'complete' -and $session -and $current.session -eq $session) {
                if ($current.at -gt $Job.notice.at) { return @{ superseded = $true } }
                $selected = $i
                break
            }
            if (-not $oldest -or $current.at -lt $oldest.at) { $oldest = $current }
        }
        if ($null -eq $selected -and $kind -in @('approval','question','timeout')) { $selected = $oldest.index }
        if ($null -eq $selected) { return }
        $lease = @{
            index = $selected; name = "queue\$selected.card"; id = [guid]::NewGuid().ToString()
            pid = $PID; session = $session; kind = $kind; at = $Job.notice.at
        }
        $file = Join-Path $chimeDirectory $lease.name
        try {
            [IO.File]::WriteAllText("$file.tmp", (ConvertTo-Json $lease -Compress))
            Publish-ChimeFile "$file.tmp" $file
        } finally { [IO.File]::Delete("$file.tmp") }
        return $lease
    } finally {
        if ($owned) { $lock.ReleaseMutex() }
        $lock.Dispose()
    }
}

function Get-ChimeCardArea($Job) {
    $primary = [Windows.SystemParameters]::WorkArea
    if ($Job.cardScreen -ne 'source') { return $primary }
    try {
        $route = $Job.notice.route
        if (-not $route.windowId -or $route.remote) { return $primary }
        Initialize-ChimeWindows
        $folder = if ($route.source -eq 'multi') { $route.name } else { $route.project }
        $target = [ChimeWindows]::Target($folder)
        if ($target -eq [IntPtr]::Zero) { return $primary }
        $hostInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$([uint32]$route.host)" -Property ParentProcessId,Name
        if ($hostInfo.Name -notin @('Code.exe', 'Code - Insiders.exe')) { return $primary }
        Initialize-ChimeFlash
        $title = [ChimeFlash]::Title($target, $hostInfo.ParentProcessId)
        if ([ChimeWindows]::Rank($title, $folder) -ne $folder.Length) { return $primary }
        Add-Type -AssemblyName System.Windows.Forms
        $area = [Windows.Forms.Screen]::FromHandle($target).WorkingArea
        $scale = [Windows.Media.VisualTreeHelper]::GetDpi([Windows.Controls.Border]::new())
        return [Windows.Rect]::new($area.Left / $scale.DpiScaleX, $area.Top / $scale.DpiScaleY,
            $area.Width / $scale.DpiScaleX, $area.Height / $scale.DpiScaleY)
    } catch { return $primary }
}

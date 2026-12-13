# Background-only work runs before entering the shared playback queue.
function Read-ChimeJson([string]$Name) {
    $file = Join-Path $chimeDirectory $Name
    if (-not [IO.File]::Exists($file)) { return }
    # Polling workers should not block the settings editor's atomic rename.
    $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite, Delete')
    try {
        $reader = [IO.StreamReader]::new($stream)
        try { return ConvertFrom-Json -InputObject $reader.ReadToEnd() }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Read-ChimePolicy {
    return Read-ChimeJson 'settings.json'
}

function Read-ChimeLive {
    try {
        $live = Read-ChimeJson 'live.json'
        if ($live.monitor.status -eq 'listening' -and $live.owner -and
            (Get-Process -Id $live.owner -ErrorAction SilentlyContinue)) { return $live }
    } catch { return }
}

function Test-ChimeStalled($Notice, $Settings) {
    if ($Settings.monitor -eq $false -or $Settings.idleMinutes -notin @(3,5,10,15,30)) { return $false }
    $cutoff = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 60000 * $Settings.idleMinutes
    if (-not $Notice.activityAt -or $Notice.activityAt -gt $cutoff) { return $false }
    $live = Read-ChimeLive
    foreach ($task in $live.tasks) {
        if ($live.routes.($task.id).session -ne $Notice.route.session) { continue }
        return $task.running -and -not $task.pendingCount -and $task.lastActivity -eq $Notice.activityAt
    }
    return $false
}

function Test-ChimePresentation {
    try { return (Read-ChimePolicy).presentation -eq $true }
    catch { return $true }
}

function Test-ChimeDelayMuted($Settings, $Job) {
    $profile = Get-ChimeProfile $Settings $Job.ruleDirectory
    $kind = $Job.notice.kind
    if ($Settings.enabled -eq $false -or $profile.events.$kind.enabled -eq $false -or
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
        if ($route.focused -and (-not $route.activeSession -or $route.activeSession -eq $route.session)) {
            # The editor can momentarily lose its identity during a tab change.
            $away = $null
        } else {
            if (-not $away) { $away = [Diagnostics.Stopwatch]::StartNew() }
            if ($away.Elapsed.TotalSeconds -ge $Job.awaySeconds) {
                if (-not (Test-ChimePending $notice $notice.kind)) { return 'resolved' }
                return
            }
        }
        Start-Sleep -Milliseconds 750
    }
    return 'focus'
}

function Test-ChimeProjectBusy([string]$Directory) {
    # When the monitor is disconnected there is no evidence the group is idle.
    $live = Read-ChimeLive
    if (-not $live) { return $true }
    foreach ($task in $live.tasks) {
        if ($task.stale -or (-not $task.running -and -not $task.pendingCount)) { continue }
        if ($live.routes.($task.id).project -eq $Directory) { return $true }
    }
    return $false
}

# One expiring counter per project (or one global counter). A newer completion
# takes over the timer. Inactive workers never hold the playback or history lock.
function Update-ChimeBatch($Job, [string]$Directory, [switch]$Join) {
    $group = 'all'
    if ($Job.settleSeconds) { $group = $Directory.TrimEnd('\').ToUpperInvariant() }
    $hash = (Get-ChimeDigest ($chimeDirectory + '/' + $group)).Replace('/', '-').Substring(0, 24)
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
        if (-not $Join) {
            if ($last.id -ne $Job.id) { return 0 }
            [IO.File]::Delete($file)
            return [int]$last.count
        }
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $count = 1
        if ($last.at -le $now -and $last.at -gt $now - 60000) { $count += [int]$last.count }
        $temp = "$file.$PID.tmp"
        try {
            $record = @{id = $Job.id; count = $count; at = $now}
            [IO.File]::WriteAllText($temp, (ConvertTo-Json $record -Compress))
            Publish-ChimeFile $temp $file
        } finally { [IO.File]::Delete($temp) }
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
    $cancel = $null
    while ($clock.Elapsed.TotalSeconds -lt 60) {
        Start-Sleep -Milliseconds 500
        $settings = Read-ChimePolicy
        if ((Test-ChimeDelayMuted $settings $Job) -or (Test-ChimeAllDone $settings) -or
            ($Job.settleSeconds -and $settings.settleSeconds -ne $Job.settleSeconds) -or
            ($Job.batchSeconds -and $settings.batchSeconds -ne $Job.batchSeconds)) {
            $cancel = 'quiet'
            break
        }
        if ($Job.settleSeconds -and (Test-ChimeProjectBusy $Directory)) {
            $quietStart = $clock.Elapsed.TotalSeconds
        }
        if ($clock.Elapsed.TotalSeconds - $quietStart -ge $seconds) { break }
    }
    $Job.batchCount = Update-ChimeBatch $Job $Directory
    if ($cancel) { return $cancel }
    if (-not $Job.batchCount) { return 'merged' }
    if ($clock.Elapsed.TotalSeconds - $quietStart -lt $seconds) { return 'expired' }
}

function Get-ChimeCardArea($Job) {
    $primary = [Windows.SystemParameters]::WorkArea
    if ($Job.cardScreen -ne 'source') { return $primary }
    try {
        $route = $Job.notice.route
        if (-not $route.windowId) { return $primary }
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

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('chime-float-' + [guid]::NewGuid())
$chimeDirectory = $sandbox
$registry = Join-Path $sandbox 'workspaces'
[void][IO.Directory]::CreateDirectory($registry)

function Click-ChimeButton($Control) {
    $Control.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}

try {
    . (Join-Path $root 'chime-routing.ps1')
    . (Join-Path $root 'chime-windows.ps1')
    . (Join-Path $root 'chime-flash.ps1')
    Initialize-ChimeWindows
    Initialize-ChimeFlash
    $route = @{ project = $sandbox; host = $PID; windowId = [guid]::NewGuid().ToString() }
    if ((Invoke-ChimeFlash $route) -ne 'skipped') { throw 'Missing window should be skipped' }
    $registration = @{ host = $PID; roots = @($sandbox); windowId = $route.windowId; focused = $false }
    $file = Join-Path $registry "$PID.json"
    [IO.File]::WriteAllText($file, (ConvertTo-Json $registration))
    if ((Invoke-ChimeFlash $route) -ne 'skipped') { throw 'Unexpected flash for non-Code process' }
    $route.windowId = [guid]::NewGuid().ToString()
    if ((Invoke-ChimeFlash $route) -ne 'skipped') { throw 'Stale route should be skipped' }

    . (Join-Path $root 'chime-float.ps1') -Directory $sandbox -OwnerPid $PID
    $frame = [Windows.Threading.DispatcherFrame]::new()
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $tasks = foreach ($status in @('approval','question','running','completed','failed','cancelled')) {
        @{ id = [guid]::NewGuid().ToString(); status = $status; project = '商城 API <Demo>'
           startedAt = $now - 123000; updatedAt = $now; unread = $status -eq 'approval' }
    }
    $snapshot = @{ floating = $true; language = 'zh'; tasks = $tasks }
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot -Depth 5))
    New-ChimePanel
    if (-not (Update-ChimePanel)) { throw 'Panel closed too soon' }
    if ($rows.Children.Count -ne 6 -or $window.FindName('Summary').Text -ne '1 运行 · 2 待处理') {
        throw 'State counts or rows are wrong'
    }
    $row = $rows.Children[0]
    if ($row.FindName('Project').Text -ne '商城 API <Demo>') { throw 'Incorrect project label' }
    if ($rows.Children[3].FindName('Clock').Text -ne '02:03') { throw 'Invalid completion time' }
    if ($rows.Children[1].FindName('Read').Visibility -ne 'Collapsed') { throw 'Already read' }
    $window.Left = 99999
    Limit-ChimePosition
    if ($window.Left -eq 99999) { throw 'Offscreen layout not clamped' }
    # Exercise native dispatch on a hidden test handle without touching the user's taskbar.
    $handle = [Windows.Interop.WindowInteropHelper]::new($window).EnsureHandle()
    if ([ChimeFlash]::Title($handle, $PID) -ne 'Codex Chime') { throw 'Native owner check failed' }
    if ([ChimeFlash]::Title($handle, 0)) { throw 'Unrelated window accepted' }
    & {
        function Get-ChimeFlashTarget { return $handle }
        if ((Invoke-ChimeFlash $route) -ne 'ok') { throw 'Native taskbar dispatch failed' }
    }
    $stdout = [Console]::Out
    $writer = [IO.StringWriter]::new()
    try {
        [Console]::SetOut($writer)
        Click-ChimeButton $row.FindName('Open')
        Click-ChimeButton $row.FindName('Read')
        Click-ChimeButton $window.FindName('Fold')
        Click-ChimeButton $window.FindName('Pin')
        Click-ChimeButton $window.FindName('Dismiss')
    } finally {
        [Console]::SetOut($stdout)
    }
    $actions = @($writer.ToString().Trim().Split([char]10) | ConvertFrom-Json)
    if (($actions.action -join ',') -ne 'open,read,close' -or $actions[0].id -ne $tasks[0].id -or
        $actions[1].id -ne $tasks[0].id) { throw 'Unexpected panel commands' }
    New-ChimePanel
    if ($list.Visibility -ne 'Collapsed' -or $window.Topmost) { throw 'Layout not restored' }
    $snapshot.language = 'en'
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot -Depth 5))
    if (-not (Update-ChimePanel) -or $window.FindName('Summary').Text -ne '1 active · 2 waiting') {
        throw 'Live language update failed'
    }
    $snapshot.tasks = @()
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot))
    if (-not (Update-ChimePanel) -or $rows.Children[0].Text -ne 'No recent tasks') { throw 'Missing empty state' }
    $snapshot.floating = $false
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot))
    if (Update-ChimePanel) { throw 'Panel ignored disable switch' }
    $stopping = $true
    $window.Close()
    Write-Output 'Codex Chime floating panel and flash routing tests passed'
} finally {
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-float-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}

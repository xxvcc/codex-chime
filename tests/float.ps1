$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('chime-float-' + [guid]::NewGuid())
$chimeDirectory = $sandbox
$registry = Join-Path $sandbox 'workspaces'
[void][IO.Directory]::CreateDirectory($registry)

function Click-ChimeButton($Control) {
    $Control.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}

function Click-ChimeMenuItem($Item) {
    if ($Item.IsCheckable) { $Item.IsChecked = -not $Item.IsChecked }
    $Item.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.MenuItem]::ClickEvent))
}

try {
    . (Join-Path $root 'chime-routing.ps1')
    . (Join-Path $root 'chime-windows.ps1')
    . (Join-Path $root 'chime-flash.ps1')
    Initialize-ChimeWindows
    Initialize-ChimeFlash
    Add-Type -AssemblyName PresentationFramework
    $cardJob = @{
        language = 'zh'; notice = @{ kind = 'question'; client = 'remote'; route = @{ session = 'chat'; hostLabel = 'web-01' } }
    }
    $view = New-ChimeCardView $cardJob '等待你回复' 'A <B> · web-01' $true $true
    if ($view.Card.Width -ne 340 -or $view.Card.Height -ne 148 -or
        $view.Card.Background.Color.ToString() -ne '#FF222831' -or
        $view.ClientLabel.Text -ne 'SSH' -or -not $view.ClientIcon.Text -or
        $view.Project.Text -ne 'A <B>' -or $view.HostName.Text -ne 'web-01' -or
        $view.Open.Content -ne '打开会话' -or $view.Later.Content -ne '稍后提醒') {
        throw 'Unexpected default remote notification card'
    }
    $cardJob.cardTheme = 'light'
    $cardJob.language = 'en'
    $cardJob.width = 280
    $cardJob.notice = @{ kind = 'complete'; client = 'desktop' }
    $cardJob.summary = 'A long summary. ' * 6
    $view = New-ChimeCardView $cardJob 'Task complete' 'Project' $false $false
    $view.Card.Measure([Windows.Size]::new(280, 188))
    $view.Card.Arrange([Windows.Rect]::new(0, 0, 280, 188))
    if ($view.Card.Background.Color.ToString() -ne '#FFFCFDFF' -or
        $view.ClientLabel.Text -ne 'Desktop' -or $view.ClientLabel.ActualWidth -le 0 -or
        $view.Open.Visibility -ne 'Collapsed' -or $view.Server.Visibility -ne 'Collapsed' -or
        $view.Later.Content -ne 'Close' -or $view.Later.ActualWidth -lt 240 -or $view.Summary.ActualHeight -gt 36) {
        throw 'Passive light cards must fit the narrowest size without offering navigation'
    }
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
    Click-ChimeButton $window.FindName('Fold')
    $tasks[1].pendingCount = 2
    $tasks[1].running = $true
    $tasks[1].remaining = 3
    $tasks[1].waitingSince = $now - 10000
    $tasks[1].pinned = $true
    $tasks[1].title = 'Payment setup'
    $tasks[1].project = 'Chime'
    $tasks[1].bound = $true
    $tasks[1].color = '#B45309'
    $tasks[3].updatedAt = $now - 75000
    $tasks[4].hidden = $true
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot -Depth 5))
    if (-not (Update-ChimePanel) -or $window.FindName('Summary').Text -ne '2 active · 3 waiting') {
        throw 'Simultaneous running and waiting counts lost'
    }
    $row = $rows.Children[0]
    if ($rows.Children.Count -ne 5 -or $row.Tag.id -ne $tasks[1].id -or
        $row.FindName('Status').Text -notlike '*3 questions*' -or $row.FindName('Clock').Text -notlike '00:*') {
        throw 'Pin order, hidden status or elapsed waiting time incorrect'
    }
    $menu = New-ChimeTaskMenu $row.Tag
    $writer = [IO.StringWriter]::new()
    try {
        [Console]::SetOut($writer)
        foreach ($item in $menu.Items) { Click-ChimeMenuItem $item }
    } finally {
        [Console]::SetOut($stdout)
    }
    $actions = @($writer.ToString().Trim().Split([char]10) | ConvertFrom-Json)
    if (($actions.action -join ',') -ne 'pin,rename,bind,unbind,muteTurn,mute30,dismiss' -or $actions[0].id -ne $tasks[1].id) {
        throw 'Session menu actions or ids incorrect'
    }
    $remoteMenu = New-ChimeTaskMenu @{hostLabel='SSH demo'; muted=$true}
    $remoteActions = $remoteMenu.Items | ForEach-Object { $_.Tag.action }
    if ($remoteActions -contains 'bind' -or $remoteActions -notcontains 'unmute') { throw 'Remote menu actions' }
    $query.Text = 'PAYMENT'
    if ($rows.Children.Count -ne 1 -or $rows.Children[0].Tag.id -ne $tasks[1].id) { throw 'Title search failed' }
    Click-ChimeButton $window.FindName('Clear')
    $viewMenu = New-ChimeViewMenu
    Click-ChimeMenuItem $viewMenu.Items[2]
    if ($rows.Children.Count -ne 4) { throw 'Read completion did not auto-hide' }
    Click-ChimeMenuItem $viewMenu.Items[3]
    if ($rows.Children.Count -ne 6) { throw 'Show dismissed failed' }
    Click-ChimeMenuItem $viewMenu.Items[0]
    if ($rows.Children.Count -ne 2) { throw 'Waiting filter failed' }
    Click-ChimeMenuItem $viewMenu.Items[1]
    if ($rows.Children.Count -ne 4 -or $rows.Children[0].Text -notlike 'Chime*') { throw 'Project grouping failed' }
    $tasks[0].project = $tasks[1].project
    $tasks[0].projectKey = 'one'
    $tasks[1].projectKey = 'two'
    Update-ChimeRows $snapshot
    if ($rows.Children.Count -ne 4 -or $rows.Children[0].Text -ne 'Chime · 1' -or
        $rows.Children[2].Text -ne 'Chime · 1') { throw 'Same-name projects merged' }
    Click-ChimeMenuItem $viewMenu.Items[6].Items[2]
    Click-ChimeMenuItem $viewMenu.Items[5]
    $leaveTime = [DateTime]::UtcNow.AddSeconds(-6)
    if (-not (Update-ChimePanel) -or $window.Width -ne 260 -or $list.Visibility -ne 'Collapsed') {
        throw 'Automatic compact view failed'
    }
    $stopping = $true
    $window.Close()
    New-ChimePanel
    if (-not $options.waiting -or $window.Opacity -ne 0.8 -or $manualFold) { throw 'View preferences not restored' }
    $snapshot.tasks = @()
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot))
    if (-not (Update-ChimePanel) -or $rows.Children[0].Text -ne 'No recent tasks') { throw 'Missing empty state' }
    $snapshot.floating = $false
    [IO.File]::WriteAllText($liveFile, (ConvertTo-Json $snapshot))
    if (Update-ChimePanel) { throw 'Panel ignored disable switch' }
    $window.Close()
    Write-Output 'Codex Chime floating panel and flash routing tests passed'
} finally {
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-float-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}

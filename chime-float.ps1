param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][int]$OwnerPid
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms
$liveFile = Join-Path $Directory 'live.json'
$layoutFile = Join-Path $Directory 'float.json'
$colors = @{
    running = '#65E5BD'; question = '#85C9FF'; approval = '#FFBF79'
    completed = '#A4B2BA'; failed = '#FF9898'; cancelled = '#C6B4FF'
}

function Send-ChimeAction([string]$Action, [string]$Id) {
    [Console]::Out.WriteLine((ConvertTo-Json @{ action = $Action; id = $Id } -Compress))
    [Console]::Out.Flush()
}

function Save-ChimeLayout {
    $screen = Get-ChimeScreen
    $scale = [Windows.Media.VisualTreeHelper]::GetDpi($window)
    $layout = @{
        left = $window.Left
        top = $window.Top
        display = $screen.DeviceName
        offsetX = $window.Left - $screen.WorkingArea.Left / $scale.DpiScaleX
        offsetY = $window.Top - $screen.WorkingArea.Top / $scale.DpiScaleY
        pinned = $window.Topmost
        collapsed = $manualFold
        opacity = $window.Opacity
        options = $options
    }
    try {
        $temp = "$layoutFile.$PID.tmp"
        [IO.File]::WriteAllText($temp, (ConvertTo-Json $layout -Compress))
        if ([IO.File]::Exists($layoutFile)) {
            [IO.File]::Replace($temp, $layoutFile, [Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temp, $layoutFile)
        }
    } catch { } # The live panel can still work with read-only preferences.
}

function Get-ChimeScreen {
    # WPF measures in device-independent units. Screen works in physical pixels.
    $scale = [Windows.Media.VisualTreeHelper]::GetDpi($window)
    $point = [Drawing.Point]::new($window.Left * $scale.DpiScaleX, $window.Top * $scale.DpiScaleY)
    return [Windows.Forms.Screen]::FromPoint($point)
}

function Limit-ChimePosition([switch]$Snap) {
    $scale = [Windows.Media.VisualTreeHelper]::GetDpi($window)
    $area = (Get-ChimeScreen).WorkingArea
    $left = $area.Left / $scale.DpiScaleX
    $right = $area.Right / $scale.DpiScaleX - $window.Width
    if ($Snap -and $options.snap) {
        if ($window.Left -lt $left + 24) { $window.Left = $left }
        if ($window.Left -gt $right - 24) { $window.Left = $right }
    }
    $window.Left = [Math]::Max($area.Left / $scale.DpiScaleX,
        [Math]::Min($window.Left, $area.Right / $scale.DpiScaleX - $window.Width))
    $window.Top = [Math]::Max($area.Top / $scale.DpiScaleY,
        [Math]::Min($window.Top, $area.Bottom / $scale.DpiScaleY - $window.ActualHeight))
}

function Set-ChimeFold([bool]$Folded) {
    $compact = if ($Folded) { 'Collapsed' } else { 'Visible' }
    $list.Visibility = $compact
    $window.FindName('SearchBar').Visibility = $compact
    $window.FindName('Brand').Visibility = $compact
    $window.FindName('Pin').Visibility = $compact
    $width = if ($Folded) { 260 } else { 378 }
    if ($width -ne $window.Width) {
        # Keep the same right edge for panels docked on the right.
        $area = (Get-ChimeScreen).WorkingArea
        $scale = [Windows.Media.VisualTreeHelper]::GetDpi($window)
        if (($window.Left + $window.Width / 2) * $scale.DpiScaleX -gt $area.Left + $area.Width / 2) {
            $window.Left += $window.Width - $width
        }
        $window.Width = $width
    }
    Set-ChimeButtons
}

function New-ChimeViewMenu {
    $menu = [Windows.Controls.ContextMenu]::new()
    $labels = [ordered]@{
        waiting = @('仅看待处理', 'Waiting only')
        grouped = @('按项目分组', 'Group by project')
        archive = @('已读完成任务 1 分钟后收起', 'Hide read completions after 1 min')
        reveal = @('显示已收起', 'Show dismissed')
        snap = @('拖到屏幕边缘时吸附', 'Snap near screen edges')
        fold = @('鼠标离开 5 秒后折叠', 'Fold after 5 seconds away')
    }
    foreach ($key in $labels.Keys) {
        $item = [Windows.Controls.MenuItem]::new()
        $item.Tag = $key
        $item.Header = $labels[$key][[int]$english]
        $item.IsCheckable = $true
        $item.IsChecked = $options[$key]
        $item.Add_Click({
            $options[$this.Tag] = $this.IsChecked
            $script:leaveTime = [DateTime]::UtcNow
            if ($this.Tag -eq 'fold' -and -not $manualFold) { Set-ChimeFold $false }
            Update-ChimeRows $currentSnapshot
            Save-ChimeLayout
        })
        [void]$menu.Items.Add($item)
    }
    $opacity = [Windows.Controls.MenuItem]::new()
    $opacity.Header = if ($english) { 'Opacity' } else { '不透明度' }
    foreach ($percent in 100,90,80,70) {
        $item = [Windows.Controls.MenuItem]::new()
        $item.Header = "$percent%"
        $item.Tag = $percent / 100.0
        $item.IsChecked = $window.Opacity -eq $item.Tag
        $item.Add_Click({
            $window.Opacity = $this.Tag
            Save-ChimeLayout
        })
        [void]$opacity.Items.Add($item)
    }
    [void]$menu.Items.Add($opacity)
    return $menu
}

function Open-ChimeMenu($Button, $Menu) {
    $script:openMenu = $Menu
    $Menu.PlacementTarget = $Button
    $Menu.Placement = 'Bottom'
    $Menu.Add_Closed({ $script:leaveTime = [DateTime]::UtcNow })
    $Menu.IsOpen = $true
}

function Set-ChimeButtons {
    $pin = $window.FindName('Pin')
    $fold = $window.FindName('Fold')
    $pin.Foreground = if ($window.Topmost) { '#65E5BD' } else { '#BACBD2' }
    if ($window.Topmost) {
        $pin.ToolTip = if ($english) { 'Unpin' } else { '取消置顶' }
    } else {
        $pin.ToolTip = if ($english) { 'Keep on top' } else { '置顶' }
    }
    if ($list.Visibility -eq 'Collapsed') {
        $fold.Content = [char]0xE70D
        $fold.ToolTip = if ($english) { 'Expand' } else { '展开' }
    } else {
        $fold.Content = [char]0xE70E
        $fold.ToolTip = if ($english) { 'Collapse' } else { '折叠' }
    }
    $window.FindName('Dismiss').ToolTip = if ($english) { 'Turn off floating window' } else { '关闭悬浮窗' }
    $window.FindName('View').ToolTip = if ($english) { 'View options' } else { '显示选项' }
    $window.FindName('Hint').Text = if ($english) { 'Search project or conversation' } else { '搜索项目或会话' }
    $window.FindName('Clear').ToolTip = if ($english) { 'Clear search' } else { '清除搜索' }
    $window.FindName('View').Foreground = if ($options.waiting -or $options.reveal) { '#FFBF79' } else { '#BACBD2' }
}

function New-ChimePanel {
    # Only static XAML is parsed. Project labels are assigned as plain text.
    $script:window = [Windows.Markup.XamlReader]::Parse(@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="Codex Chime" Width="378" SizeToContent="Height" WindowStyle="None"
 ShowActivated="False" ShowInTaskbar="False" Topmost="True" ResizeMode="NoResize"
 Background="Transparent" AllowsTransparency="True" FontFamily="Segoe UI, Microsoft YaHei UI"
 Foreground="#EDF3F4" UseLayoutRounding="True">
 <Window.Resources>
  <Style TargetType="Button">
   <Setter Property="BorderThickness" Value="0"/>
   <Setter Property="Foreground" Value="#BACBD2"/>
   <Setter Property="Cursor" Value="Hand"/>
   <Setter Property="Background" Value="Transparent"/>
   <Setter Property="Template">
    <Setter.Value>
     <ControlTemplate TargetType="Button">
      <Border Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
              BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="6" Padding="{TemplateBinding Padding}">
       <ContentPresenter VerticalAlignment="Center" HorizontalAlignment="{TemplateBinding HorizontalContentAlignment}"/>
      </Border>
     </ControlTemplate>
    </Setter.Value>
   </Setter>
   <Style.Triggers>
    <Trigger Property="IsMouseOver" Value="True"><Setter Property="Background" Value="#314347"/></Trigger>
    <Trigger Property="IsKeyboardFocused" Value="True"><Setter Property="Background" Value="#374B50"/></Trigger>
   </Style.Triggers>
  </Style>
 </Window.Resources>
 <Border Background="#141D21" BorderBrush="#47615F" BorderThickness="1" CornerRadius="12" Padding="7">
  <StackPanel>
   <DockPanel Height="29">
    <StackPanel DockPanel.Dock="Right" Orientation="Horizontal">
     <Button Name="View" Content="&#xE712;" Width="28" FontFamily="Segoe MDL2 Assets"/>
     <Button Name="Pin" Content="&#xE718;" Width="28" FontFamily="Segoe MDL2 Assets"/>
     <Button Name="Fold" Width="28" FontFamily="Segoe MDL2 Assets"/>
     <Button Name="Dismiss" Content="&#xE711;" Width="28" FontFamily="Segoe MDL2 Assets"/>
    </StackPanel>
    <DockPanel Name="Grip" Background="Transparent" Cursor="SizeAll" Margin="7,0,4,0">
     <TextBlock Name="Brand" Text="Codex Chime" FontWeight="SemiBold" FontSize="14" Margin="0,0,10,0" VerticalAlignment="Center"/>
     <Viewbox StretchDirection="DownOnly" HorizontalAlignment="Left">
      <TextBlock Name="Summary" Foreground="#65E5BD" VerticalAlignment="Center"/>
     </Viewbox>
    </DockPanel>
   </DockPanel>
   <Border Name="SearchBar" Height="30" Margin="3,6,3,2" CornerRadius="6" Background="#233238">
    <DockPanel>
     <Button DockPanel.Dock="Right" Name="Clear" Width="28" Content="&#xE894;" FontFamily="Segoe MDL2 Assets" Visibility="Collapsed"/>
     <TextBlock DockPanel.Dock="Left" VerticalAlignment="Center" FontFamily="Segoe MDL2 Assets" Text="&#xE721;" Margin="9,0,6,0" Foreground="#99B1BA"/>
     <Grid>
      <TextBlock Name="Hint" Foreground="#A4B2BA" VerticalAlignment="Center" Margin="3,0,0,0" IsHitTestVisible="False"/>
      <TextBox Name="Query" Foreground="White" CaretBrush="White" Background="Transparent" BorderThickness="0" VerticalContentAlignment="Center" MaxLength="120"/>
     </Grid>
    </DockPanel>
   </Border>
   <ScrollViewer Name="List" VerticalScrollBarVisibility="Auto" MaxHeight="350" Margin="0,5,0,0">
    <StackPanel Name="Rows"/>
   </ScrollViewer>
  </StackPanel>
 </Border>
</Window>
'@)
    $script:list = $window.FindName('List')
    $script:rows = $window.FindName('Rows')
    $script:query = $window.FindName('Query')
    $script:currentSnapshot = $null
    $script:openMenu = $null
    $script:leaveTime = [DateTime]::UtcNow
    $script:manualFold = $false
    $script:options = @{ waiting = $false; grouped = $false; archive = $false; reveal = $false; snap = $true; fold = $false }
    $script:lastSnapshot = ''
    $area = [Windows.SystemParameters]::WorkArea
    $window.Left = $area.Right - $window.Width - 18
    $window.Top = $area.Top + 36
    if ([IO.File]::Exists($layoutFile)) {
        try {
            $layout = ConvertFrom-Json ([IO.File]::ReadAllText($layoutFile))
            if ([Math]::Abs([double]$layout.left) -lt 100000 -and [Math]::Abs([double]$layout.top) -lt 100000) {
                $window.Left = $layout.left
                $window.Top = $layout.top
            }
            if ($layout.pinned -is [bool]) { $window.Topmost = $layout.pinned }
            if ($layout.opacity -in @(1, 0.9, 0.8, 0.7)) { $window.Opacity = $layout.opacity }
            foreach ($key in @($options.Keys)) {
                if ($layout.options.$key -is [bool]) { $options[$key] = $layout.options.$key }
            }
            $script:manualFold = $layout.collapsed -eq $true
            $screen = [Windows.Forms.Screen]::AllScreens | Where-Object DeviceName -eq $layout.display
            if ($screen -and [Math]::Abs([double]$layout.offsetX) -lt 100000 -and [Math]::Abs([double]$layout.offsetY) -lt 100000) {
                $scale = [Windows.Media.VisualTreeHelper]::GetDpi($window)
                $window.Left = $screen.WorkingArea.Left / $scale.DpiScaleX + $layout.offsetX
                $window.Top = $screen.WorkingArea.Top / $scale.DpiScaleY + $layout.offsetY
            }
        } catch { }
    }
    if ($manualFold) { $window.Width = 260 }
    Set-ChimeFold $manualFold
    $window.FindName('View').Add_Click({ Open-ChimeMenu $this (New-ChimeViewMenu) })
    $window.FindName('Clear').Add_Click({ $query.Clear() })
    $query.Add_KeyDown({ if ($_.Key -eq 'Escape') { $query.Clear() } })
    $query.Add_TextChanged({
        $window.FindName('Hint').Visibility = if ($query.Text) { 'Collapsed' } else { 'Visible' }
        $window.FindName('Clear').Visibility = if ($query.Text) { 'Visible' } else { 'Collapsed' }
        if ($currentSnapshot) { Update-ChimeRows $currentSnapshot }
    })
    $window.Add_MouseEnter({
        if ($options.fold -and -not $manualFold) { Set-ChimeFold $false }
    })
    $window.Add_MouseLeave({ $script:leaveTime = [DateTime]::UtcNow })
    $window.Add_SizeChanged({ Limit-ChimePosition })
    $window.FindName('Grip').Add_MouseLeftButtonDown({
        if ($_.LeftButton -eq 'Pressed') {
            $window.DragMove()
            Limit-ChimePosition -Snap
            Save-ChimeLayout
        }
    })
    $window.FindName('Pin').Add_Click({
        $window.Topmost = -not $window.Topmost
        Set-ChimeButtons
        Save-ChimeLayout
    })
    $window.FindName('Fold').Add_Click({
        $script:manualFold = $list.Visibility -eq 'Visible'
        Set-ChimeFold $manualFold
        $script:leaveTime = [DateTime]::UtcNow
        Save-ChimeLayout
    })
    $window.FindName('Dismiss').Add_Click({ $window.Close() })
    $window.Add_Closed({
        if (-not $stopping) { Send-ChimeAction 'close' }
        $frame.Continue = $false
    })
}

function New-ChimeTaskMenu($Task) {
    $menu = [Windows.Controls.ContextMenu]::new()
    $labels = [ordered]@{
        pin = if ($Task.pinned) { @('取消置顶会话', 'Unpin conversation') } else { @('置顶会话', 'Pin conversation') }
        rename = @('设置会话别名', 'Set conversation alias')
    }
    if (-not $Task.hostLabel) { $labels.bind = @('绑定项目窗口', 'Bind to a project window') }
    if ($Task.bound) { $labels.unbind = @('解除绑定', 'Remove binding') }
    if ($Task.muted) {
        $labels.unmute = @('恢复完成提醒', 'Resume completion alerts')
    } else {
        $labels.muteTurn = @('本轮完成静音', 'Mute completion this turn')
        $labels.mute30 = @('完成静音 30 分钟', 'Mute completions for 30 minutes')
    }
    $labels.dismiss = if ($Task.hidden) { @('恢复本轮', 'Restore this turn') } else { @('本轮收起', 'Dismiss this turn') }
    foreach ($key in $labels.Keys) {
        $item = [Windows.Controls.MenuItem]::new()
        $item.Tag = @{ action = $key; id = $Task.id }
        $item.Header = $labels[$key][[int]$english]
        $item.Add_Click({ Send-ChimeAction $this.Tag.action $this.Tag.id })
        [void]$menu.Items.Add($item)
    }
    return $menu
}

function New-ChimeRow($Task, $Status) {
    $row = [Windows.Markup.XamlReader]::Parse(@'
<DockPanel xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Height="53" Margin="0,1">
 <Button Name="More" DockPanel.Dock="Right" FontFamily="Segoe MDL2 Assets" Content="&#xE712;" Width="28" Height="28"/>
 <Button Name="Read" DockPanel.Dock="Right" FontFamily="Segoe MDL2 Assets" Content="&#xE73E;"
  Width="28" Height="28" Margin="3,0,0,0" Foreground="#65E5BD"/>
 <Button Name="Open" HorizontalContentAlignment="Stretch" Padding="8,0">
  <DockPanel>
   <TextBlock Name="Clock" DockPanel.Dock="Right" FontFamily="Consolas" FontSize="13"
     VerticalAlignment="Center" Margin="8,0,0,0" Foreground="#BACBD2"/>
   <StackPanel VerticalAlignment="Center">
    <TextBlock Name="Project" FontSize="14" FontWeight="SemiBold" Foreground="#EDF3F4" TextTrimming="CharacterEllipsis"/>
    <TextBlock Name="Status" Margin="0,1,0,0" TextTrimming="CharacterEllipsis"/>
   </StackPanel>
  </DockPanel>
 </Button>
</DockPanel>
'@)
    $row.Tag = $Task
    $title = [string]$Task.project
    if ($Task.hostLabel -and -not $options.grouped) { $title += " · $($Task.hostLabel)" }
    if ($Task.title -and $Task.title -ne $Task.project) {
        $title = if ($options.grouped) { $Task.title } else { "$title · $($Task.title)" }
    }
    if ($Task.pinned) { $title = "★ $title" }
    $row.FindName('Project').Text = $title
    if ($Task.color -match '^#[a-f0-9]{6}$') {
        $row.FindName('Open').BorderBrush = $Task.color
        $row.FindName('Open').BorderThickness = '3,0,0,0'
    }
    if ($Task.suspected) {
        $Status = if ($english) { 'Possible approval' } else { '疑似待审批' }
    }
    if ($Task.reviewing) {
        $review = if ($english) { 'Reviewing approval' } else { '审批复核中' }
        $Status = if ($Task.pendingCount) { "$Status · $review" } else { $review }
    }
    if ($Task.pendingCount -gt 1) { $Status += " ×$($Task.pendingCount)" }
    if ($Task.remaining -gt 1) {
        $Status += if ($english) { " · $($Task.remaining) questions" } else { " · 剩 $($Task.remaining) 题" }
    }
    if ($Task.running -and $Task.status -ne 'running') {
        $Status += if ($english) { ' · Running' } else { ' · 运行中' }
    }
    if ($Task.offline) {
        $Status = if ($english) { 'SSH offline · Unconfirmed' } else { 'SSH 离线 · 待确认' }
    } elseif ($Task.stale) {
        $Status += if ($english) { ' · Check' } else { ' · 待核实' }
    }
    if ($Task.muted) { $Status += if ($english) { ' · Completions muted' } else { ' · 完成静音' } }
    $row.FindName('Status').Text = $Status
    $row.FindName('Status').Foreground = if ($Task.suspected) { $colors.approval } else { $colors[$Task.status] }
    $open = $row.FindName('Open')
    $open.Tag = $Task.id
    $open.ToolTip = "$title`n$Status"
    $open.Add_Click({ Send-ChimeAction 'open' $this.Tag })
    $more = $row.FindName('More')
    $more.ToolTip = if ($english) { 'Conversation actions' } else { '会话操作' }
    $more.Tag = $Task
    $more.Add_Click({ Open-ChimeMenu $this (New-ChimeTaskMenu $this.Tag) })
    $read = $row.FindName('Read')
    $read.Tag = $Task.id
    if (-not $Task.unread) { $read.Visibility = 'Collapsed' }
    $read.ToolTip = if ($english) { 'Mark as read' } else { '标为已读' }
    $read.Add_Click({ Send-ChimeAction 'read' $this.Tag })
    [void]$rows.Children.Add($row)
}

function Update-ChimeRows($Snapshot) {
    $script:currentSnapshot = $Snapshot
    $script:english = $Snapshot.language -eq 'en'
    Set-ChimeButtons
    $labels = if ($english) {
        @{ running = 'Running'; question = 'Reply needed'; approval = 'Approval requested'
           completed = 'Completed'; failed = 'Failed'; cancelled = 'Cancelled' }
    } else {
        @{ running = '运行中'; question = '等待回复'; approval = '请求审批'
           completed = '已完成'; failed = '失败'; cancelled = '已取消' }
    }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $script:nextArchive = [long]::MaxValue
    $visible = [Collections.Generic.List[object]]::new()
    $filter = $query.Text.Trim()
    $running = 0
    $pending = 0
    foreach ($task in $Snapshot.tasks) {
        if (-not $task.id -or -not $task.status -or -not $labels.ContainsKey($task.status)) { continue }
        $waiting = if ($null -ne $task.pendingCount) { [int]$task.pendingCount }
                   else { [int]($task.status -in @('approval', 'question')) }
        if (-not $task.stale -and -not $task.offline -and ($task.running -or $task.status -eq 'running')) { $running++ }
        $pending += $waiting
        if ($options.waiting -and -not $waiting) { continue }
        if ($task.hidden -and -not $options.reveal) { continue }
        if ($options.archive -and -not $options.reveal -and -not $task.unread -and -not $task.pinned -and
            $task.status -eq 'completed' -and $task.updatedAt) {
            $expiry = [long]$task.updatedAt + 60000L
            if ($expiry -le $now) { continue }
            $script:nextArchive = [Math]::Min($nextArchive, $expiry)
        }
        if ("$($task.project) $($task.title) $($task.hostLabel)".IndexOf($filter, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
        $visible.Add($task)
    }
    $summary = $window.FindName('Summary')
    $summary.Foreground = if ($pending) { '#FFBF79' } else { '#65E5BD' }
    $summary.Text = if ($english) { "$running active · $pending waiting" } else { "$running 运行 · $pending 待处理" }
    $rows.Children.Clear()
    # Preserve the host's waiting order within each pin group.
    $ordered = @($visible | Where-Object pinned) + @($visible | Where-Object { -not $_.pinned })
    if ($options.grouped) {
        $groups = [ordered]@{}
        foreach ($task in $ordered) {
            $project = if ($task.projectKey) { [string]$task.projectKey } else { [string]$task.project }
            if (-not $groups.Contains($project)) { $groups[$project] = [Collections.Generic.List[object]]::new() }
            $groups[$project].Add($task)
        }
        foreach ($group in $groups.GetEnumerator()) {
            $caption = [Windows.Controls.TextBlock]::new()
            $caption.Text = [string]$group.Value[0].project
            if ($group.Value[0].hostLabel) { $caption.Text += " · $($group.Value[0].hostLabel)" }
            $caption.Text += " · $($group.Value.Count)"
            $caption.TextTrimming = 'CharacterEllipsis'
            $caption.Foreground = '#85C9FF'
            $caption.Margin = '8,7,7,2'
            [void]$rows.Children.Add($caption)
            foreach ($task in $group.Value) { New-ChimeRow $task $labels[$task.status] }
        }
    } else {
        foreach ($task in $ordered) { New-ChimeRow $task $labels[$task.status] }
    }
    if (-not $rows.Children.Count) {
        $empty = [Windows.Controls.TextBlock]::new()
        $empty.Margin = '7,8,7,10'
        $empty.Foreground = '#A4B2BA'
        $empty.Text = if ($english) { 'No recent tasks' } else { '暂无近期任务' }
        if ($filter -or $Snapshot.tasks.Count) {
            $empty.Text = if ($english) { 'No matches. Check search or view options.' } else { '没有匹配项，请检查搜索或显示选项。' }
        }
        [void]$rows.Children.Add($empty)
    }
}

function Update-ChimePanel {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    try {
        # Allow the host to atomically publish a new snapshot while this one is open.
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = [IO.File]::Open($liveFile, 'Open', 'Read', $share)
        try {
            $reader = [IO.StreamReader]::new($stream)
            try { $json = $reader.ReadToEnd() } finally { $reader.Dispose() }
        } finally { $stream.Dispose() }
        if ($json -cne $lastSnapshot -or $now -ge $nextArchive) {
            $snapshot = ConvertFrom-Json $json
            if ($snapshot.floating -ne $true) { return $false }
            # Do not move a row out from under a click. Disabling the panel takes
            # effect immediately even if the user hovers over a task or menu.
            if (-not ($list.IsMouseOver -or $openMenu.IsOpen)) {
                Update-ChimeRows $snapshot
                $script:lastSnapshot = $json
            }
        }
    } catch [IO.IOException], [ArgumentException] {
        # Keep the last successful view until the next valid snapshot.
        return $true
    }
    if ($list.Visibility -eq 'Visible') {
        if ($options.fold -and -not ($window.IsMouseOver -or $openMenu.IsOpen -or $query.IsKeyboardFocused) -and
            ([DateTime]::UtcNow - $leaveTime).TotalSeconds -ge 5) {
            Set-ChimeFold $true
        }
        foreach ($row in $rows.Children) {
            $task = $row.Tag
            if (-not $task.startedAt) { continue }
            $end = if ($task.status -in @('running', 'approval', 'question')) { $now } else { $task.updatedAt }
            $start = if ($task.waitingSince) { $task.waitingSince } else { $task.startedAt }
            $elapsed = [TimeSpan]::FromMilliseconds([Math]::Max(0L, [long]$end - [long]$start))
            $clock = $row.FindName('Clock')
            $clock.Text = '{0:00}:{1:00}' -f [Math]::Floor($elapsed.TotalMinutes), $elapsed.Seconds
            if ($task.waitingSince) { $clock.ToolTip = if ($english) { 'Time waiting' } else { '已等待' } }
        }
    }
    return $true
}

if ($MyInvocation.InvocationName -eq '.') { return }
$owner = [Diagnostics.Process]::GetProcessById($OwnerPid)
$frame = [Windows.Threading.DispatcherFrame]::new()
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromSeconds(1)
$timer.Add_Tick({
    if ($owner.HasExited -or -not (Update-ChimePanel)) {
        $script:stopping = $true
        $window.Close()
    } elseif (-not $window.IsMouseOver) {
        Limit-ChimePosition
    }
})
try {
    New-ChimePanel
    if (-not (Update-ChimePanel)) { return }
    $window.Show()
    $timer.Start()
    [Windows.Threading.Dispatcher]::PushFrame($frame)
} finally {
    $timer.Stop()
    $owner.Dispose()
}

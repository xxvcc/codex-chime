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
    $layout = @{
        left = $window.Left
        top = $window.Top
        pinned = $window.Topmost
        collapsed = $list.Visibility -eq 'Collapsed'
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

function Limit-ChimePosition {
    # WPF measures in device-independent units. Screen works in physical pixels.
    $scale = [Windows.Media.VisualTreeHelper]::GetDpi($window)
    $point = [Drawing.Point]::new($window.Left * $scale.DpiScaleX, $window.Top * $scale.DpiScaleY)
    $area = [Windows.Forms.Screen]::FromPoint($point).WorkingArea
    $window.Left = [Math]::Max($area.Left / $scale.DpiScaleX,
        [Math]::Min($window.Left, $area.Right / $scale.DpiScaleX - $window.Width))
    $window.Top = [Math]::Max($area.Top / $scale.DpiScaleY,
        [Math]::Min($window.Top, $area.Bottom / $scale.DpiScaleY - $window.ActualHeight))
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
}

function New-ChimePanel {
    # Only static XAML is parsed. Project labels are assigned as plain text.
    $script:window = [Windows.Markup.XamlReader]::Parse(@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="Codex Chime" Width="340" SizeToContent="Height" WindowStyle="None"
 ShowActivated="False" ShowInTaskbar="False" Topmost="True" ResizeMode="NoResize"
 Background="Transparent" AllowsTransparency="True" FontFamily="Segoe UI, Microsoft YaHei UI"
 Foreground="#EDF3F4" UseLayoutRounding="True">
 <Window.Resources>
  <Style TargetType="Button">
   <Setter Property="Foreground" Value="#BACBD2"/>
   <Setter Property="Cursor" Value="Hand"/>
   <Setter Property="Background" Value="Transparent"/>
   <Setter Property="Template">
    <Setter.Value>
     <ControlTemplate TargetType="Button">
      <Border Background="{TemplateBinding Background}" CornerRadius="6" Padding="{TemplateBinding Padding}">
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
     <Button Name="Pin" Content="&#xE718;" Width="28" FontFamily="Segoe MDL2 Assets"/>
     <Button Name="Fold" Width="28" FontFamily="Segoe MDL2 Assets"/>
     <Button Name="Dismiss" Content="&#xE711;" Width="28" FontFamily="Segoe MDL2 Assets"/>
    </StackPanel>
    <StackPanel Name="Grip" Orientation="Horizontal" Background="Transparent" Cursor="SizeAll">
     <TextBlock Text="Codex Chime" FontWeight="SemiBold" FontSize="14" Margin="7,0,10,0" VerticalAlignment="Center"/>
     <TextBlock Name="Summary" Foreground="#65E5BD" VerticalAlignment="Center"/>
    </StackPanel>
   </DockPanel>
   <ScrollViewer Name="List" VerticalScrollBarVisibility="Auto" MaxHeight="350" Margin="0,5,0,0">
    <StackPanel Name="Rows"/>
   </ScrollViewer>
  </StackPanel>
 </Border>
</Window>
'@)
    $script:list = $window.FindName('List')
    $script:rows = $window.FindName('Rows')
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
            if ($layout.collapsed -eq $true) { $list.Visibility = 'Collapsed' }
        } catch { }
    }
    $window.Add_SizeChanged({ Limit-ChimePosition })
    $window.FindName('Grip').Add_MouseLeftButtonDown({
        if ($_.LeftButton -eq 'Pressed') {
            $window.DragMove()
            Limit-ChimePosition
            Save-ChimeLayout
        }
    })
    $window.FindName('Pin').Add_Click({
        $window.Topmost = -not $window.Topmost
        Set-ChimeButtons
        Save-ChimeLayout
    })
    $window.FindName('Fold').Add_Click({
        $list.Visibility = if ($list.Visibility -eq 'Visible') { 'Collapsed' } else { 'Visible' }
        Set-ChimeButtons
        Save-ChimeLayout
    })
    $window.FindName('Dismiss').Add_Click({ $window.Close() })
    $window.Add_Closed({
        if (-not $stopping) { Send-ChimeAction 'close' }
        $frame.Continue = $false
    })
}

function New-ChimeRow($Task, $Status) {
    $row = [Windows.Markup.XamlReader]::Parse(@'
<DockPanel xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Height="53" Margin="0,1">
 <Button Name="Read" DockPanel.Dock="Right" FontFamily="Segoe MDL2 Assets" Content="&#xE73E;"
  Width="28" Height="28" Margin="3,0,0,0" Foreground="#65E5BD"/>
 <Button Name="Open" HorizontalContentAlignment="Stretch" Padding="8,0">
  <DockPanel>
   <TextBlock Name="Clock" DockPanel.Dock="Right" FontFamily="Consolas" FontSize="13"
     VerticalAlignment="Center" Margin="8,0,0,0" Foreground="#BACBD2"/>
   <StackPanel VerticalAlignment="Center">
    <TextBlock Name="Project" FontSize="14" FontWeight="SemiBold" Foreground="#EDF3F4" TextTrimming="CharacterEllipsis"/>
    <TextBlock Name="Status" Margin="0,1,0,0"/>
   </StackPanel>
  </DockPanel>
 </Button>
</DockPanel>
'@)
    $row.Tag = $Task
    $row.FindName('Project').Text = $Task.project
    $row.FindName('Status').Text = $Status
    $row.FindName('Status').Foreground = $colors[$Task.status]
    $open = $row.FindName('Open')
    $open.Tag = $Task.id
    $open.ToolTip = if ($english) { "Open · $($Task.project)" } else { "前往项目 · $($Task.project)" }
    $open.Add_Click({ Send-ChimeAction 'open' $this.Tag })
    $read = $row.FindName('Read')
    $read.Tag = $Task.id
    if (-not $Task.unread) { $read.Visibility = 'Collapsed' }
    $read.ToolTip = if ($english) { 'Mark as read' } else { '标为已读' }
    $read.Add_Click({ Send-ChimeAction 'read' $this.Tag })
    [void]$rows.Children.Add($row)
}

function Update-ChimeRows($Snapshot) {
    $script:english = $Snapshot.language -eq 'en'
    Set-ChimeButtons
    $labels = if ($english) {
        @{ running = 'Running'; question = 'Reply needed'; approval = 'Approval requested'
           completed = 'Completed'; failed = 'Failed'; cancelled = 'Cancelled' }
    } else {
        @{ running = '运行中'; question = '等待回复'; approval = '请求审批'
           completed = '已完成'; failed = '失败'; cancelled = '已取消' }
    }
    $rows.Children.Clear()
    $running = 0
    $pending = 0
    foreach ($task in $Snapshot.tasks) {
        if (-not $task.id -or -not $task.status -or -not $labels.ContainsKey($task.status)) { continue }
        if ($task.status -eq 'running') { $running++ }
        if ($task.status -in @('approval', 'question')) { $pending++ }
        New-ChimeRow $task $labels[$task.status]
    }
    $summary = $window.FindName('Summary')
    $summary.Foreground = if ($pending) { '#FFBF79' } else { '#65E5BD' }
    $summary.Text = if ($english) { "$running active · $pending waiting" } else { "$running 运行 · $pending 待处理" }
    if (-not $rows.Children.Count) {
        $empty = [Windows.Controls.TextBlock]::new()
        $empty.Margin = '7,8,7,10'
        $empty.Foreground = '#A4B2BA'
        $empty.Text = if ($english) { 'No recent tasks' } else { '暂无近期任务' }
        [void]$rows.Children.Add($empty)
    }
}

function Update-ChimePanel {
    try {
        # Allow the host to atomically publish a new snapshot while this one is open.
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = [IO.File]::Open($liveFile, 'Open', 'Read', $share)
        try {
            $reader = [IO.StreamReader]::new($stream)
            try { $json = $reader.ReadToEnd() } finally { $reader.Dispose() }
        } finally { $stream.Dispose() }
        if ($json -cne $lastSnapshot) {
            $snapshot = ConvertFrom-Json $json
            if ($snapshot.floating -ne $true) { return $false }
            Update-ChimeRows $snapshot
            $script:lastSnapshot = $json
        }
    } catch [IO.IOException], [ArgumentException] {
        # Keep the last successful view until the next valid snapshot.
        return $true
    }
    if ($list.Visibility -eq 'Visible') {
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        foreach ($row in $rows.Children) {
            $task = $row.Tag
            if (-not $task.startedAt) { continue }
            $end = if ($task.status -in @('running', 'approval', 'question')) { $now } else { $task.updatedAt }
            $elapsed = [TimeSpan]::FromMilliseconds([Math]::Max(0L, [long]$end - [long]$task.startedAt))
            $row.FindName('Clock').Text = '{0:00}:{1:00}' -f [Math]::Floor($elapsed.TotalMinutes), $elapsed.Seconds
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

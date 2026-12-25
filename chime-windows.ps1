param(
    [switch]$ChimeDispatch,
    [ValidateSet('desktop', 'voice', 'all')][string]$TestChannel,
    [string]$TestProject,
    [ValidateSet('complete','approval','question','failed','stalled','timeout','allDone',
        'disconnected','quota','recovered','started','cancelled')][string]$TestKind,
    [ValidateSet('zh', 'en')][string]$TestLanguage = 'zh'
)

# This file is dot-sourced by the player and invoked separately for slow actions.
. (Join-Path $PSScriptRoot 'chime-delivery.ps1')

function Initialize-ChimeWindows {
    if ('ChimeWindows' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

public sealed class ChimeWindows {
    delegate bool Visitor(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

    readonly IntPtr hwnd;
    readonly int processId;
    readonly int rank;

    ChimeWindows(IntPtr handle, int pid, int score) {
        hwnd = handle;
        processId = pid;
        rank = score;
    }

    static readonly Regex EditorSuffix = new Regex(@" - Visual Studio Code(?: - Insiders)?(?: \[[^\]]+\])*$");

    // Prefer a matching workspace over an ancestor. Never choose among tied windows.
    public static int Rank(string title, string folder) {
        if (String.IsNullOrEmpty(folder)) return 0;
        var suffixMatch = EditorSuffix.Match(title);
        int end = suffixMatch.Success ? suffixMatch.Index : title.LastIndexOf(" - ", StringComparison.Ordinal);
        if (end < 1) return 0;
        string workspace = " - " + title.Substring(0, end).Trim();
        // Display names such as "demo [SSH: dev]" are not filesystem paths.
        // Path.GetFileName on Windows treats the colon as a drive separator.
        if (!folder.Contains("\\") && !folder.Contains("/"))
            return workspace.EndsWith(" - " + folder, StringComparison.OrdinalIgnoreCase) ? folder.Length : 0;
        string directory = folder.TrimEnd('\\');
        while (!String.IsNullOrEmpty(directory)) {
            string suffix = " - " + Path.GetFileName(directory);
            if (workspace.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                return directory.Length;
            directory = Path.GetDirectoryName(directory);
        }
        return 0;
    }

    public static ChimeWindows Find(string folder) {
        if (String.IsNullOrEmpty(folder) || folder.IndexOfAny(Path.GetInvalidPathChars()) >= 0)
            return null;
        int best = 0;
        ChimeWindows target = null;
        EnumWindows(delegate(IntPtr hwnd, IntPtr ignored) {
            if (!IsWindowVisible(hwnd)) return true;
            var title = new StringBuilder(1024);
            if (GetWindowText(hwnd, title, title.Capacity) == 0) return true;
            int rank = Rank(title.ToString(), folder);
            if (rank == 0 || rank < best) return true;
            int pid;
            GetWindowThreadProcessId(hwnd, out pid);
            try {
                using (var process = Process.GetProcessById(pid)) {
                    if (process.ProcessName != "Code" && process.ProcessName != "Code - Insiders") return true;
                }
            } catch (ArgumentException) { return true; }
              catch (InvalidOperationException) { return true; }
              catch (System.ComponentModel.Win32Exception) { return true; }
            target = rank > best ? new ChimeWindows(hwnd, pid, rank) : null;
            best = rank;
            return true;
        }, IntPtr.Zero);
        return target;
    }

    public static IntPtr Target(string folder) {
        var match = Find(folder);
        return match == null ? IntPtr.Zero : match.hwnd;
    }

    // A new window may have acquired the same project name since the card opened.
    bool StillMatches(string folder) {
        var current = Find(folder);
        return current != null && current.hwnd == hwnd && current.processId == processId
            && current.rank == rank;
    }

    public bool Activate(string folder) {
        if (!StillMatches(folder)) return false;
        if (IsIconic(hwnd)) {
            if (!ShowWindowAsync(hwnd, 9)) return false; // SW_RESTORE
            for (int i = 0; i < 25 && IsIconic(hwnd); ++i) System.Threading.Thread.Sleep(20);
            if (IsIconic(hwnd) || !StillMatches(folder)) return false;
        }
        if (GetForegroundWindow() != hwnd && !SetForegroundWindow(hwnd)) return false;
        for (int i = 0; i < 15 && GetForegroundWindow() != hwnd; ++i) System.Threading.Thread.Sleep(20);
        return GetForegroundWindow() == hwnd && !IsIconic(hwnd) && StillMatches(folder);
    }
}
'@
}

function Save-ChimeReceipt {
    param($Job, $Channels)
    if (-not $Job.id) { return }
    # The first save reserves this ID. The worker inherits it via the serialized job.
    $reserve = $Job.receiptId -ne $Job.id
    if ($reserve) {
        if ($Job -is [System.Collections.IDictionary]) { $Job.receiptId = $Job.id }
        else { $Job | Add-Member -NotePropertyName receiptId -NotePropertyValue $Job.id -Force }
    }
    $mutex = [Threading.Mutex]::new($false, 'Local\CodexChimeHistory')
    $locked = $false
    try {
        try { $locked = $mutex.WaitOne(1000) }
        catch [Threading.AbandonedMutexException] { $locked = $true }
        if (-not $locked) { return }
        $folder = Join-Path $chimeDirectory 'receipts'
        $file = Join-Path $folder "$([guid]$Job.id).json"
        # Clear and rotation remove the reservation under this same mutex.
        if (-not $reserve -and -not [IO.File]::Exists($file)) { return }
        [void][IO.Directory]::CreateDirectory($folder)
        $temp = $file + '.tmp'
        try {
            [IO.File]::WriteAllText($temp, (ConvertTo-Json $Channels -Compress))
            Publish-ChimeFile $temp $file
        } finally { [IO.File]::Delete($temp) }
    } catch { } finally {
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Get-ChimeTitles($Language) {
    if ($Language -eq 'en') {
        return @{
            complete = 'Task complete'; approval = 'Approval requested'; question = 'Waiting for your reply'
            failed = 'Task failed'; allDone = 'Task summary'; started = 'Task started'; cancelled = 'Task cancelled'
            stalled = 'No recent task activity'; timeout = 'Still waiting for input'
            disconnected = 'Connection problem'; quota = 'Usage limit reached'; recovered = 'Session responding again'
        }
    }
    return @{
        complete = '任务已完成'; approval = '收到审批请求'; question = '等待你回复'
        failed = '任务失败'; allDone = '任务汇总'; started = '任务已开始'; cancelled = '任务已取消'
        stalled = '任务长时间无新记录'; timeout = '等待超时'
        disconnected = '连接异常'; quota = '额度不足'; recovered = '会话恢复响应'
    }
}

function Test-ChimeCounts($Counts) {
    foreach ($field in 'total','completed','failed','cancelled') {
        $value = $Counts.$field
        if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0) { return $false }
    }
    return $Counts.total -gt 1 -and $Counts.total -eq $Counts.completed + $Counts.failed + $Counts.cancelled
}

function Format-ChimeCounts($Counts, $Language) {
    $total = $Counts.total
    if ($Language -eq 'en') {
        if ($Counts.completed -eq $total) { return "All $total tasks completed" }
        $text = "$total tasks ended, $($Counts.completed) completed"
        if ($Counts.failed) { $text += ", $($Counts.failed) failed" }
        if ($Counts.cancelled) { $text += ", $($Counts.cancelled) cancelled" }
    } else {
        if ($Counts.completed -eq $total) { return "全部 $total 个任务已完成" }
        $text = "$total 个任务已结束，$($Counts.completed) 个成功"
        if ($Counts.failed) { $text += "，$($Counts.failed) 个失败" }
        if ($Counts.cancelled) { $text += "，$($Counts.cancelled) 个取消" }
    }
    return $text
}

function Format-ChimeDuration($Milliseconds, $Language) {
    if ($null -eq $Milliseconds -or $Milliseconds -lt 0) { return '' }
    $total = [long][Math]::Floor($Milliseconds / 1000)
    $minutes = [long][Math]::Floor($total / 60)
    $seconds = $total % 60
    if ($Language -eq 'en') { return "$minutes min $seconds sec" }
    return "$minutes 分 $seconds 秒"
}

function Format-ChimeSpeech($Job, $Name, $Title) {
    $template = $Job.template
    if (-not $template) { $template = if ($Job.language -eq 'en') { '{project}, {event}' } else { '{project}，{event}' } }
    $values = @{
        project = $Name
        event = $Title
        duration = Format-ChimeDuration $Job.durationMs $Job.language
        time = (Get-Date).ToString('HH:mm')
    }
    return [regex]::Replace($template, '\{(project|event|duration|time)\}', {
        param($match)
        return [string]$values[$match.Groups[1].Value]
    })
}

function Get-ChimeCardTheme([string]$Theme) {
    if ($Theme -eq 'system') {
        try {
            $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
            if ((Get-ItemPropertyValue -LiteralPath $key -Name AppsUseLightTheme -ErrorAction Stop) -eq 1) {
                return 'light'
            }
        } catch { }
    }
    if ($Theme -eq 'light') { return 'light' }
    return 'dark'
}

function New-ChimeCardView {
    param($Job, [string]$Title, [string]$Project, [bool]$CanOpen, [bool]$CanSnooze)
    # Keep the template static. Project names, hosts and summaries are plain text.
    $card = [Windows.Markup.XamlReader]::Parse(@'
<Border xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        CornerRadius="13" BorderThickness="1" Padding="16,11,15,13"
        TextElement.FontFamily="Segoe UI, Microsoft YaHei UI"
        UseLayoutRounding="True">
    <Border.Resources>
        <Style TargetType="Button">
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="FontSize" Value="13"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border Background="{TemplateBinding Background}" CornerRadius="7"
                                BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1">
                            <Grid>
                                <Border Name="Highlight" Background="White" Opacity="0" CornerRadius="6"/>
                                <ContentPresenter VerticalAlignment="Center" HorizontalAlignment="Center"/>
                            </Grid>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Highlight" Property="Opacity" Value="0.10"/>
                            </Trigger>
                            <Trigger Property="IsPressed" Value="True">
                                <Setter TargetName="Highlight" Property="Opacity" Value="0.22"/>
                            </Trigger>
                            <Trigger Property="IsEnabled" Value="False">
                                <Setter Property="Opacity" Value="0.65"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>
    </Border.Resources>
    <Grid>
        <Grid.RowDefinitions>
            <RowDefinition Height="22"/>
            <RowDefinition/>
            <RowDefinition Height="32"/>
        </Grid.RowDefinitions>
        <DockPanel>
            <Button Name="Dismiss" DockPanel.Dock="Right" FontFamily="Segoe MDL2 Assets" FontSize="11"
                    Content="&#xE711;" Background="Transparent" BorderBrush="Transparent" Width="24" Margin="8,0,-4,0"/>
            <TextBlock Name="Clock" DockPanel.Dock="Right" FontSize="12" VerticalAlignment="Center"/>
            <Border DockPanel.Dock="Left" Width="16" Height="16" Background="#64E0BD" CornerRadius="5" Margin="0,0,7,0">
                <Path Stroke="#073432" StrokeThickness="1.5" StrokeStartLineCap="Round" StrokeEndLineCap="Round"
                      Data="M3.5,7.4 V8.6 M5.75,5.5 V10.5 M8,4 V12 M10.25,6 V10 M12.5,7.4 V8.6"/>
            </Border>
            <TextBlock DockPanel.Dock="Left" FontWeight="SemiBold" FontSize="13" VerticalAlignment="Center" Text="Codex Chime"/>
            <DockPanel Name="Client" Margin="10,0,4,0" VerticalAlignment="Center">
                <TextBlock Name="ClientIcon" FontFamily="Segoe MDL2 Assets" FontSize="12" VerticalAlignment="Center" Margin="0,0,5,0"/>
                <TextBlock Name="ClientLabel" FontSize="12" TextTrimming="CharacterEllipsis"/>
            </DockPanel>
        </DockPanel>
        <StackPanel Name="Info" Grid.Row="1" Background="Transparent" Margin="0,6,0,0">
            <TextBlock Name="Heading" FontSize="17" FontWeight="SemiBold" TextTrimming="CharacterEllipsis" Height="25"/>
            <DockPanel Height="20" HorizontalAlignment="Left">
                <StackPanel Name="Server" DockPanel.Dock="Right" Orientation="Horizontal" VerticalAlignment="Center">
                    <TextBlock Text="  ·  "/>
                    <TextBlock FontFamily="Segoe MDL2 Assets" Text="&#xE839;" VerticalAlignment="Center" Margin="0,0,5,0"/>
                    <TextBlock Name="HostName" FontSize="13" TextTrimming="CharacterEllipsis"/>
                </StackPanel>
                <TextBlock Name="Project" FontSize="13" TextTrimming="CharacterEllipsis" VerticalAlignment="Center"/>
            </DockPanel>
            <TextBlock Name="Summary" FontSize="13" TextWrapping="Wrap" TextTrimming="CharacterEllipsis"
                       LineHeight="18" LineStackingStrategy="BlockLineHeight" MaxHeight="36" Margin="0,4,0,0"/>
        </StackPanel>
        <Grid Grid.Row="2">
            <Grid.ColumnDefinitions>
                <ColumnDefinition/>
                <ColumnDefinition/>
            </Grid.ColumnDefinitions>
            <Button Name="Open" Margin="0,0,4,0" FontWeight="SemiBold" Background="#2865D7" BorderBrush="#3878EF" Foreground="White"/>
            <Button Name="Later" Grid.Column="1" Margin="4,0,0,0"/>
        </Grid>
    </Grid>
</Border>
'@)
    $view = @{ Card = $card }
    foreach ($name in 'Info','Clock','Client','ClientIcon','ClientLabel','Dismiss','Heading','Project','Server','HostName','Summary','Open','Later') {
        $view[$name] = $card.FindName($name)
    }
    $light = (Get-ChimeCardTheme $Job.cardTheme) -eq 'light'
    $card.Background = if ($light) { '#FCFDFF' } else { '#222831' }
    $card.BorderBrush = if ($light) { '#D9E1EB' } else { '#414A58' }
    $foreground = if ($light) { '#111A29' } else { '#F6F8FB' }
    $detail = if ($light) { '#445165' } else { '#C9D3E3' }
    $muted = if ($light) { '#57667C' } else { '#AEB9CA' }
    $card.SetValue([Windows.Documents.TextElement]::ForegroundProperty, [Windows.Media.Brush]$foreground)
    $view.Server.SetValue([Windows.Documents.TextElement]::ForegroundProperty, [Windows.Media.Brush]$muted)
    $view.Client.SetValue([Windows.Documents.TextElement]::ForegroundProperty, [Windows.Media.Brush]$muted)
    $view.Clock.Foreground = $view.Dismiss.Foreground = $muted
    $view.Project.Foreground = $view.Summary.Foreground = $detail
    $view.Later.Background = if ($light) { '#F0F3F7' } else { '#333C49' }
    $view.Later.BorderBrush = if ($light) { '#DDE3EB' } else { '#46505E' }
    $view.Later.Foreground = $foreground

    $card.Width = if ($Job.width -ge 280 -and $Job.width -le 520) { $Job.width } else { 340 }
    $card.Height = if ($Job.summary) { 188 } else { 148 }
    $view.Heading.Text = $Title
    $view.Clock.Text = (Get-Date).ToString('HH:mm')
    # Keep the header short so long project and SSH labels retain the full row.
    $client = switch ($Job.notice.client) {
        'vscode' { @([char]0xE943, 'VS Code') }
        'remote' { @([char]0xE839, 'SSH') }
    }
    if ($client -and $Job.notice.kind -ne 'allDone') {
        $view.ClientIcon.Text = $client[0]
        $view.ClientLabel.Text = $client[1]
        $view.Client.ToolTip = $client[1]
    } else { $view.Client.Visibility = 'Collapsed' }
    $view.Summary.Text = $Job.summary
    $hostLabel = [string]$Job.notice.route.hostLabel
    if ($hostLabel) {
        $suffix = ' · ' + $hostLabel
        if ($Project.EndsWith($suffix, [StringComparison]::Ordinal)) {
            $Project = $Project.Substring(0, $Project.Length - $suffix.Length)
        }
        $view.HostName.Text = $hostLabel
        $view.HostName.MaxWidth = [Math]::Floor(($card.Width - 78) * 0.44)
    } else { $view.Server.Visibility = 'Collapsed' }
    $view.Project.Text = $Project
    foreach ($label in $view.Heading, $view.Project, $view.HostName) {
        if ($label.Text) { $label.ToolTip = $label.Text }
    }
    $english = $Job.language -eq 'en'
    $close = if ($english) { 'Close' } else { '关闭' }
    $view.Dismiss.ToolTip = $close
    [Windows.Automation.AutomationProperties]::SetName($view.Dismiss, $close)
    if ($CanOpen) {
        $view.Info.Cursor = 'Hand'
        $view.Open.Content = if ($Job.notice.route.session) {
            if ($english) { 'Open chat' } else { '打开会话' }
        } else {
            if ($english) { 'Go to window' } else { '返回窗口' }
        }
    } else {
        $view.Open.Visibility = 'Collapsed'
        [Windows.Controls.Grid]::SetColumn($view.Later, 0)
        [Windows.Controls.Grid]::SetColumnSpan($view.Later, 2)
        $view.Later.Margin = '0'
    }
    if ($CanSnooze) {
        $view.Later.Content = if ($english) { 'Remind later' } else { '稍后提醒' }
        $view.Later.ToolTip = if ($english) { 'Show this card once in 5 minutes if still waiting' } else { '若仍在等待，5 分钟后再次显示这张卡片' }
    } else { $view.Later.Content = $close }
    return $view
}

function Show-ChimeCard {
    param([string]$Directory, [string]$Title, [string]$Project, [string]$UnavailableHint, [switch]$Reminder)

    Add-Type -AssemblyName PresentationFramework
    $area = Get-ChimeCardArea $Job
    # Reserve enough space for a two-line summary even when adjacent cards have none.
    $pitch = 200
    $slots = [Math]::Max(1, [int][Math]::Floor(($area.Height - 18) / $pitch))
    $position = Set-ChimeCardSlot $Job $slots
    if (-not $position) {
        if ($Reminder) { return }
        if (-not $Job.id) { throw 'No free notification space.' }
        if (Test-ChimeOutputBlocked $Job.notice -Channel desktop -RuleDirectory $Job.ruleDirectory -BeforeStart) {
            $channels.desktop = 'off'
            return
        }
        $request = Start-ChimeCardAction $Job 'fallback'
        do {
            Start-Sleep -Milliseconds 150
            if (Test-ChimeOutputBlocked $Job.notice -Channel desktop -RuleDirectory $Job.ruleDirectory) {
                $channels.desktop = 'off'
                return
            }
            [void](Complete-ChimeSpeech $speech $channels $Job $ticket)
            $result = Get-ChimeActionResult $request
        } while ($result -eq 'pending')
        $channels.desktop = if ($result -eq 'ok') { 'fallback' } else { 'error' }
        return
    }
    if ($position.superseded) {
        $channels.desktop = 'off'
        return
    }
    try {
        $route = $Job.notice.route
        $canRoute = Test-ChimeRouteId $route.session
        $useHost = $canRoute -and ($route.remote -or (Read-ChimeLive -Remote))
        $target = $null
        if (-not $useHost -and -not $route.remote -and -not $route.approvalProject) {
            try {
                Initialize-ChimeWindows
                $target = [ChimeWindows]::Find($Directory)
            } catch {
                # A restricted host can still display a passive card.
            }
        }
        $canOpen = $canRoute -or $null -ne $target
        $waiting = $Job.notice.kind -in @('approval','question')
        $canSnooze = $waiting -and -not $Reminder -and -not $route.approvalProject -and $Job.notice.session_id
        if (-not $canOpen -and $UnavailableHint) { $Project = $UnavailableHint }
        $view = New-ChimeCardView $Job $Title $Project $canOpen $canSnooze
        $window = [Windows.Window]::new()
        $window.Title = 'Codex Chime'
        $window.WindowStyle = 'None'
        $window.ResizeMode = 'NoResize'
        $window.ShowInTaskbar = $false
        $window.ShowActivated = $false
        $window.Topmost = $true
        $window.AllowsTransparency = $true
        $window.Background = 'Transparent'
        $window.Width = $view.Card.Width + 20
        $window.Height = $view.Card.Height + 20
        $window.Left = $area.Right - $window.Width - 8
        $window.Top = $area.Bottom - $window.Height - 8 - $pitch * $position.index
        $window.Content = $view.Card
        $shadow = [Windows.Media.Effects.DropShadowEffect]::new()
        $shadow.BlurRadius = 10
        $shadow.ShadowDepth = 3
        $shadow.Direction = 270
        $shadow.Opacity = 0.3
        $view.Card.Effect = $shadow
        $window.Tag = if ($canOpen) { 'dismissed' } else { 'unavailable' }
        $action = @{ request = $null }
        $retry = if ($Job.language -eq 'en') { 'Retry' } else { '点击重试' }
        $open = {
            if ($action.request) { return }
            try {
                if ($useHost) {
                    $action.request = Start-ChimeCardAction $Job 'open'
                    $view.Open.IsEnabled = $false
                    $view.Later.IsEnabled = $false
                    $view.Open.Content = if ($Job.language -eq 'en') { 'Opening…' } else { '正在打开…' }
                    return
                }
                $opened = $canRoute -and $route.windowId -and (Request-ChimeOpen $route)
                if ($opened -or ($target -and $target.Activate($Directory))) {
                    $window.Tag = 'activated'
                    $window.Close()
                    return
                }
            } catch { $action.request = $null }
            $view.Open.Content = $retry
            $elapsed.Reset()
            if (-not $view.Card.IsMouseOver) { $elapsed.Start() }
        }
        if ($canOpen) {
            $view.Open.Add_Click($open)
            $view.Info.Add_MouseLeftButtonUp($open)
        }
        $view.Later.Add_Click({
            if ($canSnooze) { $window.Tag = 'snoozed' }
            $window.Close()
        })
        $view.Dismiss.Add_Click({ $window.Close() })
        $window.Add_MouseRightButtonUp({ $window.Close() })
        $window.Add_KeyDown({ if ($_.Key -eq 'Escape') { $window.Close() } })
        $frame = [Windows.Threading.DispatcherFrame]::new()
        $window.Add_Closed({ $frame.Continue = $false })
        $seconds = if ($Job.seconds -ge 3 -and $Job.seconds -le 60) { $Job.seconds } else { 7 }
        $persistent = $Job.keepWaiting -and $waiting
        $elapsed = [Diagnostics.Stopwatch]::new()
        $lifetime = [Diagnostics.Stopwatch]::new()
        $check = @{ next = 4 }
        $view.Card.Add_MouseEnter({ $elapsed.Stop() })
        $view.Card.Add_MouseLeave({ $elapsed.Start() })
        $poll = [Windows.Threading.DispatcherTimer]::new()
        $poll.Interval = [TimeSpan]::FromMilliseconds(180)
        $poll.Add_Tick({
            if (Test-ChimeOutputBlocked $Job.notice -Channel desktop -RuleDirectory $Job.ruleDirectory -Preview:([bool]$TestChannel)) {
                $window.Close()
                return
            }
            [void](Complete-ChimeSpeech $speech $channels $Job $ticket)
            try { $slot = Read-ChimeJson $position.name } catch { return }
            if ($slot.id -ne $position.id) { $window.Close(); return }
            if ($action.request) {
                $result = Get-ChimeActionResult $action.request
                if ($result -eq 'ok') {
                    $window.Tag = 'activated'
                    $window.Close()
                } elseif ($result -eq 'failed') {
                    $action.request = $null
                    $view.Open.IsEnabled = $view.Later.IsEnabled = $true
                    $view.Open.Content = $retry
                    $elapsed.Reset()
                    if (-not $view.Card.IsMouseOver) { $elapsed.Start() }
                }
                return
            }
            if ((-not $persistent -and $elapsed.Elapsed.TotalSeconds -ge $seconds) -or
                ($Job.delay -gt 0 -and $lifetime.Elapsed.TotalSeconds -ge $Job.delay) -or
                $lifetime.Elapsed.TotalHours -ge 24) {
                $window.Close()
                return
            }
            if ($waiting -and $lifetime.Elapsed.TotalSeconds -ge $check.next) {
                $check.next = $lifetime.Elapsed.TotalSeconds + 4
                $done = Join-Path $chimeDirectory "receipts\$($Job.id).done"
                if ([IO.File]::Exists($done) -or (Test-ChimeResolved $Job.notice)) { $window.Close() }
            }
        })
        try {
            # Loading WPF and locating a source window can take longer than
            # the polling interval. Never briefly show an already blocked card.
            if (Test-ChimeOutputBlocked $Job.notice -Channel desktop -RuleDirectory $Job.ruleDirectory -BeforeStart -Preview:([bool]$TestChannel)) {
                $channels.desktop = 'off'
                return
            }
            $window.Show()
            if ($Job.id -and -not $Reminder) {
                $channels.desktop = 'ok'
                Save-ChimeReceipt $Job $channels
            }
            $lifetime.Start()
            if (-not $view.Card.IsMouseOver) { $elapsed.Start() }
            $poll.Start()
            [Windows.Threading.Dispatcher]::PushFrame($frame)
        } finally {
            $poll.Stop()
            if ($window.IsVisible) { $window.Close() }
        }
        return $window.Tag
    } finally {
        Set-ChimeCardSlot -Release $position
    }
}

function Start-ChimeSpeech {
    param([string]$Language, [string]$Text, [int]$Volume, [switch]$Async, [string]$VoiceName, [int]$Rate,
        $Notice, [string]$RuleDirectory)

    Add-Type -AssemblyName System.Speech
    $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $prompt = $null
    try {
        $voice = $synth.GetInstalledVoices() | Where-Object {
            $_.Enabled -and (($_.VoiceInfo.Name -eq $VoiceName -and $VoiceName) -or
                (-not $VoiceName -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $Language))
        } | Select-Object -First 1
        if (-not $voice) { throw 'No matching Windows voice installed.' }
        $synth.SelectVoice($voice.VoiceInfo.Name)
        $synth.Volume = $Volume
        $synth.Rate = $Rate
        if ($Async) {
            if (Test-ChimeOutputBlocked $Notice -Channel voice -RuleDirectory $RuleDirectory -BeforeStart) { return }
            $prompt = $synth.SpeakAsync($Text)
            return @{ synth = $synth; prompt = $prompt }
        }
        $synth.Speak($Text)
    } finally {
        if (-not $Async -or -not $prompt) { $synth.Dispose() }
    }
}

function Stop-ChimeSpeech($Speech) {
    if (-not $Speech -or $Speech.finished -or $Speech.cancelled) { return }
    try {
        if (-not $Speech.prompt.IsCompleted) {
            $Speech.synth.SpeakAsyncCancelAll()
            $Speech.cancelled = $true
        }
    } catch { }
}

function Complete-ChimeSpeech($Speech, $Channels, $Job, $Ticket) {
    if (-not $Speech -or $Speech.finished) { return $true }
    try {
        if (-not $Speech.prompt.IsCompleted -and $Speech.clock.Elapsed.TotalSeconds -lt 25) {
            # This runs from the card timer as well as the voice-only worker.
            if (-not $Speech.cancelled -and (Test-ChimeOutputBlocked $Job.notice -Channel voice -RuleDirectory $Job.ruleDirectory)) {
                Stop-ChimeSpeech $Speech
            }
            return $false
        }
        $Channels.voice = if ($Speech.cancelled) { 'off' } elseif ($Speech.prompt.IsCompleted) { 'ok' } else { 'error' }
    } catch { $Channels.voice = 'error' }
    $Speech.finished = $true
    $Speech.synth.Dispose()
    Exit-ChimePlayback $Ticket
    Save-ChimeReceipt $Job $Channels
    return $true
}

function Get-ChimeDeliveryBlock($Job, $Channels, [switch]$RequirePolicy) {
    $notice = $Job.notice
    $settings = Read-ChimePolicy
    if ($RequirePolicy -and -not $settings) { return 'disabled' }
    if (Test-ChimeNoticeBlocked $settings $notice) { return 'disabled' }
    if ($notice.kind -in @('question','approval','timeout')) {
        $block = Get-ChimePromptBlock $notice
        if ($block) { return $block }
    } elseif ($notice.route.remote -and -not (Get-ChimeRemoteTask $notice.route)) { return 'expired' }
    if ($Job.settleSeconds -and (Test-ChimeProjectBusy $notice.chimeProject)) { return 'expired' }
    if ($notice.kind -eq 'stalled' -and -not (Test-ChimeStalled $notice $settings)) { return 'resolved' }
    if (-not $settings) { return }
    $profile = Get-ChimeProfile $settings $Job.ruleDirectory
    $rule = Get-ChimeRule $settings $profile $notice.kind $notice.promptKind
    if ($rule.enabled -eq $false) { return 'disabled' }
    if ($notice.kind -eq 'timeout' -and ($profile.events.($notice.promptKind).enabled -eq $false -or
        $settings.repeatSeconds -ne $Job.repeatSeconds)) { return 'disabled' }
    if ($settings.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'muted' }
    if ($notice.route.approvalProject -and $profile.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'muted' }
    $mode = Get-ChimeMode $settings $profile $notice.kind
    if ($mode -in @('quiet','silent')) { return 'quiet' }
    if ($settings.focusQuiet -or $Job.awaySeconds) {
        Refresh-ChimeRouteFocus $notice.route
        if ($Job.awaySeconds -and (Test-ChimeViewing $notice.route)) { return 'focus' }
        if (Test-ChimeFocusQuiet $settings $notice.route $notice.kind) { return 'focus' }
    }
    # A queued notification can lose permission to use a channel, never gain it.
    if ($Job.ring -and -not $Channels.sound -and ($mode -eq 'meeting' -or $rule.volume -le 0)) {
        $Job.ring = $false
        $Channels.sound = 'off'
    }
    if ($Job.voice -and ($mode -ne 'normal' -or -not $rule.voice -or $rule.voiceVolume -le 0)) {
        $Job.voice = $false
        $Channels.voice = 'off'
    }
    if ($Job.ring) { $Job.volume = [Math]::Min([int]$Job.volume, [int]$rule.volume) }
    if ($Job.voice) { $Job.voiceVolume = [Math]::Min([int]$Job.voiceVolume, [int]$rule.voiceVolume) }
    if ($Job.flash -and -not $Channels.flash -and ($mode -eq 'meeting' -or -not $settings.flash)) {
        $Job.flash = $false
        $Channels.flash = 'off'
    }
    if ($Job.desktop -and -not $rule.desktop) {
        $Job.desktop = $false
        $Channels.desktop = 'off'
    }
    if (-not $settings.showSummary -and $notice.kind -ne 'allDone') { $Job.summary = '' }
    if ($Job.speakTitle -and -not $settings.speakTitle) { $Job.speakTitle = $false }
    if ($Channels.Count -and -not $Channels.outcome -and -not ($Job.ring -or $Job.desktop -or $Job.voice -or $Job.flash)) {
        # A prompt can lose its last channel in the queue while an independent
        # timeout alert is still scheduled. Keep waiting just as for a silent prompt.
        if (-not $Job.delay) { return 'silent' }
        $Channels.outcome = 'silent'
    }
}

function Invoke-ChimeWorker {
    param($Job)
    $channels = @{}
    $notice = $Job.notice
    # Reject jobs from older workers before they can join a delivery batch.
    if (Test-ChimeSourceBlocked $null $notice) { return }
    $directory = if ($notice.kind -eq 'allDone') { '' } elseif ($notice.chimeProject) { $notice.chimeProject } else { $notice.cwd }
    $projectName = if ($Job.label) { $Job.label } else { [IO.Path]::GetFileName($directory) }
    $titles = Get-ChimeTitles $Job.language
    $title = $titles[$notice.kind]
    if ($notice.kind -eq 'allDone') {
        $projectName = ''
        $Job.summary = Format-ChimeCounts $Job.counts $Job.language
    } elseif ($notice.kind -eq 'timeout') {
        $title = if ($notice.promptKind -eq 'approval') {
            if ($Job.language -eq 'en') { 'Approval still needed' } else { '审批等待超时' }
        } else {
            if ($Job.language -eq 'en') { 'Still waiting for your reply' } else { '回复等待超时' }
        }
    }
    $speech = $null
    $ticket = $null
    if ($notice.kind -eq 'approval' -and $Job.approvalDelay -in @(1, 2, 3)) {
        $remaining = $notice.at + 1000 * $Job.approvalDelay - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if ($remaining -gt 0 -and $remaining -le 3000) { Start-Sleep -Milliseconds $remaining }
    }
    try {
        $skip = $null
        if (Test-ChimeNoticeBlocked (Read-ChimePolicy) $notice) {
            $skip = 'disabled'
        } elseif ($Job.awaySeconds) {
            $skip = Wait-ChimeAway $Job
            $channels.outcome = 'played'
        } elseif ($Job.settleSeconds -or $Job.batchSeconds) {
            $skip = Wait-ChimeBatch $Job $directory
        }
    } catch { $skip = 'error' }
    if ($skip) {
        Save-ChimeReceipt $Job @{ outcome = $skip; sound = 'off'; voice = 'off'; desktop = 'off'; flash = 'off' }
        return
    }
    # Short completion grouping also applies to desktop-only (meeting) jobs.
    if ($Job.ring -or $Job.voice -or $Job.merge) {
        $ticket = Enter-ChimePlayback $notice.kind $directory ([bool]$Job.merge) $notice.client $notice
        if ($ticket.status -in @('merged', 'disabled')) {
            Save-ChimeReceipt $Job @{ outcome = $ticket.status; sound = 'off'; voice = 'off'; desktop = 'off'; flash = 'off' }
            return
        }
        if ($ticket.status -eq 'expired') {
            $channels.outcome = 'expired'
            $channels.voice = 'off'
            $channels.sound = 'off'
            $Job.voice = $false
            $Job.ring = $false
        }
    }
    try { $blocked = Get-ChimeDeliveryBlock $Job $channels }
    catch { $blocked = 'error' }
    if ($blocked) {
        Exit-ChimePlayback $ticket
        Save-ChimeReceipt $Job @{ outcome = $blocked; sound = 'off'; voice = 'off'; desktop = 'off'; flash = 'off' }
        return
    }
    $count = [Math]::Max([int]$ticket.count, [int]$Job.batchCount)
    if ($count -gt 1) {
        $title = if ($Job.language -eq 'en') { "$count tasks complete" } else { "$count 个任务已完成" }
        $Job.durationMs = $null
        $Job.summary = ''
        $Job.speakTitle = $false
        if ($Job.batchSeconds) {
            $projectName = if ($Job.language -eq 'en') { 'Completion summary' } else { '任务汇总' }
            $Job.spoken = ''
            $directory = ''
            if ($Job.flash) { $Job.flash = $false; $channels.flash = 'off' }
        }
    }
    if ($Job.flash) {
        $channels.flash = Invoke-ChimeFlash $notice.route $notice $Job.ruleDirectory
        # Resolving a window can take longer than the approval itself.
        if ($notice.kind -in @('question','approval','timeout')) {
            try { $blocked = Get-ChimeDeliveryBlock $Job $channels }
            catch { $blocked = 'error' }
            if ($blocked) {
                $channels.sound = $channels.voice = $channels.desktop = 'off'
                if ($channels.flash -ne 'ok') { $channels.outcome = $blocked }
                Exit-ChimePlayback $ticket
                Save-ChimeReceipt $Job $channels
                return
            }
        }
    }
    if ($Job.ring) {
        try {
            if (Test-ChimeOutputBlocked $Job.notice -Channel sound -RuleDirectory $Job.ruleDirectory) { $channels.sound = 'off' }
            else {
                $played = Play-ChimeSound $Job.clip $Job.volume $Job.notice $Job.ruleDirectory
                $channels.sound = if ($played -eq 'off') { 'off' } else { 'ok' }
            }
            if ($channels.sound -eq 'off') { $Job.ring = $false }
        } catch { $channels.sound = 'error' }
        # Recheck the remaining channels without changing a delivered sound or flash.
        if ($Job.voice -or $Job.desktop -or $channels.sound -eq 'off') {
            try { $blocked = Get-ChimeDeliveryBlock $Job $channels }
            catch { $blocked = 'error' }
            if ($blocked) {
                $channels.voice = $channels.desktop = 'off'
                if ($channels.sound -eq 'off' -and $channels.flash -ne 'ok') { $channels.outcome = $blocked }
                Exit-ChimePlayback $ticket
                Save-ChimeReceipt $Job $channels
                return
            }
        }
    }
    if ($Job.voice -and (Test-ChimeOutputBlocked $Job.notice -Channel voice -RuleDirectory $Job.ruleDirectory)) {
        $Job.voice = $false
        $channels.voice = 'off'
    }
    if ($Job.voice) {
        $sessionTitle = ''
        if ($Job.speakTitle -and $notice.route.session) {
            try { $sessionTitle = Get-ChimeSessionTitle $notice.route.session } catch { }
        }
        $spokenName = $projectName.Substring(0, [Math]::Min(40, $projectName.Length))
        if ($Job.spoken) { $spokenName = $Job.spoken }
        if ($sessionTitle) { $spokenName += ' · ' + $sessionTitle }
        try {
            $text = if ($notice.kind -eq 'allDone') { $Job.summary } else { Format-ChimeSpeech $Job $spokenName $title }
            $speech = Start-ChimeSpeech $Job.language $text $Job.voiceVolume -Async -VoiceName $Job.voiceName -Rate $Job.rate -Notice $Job.notice -RuleDirectory $Job.ruleDirectory
            if ($speech) { $speech.clock = [Diagnostics.Stopwatch]::StartNew() }
            else { $channels.voice = 'off' }
        }
        catch { $channels.voice = 'error' }
    }
    if (-not $speech) { Exit-ChimePlayback $ticket }
    Save-ChimeReceipt $Job $channels
    $cardResult = $null
    if ($Job.desktop) {
        # Keep the originating task for delivery checks. A cross-project card
        # has no single chat to open, but still needs the SSH monitoring policy.
        if ($Job.batchSeconds -and $count -gt 1) {
            $notice.route = if ($notice.route.remote) { @{remote=$true} }
        }
        if (Test-ChimeOutputBlocked $Job.notice -Channel desktop -RuleDirectory $Job.ruleDirectory) { $channels.desktop = 'off' }
        else {
            try { $cardResult = Show-ChimeCard $directory $title $projectName }
            catch { $channels.desktop = 'error' }
        }
    }
    while (-not (Complete-ChimeSpeech $speech $channels $Job $ticket)) {
        Start-Sleep -Milliseconds 180
    }
    # A final card or voice check may have stopped the only remaining output.
    # Override the initial "played" history row only once all channels finish.
    if ((-not $channels.outcome -or $channels.outcome -eq 'played') -and
        $channels.Values -notcontains 'ok' -and $channels.Values -notcontains 'fallback' -and
        $channels.Values -notcontains 'error') {
        try { $blocked = Get-ChimeDeliveryBlock $Job @{} }
        catch { $blocked = 'error' }
        $channels.outcome = if ($blocked) { $blocked } else { 'silent' }
    }
    Save-ChimeReceipt $Job $channels
    if ($cardResult -eq 'snoozed' -and $notice.kind -in @('question', 'approval') -and
        -not $notice.route.approvalProject) {
        # Snoozing replaces this prompt's automatic repeat. The first delivery
        # is final. Recheck only the card without re-entering the audio queue.
        $Job.delay = 0
        $channels = @{}
        $expires = (Get-Date).ToUniversalTime().AddMinutes(6)
        if (-not (Wait-ChimeReminder $notice 300000)) { return }
        try {
            if ((Get-Date).ToUniversalTime() -gt $expires) { return }
            if ([IO.File]::Exists((Join-Path $chimeDirectory "receipts\$($Job.id).done"))) { return }
            if (-not (Test-ChimePending $notice $notice.kind)) { return }
            if ((Get-ChimeDeliveryBlock $Job $channels -RequirePolicy) -or -not $Job.desktop) { return }
            [void](Show-ChimeCard $directory $title $projectName -Reminder)
        } catch {
            # A lost session or unreadable policy cannot confirm a pending reminder.
            return
        }
        return
    }
    if ($Job.delay -gt 0) {
        $remaining = $notice.at + 1000 * $Job.delay - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if (-not (Wait-ChimeReminder $notice $remaining)) { return }
        $payload = ConvertTo-Json -InputObject $notice -Depth 4 -Compress
        & (Join-Path $PSScriptRoot 'codex-sound.ps1') -Signal Repeat -EventJson $payload
    }
}

function Start-ChimeNotification {
    param([string]$Kind, [string]$Directory, $Settings, [int]$Volume, [bool]$Repeat, $Notification)

    $delay = 0
    if (-not $Repeat -and -not $delivery.route.approvalProject -and -not $delivery.awaySeconds -and
        $Kind -in @('question', 'approval') -and $Settings.repeatSeconds -in @(30, 60, 120, 300)) {
        $profile = Get-ChimeProfile $Settings $delivery.ruleDirectory
        if ((Get-ChimeRule $Settings $profile 'timeout' $Kind).enabled) { $delay = [int]$Settings.repeatSeconds }
    }
    $voice = $delivery.voice -eq 'pending'
    $ring = $delivery.sound -eq 'pending'
    $flash = $delivery.flash -eq 'pending'
    $desktop = $delivery.desktop -eq 'pending'
    if (-not ($desktop -or $voice -or $ring -or $delay -or $flash)) { return }
    # With a final group alert, hold no earlier completions until the group goes idle.
    $group = $Kind -eq 'complete' -and -not (Test-ChimeAllDone $Settings)
    $settle = $group -and $Settings.settleSeconds -in @(5,10)
    $batch = $group -and -not $settle -and $Settings.batchSeconds -in @(5,10)

    # Only identifiers needed for the pending check are forwarded. The command line is fixed.
    $summary = ''
    if ($Kind -eq 'complete' -and -not $delivery.route.remote -and $Settings.showSummary -eq $true) {
        $short = ([string]$Notification.'last-assistant-message' -replace '\s+', ' ').Trim()
        $summary = $short.Substring(0, [Math]::Min(100, $short.Length))
    }
    $job = @{
        id = $delivery.id
        ruleDirectory = $delivery.ruleDirectory
        approvalDelay = if (-not $Repeat -and -not $delivery.route.approvalCard) { $Settings.approvalDelay } else { 0 }
        awaySeconds = $delivery.awaySeconds
        settleSeconds = if ($settle) { $Settings.settleSeconds } else { 0 }
        batchSeconds = if ($batch) { $Settings.batchSeconds } else { 0 }
        batchCount = 1
        cardScreen = $Settings.cardScreen
        cardTheme = $Settings.cardTheme
        speakTitle = $Settings.speakTitle -eq $true
        label = $delivery.label
        spoken = $delivery.spoken
        ring = $ring
        flash = $flash
        clip = $delivery.clip
        merge = $group -and $Settings.mergeComplete -eq $true -and -not ($settle -or $batch)
        template = $Settings.("voice" + $Kind)
        voiceName = $Settings.voiceName
        voiceVolume = $delivery.voiceVolume
        rate = [int]$Settings.voiceRate
        width = $Settings.cardWidth
        seconds = $Settings.cardSeconds
        keepWaiting = $Settings.keepWaiting
        durationMs = $delivery.durationMs
        summary = $summary
        voice = $voice
        language = if ($Settings.language -eq 'en') { 'en' } else { 'zh' }
        volume = $Volume
        desktop = $desktop
        counts = $delivery.counts
        repeatSeconds = $Settings.repeatSeconds
        delay = $delay
        notice = @{
            at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            alertsSince = [long]$Settings.alertsSince
            remoteAlertsSince = [long]$Settings.remoteAlertsSince
            hasSwitch = $Settings.enabled -is [bool]
            kind = $Kind
            client = $delivery.client
            vscodeOnly = $true
            turnVerified = $delivery.turnVerified
            promptKind = if ($Repeat) { $Notification.kind } else { $null }
            repeatSeconds = if ($Repeat) { $Settings.repeatSeconds } else { $null }
            activityAt = $Notification.activityAt
            cwd = $Notification.cwd
            chimeProject = $Directory
            route = $delivery.route
            session_id = $Notification.session_id
            turn_id = if ($Notification.'turn-id') { $Notification.'turn-id' } else { $Notification.turn_id }
            tool_use_id = $Notification.tool_use_id
            hook_event_name = $Notification.hook_event_name
            tool_name = $Notification.tool_name
            chimeId = $Notification.chimeId
        }
    }
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $start.Arguments = '-NoProfile -NonInteractive -STA -File "' + $PSCommandPath + '" -ChimeDispatch'
    $start.UseShellExecute = $true
    $start.WindowStyle = 'Hidden'
    # Reserve the receipt before dispatch, even when the worker beats the history append.
    Save-ChimeReceipt $job @{}
    # Shell execution leaves the Codex hook's stdio pipes with the parent.
    $originalDispatch = $env:CODEX_CHIME_DISPATCH
    $env:CODEX_CHIME_DISPATCH = ConvertTo-Json $job -Depth 3 -Compress
    try {
        $worker = [Diagnostics.Process]::Start($start)
        $worker.Dispose()
    } finally {
        $env:CODEX_CHIME_DISPATCH = $originalDispatch
    }
}

if ($TestChannel -or $ChimeDispatch) {
    $ErrorActionPreference = 'Stop'
    $codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $chimeDirectory = Join-Path $codexDirectory 'codex-chime'
    . (Join-Path $PSScriptRoot 'chime-events.ps1')
    . (Join-Path $PSScriptRoot 'chime-modes.ps1')
    . (Join-Path $PSScriptRoot 'chime-queue.ps1')
    . (Join-Path $PSScriptRoot 'chime-flash.ps1')
    . (Join-Path $PSScriptRoot 'chime-audio.ps1')
}
if ($TestChannel) {
    $settingsPath = Join-Path $chimeDirectory 'settings.json'
    $settings = $null
    if ([IO.File]::Exists($settingsPath)) { $settings = [IO.File]::ReadAllText($settingsPath) | ConvertFrom-Json }
    $project = $settings.projects | Where-Object { $_.path -eq $TestProject } | Select-Object -First 1
    $name = [IO.Path]::GetFileName($TestProject)
    if ($project.displayName) { $name = $project.displayName }
    if (-not $name) { $name = 'Codex Chime' }
    $job = @{
        width = $settings.cardWidth
        cardTheme = $settings.cardTheme
        seconds = $settings.cardSeconds
        durationMs = 86000
        language = $TestLanguage
    }
    if ($TestChannel -eq 'all') {
        $sound = $settings.events.complete.sound
        if (-not $sound) { $sound = 'complete' }
        Play-ChimeSound $sound 70
    }
    if ($TestChannel -in @('voice','all')) {
        $text = if ($TestLanguage -eq 'en') { 'Codex Chime. Voice alert test.' } else { '叮咚，语音播报测试。' }
        if ($TestKind) {
            $job.template = $settings.("voice" + $TestKind)
            if ($project.spokenName) { $name = $project.spokenName }
            $titles = Get-ChimeTitles $TestLanguage
            $text = Format-ChimeSpeech $job $name $titles[$TestKind]
        }
        $level = if ($null -ne $settings.voiceVolume) { [int]$settings.voiceVolume } else { 75 }
        Start-ChimeSpeech $TestLanguage $text $level -VoiceName $settings.voiceName -Rate ([int]$settings.voiceRate)
    }
    if ($TestChannel -in @('desktop','all')) {
        $title = if ($TestLanguage -eq 'en') { 'Test notification' } else { '桌面通知测试' }
        $hint = if ($TestLanguage -eq 'en') { 'Click to return to VS Code' } else { '点击返回对应的 VS Code 窗口' }
        $unavailable = if ($TestLanguage -eq 'en') { 'No unique VS Code window found' } else { '未找到唯一匹配的 VS Code 窗口' }
        Show-ChimeCard $TestProject $title $hint $unavailable
    }
} elseif ($ChimeDispatch) {
    $job = $env:CODEX_CHIME_DISPATCH | ConvertFrom-Json
    Remove-Item -LiteralPath Env:CODEX_CHIME_DISPATCH -ErrorAction SilentlyContinue
    Invoke-ChimeWorker $job
}

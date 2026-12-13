param([switch]$ChimeDispatch)

# This file is dot-sourced by the player and invoked separately for slow actions.
function Initialize-ChimeWindows {
    if ('ChimeWindows' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class ChimeWindows {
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

    // Prefer a matching workspace over an ancestor. Never choose among tied windows.
    public static int Rank(string title, string folder) {
        if (String.IsNullOrEmpty(folder)) return 0;
        int end = title.LastIndexOf(" - ", StringComparison.Ordinal);
        if (end < 1) return 0;
        string workspace = " - " + title.Substring(0, end).Trim();
        string directory = folder.TrimEnd('\\');
        while (!String.IsNullOrEmpty(directory)) {
            string suffix = " - " + Path.GetFileName(directory);
            if (workspace.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                return directory.Length;
            directory = Path.GetDirectoryName(directory);
        }
        return 0;
    }

    public static IntPtr Target(string folder) {
        if (String.IsNullOrEmpty(folder) || folder.IndexOfAny(Path.GetInvalidPathChars()) >= 0)
            return IntPtr.Zero;
        int best = 0;
        IntPtr target = IntPtr.Zero;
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
            target = rank > best ? hwnd : IntPtr.Zero;
            best = rank;
            return true;
        }, IntPtr.Zero);
        return target;
    }

    public static void Activate(string folder) {
        IntPtr hwnd = Target(folder);
        if (hwnd == IntPtr.Zero) return;
        if (IsIconic(hwnd)) ShowWindowAsync(hwnd, 9); // SW_RESTORE
        SetForegroundWindow(hwnd);
    }
}
'@
}

function Test-ChimeFocused {
    param([string]$Directory)
    try {
        Initialize-ChimeWindows
        $target = [ChimeWindows]::Target($Directory)
        return $target -ne [IntPtr]::Zero -and $target -eq [ChimeWindows]::GetForegroundWindow()
    } catch {
        return $false
    }
}

function Show-ChimeCard {
    param([string]$Directory, [string]$Title, [string]$Project)

    Add-Type -AssemblyName PresentationFramework
    $window = [Windows.Window]::new()
    $window.Title = 'Codex Chime'
    $window.WindowStyle = 'None'
    $window.ResizeMode = 'NoResize'
    $window.ShowInTaskbar = $false
    $window.ShowActivated = $false
    $window.Topmost = $true
    $window.Width = 340
    $window.Height = 112
    $window.Left = [Windows.SystemParameters]::WorkArea.Right - $window.Width - 18
    $window.Top = [Windows.SystemParameters]::WorkArea.Bottom - $window.Height - 18
    $window.Background = '#172226'
    $window.BorderThickness = 1
    $window.BorderBrush = '#41605D'
    $panel = [Windows.Controls.StackPanel]::new()
    $panel.Margin = '18,12'
    $window.Content = $panel
    foreach ($text in @('Codex Chime', $Title, $Project)) {
        $label = [Windows.Controls.TextBlock]::new()
        $label.Text = $text
        $label.TextTrimming = 'CharacterEllipsis'
        $label.Foreground = '#CEE1DF'
        $label.FontSize = 14
        $label.Margin = '0,0,0,4'
        [void]$panel.Children.Add($label)
    }
    $panel.Children[0].Foreground = '#64E0BB'
    $panel.Children[1].FontSize = 18
    $panel.Children[1].FontWeight = 'SemiBold'
    $panel.Children[1].Foreground = 'White'

    $target = [IntPtr]::Zero
    try {
        Initialize-ChimeWindows
        $target = [ChimeWindows]::Target($Directory)
    } catch {
        # A restricted host can still display a passive card.
    }
    if ($target -ne [IntPtr]::Zero) {
        $window.Cursor = 'Hand'
        $window.Add_MouseLeftButtonUp({
            [ChimeWindows]::Activate($Directory)
            $window.Close()
        })
    }
    $window.Add_MouseRightButtonUp({ $window.Close() })
    $frame = [Windows.Threading.DispatcherFrame]::new()
    $window.Add_Closed({ $frame.Continue = $false })
    $timer = [Windows.Threading.DispatcherTimer]::new()
    $timer.Interval = [TimeSpan]::FromSeconds(7)
    $timer.Add_Tick({ $window.Close() })
    try {
        $window.Show()
        $timer.Start()
        [Windows.Threading.Dispatcher]::PushFrame($frame)
    } finally {
        $timer.Stop()
    }
}

function Start-ChimeSpeech {
    param([string]$Language, [string]$Text, [int]$Volume)

    Add-Type -AssemblyName System.Speech
    $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
        $voice = $synth.GetInstalledVoices() | Where-Object {
            $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $Language
        } | Select-Object -First 1
        if ($voice) {
            $synth.SelectVoice($voice.VoiceInfo.Name)
            $synth.Volume = $Volume
            $synth.Speak($Text)
        }
    } finally {
        $synth.Dispose()
    }
}

function Invoke-ChimeWorker {
    param($Job)
    $notice = $Job.notice
    $projectName = [IO.Path]::GetFileName($notice.cwd)
    $titles = if ($Job.language -eq 'en') {
        @{ complete = 'Task complete'; approval = 'Approval requested'; question = 'Waiting for your reply' }
    } else {
        @{ complete = '任务已完成'; approval = '等待你审批'; question = '等待你回复' }
    }
    $title = $titles[$notice.kind]
    if ($Job.voice) {
        # Speech and the UI are independent. A missing local voice must not suppress the reminder.
        $spokenName = $projectName.Substring(0, [Math]::Min(40, $projectName.Length))
        try { Start-ChimeSpeech $Job.language "$spokenName, $title" $Job.volume } catch {}
    }
    if ($Job.desktop) {
        try { Show-ChimeCard $notice.cwd $title $projectName } catch {}
    }
    if ($Job.delay -gt 0) {
        $remaining = $notice.at + 1000 * $Job.delay - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
        $payload = ConvertTo-Json -InputObject $notice -Compress
        & (Join-Path $PSScriptRoot 'codex-sound.ps1') -Signal Repeat -EventJson $payload
    }
}

function Start-ChimeNotification {
    param([string]$Kind, [string]$Directory, $Settings, [int]$Volume, [bool]$Repeat, $Notification)

    $delay = 0
    if (-not $Repeat -and $Kind -in @('question', 'approval') -and $Settings.repeatSeconds -in @(30, 60, 120, 300)) {
        $delay = [int]$Settings.repeatSeconds
    }
    $voice = $Settings.voice -eq $true -and $Volume -gt 0
    if (-not ($Settings.desktop -or $voice -or $delay)) { return }

    # Only identifiers needed for the pending check are forwarded. The command line is fixed.
    $job = @{
        voice = $voice
        language = if ($Settings.language -eq 'en') { 'en' } else { 'zh' }
        volume = $Volume
        desktop = $Settings.desktop -eq $true
        delay = $delay
        notice = @{
            at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            kind = $Kind
            cwd = $Directory
            session_id = $Notification.session_id
            turn_id = $Notification.turn_id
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

if ($ChimeDispatch) {
    $ErrorActionPreference = 'Stop'
    $job = $env:CODEX_CHIME_DISPATCH | ConvertFrom-Json
    Remove-Item -LiteralPath Env:CODEX_CHIME_DISPATCH -ErrorAction SilentlyContinue
    Invoke-ChimeWorker $job
}

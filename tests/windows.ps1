$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('chime-windows-' + [guid]::NewGuid())
$chimeDirectory = $sandbox
$registry = Join-Path $sandbox 'workspaces'
[void][IO.Directory]::CreateDirectory($registry)

try {
    . (Join-Path $root 'chime-routing.ps1')
    . (Join-Path $root 'chime-windows.ps1')
    . (Join-Path $root 'chime-flash.ps1')
    . (Join-Path $root 'chime-modes.ps1')
    Initialize-ChimeWindows
    Initialize-ChimeFlash
    foreach ($suffix in 'Visual Studio Code','Visual Studio Code - Insiders','Visual Studio Code - Insiders [Administrator]') {
        $folder = 'C:\Projects\Demo - Web'
        if ([ChimeWindows]::Rank("app.js - Demo - Web - $suffix", $folder) -ne $folder.Length -or
            [ChimeWindows]::Rank("app.js - Demo - $suffix", $folder) -ne 0 -or
            [ChimeWindows]::Rank("Multi Root - $suffix", 'Multi Root') -ne 10) {
            throw "Workspace ranking failed for $suffix"
        }
    }
    & {
        # The hashed SSH project key never appears in a window title.
        $source = [guid]::NewGuid().ToString()
        $project = "ssh:$source/" + ('a' * 32)
        $route = @{ remote=$true; sourceId=$source; project=$project }
        $owner = @{ sourceId=$source; name='demo'; roots=@($project); hostLabel='SSH · dev-1' }
        $folder = Get-ChimeFlashWorkspace $route $owner
        if ($folder -cne 'demo [SSH: dev-1]' -or
            [ChimeWindows]::Rank('file.js - demo [SSH: dev-1] - Visual Studio Code', $folder) -ne $folder.Length -or
            [ChimeWindows]::Rank('file.js - demo [SSH: other] - Visual Studio Code', $folder) -or
            [ChimeWindows]::Rank('file.js - demo - Visual Studio Code', $folder)) {
            throw 'Remote flash matched the wrong host or a local project'
        }
        $owner.roots += 'another'
        $owner.name = $folder
        if ((Get-ChimeFlashWorkspace $route $owner) -cne $folder) { throw 'SSH alias duplicated' }
        $owner.name = 'demo'
        $owner.hostLabel = 'SSH'
        if (Get-ChimeFlashWorkspace $route $owner) { throw 'Unknown SSH host matched a bare name' }
        $owner.hostLabel = 'SSH · dev-1'
        $owner.sourceId = [guid]::NewGuid().ToString()
        if (Get-ChimeFlashWorkspace $route $owner) { throw 'SSH registration changed owners' }
    }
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
    $cardJob.notice = @{ kind = 'complete'; client = 'vscode' }
    $cardJob.summary = 'A long summary. ' * 6
    $view = New-ChimeCardView $cardJob 'Task complete' 'Project' $false $false
    $view.Card.Measure([Windows.Size]::new(280, 188))
    $view.Card.Arrange([Windows.Rect]::new(0, 0, 280, 188))
    if ($view.Card.Background.Color.ToString() -ne '#FFFCFDFF' -or
        $view.ClientLabel.Text -ne 'VS Code' -or $view.ClientLabel.ActualWidth -le 0 -or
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

    # Exercise native dispatch on a hidden handle without touching the user's taskbar.
    $window = [Windows.Window]::new()
    $window.Title = 'Codex Chime'
    $window.ShowInTaskbar = $false
    try {
        $handle = [Windows.Interop.WindowInteropHelper]::new($window).EnsureHandle()
        if ([ChimeFlash]::Title($handle, $PID) -ne 'Codex Chime') { throw 'Native owner check failed' }
        if ([ChimeFlash]::Title($handle, 0)) { throw 'Unrelated window accepted' }
        & {
            function Get-ChimeFlashTarget { return $handle }
            if ((Invoke-ChimeFlash $route) -ne 'ok') { throw 'Native taskbar dispatch failed' }
            $notice = @{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true;alertsSince=1}
            $policy = @{enabled=$true;alertsSince=2;flash=$true;events=@{complete=@{enabled=$true}}}
            function Read-ChimePolicy { return $policy }
            if ((Invoke-ChimeFlash $route $notice) -ne 'off') { throw 'Stale flash after window lookup' }
            $policy.alertsSince = 1
            $policy.events.complete.enabled = $false
            if ((Invoke-ChimeFlash $route $notice) -ne 'off') { throw 'Flash ignored a disabled event' }
            $policy.events.complete.enabled = $true
            $policy.flash = $false
            if ((Invoke-ChimeFlash $route $notice) -ne 'off') { throw 'Flash ignored a disabled channel' }
        }
    } finally { $window.Close() }

    & {
        # Simulate an occupied screen and a switch cycle while waiting for VS Code.
        $job = @{id=[guid]::NewGuid().ToString();notice=@{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true}}
        $policy = @{enabled=$true;alertsSince=0;desktop=$true}
        $channels = @{}
        $probe = @{requests=0}
        function Read-ChimePolicy { return $policy }
        function Set-ChimeCardSlot { return $null }
        function Start-ChimeCardAction { $probe.requests++; return @{} }
        function Start-Sleep { $policy.alertsSince = 2 }
        function Get-ChimeActionResult { throw 'Continued waiting on a cancelled fallback' }
        Show-ChimeCard $sandbox 'Test' 'Test'
        if ($channels.desktop -ne 'off' -or $probe.requests -ne 1) { throw 'Fallback ignored switch cycle' }
        Show-ChimeCard $sandbox 'Test' 'Test'
        if ($probe.requests -ne 1) { throw 'Stale card created another fallback' }
    }

    & {
        # Use the fallback wait loop to exercise simultaneous card and speech
        # cancellation without displaying a window or invoking Windows speech.
        $job = @{
            id=[guid]::NewGuid().ToString();ruleDirectory='ssh:host/project'
            notice=@{kind='complete';client='remote';vscodeOnly=$true;turnVerified=$true;route=@{remote=$true}}
        }
        function Read-ChimePolicy { return $policy }
        function Set-ChimeCardSlot { return $null }
        function Start-ChimeCardAction { return @{} }
        function Start-Sleep { $rule[$change] = $false }
        function Get-ChimeActionResult { return 'ok' }
        function Exit-ChimePlayback {}
        function Save-ChimeReceipt {}
        foreach ($change in 'desktop','voice','enabled') {
            $rule = @{enabled=$true;desktop=$true;voice=$true}
            $policy = @{enabled=$true;voiceVolume=80;projects=@(@{path=$job.ruleDirectory;events=@{complete=$rule}})}
            $channels = @{}
            $synth = [IO.MemoryStream]::new()
            $synth | Add-Member ScriptMethod SpeakAsyncCancelAll { $speech.prompt.IsCompleted = $true }
            $speech = @{prompt=@{IsCompleted=$false};synth=$synth;clock=[Diagnostics.Stopwatch]::StartNew()}
            Show-ChimeCard $sandbox 'Test' 'Test'
            [void](Complete-ChimeSpeech $speech $channels $job $null)
            if (($channels.desktop -eq 'off') -ne ($change -ne 'voice') -or
                [bool]$speech.cancelled -ne ($change -ne 'desktop')) {
                throw "The $change switch affected the wrong channel"
            }
            $speech.prompt.IsCompleted = $true
            [void](Complete-ChimeSpeech $speech $channels $job $null)
        }
    }

    # Optional speech uses the latest Codex title, including after a rename.
    $codexDirectory = $sandbox
    $session = [guid]::NewGuid().ToString()
    $titles = @(
        @{ id = $session; thread_name = 'Previous title' },
        @{ id = $session; thread_name = 'New   title' },
        @{ id = [guid]::NewGuid().ToString(); thread_name = 'Unrelated' }
    ) | ForEach-Object { ConvertTo-Json $_ -Compress }
    [IO.File]::WriteAllLines((Join-Path $sandbox 'session_index.jsonl'), [string[]]$titles)
    if ((Get-ChimeSessionTitle $session) -ne 'New title') { throw 'Speech lost the latest Codex title' }
    if (Get-ChimeSessionTitle ([guid]::NewGuid().ToString())) { throw 'Unexpected title for unknown session' }
    Write-Output 'Codex Chime Windows cards and flash routing tests passed'
} finally {
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-windows-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}

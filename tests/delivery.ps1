$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('chime-delivery-' + [guid]::NewGuid())
$previousHome = $env:CODEX_HOME
$env:CODEX_HOME = $sandbox
try {
    . (Join-Path $root 'codex-sound.ps1') -Signal CheckOnly
    . (Join-Path $root 'chime-queue.ps1')
    [void][IO.Directory]::CreateDirectory($chimeDirectory)
    $settingsPath = Join-Path $chimeDirectory 'settings.json'
    $session = [guid]::NewGuid().ToString()
    $route = @{ session = $session; activeSession = ''; focused = $true }
    $job = @{
        id = [guid]::NewGuid().ToString()
        notice = @{ kind = 'approval'; chimeProject = $sandbox; route = $route }
        ruleDirectory = $sandbox
        ring = $true
    }
    $settings = @{ focusQuiet = $true; focusWait = $true }
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings))
    if (Get-ChimeDeliveryBlock $job @{}) { throw 'Unknown conversation must not suppress an alert' }
    $route.activeSession = [guid]::NewGuid().ToString()
    if (Get-ChimeDeliveryBlock $job @{}) { throw 'Other conversation must not suppress an alert' }
    $route.activeSession = $session
    if ((Get-ChimeDeliveryBlock $job @{}) -ne 'focus') { throw 'Viewing the current session' }
    $route.focused = $false
    $settings.muteUntil = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 30000
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings))
    if ((Get-ChimeDeliveryBlock $job @{}) -ne 'muted') { throw 'Mute was not refreshed before playing' }
    [IO.File]::WriteAllText($settingsPath, '{}')

    # A completed tool during the approval grace period must cancel all output.
    $job.approvalDelay = 1
    $job.notice.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $job.notice.session_id = $session
    $job.notice.turn_id = 'example'
    $job.notice.tool_use_id = 'approval'
    $sessions = Join-Path $sandbox 'sessions'
    [void][IO.Directory]::CreateDirectory($sessions)
    $records = @(
        @{type='session_meta'; payload=@{id=$session;source='vscode'}},
        @{type='event_msg'; payload=@{type='task_started';turn_id='example'}},
        @{type='response_item'; payload=@{type='function_call';call_id='approval';name='exec_command'}},
        @{type='response_item'; payload=@{type='function_call_output';call_id='approval';output='ok'}}
    )
    $lines = $records | ForEach-Object { ConvertTo-Json -InputObject $_ -Depth 4 -Compress }
    [IO.File]::WriteAllLines((Join-Path $sessions "rollout-test-$session.jsonl"), [string[]]$lines)
    function Enter-ChimePlayback {
        if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $job.notice.at -lt 950) {
            throw 'Approval delay must occur outside the queue'
        }
        return @{status='ready'; count=1}
    }
    function Play-ChimeSound { throw 'Unexpected sound after resolution' }
    Invoke-ChimeWorker $job
    $receipt = [IO.File]::ReadAllText((Join-Path $chimeDirectory "receipts\$($job.id).json")) | ConvertFrom-Json
    if ($receipt.outcome -ne 'resolved' -or $receipt.sound -ne 'off') { throw 'Approval did not clear' }
    Write-Output 'Codex Chime delivery checks passed'
} finally {
    $env:CODEX_HOME = $previousHome
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-delivery-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}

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

    [IO.File]::WriteAllText($settingsPath, '{"presentation":true}')
    $job.notice.kind = 'complete'
    if ((Get-ChimeDeliveryBlock $job @{}) -ne 'quiet') { throw 'Presentation should mute queued notices' }
    if ((Wait-ChimeAway $job) -ne 'quiet') { throw 'Presentation should cancel scheduled prompts' }
    [IO.File]::WriteAllText($settingsPath, '{"awaySeconds":15}')
    $job.awaySeconds = 15
    $done = Join-Path $chimeDirectory "receipts\$($job.id).done"
    [IO.File]::WriteAllText($done, '')
    if ((Wait-ChimeAway $job) -ne 'resolved') { throw 'Resolved prompt cannot trigger after leaving' }

    $live = @{
        owner = $PID
        monitor = @{ status = 'listening' }
        routes = @{ row = @{ project = $sandbox } }
        tasks = @(@{ id = 'row'; running = $true })
    }
    $livePath = Join-Path $chimeDirectory 'live.json'
    if (-not (Test-ChimeProjectBusy $sandbox)) { throw 'Missing monitor state must not imply an idle project' }
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (-not (Test-ChimeProjectBusy $sandbox)) { throw 'Missed current project activity' }
    if (Test-ChimeProjectBusy "$sandbox\other") { throw 'Other projects should settle independently' }
    $live.tasks[0].stale = $true
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (Test-ChimeProjectBusy $sandbox) { throw 'Stale activity kept the group open' }
    $live.tasks[0] = @{ id = 'row'; pendingCount = 1 }
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (-not (Test-ChimeProjectBusy $sandbox)) { throw 'Waiting for input is not an idle project' }
    $job.settleSeconds = 5
    if ((Get-ChimeDeliveryBlock $job @{}) -ne 'expired') { throw 'New activity should prevent a queued summary' }
    Add-Type -AssemblyName PresentationFramework
    if ((Get-ChimeCardArea @{cardScreen='source'}) -ne [Windows.SystemParameters]::WorkArea) {
        throw 'Unknown desktop target should fall back to the primary display'
    }
    $a = @{ id = [guid]::NewGuid().ToString(); settleSeconds = 5 }
    $b = @{ id = [guid]::NewGuid().ToString(); settleSeconds = 5 }
    Update-ChimeBatch $a $sandbox -Join
    Update-ChimeBatch $b $sandbox -Join
    Update-ChimeBatch $a "$sandbox\other" -Join
    if ((Update-ChimeBatch $a $sandbox) -ne 0) { throw 'Older worker was not superseded' }
    if ((Update-ChimeBatch $b $sandbox) -ne 2) { throw 'Missed project completion' }
    if ((Update-ChimeBatch $a "$sandbox\other") -ne 1) { throw 'Merged unrelated projects' }
    $a.settleSeconds = $b.settleSeconds = 0
    Update-ChimeBatch $a $sandbox -Join
    Update-ChimeBatch $b "$sandbox\other" -Join
    if ((Update-ChimeBatch $a $sandbox) -ne 0 -or (Update-ChimeBatch $b "$sandbox\other") -ne 2) {
        throw 'Global batch count mismatch'
    }

    $route = @{ id = ''; project = $sandbox; session = $session }
    $payload = @{ 'thread-id'=$session; 'turn-id'='failure'; route=$route; cwd=$sandbox }
    $player = Join-Path $root 'codex-sound.ps1'
    & $player -Signal Failed -FromLog -EventJson (ConvertTo-Json $payload -Depth 3 -Compress)
    $event = Get-Content -LiteralPath (Join-Path $chimeDirectory 'history.jsonl') -Tail 1 | ConvertFrom-Json
    if ($event.event -ne 'failed' -or $event.reason -ne 'silent') { throw 'Failure alerts are opt-in' }
    Write-Output 'Codex Chime delivery checks passed'
} finally {
    $env:CODEX_HOME = $previousHome
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-delivery-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}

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

    [IO.File]::WriteAllText($settingsPath, '{"sources":{"desktop":false},"desktop":true}')
    $job.notice.client = 'desktop'
    if ((Get-ChimeDeliveryBlock $job @{}) -ne 'disabled' -or -not (Test-ChimeOutputBlocked $job.notice) -or
        -not (Test-ChimeDelayMuted (Read-ChimePolicy) $job)) { throw 'Queued desktop alert ignored source filter' }
    $job.notice.client = 'vscode'
    if (Get-ChimeDeliveryBlock $job @{}) { throw 'Desktop source switch also disabled VS Code' }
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
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $timed = @{presentation=$true; presentationUntil=$now + 60000}
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $timed))
    if (-not (Test-ChimeOutputBlocked $job.notice) -or (Get-ChimeDeliveryBlock $job @{}) -ne 'quiet') {
        throw 'Active presentation timer must silence queued alerts, cards and speech'
    }
    $timed.presentationUntil = $now - 1
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $timed))
    if ((Test-ChimeOutputBlocked $job.notice) -or (Get-ChimeDeliveryBlock $job @{})) {
        throw 'Expired timer must restore alert channels even with the presentation flag still set'
    }
    [IO.File]::WriteAllText($settingsPath, '{"awaySeconds":15}')
    $job.awaySeconds = 15
    $done = Join-Path $chimeDirectory "receipts\$($job.id).done"
    [IO.File]::WriteAllText($done, '')
    if ((Wait-ChimeAway $job) -ne 'resolved') { throw 'Resolved prompt cannot trigger after leaving' }

    & {
        # Switching from a conversation to a code file clears the active session.
        $away = @{
            id = [guid]::NewGuid().ToString()
            notice = @{ kind='question'; route=@{session=$session;focused=$true;activeSession=''} }
            awaySeconds = 0.001
        }
        [IO.File]::WriteAllText($settingsPath, '{"awaySeconds":0.001}')
        $probe = @{polls=0}
        function Test-ChimePending { return $true }
        function Start-Sleep {
            if (++$probe.polls -gt 3) { throw 'Leaving for a code file never started the countdown' }
            Microsoft.PowerShell.Utility\Start-Sleep -Milliseconds 10
        }
        if ((Wait-ChimeAway $away) -or -not $probe.polls) { throw 'Expected reminder after leaving' }
    }

    & {
        $policy = @{enabled=$true;voiceVolume=7;events=@{complete=@{volume=5;voice=$true;desktop=$true}}}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 4))
        $probe = @{volume=0;voice=0;cards=0;disable=$false}
        function Enter-ChimePlayback { return @{status='ready';count=1} }
        function Play-ChimeSound($Clip, $Volume) {
            $probe.volume = $Volume
            if ($probe.disable) { [IO.File]::WriteAllText($settingsPath, '{"enabled":false}') }
        }
        function Start-ChimeSpeech($Language, $Text, $Volume) {
            $probe.voice = $Volume
            return @{prompt=@{IsCompleted=$true};synth=[IO.MemoryStream]::new()}
        }
        function Show-ChimeCard { $probe.cards++; $channels.desktop = 'ok' }
        $queued = @{
            id = [guid]::NewGuid().ToString()
            notice = @{kind='complete';chimeProject=$sandbox}
            ring = $true; voice = $true; desktop = $true; volume = 100; voiceVolume = 100
        }
        Invoke-ChimeWorker $queued
        if ($probe.volume -ne 5 -or $probe.voice -ne 7 -or $probe.cards -ne 1) { throw 'Queued volumes not lowered' }
        $queued.volume = 2
        $queued.voiceVolume = 3
        $queued.id = [guid]::NewGuid().ToString()
        $probe.disable = $true
        $probe.voice = 0
        Invoke-ChimeWorker $queued
        $receipt = Read-ChimeJson "receipts\$($queued.id).json"
        if ($probe.volume -ne 2 -or $queued.voiceVolume -ne 3 -or $probe.voice -or $probe.cards -ne 1 -or
            $receipt.sound -ne 'ok' -or $receipt.voice -ne 'off' -or $receipt.desktop -ne 'off') {
            throw 'The master switch failed to stop remaining output or changed the sound receipt'
        }
    }
    [IO.File]::WriteAllText($settingsPath, '{"awaySeconds":15}')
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

    $a.notice = @{client='vscode'}
    $b.notice = @{client='desktop'}
    foreach ($seconds in 5,0) {
        $a.settleSeconds = $b.settleSeconds = $seconds
        Update-ChimeBatch $a $sandbox -Join
        Update-ChimeBatch $b $sandbox -Join
        if ((Update-ChimeBatch $a $sandbox) -ne 1 -or (Update-ChimeBatch $b $sandbox) -ne 1) {
            throw 'Completions from independent clients must not supersede one another'
        }
    }

    $route = @{ id = ''; project = $sandbox; session = $session }
    $payload = @{ 'thread-id'=$session; 'turn-id'='failure'; route=$route; cwd=$sandbox }
    $player = Join-Path $root 'codex-sound.ps1'
    & $player -Signal Failed -FromLog -EventJson (ConvertTo-Json $payload -Depth 3 -Compress)
    $event = Get-Content -LiteralPath (Join-Path $chimeDirectory 'history.jsonl') -Tail 1 | ConvertFrom-Json
    if ($event.event -ne 'failed' -or $event.reason -ne 'silent') { throw 'Older profiles keep silent failure alerts' }

    foreach ($kind in 'stalled','timeout','allDone','started','cancelled','quota','disconnected','recovered') {
        if ((Get-ChimeRule $null $null $kind).enabled) { throw "Unexpected default alert for $kind" }
        if (-not (Get-ChimeTitles 'en')[$kind] -or -not (Get-ChimeTitles 'zh')[$kind]) { throw "Missing title for $kind" }
    }
    $fresh = Get-ChimeRule $null $null 'failed'
    if (-not $fresh.enabled -or $fresh.volume -ne 100 -or $fresh.sound -ne 'failed') { throw 'New failure defaults' }
    $legacy = @{ voice=$true; desktop=$true; failureSound=$true; events=@{complete=@{volume=37}} }
    $prior = Get-ChimeRule $legacy $legacy 'failed'
    if ($prior.voice -or -not $prior.desktop -or $prior.volume -ne 37) { throw 'Legacy failure channels' }
    $profile = @{events=@{failed=@{desktop=$false;voice=$true;ring=$false;volume=42};allDone=@{enabled=$true}}}
    $custom = Get-ChimeRule $legacy $profile 'failed'
    if ($custom.desktop -or -not $custom.voice -or $custom.volume -ne 0 -or $custom.voiceVolume -ne 42) { throw 'Project channel overrides' }
    if ((Get-ChimeRule $legacy $profile 'allDone').enabled) { throw 'Project must not enable global summary' }

    # A queued idle warning must still refer to the same period without activity.
    $idle = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 910000
    $live.routes.row = $route
    $live.tasks[0] = @{id='row';running=$true;lastActivity=$idle;pendingCount=0}
    $notice = @{kind='stalled';route=$route;activityAt=$idle}
    $policy = @{idleMinutes=15}
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (-not (Test-ChimeStalled $notice $policy)) { throw 'Idle warning missed' }
    $live.tasks[0].pendingCount = 1
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (Test-ChimeStalled $notice $policy) { throw 'Waiting for input is not a stall' }
    $live.tasks[0].pendingCount = 0
    $live.tasks[0].lastActivity++
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (Test-ChimeStalled $notice $policy) { throw 'Activity should cancel the queued alert' }

    # Native completion and the log-based summary share one terminal receipt.
    $counts = @{total=3;completed=1;failed=1;cancelled=1}
    if ((Format-ChimeCounts $counts 'en') -ne '3 tasks ended, 1 completed, 1 failed, 1 cancelled') { throw 'Summary text' }
    if (Test-ChimeCounts @{total=2;completed=1;failed=2;cancelled=0}) { throw 'Invalid total accepted' }
    $live.finishes = @(@{key=(Get-ChimeDigest "$session/example");counts=$counts})
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    $settings = @{events=@{allDone=@{enabled=$true;volume=0};complete=@{volume=0}}}
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 4))
    $payload.type = 'agent-turn-complete'
    $payload.'turn-id' = 'example'
    $payload.counts = $counts
    $json = ConvertTo-Json $payload -Depth 4 -Compress
    & $player -Signal TurnComplete -EventJson $json
    & $player -Signal AllDone -FromLog -EventJson $json
    $events = Get-Content -LiteralPath (Join-Path $chimeDirectory 'history.jsonl') -Encoding utf8 | ConvertFrom-Json
    if ($events.Count -ne 2 -or $events[-1].event -ne 'allDone' -or $events[-1].reason -ne 'silent' -or
        $events[-1].trigger -ne 'notify') {
        throw 'Native and log completion must produce one summary'
    }
    $settings.batchSeconds = 5
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 4))
    $batchJob = @{id=[guid]::NewGuid().ToString();batchSeconds=5;notice=@{kind='complete'}}
    if ((Wait-ChimeBatch $batchJob $sandbox) -ne 'quiet') { throw 'Final summary should supersede an old batch' }
    $settings.monitor = $false
    if (Test-ChimeAllDone $settings) { throw 'Grouping should remain available without the monitor' }

    $payload.'turn-id' = 'multiple-signals'
    $json = ConvertTo-Json $payload -Depth 4 -Compress
    foreach ($signalName in 'Started','Disconnected','Recovered','Stalled','AllDone') {
        & $player -Signal $signalName -FromLog -EventJson $json
    }
    $events = Get-Content -LiteralPath (Join-Path $chimeDirectory 'history.jsonl') -Encoding utf8 | ConvertFrom-Json
    if ($events.Count -ne 7 -or $events[-1].event -ne 'allDone') { throw 'Non-terminal alerts suppressed completion' }

    # Preview follows the project volume even when the event is disabled.
    $customSound = Join-Path $sandbox 'independent.wav'
    $settings.projects = @(@{path=$sandbox;events=@{
        timeout=@{enabled=$false;sound=$customSound;volume=0}
    }})
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 6))
    function Play-ChimeSound([string]$Sound, [int]$Volume) { return "$Sound/$Volume" }
    $Preview = $true
    if (Invoke-ChimeEvent $null 'timeout' $sandbox) { throw 'Muted preview played' }
    $timeout = $settings.projects[0].events.timeout
    $timeout.volume = 42
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 6))
    if ((Invoke-ChimeEvent $null 'timeout' $sandbox) -ne "$customSound/42") { throw 'Wrong custom preview' }
    $Preview = $false

    # Keep the original question pending while deciding whether to send its repeat.
    $settings.repeatSeconds = 30
    $prompt = [pscustomobject]@{
        session_id=$session; turn_id='example'; kind='question'; tool_use_id='delayed'
        at=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 32000)
        chimeId=(Get-ChimeDigest 'delayed')
    }
    $request = @{type='response_item';payload=@{type='function_call';call_id='delayed';name='request_user_input_async'}}
    $source = Join-Path $sessions "rollout-test-$session.jsonl"
    [IO.File]::AppendAllText($source, (ConvertTo-Json $request -Compress) + [Environment]::NewLine)
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 6))
    $Signal = 'Repeat'
    if ((Invoke-ChimeEvent $prompt 'timeout' $sandbox) -ne 'disabled') { throw 'Disabled timeout played' }
    $timeout.enabled = $true
    $timeout.voice = $true
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 6))
    $request.payload.call_id = $prompt.tool_use_id = 'other'
    $prompt.chimeId = Get-ChimeDigest 'other'
    [IO.File]::AppendAllText($source, (ConvertTo-Json $request -Compress) + [Environment]::NewLine)
    function Start-ChimeNotification {}
    if ((Invoke-ChimeEvent $prompt 'timeout' $sandbox) -ne 'repeat' -or
        $delivery.clip -ne $customSound -or $delivery.voice -ne 'pending' -or $delivery.sound -ne 'pending') {
        throw 'Repeat must use the independent timeout sound and channels'
    }
    if ((Invoke-ChimeEvent $prompt 'timeout' $sandbox) -ne 'duplicate') { throw 'Repeated twice' }
    $prompt.kind = 'approval'
    $prompt.tool_use_id = 'approval'
    $prompt.chimeId = Get-ChimeDigest 'approval'
    if (Invoke-ChimeEvent $prompt 'timeout' $sandbox) { throw 'Resolved approval was repeated' }
    $queued = @{notice=@{kind='timeout';session_id=$session;turn_id='example';promptKind='question';tool_use_id='other'}}
    $request.payload.type = 'function_call_output'
    [IO.File]::AppendAllText($source, (ConvertTo-Json $request -Compress) + [Environment]::NewLine)
    if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'resolved') { throw 'Answered question was repeated' }

    foreach ($operation in 'clear','rotate') {
        Clear-ChimeHistory
        $reserved = @{id=[guid]::NewGuid().ToString()}
        Save-ChimeReceipt $reserved @{}
        $worker = ConvertFrom-Json (ConvertTo-Json $reserved)
        $file = Join-Path $chimeDirectory "receipts\$($worker.id)"
        Save-ChimeReceipt $worker @{sound='ok'}
        if ((Read-ChimeJson "receipts\$($worker.id).json").sound -ne 'ok') { throw 'Lost early receipt' }
        [IO.File]::WriteAllText("$file.ref", '{"waiting":true,"kind":"approval","client":"desktop"}')
        $entry = @{id=$worker.id;event='approval';at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
        $history = Join-Path $chimeDirectory 'history.jsonl'
        $lines = @((ConvertTo-Json $entry -Compress))
        if ($operation -eq 'rotate') { $lines += @('{}') * 99 }
        [IO.File]::WriteAllLines($history, [string[]]$lines)
        if ($operation -eq 'clear') { Clear-ChimeHistory }
        else { [void](Add-ChimeEntry 'history.jsonl' '{}') }
        Save-ChimeReceipt $worker @{sound='ok';desktop='ok'}
        if ([IO.File]::Exists("$file.json") -or -not [IO.File]::Exists("$file.pending")) {
            throw "Late receipt resurrected after $operation or pending approval disappeared"
        }
        if ((ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$file.pending"))).client -ne 'desktop') {
            throw "Lost client when preserving pending receipt after $operation"
        }
    }
    & {
        # The session directory can be unavailable or still being flushed.
        # A temporary lack of evidence cannot finalize either kind of receipt.
        Clear-ChimeHistory
        $pendingScript = Join-Path $root 'chime-pending.ps1'
        $missingSession = [guid]::NewGuid().ToString()
        $pendingId = [guid]::NewGuid().ToString()
        $base = Join-Path $chimeDirectory "receipts\$pendingId"
        $rollout = Join-Path $sessions "rollout-test-$missingSession.jsonl"
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 33000
        $ref = @{at=$at;waiting=$true;kind='approval';session_id=$missingSession;turn_id='missing';tool_use_id='call'}
        $entry = @{id=$pendingId;event='approval';at=$at}
        [IO.File]::WriteAllText($history, (ConvertTo-Json $entry -Compress))
        [IO.File]::WriteAllText("$base.ref", (ConvertTo-Json $ref -Compress))
        [IO.File]::WriteAllText("$base.pending", (ConvertTo-Json $ref -Compress))
        & $pendingScript
        if ([IO.File]::Exists("$base.done") -or -not [IO.File]::Exists("$base.pending") -or
            (Test-ChimePending $ref 'approval')) { throw 'Missing log finalized or repeated an unknown approval' }
        $lines = @(
            '{"type":"event_msg","payload":{"type":"task_started","turn_id":"missing"}}',
            '{"type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"call"}}'
        )
        [IO.File]::WriteAllLines($rollout, [string[]]$lines)
        & $pendingScript
        if ([IO.File]::Exists("$base.done") -or -not (Test-ChimePending $ref 'approval')) {
            throw 'Recovered approval was not preserved'
        }
        [IO.File]::AppendAllText($rollout, '{"type":"event_msg","payload":{"type":"error","willRetry":false}}' + [Environment]::NewLine)
        & $pendingScript
        if (-not [IO.File]::Exists("$base.done") -or [IO.File]::Exists("$base.pending")) {
            throw 'Terminal failure left a stale receipt'
        }
    }
    & {
        Clear-ChimeHistory
        # A project-level SSH approval uses FromCard alone and carries its source on the route.
        $window = [guid]::NewGuid().ToString()
        $key = [guid]::NewGuid().ToString()
        $project = 'ssh:' + [guid]::NewGuid().ToString() + '/app'
        $candidates = foreach ($n in 1,2) {
            @{threadId=[guid]::NewGuid().ToString();turnId='turn';callId="call-$n"}
        }
        $group = @{approvalKey=$key;project=$project;candidates=$candidates}
        $snapshot = @{owner=$PID;approvalProjects=@{$window=$group}}
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        $route = @{approvalProject=$true;remote=$true;windowId=$window;project=$project;id='';focused=$false;activeSession=''}
        $json = ConvertTo-Json @{tool_use_id=$key;route=$route;client='vscode'} -Compress
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false,"sources":{"remote":false}}')
        & $player -Signal PermissionRequest -FromCard -EventJson $json
        if ([IO.File]::Exists($history)) { throw 'Disabled SSH project card entered local history' }
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false,"sources":{"vscode":false}}')
        & $player -Signal PermissionRequest -FromCard -EventJson $json
        $remoteCard = Read-ChimeJson 'history.jsonl'
        if ($remoteCard.client -ne 'remote' -or $remoteCard.reason -ne 'disabled') {
            throw 'SSH project card must follow route origin'
        }
        Clear-ChimeHistory
        $sourceId = [guid]::NewGuid().ToString()
        $remoteId = [guid]::NewGuid().ToString()
        $turn = [guid]::NewGuid().ToString()
        $request = [guid]::NewGuid().ToString()
        $project = "ssh:$sourceId/abc"
        $route = @{
            source = 'remote'; remote = $true; sourceId = $sourceId
            session = $remoteId; project = $project
        }
        $entry = @{
            remote = $true; sourceId = $sourceId; remoteLabel = 'Example SSH'; route = $route
            'thread-id' = $remoteId; 'turn-id' = $turn; durationMs = 5100
        }
        $policy = @{
            approvalDelay = 2; voice = $false; desktop = $false; repeatSeconds = 0
            sessions = @{ $remoteId = @{mutedTurn = (Get-ChimeDigest $turn -Hex)} }
            events = @{complete=@{volume=0};approval=@{volume=0};question=@{volume=0}}
            projects = @(@{path=$project;displayName='Test SSH';events=@{
                complete=@{volume=0};approval=@{volume=0};question=@{volume=0}
            }})
        }
        $state = @{ online=$true; turnId=$turn; approvalIds=@(); questionIds=@() }
        $snapshot = @{owner=$PID; remoteState=@{ $remoteId=$state }}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 6))
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        $json = ConvertTo-Json $entry -Depth 4 -Compress
        [IO.File]::WriteAllText($settingsPath, '{"sources":{"remote":false},"enabled":false}')
        & $player -Signal TurnComplete -FromRemote -EventJson $json
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 6))
        & $player -Signal TurnComplete -FromRemote -EventJson $json
        & $player -Signal TurnComplete -FromRemote -EventJson $json
        $state.turnId = $entry.'turn-id' = [guid]::NewGuid().ToString()
        $state.approvalIds = @($request)
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        & $player -Signal TurnComplete -FromRemote -EventJson (ConvertTo-Json $entry -Depth 4 -Compress)
        $entry.session_id = $remoteId
        $entry.turn_id = $state.turnId
        $entry.tool_use_id = $request
        $json = ConvertTo-Json $entry -Depth 4 -Compress
        & $player -Signal PermissionRequest -FromRemote -EventJson $json
        & $player -Signal PermissionRequest -FromRemote -EventJson $json
        & $player -Signal PermissionRequest -FromLog -EventJson $json
        $events = @(Get-Content -LiteralPath $history -Encoding UTF8 | ConvertFrom-Json)
        if ($events.Count -ne 3 -or $events[0].reason -ne 'muted' -or $events[1].reason -ne 'silent' -or
            $events[1].durationMs -ne 5100 -or $events[1].project -ne 'Test SSH' -or
            $events[2].trigger -ne 'remote' -or $events[2].event -ne 'approval') {
            throw 'Remote delivery, project matching, mute or duplicate handling failed'
        }
        $ref = Read-ChimeJson "receipts\$($events[2].id).ref"
        if ($ref.client -ne 'remote' -or $events[2].client -ne 'remote' -or $ref.route.sourceId -ne $sourceId -or $ref.approvalDelay -ne 2 -or
            -not (Test-ChimePending $ref 'approval')) { throw 'Lost remote approval state' }
        $queued = @{notice=$ref;ruleDirectory=$project}
        $state.online = $false
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'expired' -or (Test-ChimeResolved $ref) -or
            (Test-ChimePending $ref 'approval')) { throw 'Offline state repeated or resolved' }
        $state.online = $true
        $state.approvalIds = @()
        $state.questionIds = @($request)
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'resolved') { throw 'Stale approval survived reconnect' }
        if (-not (Test-ChimePending $ref 'question')) { throw 'Remote unanswered question was lost' }
        $policy.sessions.$remoteId.muteUntil = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 30000
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 6))
        $queued.notice = @{kind='complete';turn_id=$state.turnId;route=$route}
        if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'muted') { throw 'Queued completion ignored timed mute' }
        if (Test-ChimeSessionMuted $policy $session $turn) { throw 'Unrelated session muted' }
    }

    & {
        $job = @{ id=[guid]::NewGuid().ToString(); notice=@{kind='complete';at=100;route=@{session=$session}} }
        $original = Set-ChimeCardSlot $job 1
        $job.notice.at++
        $updated = Set-ChimeCardSlot $job 1
        Set-ChimeCardSlot -Release $original
        if (-not $original -or $updated.index -ne $original.index -or
            (Read-ChimeJson $updated.name).id -ne $updated.id) { throw 'Replaced a newer card on release' }
        $job.notice.at--
        if (-not (Set-ChimeCardSlot $job 1).superseded) { throw 'Older completion replaced latest card' }
        $job.notice.route.session = [guid]::NewGuid().ToString()
        if (Set-ChimeCardSlot $job 1) { throw 'Completion took unrelated card slot' }
        $job.notice.kind = 'question'
        $waitingCard = Set-ChimeCardSlot $job 1
        if (-not $waitingCard -or (Set-ChimeCardSlot $job 1)) { throw 'Incorrect waiting card priority' }
        Set-ChimeCardSlot -Release $waitingCard
        $action = Start-ChimeCardAction $job 'open'
        $wire = [IO.File]::ReadAllText($action.path + '.json') | ConvertFrom-Json
        if ($wire.id -ne $job.id -or $wire.kind -ne 'open' -or (Get-ChimeActionResult $action) -ne 'pending') {
            throw 'Missing card click request'
        }
        [IO.File]::WriteAllText($action.path + '.result', 'failed')
        [IO.File]::Delete($action.path + '.json')
        if ((Get-ChimeActionResult $action) -ne 'failed') { throw 'Failed card click should remain retryable' }
        $retry = Start-ChimeCardAction $job 'open'
        [IO.File]::WriteAllText($retry.path + '.result', 'ok')
        [IO.File]::Delete($retry.path + '.json')
        if ((Get-ChimeActionResult $retry) -ne 'ok') { throw 'Successful retry was not acknowledged' }
    }
    & {
        # Use the real delivery gates and receipts. Only the clock, audio queue
        # and visible channels are simulated while the prompt is snoozed.
        function Get-Date { return $probe.now }
        function Enter-ChimePlayback { $probe.queued++; return @{status='ready';count=1} }
        function Exit-ChimePlayback { $probe.released++ }
        function Play-ChimeSound { $probe.sounds++ }
        function Start-ChimeSpeech {
            $probe.voices++
            return @{prompt=@{IsCompleted=$false};synth=[IO.MemoryStream]::new()}
        }
        function Show-ChimeCard($Directory, $Title, $Project, [switch]$Reminder) {
            if ($Reminder) {
                $probe.reminders++
                $probe.sameCard = $Directory -eq $sandbox -and $Project -eq 'Example' -and $Title -eq $probe.title
                return 'dismissed'
            }
            $channels.desktop = 'ok'
            $probe.cards++
            $probe.title = $Title
            return 'snoozed'
        }
        function Start-Sleep($Seconds, $Milliseconds) {
            if ($Milliseconds -eq 180) { $speech.prompt.IsCompleted = $true; return }
            if ($Seconds -ne 300 -or $probe.released -ne 1 -or -not $speech.finished) {
                throw 'Snooze must release playback and finish speech before waiting five minutes'
            }
            $probe.waits++
            $probe.now = $probe.now.AddSeconds($Seconds)
            $probe.receipt = [IO.File]::ReadAllText("$base.json")
            switch ($scenario) {
                'expired' { $probe.now = $probe.now.AddMinutes(2) }
                'done' { [IO.File]::WriteAllText("$base.done", '') }
                'resolved' {
                    $result = '{"type":"response_item","payload":{"type":"function_call_output","call_id":"prompt","output":"ok"}}'
                    [IO.File]::AppendAllText($rollout, $result + [Environment]::NewLine)
                }
                'unknown' { [IO.File]::Delete($rollout) }
                'offline' {
                    $remoteTask.online = $false
                    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 5))
                }
                'muted' { $policy.mode = 'silent' }
                'presentation' { $policy.presentation = $true }
                'disabled' { $policy.enabled = $false }
                'desktopOff' { $policy.desktop = $false }
                'sourceOff' { $policy.sources = @{vscode=$false} }
                'settingsGone' { [IO.File]::Delete($settingsPath); return }
            }
            [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy))
        }
        $originalHistory = [IO.File]::ReadAllText($history)
        $showAgain = @('approval','question','remote','noRepeat')
        $skip = @('offline','unknown','resolved','done','muted','presentation','disabled','desktopOff','sourceOff','settingsGone','expired')
        foreach ($scenario in ($showAgain + $skip)) {
            $probe = @{now=[DateTime]::UtcNow;cards=0;reminders=0;waits=0;queued=0;released=0;sounds=0;voices=0}
            $repeat = if ($scenario -eq 'noRepeat') { 0 } else { 30 }
            $policy = @{enabled=$true;desktop=$true;voice=$true;repeatSeconds=$repeat}
            [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy))
            $id = [guid]::NewGuid().ToString()
            $base = Join-Path $chimeDirectory "receipts\$id"
            $rollout = Join-Path $sessions "rollout-snooze-$id.jsonl"
            $kind = if ($scenario -eq 'question') { 'question' } else { 'approval' }
            $tool = if ($kind -eq 'question') { 'request_user_input_async' } else { 'exec_command' }
            $route = @{session=$id;remote=($scenario -in @('remote','offline'))}
            if ($route.remote) {
                $remoteTask = @{online=$true;turnId='turn';approvalIds=@('prompt');questionIds=@()}
                $snapshot = @{owner=$PID;remoteState=@{$id=$remoteTask}}
                [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 5))
            } else {
                $lines = @(
                    '{"type":"event_msg","payload":{"type":"task_started","turn_id":"turn"}}',
                    (ConvertTo-Json @{type='response_item';payload=@{type='function_call';name=$tool;call_id='prompt'}} -Compress)
                )
                [IO.File]::WriteAllLines($rollout, [string[]]$lines)
            }
            $queued = @{
                id=$id;notice=@{kind=$kind;client='vscode';chimeProject=$sandbox;route=$route;session_id=$id;turn_id='turn';tool_use_id='prompt'}
                ruleDirectory=$sandbox;label='Example';desktop=$true;voice=$true;ring=$true;voiceVolume=100;volume=100
                delay=$repeat;repeatSeconds=$repeat
            }
            Invoke-ChimeWorker $queued
            $expected = [int]($scenario -in $showAgain)
            if ($probe.waits -ne 1 -or $probe.cards -ne 1 -or $probe.reminders -ne $expected -or
                ($expected -and -not $probe.sameCard) -or $queued.delay -ne 0 -or $probe.queued -ne 1 -or
                $probe.sounds -ne 1 -or $probe.voices -ne 1 -or $probe.receipt -cne [IO.File]::ReadAllText("$base.json") -or
                $originalHistory -cne [IO.File]::ReadAllText($history)) { throw "Unexpected snooze delivery for $scenario" }
        }
    }
    Write-Output 'Codex Chime delivery checks passed'
} finally {
    $env:CODEX_HOME = $previousHome
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-delivery-[0-9a-f-]{36}$') {
        for ($attempt = 0; $attempt -lt 4; $attempt++) {
            try {
                Remove-Item -LiteralPath $sandbox -Recurse -Force
                break
            } catch [IO.IOException] {
                if ($attempt -eq 3) { throw }
                Start-Sleep -Milliseconds 120
            }
        }
    }
}

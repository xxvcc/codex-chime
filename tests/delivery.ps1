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
        notice = @{ kind = 'approval'; vscodeOnly=$true; turnVerified=$true; client='vscode'; chimeProject = $sandbox; route = $route }
        ruleDirectory = $sandbox
        ring = $true
    }
    & {
        # Exercise the real policy reader, queue markers and merge keys. The
        # first poll after off/on sees "enabled" again but must reject old work.
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $old = @{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true;hasSwitch=$true;alertsSince=$now}
        $fresh = $old.Clone()
        $fresh.alertsSince += 2
        $before = @{id=[guid]::NewGuid().ToString();notice=$old;ring=$true;ruleDirectory=$sandbox}
        $after = @{id=[guid]::NewGuid().ToString();notice=$fresh;ring=$true;ruleDirectory=$sandbox}
        function Save-Switch([bool]$Enabled, [long]$Stamp) {
            [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json @{enabled=$Enabled;alertsSince=$Stamp}))
        }
        $seen = @{groups=@();sleeps=0;clock=10000L}
        function Get-ChimeQueueTime { return $seen.clock }
        function Start-Sleep($Milliseconds) {
            if (++$seen.sleeps -gt 3) { throw 'Cancelled worker kept waiting' }
            $seen.clock += $Milliseconds
            if ($Milliseconds -eq 600) {
                $name = [IO.Path]::GetFileName([IO.Directory]::GetFiles((Join-Path $chimeDirectory 'queue'), '*.wait')[0])
                $seen.groups += $name.Split('_')[2]
            }
            Save-Switch $false ($now + 1)
            Save-Switch $true ($now + 2)
        }
        Save-Switch $true $now
        if ((Get-ChimeDeliveryBlock $before @{}) -or (Test-ChimeOutputBlocked $old)) { throw 'Current alert blocked' }
        if ((Wait-ChimeReminder $old 300000) -or $seen.sleeps -ne 1) { throw 'Expired snooze kept waiting' }
        if ((Wait-ChimeReminder $old 0) -or -not (Wait-ChimeReminder $fresh 0)) { throw 'Wrong repeat after off/on' }
        if ((Get-ChimeDeliveryBlock $before @{}) -ne 'disabled' -or (Get-ChimeDeliveryBlock $after @{}) -or
            -not (Test-ChimeOutputBlocked $old) -or (Test-ChimeOutputBlocked $fresh) -or
            -not (Test-ChimeDelayMuted (Read-ChimePolicy) $before)) { throw 'Wrong alert after off/on' }
        Update-ChimeBatch $before $sandbox -Join
        Update-ChimeBatch $after $sandbox -Join
        if ((Update-ChimeBatch $after $sandbox) -ne 1) { throw 'A new batch absorbed an old alert' }
        Update-ChimeBatch $before $sandbox -Withdraw
        Save-Switch $true $now
        $lease = Enter-ChimePlayback 'complete' $sandbox $true 'vscode' $old
        try {
            if ($lease.status -ne 'disabled' -or $lease.lease) { throw 'An obsolete job kept its playback slot' }
        } finally { Exit-ChimePlayback $lease }
        $lease = Enter-ChimePlayback 'complete' $sandbox $true 'vscode' $fresh
        try {
            if ($lease.status -ne 'ready' -or $seen.groups.Count -ne 2 -or $seen.groups[0] -eq $seen.groups[1]) {
                throw 'New and old completions share a merge group'
            }
        } finally { Exit-ChimePlayback $lease }
        if ([IO.Directory]::GetFiles((Join-Path $chimeDirectory 'queue')).Length) { throw 'Stale queue marker' }
        $action = Start-ChimeCardAction $after 'fallback'
        $message = [IO.File]::ReadAllText($action.path + '.json') | ConvertFrom-Json
        if ($message.alertsSince -ne $fresh.alertsSince -or $message.ruleDirectory -ne $sandbox) {
            throw 'Lost the switch timestamp or project on fallback'
        }
        [IO.File]::Delete($action.path + '.json')
        $old.alertsSince = 0
        foreach ($content in '', '{}', '{"enabled":null}', '[{"enabled":true}]', 'true', 'false', '1', '"ok"') {
            [IO.File]::WriteAllText($settingsPath, $content)
            if (-not (Test-ChimeOutputBlocked $old)) { throw 'An unavailable switch re-enabled a queued alert' }
            if ($content -ne '{}') {
                $invalid = $false
                try { [void](Read-ChimePolicy) } catch { $invalid = $true }
                if (-not $invalid) { throw "Non-object or invalid switch accepted: $content" }
            }
        }
        [IO.File]::Delete($settingsPath)
        if (-not (Test-ChimeOutputBlocked $old)) { throw 'Lost switch enabled an active alert' }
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

    & {
        [IO.File]::WriteAllText($settingsPath, '{"sources":{"desktop":true,"cli":true},"desktop":true}')
        $probe = @{joined=0}
        function Enter-ChimePlayback { $probe.joined++; throw 'Rejected source joined the queue' }
        foreach ($bad in @(
            @{client='desktop';vscodeOnly=$true; turnVerified=$true}, @{client='cli';vscodeOnly=$true; turnVerified=$true},
            @{client='future';vscodeOnly=$true; turnVerified=$true}, @{client='remote';vscodeOnly=$true; turnVerified=$true},
            @{client='vscode';vscodeOnly=$true; turnVerified=$true;route=@{remote=$true}},
            @{client='remote';route=@{remote=$true}}, @{client='vscode'},
            @{client='vscode';vscodeOnly='true';turnVerified=$true}, @{client='vscode';vscodeOnly=$false;turnVerified=$true},
            @{client='vscode';vscodeOnly=$true}, @{client='remote';vscodeOnly=$true;route=@{remote=$true}},
            @{client='vscode';vscodeOnly=$true;turnVerified='true'}, @{client='vscode';vscodeOnly=$true;turnVerified=$false}, @{}
        )) {
            $queued = @{notice=$bad;ring=$true;voice=$true;desktop=$true;flash=$true}
            if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'disabled' -or -not (Test-ChimeOutputBlocked $bad) -or
                -not (Test-ChimeDelayMuted (Read-ChimePolicy) $queued)) { throw 'Queued alert bypassed source filter' }
            Invoke-ChimeWorker $queued
        }
        if ($probe.joined) { throw 'Old worker reserved a playback slot' }
        if (Test-ChimeOutputBlocked $null -Preview) { throw 'Manual card test was filtered' }
        if (Get-ChimeDeliveryBlock $job @{}) { throw 'Legacy source preferences silenced VS Code' }
        $summary = @{kind='allDone';client='remote';vscodeOnly=$true;turnVerified=$true}
        $remoteJob = @{notice=$summary;ring=$true}
        foreach ($policy in @(
            '{"sources":{"vscode":false,"remote":false}}',
            '{"remoteMonitor":"true","sources":{"remote":false}}',
            '{"remoteMonitor":false,"sources":{"remote":true}}',
            '{"monitor":false,"remoteMonitor":true}'
        )) {
            [IO.File]::WriteAllText($settingsPath, $policy)
            if ((Get-ChimeDeliveryBlock $job @{}) -or (Test-ChimeOutputBlocked $job.notice)) {
                throw 'A legacy local switch or stopped SSH monitor silenced a local notification'
            }
            if ((Get-ChimeDeliveryBlock $remoteJob @{}) -ne 'disabled' -or -not (Test-ChimeOutputBlocked $summary) -or
                -not (Test-ChimeDelayMuted (Read-ChimePolicy) $remoteJob)) { throw 'Stopped SSH monitor allowed queued output' }
            Invoke-ChimeWorker $remoteJob
        }
        if ($probe.joined) { throw 'A stopped SSH monitor reserved a playback slot' }
        foreach ($policy in '{}','{"remoteMonitor":true,"sources":{"remote":false}}','{"sources":{"remote":"false"}}') {
            [IO.File]::WriteAllText($settingsPath, $policy)
            if (Test-ChimeOutputBlocked $summary) { throw 'Verified SSH summary lost its default or explicit permission' }
        }
        [IO.File]::WriteAllText($settingsPath, '{}')
    }
    & {
        # SSH monitoring has its own clock. Missing stamps on both sides still
        # permit a legacy worker, but switching off and back on retires it.
        $old = @{kind='allDone';client='remote';vscodeOnly=$true;turnVerified=$true}
        $fresh = $old.Clone()
        $fresh.remoteAlertsSince = 54
        $local = $old.Clone()
        $local.client = 'vscode'
        $before = @{id=[guid]::NewGuid().ToString();notice=$old}
        $after = @{id=[guid]::NewGuid().ToString();notice=$fresh}
        [IO.File]::WriteAllText($settingsPath, '{}')
        if (Test-ChimeOutputBlocked $old) { throw 'Legacy SSH stamp absent on both sides' }
        [IO.File]::WriteAllText($settingsPath, '{"remoteMonitor":true,"remoteAlertsSince":54}')
        if (-not (Test-ChimeOutputBlocked $old) -or (Wait-ChimeReminder $old 0) -or
            (Get-ChimeDeliveryBlock $before @{}) -ne 'disabled' -or
            (Test-ChimeOutputBlocked $fresh) -or (Test-ChimeOutputBlocked $local)) {
            throw 'Remote switch failed to isolate old, fresh or local work'
        }
        if ((Get-ChimeAlertStamp $old) -eq (Get-ChimeAlertStamp $fresh)) { throw 'SSH merge keys did not change' }
        Update-ChimeBatch $before 'ssh:fixture/app' -Join
        Update-ChimeBatch $after 'ssh:fixture/app' -Join
        if ((Update-ChimeBatch $after 'ssh:fixture/app') -ne 1) { throw 'SSH batch included a retired worker' }
        Update-ChimeBatch $before 'ssh:fixture/app' -Withdraw
        $action = Start-ChimeCardAction $after 'fallback'
        $wire = [IO.File]::ReadAllText($action.path + '.json') | ConvertFrom-Json
        if ($wire.remoteAlertsSince -ne 54) { throw 'SSH fallback lost monitoring stamp' }
        [IO.File]::Delete($action.path + '.json')
        [IO.File]::WriteAllText($settingsPath, '{}')
    }

    # A completed tool during the approval grace period must cancel all output.
    $job.approvalDelay = 1
    $job.notice.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $job.notice.session_id = $session
    $job.notice.turn_id = 'example'
    $job.notice.tool_use_id = 'approval'
    $sessions = Join-Path $sandbox 'sessions'
    [void][IO.Directory]::CreateDirectory($sessions)
    $records = @(
        @{type='session_meta'; payload=@{id=$session;source='vscode';originator='codex_vscode'}},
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

    $job.notice.kind = 'complete'
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $job.awaySeconds = 15
    foreach ($reason in 'muted','disabled','quiet') {
        $policy = @{awaySeconds=15}
        switch ($reason) {
            'muted'    { $policy.muteUntil = $now + 60000 }
            'disabled' { $policy.enabled = $false; $policy.muteUntil = $now - 1 }
            'quiet'    { $policy.mode = 'silent' }
        }
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy))
        if ((Get-ChimeDeliveryBlock $job @{}) -ne $reason -or -not (Test-ChimeOutputBlocked $job.notice) -or
            (Wait-ChimeAway $job) -ne 'quiet') { throw "Queued or ongoing alert ignored $reason" }
        if (Test-ChimeOutputBlocked $null -Preview) { throw "Explicit preview blocked by $reason" }
    }
    foreach ($deadline in 0,($now - 1)) {
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json @{muteUntil=$deadline;enabled=$true}))
        if ((Test-ChimeOutputBlocked $job.notice) -or (Get-ChimeDeliveryBlock $job @{})) {
            throw 'Resuming or reaching the deadline should allow future alerts'
        }
    }
    [IO.File]::WriteAllText($settingsPath, '{"awaySeconds":15}')
    $done = Join-Path $chimeDirectory "receipts\$($job.id).done"
    [IO.File]::WriteAllText($done, '')
    if ((Wait-ChimeAway $job) -ne 'resolved') { throw 'Resolved prompt cannot trigger after leaving' }

    & {
        # Switching from a conversation to a code file clears the active session.
        $away = @{
            id = [guid]::NewGuid().ToString()
            notice = @{ kind='question'; client='vscode'; vscodeOnly=$true; turnVerified=$true; route=@{session=$session;focused=$true;activeSession=''} }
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
            notice = @{kind='complete';client='vscode';vscodeOnly=$true; turnVerified=$true;chimeProject=$sandbox}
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
    & {
        # Exercise the native player's async contract and cancellation loop
        # without needing an audio device. PlaySync is only valid for previews.
        Add-Type -TypeDefinition @'
public sealed class ChimeSilentPlayer {
    public bool Started;
    public bool Stopped;
    public bool Previewed;
    public void Load() {}
    public void Play() { Started = true; }
    public void PlaySync() { Previewed = true; }
    public void Stop() { Stopped = true; }
}
'@
        $notice = @{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true;alertsSince=1}
        function Read-ChimePolicy {
            if ($held.Started) { return $after }
            return @{enabled=$true;alertsSince=1}
        }
        foreach ($after in @(
            @{enabled=$false;alertsSince=1}, @{enabled=$true;alertsSince=2},
            @{enabled=$true;alertsSince=1;events=@{complete=@{enabled=$false}}},
            @{enabled=$true;alertsSince=1;events=@{complete=@{volume=0;lastVolume=83}}}
        )) {
            $held = [ChimeSilentPlayer]::new()
            if ((Invoke-ChimeSoundPlayer $held $notice 2000) -ne 'off' -or -not $held.Started -or -not $held.Stopped) {
                throw 'Active audio ignored a switch change'
            }
            $next = [ChimeSilentPlayer]::new()
            if ((Invoke-ChimeSoundPlayer $next $notice 2000) -ne 'off' -or $next.Started) { throw 'Stale audio started' }
            Invoke-ChimeSoundPlayer $next $null
            if (-not $next.Previewed -or $next.Started -or $next.Stopped) { throw 'Explicit preview cancelled' }
        }
    }
    & {
        # The nested project's rule still applies after window lookup. Its ring
        # can stop while speech and the card remain available.
        $inner = @{enabled=$true;volume=60;voice=$true}
        $policy = @{
            enabled=$true;flash=$true;voiceVolume=80;desktop=$true
            events=@{complete=@{enabled=$false};allDone=@{enabled=$true;volume=60}}
            projects=@(@{path="$sandbox\Nested";events=@{complete=$inner;allDone=@{enabled=$false}}})
        }
        $probe = @{rings=0;voices=0;cards=0}
        function Read-ChimePolicy { return $policy }
        function Enter-ChimePlayback { return @{status='ready';count=1} }
        function Invoke-ChimeFlash { $inner.volume = 0; return 'skipped' }
        function Play-ChimeSound { $probe.rings++ }
        function Start-ChimeSpeech {
            $probe.voices++
            return @{prompt=@{IsCompleted=$true};synth=[IO.MemoryStream]::new()}
        }
        function Show-ChimeCard { $probe.cards++; $channels.desktop = 'ok' }
        $notice = @{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true;chimeProject=$sandbox}
        $queued = @{
            id=[guid]::NewGuid().ToString();notice=$notice;ruleDirectory="$sandbox\Nested\src"
            volume=60;voiceVolume=80;flash=$true;ring=$true;voice=$true;desktop=$true
        }
        Invoke-ChimeWorker $queued
        $receipt = Read-ChimeJson "receipts\$($queued.id).json"
        if ($probe.rings -or $probe.voices -ne 1 -or $probe.cards -ne 1 -or
            $receipt.sound -ne 'off' -or $receipt.voice -ne 'ok' -or $receipt.desktop -ne 'ok') {
            throw 'A ring-only change affected other project outputs'
        }
        $notice.kind = 'allDone'
        if ((Test-ChimeOutputBlocked $notice -Channel sound -RuleDirectory $queued.ruleDirectory) -or
            -not (Test-ChimeOutputBlocked $notice -Channel flash)) { throw 'Summary used a project rule or flashed' }
    }
    & {
        $policy = @{enabled=$true;repeatSeconds=60;inheritTimeout=$true;voiceVolume=80;events=@{
            approval=@{enabled=$true;volume=71;voice=$true}
            timeout=@{enabled=$false;volume=0}
        }}
        function Read-ChimePolicy { return $policy }
        function Test-ChimeResolved { return $false }
        $notice = @{kind='timeout';promptKind='approval';client='vscode';vscodeOnly=$true;turnVerified=$true}
        if ((Get-ChimeRule $policy $policy 'timeout' 'approval').enabled -or
            -not (Test-ChimeOutputBlocked $notice -Channel voice)) { throw 'Inheritance bypassed timeout switch' }
        $policy.events.timeout.enabled = $true
        if ((Test-ChimeOutputBlocked $notice -Channel sound) -or
            (Test-ChimeOutputBlocked $notice -Channel voice)) { throw 'Timeout lost inherited approval channels' }
        $policy.inheritTimeout = $false
        $policy.events.timeout.volume = 41
        $policy.events.approval.enabled = $false
        if (-not (Test-ChimeOutputBlocked $notice -Channel sound)) { throw 'Timeout ignored source switch' }
        $policy.events.approval.enabled = $true
        $policy.events.approval.volume = 0
        if (Test-ChimeOutputBlocked $notice -Channel sound) { throw 'Standalone timeout used approval volume' }
        $notice.kind = 'approval'
        $queued = @{notice=$notice;delay=60;ring=$true;volume=71}
        $channels = @{}
        if ((Get-ChimeDeliveryBlock $queued $channels) -or $queued.ring -or $channels.outcome -ne 'silent') {
            throw 'Silencing an initial alert in the queue cancelled its independent timeout'
        }
    }
    & {
        $probe = @{rings=0;released=0;cancelled=0;prompt=@{IsCompleted=$false}}
        $policy = @{enabled=$true;flash=$true;voice=$true;alertsSince=0}
        function Read-ChimePolicy { return $policy }
        function Enter-ChimePlayback { return @{status='ready';count=1} }
        function Exit-ChimePlayback { $probe.released++ }
        function Invoke-ChimeFlash { $policy.enabled = $false; return 'skipped' }
        function Play-ChimeSound { $probe.rings++ }
        function Start-ChimeSpeech {
            $policy.alertsSince = 2
            $synth = [IO.MemoryStream]::new()
            $synth | Add-Member ScriptMethod SpeakAsyncCancelAll { $probe.cancelled++; $probe.prompt.IsCompleted = $true }
            return @{prompt=$probe.prompt;synth=$synth}
        }
        function Start-Sleep { $probe.prompt.IsCompleted = $true }
        $queued = @{
            id = [guid]::NewGuid().ToString()
            notice = @{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true;chimeProject=$sandbox}
            flash=$true;ring=$true;volume=50
        }
        Invoke-ChimeWorker $queued
        $receipt = Read-ChimeJson "receipts\$($queued.id).json"
        if ($probe.rings -or $probe.released -ne 1 -or $receipt.sound -ne 'off') { throw 'Sound after slow flash lookup' }
        $policy.enabled = $true
        $queued.id = [guid]::NewGuid().ToString()
        $queued.flash = $queued.ring = $false
        $queued.voice = $true
        $queued.voiceVolume = 50
        Invoke-ChimeWorker $queued
        $receipt = Read-ChimeJson "receipts\$($queued.id).json"
        if ($probe.cancelled -ne 1 -or $probe.released -ne 2 -or $receipt.voice -ne 'off') {
            throw 'Stale speech not cancelled or reported as completed'
        }
        if ($receipt.outcome -ne 'disabled') { throw 'A cancelled voice-only alert was logged as delivered' }
    }
    & {
        # Switch off after the initial delivery check, just before the last
        # channel starts. The original history row says played until corrected.
        function Read-ChimePolicy {
            if (++$probe.reads -ge 3) { $policy.enabled = $false }
            return $policy
        }
        function Enter-ChimePlayback { return @{status='ready';count=1} }
        function Play-ChimeSound { $probe.sent++ }
        function Start-ChimeSpeech { $probe.sent++ }
        function Show-ChimeCard { $probe.sent++ }
        foreach ($type in 'sound','voice','desktop') {
            $probe = @{reads=0;sent=0}
            $policy = @{enabled=$true;voice=$true;desktop=$true;voiceVolume=75}
            $queued = @{
                id=[guid]::NewGuid().ToString();voiceVolume=75;volume=50
                notice=@{kind='complete';client='vscode';vscodeOnly=$true;turnVerified=$true;chimeProject=$sandbox}
                ring=$type -eq 'sound'; voice=$type -eq 'voice'; desktop=$type -eq 'desktop'
            }
            Invoke-ChimeWorker $queued
            $receipt = Read-ChimeJson "receipts\$($queued.id).json"
            if ($probe.sent -or $receipt.$type -ne 'off' -or $receipt.outcome -ne 'disabled') {
                throw "A blocked $type alert was delivered or logged as delivered"
            }
        }
    }
    & {
        # Window lookup and slow player initialization can outlast a prompt.
        $remoteId = [guid]::NewGuid().ToString()
        $policy = @{enabled=$true;desktop=$true;voice=$true;flash=$true;events=@{timeout=@{enabled=$true}}}
        $task = @{online=$true}
        function Read-ChimePolicy { return $policy }
        function Get-ChimeRemoteTask { return $task }
        function Enter-ChimePlayback { return @{status='ready';count=1} }
        function Invoke-ChimeFlash {
            if ($change -eq 'resolved') { $task.approvalIds = @() }
            else { $policy.repeatSeconds = 0 }
            return 'skipped'
        }
        function Play-ChimeSound { $probe.sent++ }
        function Start-ChimeSpeech { $probe.sent++ }
        function Show-ChimeCard { $probe.sent++ }
        foreach ($change in 'resolved','disabled') {
            $probe = @{sent=0}
            $task.approvalIds = @('call')
            $policy.repeatSeconds = 60
            $notice = @{
                kind=if ($change -eq 'resolved') {'approval'} else {'timeout'}
                client='remote';vscodeOnly=$true;turnVerified=$true;tool_use_id='call';promptKind='approval'
                repeatSeconds=60;route=@{session=$remoteId;remote=$true};chimeProject='ssh:fixture/demo'
            }
            $queued = @{
                id=[guid]::NewGuid().ToString();notice=$notice;flash=$true;repeatSeconds=60
                volume=80;voiceVolume=60;ring=$true;voice=$true;desktop=$true
            }
            if (Test-ChimeOutputBlocked $notice -Channel sound -BeforeStart) { throw 'Current SSH prompt blocked' }
            Invoke-ChimeWorker $queued
            $receipt = Read-ChimeJson "receipts\$($queued.id).json"
            if ($probe.sent -or $receipt.outcome -ne $change) { throw "Late $change prompt reached delivery" }
            foreach ($channel in 'sound','voice','desktop','flash') {
                if (-not (Test-ChimeOutputBlocked $notice -Channel $channel -BeforeStart)) {
                    throw "Late $change prompt started $channel"
                }
            }
        }
        $policy.repeatSeconds = 120
        if (-not (Test-ChimeOutputBlocked $notice -Channel voice)) { throw 'Changed repeat timing ignored' }
    }
    & {
        $probe = @{enabled=$true;scans=0}
        function Read-ChimePolicy { return @{enabled=$probe.enabled;desktop=$true} }
        function Test-ChimeResolved { $probe.scans++; $probe.enabled=$false; return $false }
        $notice = @{kind='question';client='vscode';vscodeOnly=$true;turnVerified=$true}
        if (Test-ChimeOutputBlocked $notice -Channel desktop) { throw 'Polling rescanned the session' }
        if ($probe.scans -or -not (Test-ChimeOutputBlocked $notice -Channel desktop -BeforeStart) -or $probe.scans -ne 1) {
            throw 'A switch change during a slow session scan was missed'
        }
    }
    [IO.File]::WriteAllText($settingsPath, '{"awaySeconds":15}')
    $live = @{
        monitorPid = $PID
        vscodeOnly = $true; turnVerified = $true
        monitor = @{ status = 'listening' }
    }
    $livePath = Join-Path $chimeDirectory 'live.json'
    if (-not (Test-ChimeProjectBusy $sandbox)) { throw 'Missing monitor state must not imply an idle project' }
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (-not (Test-ChimeProjectBusy $sandbox)) { throw 'Older snapshot must not imply an idle project' }
    $old = @{monitorPid=$PID; monitor=$live.monitor; busyProjects=@()}
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $old -Depth 5))
    if (-not (Test-ChimeProjectBusy $sandbox) -or (Read-ChimeLive -Remote)) { throw 'A legacy writer cannot vouch for a VS Code snapshot' }
    $old.vscodeOnly = $true
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $old -Depth 5))
    if (Read-ChimeLive -Remote) { throw 'Session-only live state was accepted as verified turns' }
    $live.busyProjects = @($sandbox)
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (-not (Test-ChimeProjectBusy $sandbox)) { throw 'Missed current project activity' }
    if (Test-ChimeProjectBusy "$sandbox\other") { throw 'Other projects should settle independently' }
    & {
        $sample = @{ vscodeOnly = $true; turnVerified = $true; monitorPid = $PID; monitor = @{ status = 'error'; partial = $true }
            unavailableProjects = @("$sandbox\broken")
            busyProjects = @()
            stalled = @{ok=100} }
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $sample -Depth 5))
        if (-not (Test-ChimeProjectBusy "$sandbox\broken") -or (Test-ChimeProjectBusy "$sandbox\healthy")) {
            throw 'A partially unreadable monitor must only block affected project groups'
        }
        $stalled = @{ route = @{ session = 'ok' }; activityAt = 100 }
        if (-not (Test-ChimeStalled $stalled @{idleMinutes=5})) { throw 'Lost healthy stall during partial failure' }
        $sample.stalled = @{}
        $sample.unavailableProjects = @('')
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $sample -Depth 5))
        if (Test-ChimeStalled $stalled @{idleMinutes=5}) { throw 'Confirmed a stall with an unavailable log' }
        if (-not (Test-ChimeProjectBusy "$sandbox\healthy")) { throw 'Unknown ownership cannot establish idle' }
    }
    $live.busyProjects = @()
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (Test-ChimeProjectBusy $sandbox) { throw 'Stale activity kept the group open' }
    $live.busyProjects = @($sandbox)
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
    if ((Update-ChimeBatch $a $sandbox) -ne -1) { throw 'Older worker must wait for its peers' }
    if ((Update-ChimeBatch $b $sandbox) -ne 2) { throw 'Missed project completion' }
    if ((Update-ChimeBatch $a $sandbox) -ne 0) { throw 'Superseded worker claimed a second batch' }
    if ((Update-ChimeBatch $a "$sandbox\other") -ne 1) { throw 'Merged unrelated projects' }
    $a.settleSeconds = $b.settleSeconds = 0
    Update-ChimeBatch $a $sandbox -Join
    Update-ChimeBatch $b "$sandbox\other" -Join
    if ((Update-ChimeBatch $a $sandbox) -ne -1 -or (Update-ChimeBatch $b "$sandbox\other") -ne 2) {
        throw 'Global batch count mismatch'
    }

    $a.notice = @{client='vscode'}
    $b.notice = @{client='remote'}
    $oldHash = (Get-ChimeDigest ($chimeDirectory + '/vscode/all')).Replace('/', '-').Substring(0, 24)
    $oldBatch = Join-Path $chimeDirectory "queue\$oldHash.batch"
    $legacy = @{id=[guid]::NewGuid().ToString();pid=$PID;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();ready=$true}
    [IO.File]::WriteAllText($oldBatch, (ConvertTo-Json @{members=@($legacy)} -Depth 4))
    Update-ChimeBatch $a $sandbox -Join
    if ((Update-ChimeBatch $a $sandbox) -ne 1) { throw 'An old worker entered the verified batch' }
    [IO.File]::Delete($oldBatch)
    foreach ($seconds in 5,0) {
        $a.settleSeconds = $b.settleSeconds = $seconds
        Update-ChimeBatch $a $sandbox -Join
        Update-ChimeBatch $b $sandbox -Join
        if ((Update-ChimeBatch $a $sandbox) -ne 1 -or (Update-ChimeBatch $b $sandbox) -ne 1) {
            throw 'Completions from independent clients must not supersede one another'
        }
    }
    & {
        # Check all mute combinations after joining. The newest worker polls
        # first, so the older worker must explicitly revalidate or withdraw.
        $a.notice = @{ kind='complete'; client='vscode'; vscodeOnly=$true; turnVerified=$true }
        $b.notice = @{ kind='complete'; client='vscode'; vscodeOnly=$true; turnVerified=$true }
        $a.ruleDirectory = "$sandbox\A"
        $b.ruleDirectory = "$sandbox\B"
        foreach ($muted in '', 'A','B','AB') {
            $policy = @{ projects = @() }
            foreach ($job in $a,$b) { Update-ChimeBatch $job $job.ruleDirectory -Join }
            foreach ($job in $b,$a) {
                if ($muted.Contains([IO.Path]::GetFileName($job.ruleDirectory))) {
                    $policy.projects += @{ path = $job.ruleDirectory; muteUntil = [DateTimeOffset]::UtcNow.AddMinutes(30).ToUnixTimeMilliseconds() }
                }
                if (Test-ChimeDelayMuted $policy $job) { Update-ChimeBatch $job $job.ruleDirectory -Withdraw }
            }
            $count = 0
            $deliveries = 0
            foreach ($job in $b,$a,$b,$a) {
                $result = Update-ChimeBatch $job $job.ruleDirectory
                if ($result -gt 0) { $count += $result; $deliveries++ }
            }
            $expected = 2 - $muted.Length
            if ($count -ne $expected -or $deliveries -ne [int]($expected -gt 0)) {
                throw "Mute=$muted delivered $deliveries times with $count members"
            }
        }
    }

    $route = @{ id = ''; project = $sandbox; session = $session }
    $payload = @{ client='vscode'; vscodeOnly=$true; turnVerified=$true; 'thread-id'=$session; 'turn-id'='failure'; route=$route; cwd=$sandbox }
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
    $live.stalled = @{$session=$idle}
    $notice = @{kind='stalled';route=$route;activityAt=$idle}
    $policy = @{idleMinutes=15}
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (-not (Test-ChimeStalled $notice $policy)) { throw 'Idle warning missed' }
    $live.stalled = @{}
    [IO.File]::WriteAllText($livePath, (ConvertTo-Json $live -Depth 5))
    if (Test-ChimeStalled $notice $policy) { throw 'Waiting for input is not a stall' }
    $live.stalled = @{$session=$idle + 1}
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
    & {
        . (Join-Path $PSScriptRoot 'native-host.ps1')
        & $player -Signal TurnComplete -EventJson $json
    }
    & $player -Signal AllDone -FromLog -EventJson $json
    $events = Get-Content -LiteralPath (Join-Path $chimeDirectory 'history.jsonl') -Encoding utf8 | ConvertFrom-Json
    if ($events.Count -ne 2 -or $events[-1].event -ne 'allDone' -or $events[-1].reason -ne 'silent' -or
        $events[-1].trigger -ne 'notify') {
        throw 'Native and log completion must produce one summary'
    }
    $settings.batchSeconds = 5
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 4))
    $batchJob = @{id=[guid]::NewGuid().ToString();batchSeconds=5;notice=@{kind='complete';client='vscode';vscodeOnly=$true; turnVerified=$true}}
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
        session_id=$session; turn_id='example'; kind='question'; tool_use_id='delayed'; client='vscode'; vscodeOnly=$true; turnVerified=$true
        at=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 32000)
        chimeId=(Get-ChimeDigest 'delayed')
    }
    $request = @{type='response_item';payload=@{type='function_call';call_id='delayed';name='request_user_input_async'}}
    $source = Join-Path $sessions "rollout-test-$session.jsonl"
    [IO.File]::AppendAllText($source, (ConvertTo-Json $request -Compress) + [Environment]::NewLine)
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settings -Depth 6))
    $Signal = 'Repeat'
    foreach ($key in 'vscodeOnly','turnVerified') {
        $unverified = $prompt.PSObject.Copy()
        $unverified.PSObject.Properties.Remove($key)
        if (Invoke-ChimeEvent $unverified 'timeout' $sandbox) { throw 'Stale repeat reached delivery' }
    }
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
    $queued = @{notice=@{kind='timeout';vscodeOnly=$true; turnVerified=$true;client='vscode';session_id=$session;turn_id='example';promptKind='question';tool_use_id='other'}}
    $request.payload.type = 'function_call_output'
    [IO.File]::AppendAllText($source, (ConvertTo-Json $request -Compress) + [Environment]::NewLine)
    if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'resolved') { throw 'Answered question was repeated' }

    & {
        # One malformed receipt must not permanently stall history rotation or
        # clearing. Only a valid waiting reference may survive as pending.
        $chimeDirectory = Join-Path $sandbox 'damaged-history'
        $folder = Join-Path $chimeDirectory 'receipts'
        [void][IO.Directory]::CreateDirectory($folder)
        $log = Join-Path $chimeDirectory 'history.jsonl'
        foreach ($operation in 'clear','rotate') {
            foreach ($damage in 'id','reference','result') {
                $id = if ($damage -eq 'id') { '-' * 36 } else { [guid]::NewGuid().ToString() }
                $base = Join-Path $folder $id
                $entry = @{
                    id=$id;event='approval';at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    client='vscode';vscodeOnly=$true;turnVerified=$true
                }
                [IO.File]::WriteAllLines($log, @((ConvertTo-Json $entry -Compress)) + (@('{}') * 99))
                if ($damage -ne 'id') {
                    $ref = '{"waiting":true,"client":"vscode","vscodeOnly":true,"turnVerified":true}'
                    if ($damage -eq 'reference') { $ref = '{"waiting":' }
                    [IO.File]::WriteAllText("$base.ref", $ref)
                    [IO.File]::WriteAllText("$base.json", '{"sound":')
                }
                if ($operation -eq 'rotate') {
                    [void](Add-ChimeEntry 'history.jsonl' '{"event":"complete"}')
                    if ([IO.File]::ReadAllLines($log)[-1] -ne '{"event":"complete"}') { throw 'History failed to rotate' }
                }
                Clear-ChimeHistory
                if ([IO.File]::Exists($log) -or [IO.File]::Exists("$base.ref") -or [IO.File]::Exists("$base.json") -or
                    [IO.File]::Exists("$base.pending") -ne ($damage -eq 'result')) {
                    throw "Unexpected pending state after $operation of a damaged $damage"
                }
            }
        }
    }
    foreach ($operation in 'clear','rotate','locked') {
        Clear-ChimeHistory
        $reserved = @{id=[guid]::NewGuid().ToString()}
        Save-ChimeReceipt $reserved @{}
        $worker = ConvertFrom-Json (ConvertTo-Json $reserved)
        $file = Join-Path $chimeDirectory "receipts\$($worker.id)"
        Save-ChimeReceipt $worker @{sound='ok'}
        if ((Read-ChimeJson "receipts\$($worker.id).json").sound -ne 'ok') { throw 'Lost early receipt' }
        [IO.File]::WriteAllText("$file.ref", '{"waiting":true,"kind":"approval","client":"vscode","vscodeOnly":true,"turnVerified":true,"approvalDelay":0}')
        $entry = @{id=$worker.id;event='approval';at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();vscodeOnly=$true;turnVerified=$true}
        $history = Join-Path $chimeDirectory 'history.jsonl'
        $lines = @((ConvertTo-Json $entry -Compress))
        if ($operation -eq 'rotate') { $lines += @('{}') * 99 }
        [IO.File]::WriteAllLines($history, [string[]]$lines)
        # Legacy markers never settle a prompt, even if a previous window still holds a handle.
        [IO.File]::WriteAllText("$file.read", '')
        $oldMarker = $null
        try {
            if ($operation -eq 'locked') { $oldMarker = [IO.File]::Open("$file.read", 'Open', 'Read', 'None') }
            if ($operation -eq 'rotate') { [void](Add-ChimeEntry 'history.jsonl' '{}') }
            else { Clear-ChimeHistory }
        } finally {
            if ($oldMarker) { $oldMarker.Dispose() }
        }
        if ($operation -ne 'locked' -and [IO.File]::Exists("$file.read")) { throw 'Left a legacy marker after history cleanup' }
        if ([IO.File]::Exists("$file.ref") -or [IO.File]::Exists("$file.done")) { throw 'Incomplete receipt cleanup' }
        Save-ChimeReceipt $worker @{sound='ok';desktop='ok'}
        if ([IO.File]::Exists("$file.json") -or -not [IO.File]::Exists("$file.pending")) {
            throw "Late receipt resurrected after $operation or pending approval disappeared"
        }
        $saved = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$file.pending"))
        if ($saved.approvalDelay -ne 0) { throw "Lost zero approval delay after $operation" }
        if ($saved.client -ne 'vscode' -or -not $saved.vscodeOnly -or -not $saved.turnVerified) {
            throw "Lost client when preserving pending receipt after $operation"
        }
    }
    & {
        # Clearing a mixed old log must not promote a hidden row into the pending set.
        Clear-ChimeHistory
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        foreach ($client in 'remote','vscode','desktop','cli') {
            foreach ($flag in $null,$false,$true,'true') {
                $id = [guid]::NewGuid().ToString()
                $file = Join-Path $chimeDirectory "receipts\$id"
                $row = @{id=$id;at=$at;event='approval';client=$client;vscodeOnly=$true}
                $ref = @{waiting=$true;client=$client;vscodeOnly=$true;route=@{remote=($client -eq 'remote')}}
                if ($null -ne $flag) { $row.turnVerified = $ref.turnVerified = $flag }
                if ($client -eq 'desktop') { $ref.client = 'vscode' }
                if ($client -eq 'cli') { $ref.client = 'remote'; $ref.route.remote = $true }
                [IO.File]::WriteAllText("$file.ref", (ConvertTo-Json $ref -Compress))
                [void](Add-ChimeEntry 'history.jsonl' (ConvertTo-Json $row -Compress))
                Clear-ChimeHistory
                $expected = $client -in @('remote','vscode') -and $flag -is [bool] -and $flag
                if ([IO.File]::Exists("$file.pending") -ne $expected) { throw "Unexpected retained client $client flag $flag" }
                if ($expected -and $client -eq 'remote' -and -not (Read-ChimeJson "receipts\$id.pending").vscodeOnly) {
                    throw 'Remote pending receipt lost its origin'
                }
            }
        }
    }
    & {
        # Drop old pending state without removing the user's historical record.
        Clear-ChimeHistory
        $pendingScript = Join-Path $root 'chime-pending.ps1'
        $id = [guid]::NewGuid().ToString()
        $base = Join-Path $chimeDirectory "receipts\$id"
        $old = @{id=$id;event='approval';at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();client='vscode';vscodeOnly=$true}
        $ref = $old + @{kind='approval';waiting=$true}
        [IO.File]::WriteAllText($history, (ConvertTo-Json $old -Compress))
        [IO.File]::WriteAllText("$base.ref", (ConvertTo-Json $ref -Compress))
        [IO.File]::WriteAllText("$base.pending", (ConvertTo-Json $ref -Compress))
        & $pendingScript
        if ([IO.File]::Exists("$base.pending") -or -not [IO.File]::Exists("$base.done") -or
            (Read-ChimeJson 'history.jsonl').id -ne $id) { throw 'Did not retire session-only reminders independently of history' }
        Clear-ChimeHistory
    }
    & {
        # Two receipts in the same turn must retire independently, including
        # when clearing history converts them to pending markers.
        Clear-ChimeHistory
        $pendingScript = Join-Path $root 'chime-pending.ps1'
        $thread = [guid]::NewGuid().ToString()
        $rollout = Join-Path $sessions "rollout-pending-$thread.jsonl"
        [IO.File]::WriteAllText($rollout, '{"type":"turn_context","payload":{"turn_id":"ask"}}' + [Environment]::NewLine)
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 10000
        $files = @{}
        foreach ($call in 'q1','q2') {
            $ask = @{type='function_call';name='request_user_input_async';call_id=$call}
            $ack = @{type='function_call_output';call_id=$call;output='{"accepted":true}'}
            foreach ($payload in $ask,$ack) {
                $line = ConvertTo-Json @{type='response_item';payload=$payload} -Compress
                [IO.File]::AppendAllText($rollout, $line + [Environment]::NewLine)
            }
            $id = [guid]::NewGuid().ToString()
            $files[$call] = Join-Path $chimeDirectory "receipts\$id"
            $ref = @{kind='question';client='vscode';vscodeOnly=$true;turnVerified=$true;waiting=$true;session_id=$thread;turn_id='ask';tool_use_id=$call;route=@{session=$thread}}
            [IO.File]::WriteAllText($files[$call] + '.ref', (ConvertTo-Json $ref -Compress))
            [void](Add-ChimeEntry 'history.jsonl' (ConvertTo-Json @{id=$id;event='question';at=$at;vscodeOnly=$true;turnVerified=$true} -Compress))
        }
        & $pendingScript
        if ([IO.File]::Exists($files.q1 + '.done') -or [IO.File]::Exists($files.q2 + '.done')) { throw 'Acknowledgement resolved a question' }
        foreach ($call in 'q1','q2') {
            $reply = ConvertTo-Json -InputObject @(@{questionItemId=@('request_user_input_async',$call,0)}) -Depth 4 -Compress
            $payload = @{type='user_message';message="<send_user_message_question_reply>$reply</send_user_message_question_reply>"}
            $line = ConvertTo-Json @{type='event_msg';payload=$payload} -Compress
            [IO.File]::AppendAllText($rollout, $line + [Environment]::NewLine)
            & $pendingScript
            if ($call -eq 'q1') {
                if (-not [IO.File]::Exists($files.q1 + '.done') -or [IO.File]::Exists($files.q2 + '.done')) { throw 'Wrong independent answer receipt' }
                & $pendingScript -ClearHistory
                if ([IO.File]::Exists($files.q1 + '.pending') -or -not [IO.File]::Exists($files.q2 + '.pending')) { throw 'Wrong surviving pending marker' }
            } elseif ([IO.File]::Exists($files.q2 + '.pending')) { throw 'Answered second question survived cleanup' }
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
        $ref = @{at=$at;waiting=$true;kind='approval';vscodeOnly=$true; turnVerified=$true;client='vscode';session_id=$missingSession;turn_id='missing';tool_use_id='call'}
        $entry = @{id=$pendingId;event='approval';at=$at;vscodeOnly=$true;turnVerified=$true}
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
        # A project-level SSH approval uses FromCard alone and requires matching source evidence.
        $window = [guid]::NewGuid().ToString()
        $key = [guid]::NewGuid().ToString()
        $project = 'ssh:' + [guid]::NewGuid().ToString() + '/app'
        $candidates = foreach ($n in 1,2) {
            @{threadId=[guid]::NewGuid().ToString();turnId='turn';callId="call-$n"}
        }
        $group = @{approvalKey=$key;project=$project;candidates=$candidates}
        $snapshot = @{vscodeOnly = $true; turnVerified = $true;monitorPid = $PID;approvalProjects=@{$window=$group}}
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        $route = @{approvalProject=$true;remote=$true;windowId=$window;project=$project;id='';focused=$false;activeSession=''}
        $card = @{tool_use_id=$key;route=$route;client='remote'}
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false}')
        & $player -Signal PermissionRequest -FromCard -EventJson (ConvertTo-Json $card -Compress)
        $card.vscodeOnly = $true
        & $player -Signal PermissionRequest -FromCard -EventJson (ConvertTo-Json $card -Compress)
        $card.turnVerified = $true
        $card.client = 'vscode'
        & $player -Signal PermissionRequest -FromCard -EventJson (ConvertTo-Json $card -Compress)
        if ([IO.File]::Exists($history)) { throw 'Unverified SSH project card entered history' }
        $card.client = 'remote'
        $json = ConvertTo-Json $card -Compress
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false,"remoteMonitor":false}')
        & $player -Signal PermissionRequest -FromCard -EventJson $json
        if ([IO.File]::Exists($history)) { throw 'Disabled SSH project card entered local history' }
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false,"remoteMonitor":true,"remoteAlertsSince":1234}')
        & $player -Signal PermissionRequest -FromCard -EventJson $json
        if ([IO.File]::Exists($history)) { throw 'Stale SSH project card consumed a prompt ID after restart' }
        $pause = @{projects=@(@{path=$project;muteUntil=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+60000})}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $pause -Depth 4))
        $card.kind = 'approval'
        if (-not (Test-ChimeOutputBlocked $card -Channel sound -RuleDirectory $project -BeforeStart)) {
            throw 'Paused project-level approval passed the final channel check'
        }
        $plain = $card.Clone()
        $plain.route = @{remote=$true;project=$project}
        if (Test-ChimeOutputBlocked $plain -Channel sound -RuleDirectory $project) {
            throw 'Project pause blocked an individual approval'
        }
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false,"remoteMonitor":true}')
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
            events = @{complete=@{volume=0};approval=@{volume=0};question=@{volume=0}}
            projects = @(@{path=$project;displayName='Test SSH';events=@{
                complete=@{volume=0};approval=@{volume=0};question=@{volume=0}
            }})
        }
        $state = @{ online=$true; turnId=$turn; approvalIds=@(); questionIds=@() }
        $snapshot = @{vscodeOnly = $true; turnVerified = $true;monitorPid = $PID; remoteState=@{ $remoteId=$state }}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 6))
        [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 6))
        $entry.client = 'remote'
        & $player -Signal TurnComplete -FromRemote -EventJson (ConvertTo-Json $entry -Depth 4 -Compress)
        if ([IO.File]::Exists($history)) { throw 'Unverified SSH event entered history' }
        $entry.vscodeOnly = $true
        & $player -Signal TurnComplete -FromRemote -EventJson (ConvertTo-Json $entry -Depth 4 -Compress)
        if ([IO.File]::Exists($history)) { throw 'Old SSH event entered history' }
        $entry.turnVerified = $true
        $json = ConvertTo-Json $entry -Depth 4 -Compress
        foreach ($policyJson in '{"enabled":false,"sources":{"remote":false}}','{"enabled":false,"remoteMonitor":false}',
            '{"enabled":false,"monitor":false}','{"enabled":false,"remoteMonitor":true,"remoteAlertsSince":1234}') {
            [IO.File]::WriteAllText($settingsPath, $policyJson)
            & $player -Signal TurnComplete -FromRemote -EventJson $json
            if ([IO.File]::Exists($history)) { throw 'A stopped SSH monitor accepted a completion' }
        }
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
        if ($events.Count -ne 3 -or $events[0].reason -ne 'silent' -or $events[1].reason -ne 'silent' -or
            $events[1].durationMs -ne 5100 -or $events[1].project -ne 'Test SSH' -or
            $events[2].trigger -ne 'remote' -or $events[2].event -ne 'approval') {
            throw 'Remote delivery, project matching or duplicate handling failed'
        }
        $ref = Read-ChimeJson "receipts\$($events[2].id).ref"
        if (-not $ref.vscodeOnly -or -not $events[2].vscodeOnly -or -not $ref.turnVerified -or -not $events[2].turnVerified -or
            $ref.client -ne 'remote' -or $events[2].client -ne 'remote' -or $ref.route.sourceId -ne $sourceId -or $ref.approvalDelay -ne 2 -or
            -not (Test-ChimePending $ref 'approval')) { throw 'Lost remote approval state' }
        $queued = @{notice=$ref;ruleDirectory=$project}
        $ref | Add-Member -NotePropertyName at -NotePropertyValue ([DateTimeOffset]::UtcNow.AddSeconds(-35).ToUnixTimeMilliseconds())
        $repeat = ConvertTo-Json $ref -Depth 5
        $prior = [IO.File]::ReadAllText($history)
        [IO.File]::WriteAllText($settingsPath, '{"repeatSeconds":30,"remoteMonitor":false,"enabled":false}')
        & $player -Signal Repeat -EventJson $repeat
        if ([IO.File]::ReadAllText($history) -cne $prior -or (Get-ChimeDeliveryBlock $queued @{}) -ne 'disabled') {
            throw 'A stale live snapshot allowed a remote repeat or delayed approval'
        }
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 6))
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
        $policy.projects[0].muteUntil = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 30000
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 6))
        $queued.notice = @{kind='complete';client='remote';vscodeOnly=$true; turnVerified=$true;turn_id=$state.turnId;route=$route}
        if ((Get-ChimeDeliveryBlock $queued @{}) -ne 'quiet') { throw 'Queued completion ignored timed project mute' }
        $queued.ruleDirectory = "$project-other"
        if (Get-ChimeDeliveryBlock $queued @{}) { throw 'Unrelated project muted' }

        # The batch card hides individual conversations. Check its real
        # remote status again after playing the mock sound.
        function Wait-ChimeBatch($Job, $Directory) { $Job.batchCount = 2 }
        function Enter-ChimePlayback { return @{status='ready';count=1} }
        function Play-ChimeSound {
            $probe.sounds++
            if ($stop) { [IO.File]::WriteAllText($settingsPath, '{"remoteMonitor":false,"desktop":true}') }
        }
        function Show-ChimeCard($Directory) {
            $probe.cards++
            $probe.masked = -not $Directory -and $Job.notice.route.remote -and -not $Job.notice.route.session
        }
        foreach ($stop in $false,$true) {
            [IO.File]::WriteAllText($settingsPath, '{"desktop":true,"batchSeconds":5}')
            $probe = @{sounds=0;cards=0}
            $batch = @{batchSeconds=5;desktop=$true;ring=$true;volume=50;ruleDirectory=$project
                notice=@{kind='complete';client='remote';vscodeOnly=$true;turnVerified=$true;route=$route;chimeProject=$project}}
            Invoke-ChimeWorker $batch
            if ($probe.sounds -ne 1 -or $probe.cards -ne [int](-not $stop) -or (-not $stop -and -not $probe.masked)) {
                throw 'SSH batch card lost the monitoring policy or exposed a single conversation'
            }
        }
    }

    & {
        $job = @{ id=[guid]::NewGuid().ToString(); notice=@{kind='complete';client='vscode';vscodeOnly=$true; turnVerified=$true;at=100;route=@{session=$session}} }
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
        if (-not $wire.vscodeOnly -or -not $wire.turnVerified -or $wire.client -ne 'vscode' -or $wire.id -ne $job.id -or $wire.kind -ne 'open' -or (Get-ChimeActionResult $action) -ne 'pending') {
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
            throw 'Unexpected sleep'
        }
        function Wait-ChimeReminder($Notice, $Milliseconds) {
            if ($Milliseconds -ne 300000 -or $probe.released -ne 1 -or -not $speech.finished) {
                throw 'Snooze must release playback and finish speech before waiting five minutes'
            }
            $probe.waits++
            $probe.now = $probe.now.AddMilliseconds($Milliseconds)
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
                'paused' { $policy.muteUntil = [DateTimeOffset]::UtcNow.AddMinutes(15).ToUnixTimeMilliseconds() }
                'disabled' { $policy.enabled = $false }
                'reEnabled' { $policy.alertsSince = 2 }
                'desktopOff' { $policy.desktop = $false }
                'remoteOff' { $policy.remoteMonitor = $false }
                'monitorOff' { $policy.monitor = $false }
                'legacyLocal' { $policy.sources = @{vscode=$false} }
                'settingsGone' { [IO.File]::Delete($settingsPath); return $true }
            }
            [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy))
            return $true
        }
        $originalHistory = [IO.File]::ReadAllText($history)
        $showAgain = @('approval','question','remote','noRepeat','legacyLocal')
        $skip = @('offline','unknown','resolved','done','muted','paused','disabled','reEnabled','desktopOff','remoteOff','monitorOff','settingsGone','expired')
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
            $route = @{session=$id;remote=($scenario -in @('remote','offline','remoteOff','monitorOff'))}
            if ($route.remote) {
                $remoteTask = @{online=$true;turnId='turn';approvalIds=@('prompt');questionIds=@()}
                $snapshot = @{vscodeOnly = $true; turnVerified = $true;monitorPid = $PID;remoteState=@{$id=$remoteTask}}
                [IO.File]::WriteAllText($livePath, (ConvertTo-Json $snapshot -Depth 5))
            } else {
                $lines = @(
                    '{"type":"event_msg","payload":{"type":"task_started","turn_id":"turn"}}',
                    (ConvertTo-Json @{type='response_item';payload=@{type='function_call';name=$tool;call_id='prompt'}} -Compress)
                )
                [IO.File]::WriteAllLines($rollout, [string[]]$lines)
            }
            $client = if ($route.remote) { 'remote' } else { 'vscode' }
            $queued = @{
                id=$id;notice=@{kind=$kind;client=$client;vscodeOnly=$true; turnVerified=$true;chimeProject=$sandbox;route=$route;session_id=$id;turn_id='turn';tool_use_id='prompt'}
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

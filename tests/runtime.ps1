$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'codex-sound.ps1'
$oldRoot = $env:CODEX_HOME
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('chime-test-' + [guid]::NewGuid())
$env:CODEX_HOME = $sandbox
$encoding = [Text.UTF8Encoding]::new($false)
$session = [guid]::NewGuid().ToString()
$turn = 'turn-1'
$history = Join-Path $sandbox 'codex-chime\history.jsonl'
$sessionPath = Join-Path $sandbox "sessions\rollout-test-$session.jsonl"
$settingsPath = Join-Path $sandbox 'codex-chime\settings.json'
$settingsData = @{ enabled = $false; minSeconds = 3; repeatSeconds = 0 }
$complete = @{ type = 'agent-turn-complete'; 'thread-id' = $session; 'turn-id' = $turn }
$prompt = @{ session_id = $session; turn_id = $turn; tool_use_id = 'test-call'; tool_name = 'request_user_input_async'; hook_event_name = 'PreToolUse' }

function Write-Record([string]$Group, $Data) {
    $line = ConvertTo-Json -InputObject @{type=$Group;payload=$Data} -Depth 8 -Compress
    [IO.File]::AppendAllText($sessionPath, $line + [Environment]::NewLine, $encoding)
}

function Assert-Event([string]$Name, $Payload, [string]$Expected, [string]$ExpectedProject) {
    & $scriptPath -Signal $Name -EventJson (ConvertTo-Json $Payload -Compress)
    $last = Get-Content -LiteralPath $history -Tail 1 -Encoding UTF8 | ConvertFrom-Json
    if ($last.reason -ne $Expected) { throw "Expected $Expected, got $($last.reason) ($Name)" }
    if ($ExpectedProject -and $last.project -ne $ExpectedProject) {
        throw "Expected $ExpectedProject, got $($last.project) ($Name)"
    }
}
function Send-Answer([int]$Index) {
    $id = ConvertTo-Json -InputObject @('request_user_input_async', 'test-call', $Index) -Compress
    $answer = ConvertTo-Json -InputObject @(@{questionItemId=$id}) -Compress
    $message = "<send_user_message_question_reply>$answer</send_user_message_question_reply>"
    Write-Record 'response_item' @{type='message';role='user';content=@(@{text=$message})}
}

try {
    [void][IO.Directory]::CreateDirectory((Split-Path $sessionPath -Parent))
    [void][IO.Directory]::CreateDirectory((Split-Path $history -Parent))
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData), $encoding)
    . $scriptPath -Signal 'CheckOnly'
    $templateTest = @{ language = 'en'; template = '{project} / {event} / {duration}'; durationMs = 91000 }
    $spoken = Format-ChimeSpeech $templateTest 'First' 'Done'
    if ($spoken -ne 'First / Done / 1 min 31 sec') { throw 'Speech template failed' }
    Write-Record 'session_meta' @{id=$session;source='vscode';thread_source='user'}
    Write-Record 'event_msg' @{type='task_started';turn_id=$turn}
    Assert-Event 'PermissionRequest' $prompt 'disabled'
    Assert-Event 'PermissionRequest' $prompt 'duplicate'
    Assert-Event 'TurnComplete' $complete 'pending'
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='test-call';arguments='{"questions":[{},{}]}'}
    Write-Record 'response_item' @{type='function_call_output';call_id='test-call';output='{"accepted":true}'}
    Write-Record 'event_msg' @{type='task_complete';turn_id=$turn;duration_ms=5100}
    if (-not (Test-ChimePending $prompt 'question')) { throw 'Expected a pending question' }
    Assert-Event 'TurnComplete' $complete 'pending'
    Send-Answer 0
    Assert-Event 'TurnComplete' $complete 'pending'
    Send-Answer 99
    Send-Answer -1
    Assert-Event 'TurnComplete' $complete 'pending'
    Send-Answer 1
    if (Test-ChimePending $prompt 'question') { throw 'Already answered' }
    Assert-Event 'TurnComplete' $complete 'disabled'
    Assert-Event 'TurnComplete' $complete 'duplicate'
    Assert-Event 'PermissionRequest' @{} 'invalid'
    $complete.'turn-id' = 'turn-2'
    Write-Record 'event_msg' @{type='task_started';turn_id='turn-2'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='turn-2';duration_ms=500}
    Assert-Event 'TurnComplete' $complete 'short'
    $complete.'turn-id' = 'turn-3'
    Write-Record 'event_msg' @{type='task_started';turn_id='turn-3'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input';call_id='sync'}
    Assert-Event 'TurnComplete' $complete 'pending'
    Write-Record 'response_item' @{type='function_call_output';call_id='sync';output='{"skipped":true}'}
    Assert-Event 'TurnComplete' $complete 'disabled'
    $approval = @{ session_id = $session; turn_id = 'turn-3'; tool_use_id = 'approval'; hook_event_name = 'PermissionRequest' }
    Write-Record 'response_item' @{type='function_call';name='exec_command';call_id='approval'}
    Assert-Event 'PermissionRequest' $approval 'disabled'
    Assert-Event 'PermissionRequest' $approval 'duplicate'
    if (-not (Test-ChimePending $approval 'approval')) { throw 'Pending approval missed' }
    $unnumbered = @{ session_id=$session; turn_id='turn-3'; kind='approval'; tool_name='exec_command' }
    $stored = @{ session_id=$session; turn_id='turn-3'; kind='approval'; toolNameHash=(Get-ChimeDigest 'exec_command') }
    if (-not (Test-ChimePending $unnumbered 'approval') -or -not (Test-ChimePending $stored 'approval')) {
        throw 'A unique pending approval should match by tool name or its saved digest'
    }
    Write-Record 'response_item' @{type='function_call_output';call_id='approval';output='ok'}
    Write-Record 'response_item' @{type='function_call';name='exec_command';call_id='approval'}
    if (Test-ChimePending $approval 'approval') { throw 'Approval already resolved' }
    Write-Record 'response_item' @{type='function_call';name='other_tool';call_id='other'}
    if ((Test-ChimePending $unnumbered 'approval') -or -not (Test-ChimeResolved $stored)) {
        throw 'Unrelated open tool revived an approval'
    }
    Write-Record 'response_item' @{type='function_call_output';call_id='other';output='ok'}
    Write-Record 'response_item' @{type='function_call';name='exec_command';call_id='another-command'}
    if (Test-ChimePending $unnumbered 'approval') { throw 'Ambiguous approval repeated' }

    # A delayed reminder must re-check the relevant call, and may only fire once.
    $settingsData.repeatSeconds = 30
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData), $encoding)
    $prompt.turn_id = 'turn-4'
    Write-Record 'event_msg' @{type='task_started';turn_id='turn-4'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='test-call'}
    Assert-Event 'PermissionRequest' $prompt 'disabled'
    $prompt.kind = 'question'
    $prompt.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 32000
    $prompt.chimeId = Get-ChimeDigest $prompt.tool_use_id
    Assert-Event 'Repeat' $prompt 'disabled'
    Assert-Event 'Repeat' $prompt 'duplicate'
    Write-Record 'event_msg' @{type='task_started';turn_id='turn-5'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='test-call'}
    if (Test-ChimePending $prompt 'question') { throw 'New turns should isolate call ids' }
    $before = (Get-Item -LiteralPath $history).Length
    & $scriptPath -Signal Repeat -EventJson (ConvertTo-Json $prompt -Compress)
    if ((Get-Item -LiteralPath $history).Length -ne $before) { throw 'Stale reminder was dispatched' }
    $prompt.turn_id = 'turn-5'
    if (-not (Test-ChimePending $prompt 'question')) { throw 'Missing current question' }
    Write-Record 'event_msg' @{type='user_message';message='Continue'}
    if (Test-ChimePending $prompt 'question') { throw 'New messages resume the turn' }

    Write-Record 'event_msg' @{type='task_started';turn_id='multi-1'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='test-call';arguments='{"questions":[{},{}]}'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='multi-1'}
    Write-Record 'event_msg' @{type='task_started';turn_id='multi-2'}
    Send-Answer 0
    $complete.'turn-id' = 'multi-2'
    $prompt.turn_id = 'multi-1'
    Assert-Event 'TurnComplete' $complete 'pending'
    if (-not (Test-ChimePending $prompt 'question')) { throw 'Lost cross-turn question' }
    Write-Record 'event_msg' @{type='task_complete';turn_id='multi-2'}
    Write-Record 'event_msg' @{type='task_started';turn_id='multi-3'}
    Send-Answer 0
    $complete.'turn-id' = 'multi-3'
    Assert-Event 'TurnComplete' $complete 'pending'
    if (-not (Test-ChimePending $prompt 'question')) { throw 'Dropped question after two turns' }
    Send-Answer 1
    if (-not (Test-ChimeResolved $prompt)) { throw 'Cross-turn question still open' }
    Write-Record 'event_msg' @{type='turn_aborted';turn_id='multi-3'}
    Assert-Event 'TurnComplete' $complete 'invalid'

    # Injected user-role context is neither a new prompt nor an answer, even
    # when the original async call lies outside the newest 256 KiB window.
    Write-Record 'event_msg' @{type='task_started';turn_id='ask'}
    Write-Record 'event_msg' @{type='user_message';message='Start'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='test-call';arguments='{"questions":[{},{}]}'}
    Write-Record 'response_item' @{type='function_call_output';call_id='test-call';output='{"accepted":true}'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='ask'}
    Write-Record 'ignored' @{padding='x' * 300KB}
    Write-Record 'event_msg' @{type='task_started';turn_id='context'}
    Write-Record 'response_item' @{type='message';role='user';content=@(@{text='<environment_context>vars</environment_context>'})}
    Write-Record 'event_msg' @{type='user_message';message='# AGENTS.md instructions for example'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='context'}
    $prompt.turn_id = 'ask'
    $complete.'turn-id' = 'context'
    Assert-Event 'TurnComplete' $complete 'pending'
    if (Test-ChimeResolved $prompt) { throw 'Injected context closed the question' }
    Send-Answer 0
    Assert-Event 'TurnComplete' $complete 'pending'
    Send-Answer 1
    Assert-Event 'TurnComplete' $complete 'disabled'

    Write-Record 'event_msg' @{type='task_started';turn_id='ask-again'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='test-call'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='ask-again'}
    Write-Record 'event_msg' @{type='task_started';turn_id='cancel'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='cancel';status='cancelled'}
    $prompt.turn_id = 'ask-again'
    if (-not (Test-ChimeResolved $prompt)) { throw 'Cancellation left an earlier async question open' }

    Write-Record 'event_msg' @{type='task_started';turn_id='patch'}
    Write-Record 'event_msg' @{type='user_message';message='Apply changes'}
    $patch = @{session_id=$session;turn_id='patch';kind='approval';tool_use_id='change'}
    $other = @{session_id=$session;turn_id='patch';kind='approval';tool_use_id='command'}
    Write-Record 'response_item' @{type='custom_tool_call';name='apply_patch';call_id='change'}
    Write-Record 'response_item' @{type='function_call';name='exec_command';call_id='command'}
    Write-Record 'event_msg' @{type='patch_apply_begin';turn_id='old';call_id='change'}
    if (-not (Test-ChimePending $patch 'approval')) { throw 'Wrong turn cleared a pending patch' }
    Write-Record 'event_msg' @{type='patch_apply_begin';turn_id='patch';call_id='change'}
    if (-not (Test-ChimeResolved $patch)) { throw 'Started patch still asks for approval' }
    Write-Record 'event_msg' @{type='error';will_retry=$true}
    if (-not (Test-ChimePending $other 'approval')) { throw 'Other call or retry cleared a pending tool' }
    Write-Record 'event_msg' @{type='error';will_retry=$false}
    if ((Test-ChimePending $other 'approval') -or -not (Test-ChimeResolved $other)) { throw 'Terminal failure kept approval open' }
    $complete.'turn-id' = 'patch'
    Assert-Event 'TurnComplete' $complete 'invalid'

    # A large result can contain escaped metadata or precede its call ID.
    Write-Record 'event_msg' @{type='task_started';turn_id='large-result'}
    Write-Record 'event_msg' @{type='user_message';message='Work'}
    $patch.turn_id = $other.turn_id = 'large-result'
    Write-Record 'response_item' @{type='custom_tool_call';name='apply_patch';call_id='change'}
    Write-Record 'response_item' @{type='function_call';name='exec_command';call_id='command'}
    $partial = '{"type":"response_item","payload":{"type":"function_call_output","output":"'
    [IO.File]::AppendAllText($sessionPath, $partial, $encoding)
    foreach ($size in @(100, 2MB)) {
        [IO.File]::AppendAllText($sessionPath, ('x' * $size), $encoding)
        if ((Test-ChimePending $other 'approval') -or (Test-ChimeResolved $other)) {
            throw 'Incomplete output allowed repeat or marked the approval resolved'
        }
    }
    $tail = ' \"call_id\":\"change\" ","call_id":"command"}}' + [Environment]::NewLine
    [IO.File]::AppendAllText($sessionPath, $tail, $encoding)
    if (-not (Test-ChimeResolved $other) -or -not (Test-ChimePending $patch 'approval')) {
        throw 'Large output resolved the wrong call'
    }
    Write-Record 'event_msg' @{type='patch_apply_end';call_id='change'}
    if (-not (Test-ChimeResolved $patch)) { throw 'Patch end without begin left approval open' }

    # A new ordinary message can put the previous turn outside the read boundary.
    Write-Record 'event_msg' @{type='task_started';turn_id='short-turn'}
    Write-Record 'event_msg' @{type='user_message';message='First'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='short-turn';duration_ms=1500}
    Write-Record 'event_msg' @{type='task_started';turn_id='next-turn'}
    Write-Record 'event_msg' @{type='user_message';message='Next'}
    $complete.'turn-id' = 'short-turn'
    Assert-Event 'TurnComplete' $complete 'invalid'
    $oldApproval = @{session_id=$session;turn_id='short-turn';kind='approval';tool_use_id='old'}
    if (-not (Test-ChimeResolved $oldApproval)) { throw 'Superseded approval still open' }
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='next-question'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='short-turn';duration_ms=1500}
    Write-Record 'event_msg' @{type='turn_aborted';turn_id='short-turn'}
    $next = Get-ChimeTurnState $sessionPath 'next-turn'
    if ($next.done -or $next.aborted -or -not $next.questions.ContainsKey('next-question')) {
        throw 'A late event from the old turn ended the current one'
    }

    Write-Record 'event_msg' @{type='task_started';turn_id='wrapped'}
    Write-Record 'event_msg' @{type='user_message';message='Ask again'}
    $complete.'turn-id' = 'wrapped'
    $asyncCall = @{type='function_call';name='request_user_input_async';call_id='test-call';arguments='{"questions":[{},{}]}'}
    Write-Record 'response_item' $asyncCall
    Write-Record 'response_item' @{type='function_call_output';call_id='test-call';output=@(@{type='text';text='{"accepted":true}'})}
    Assert-Event 'TurnComplete' $complete 'pending'
    Send-Answer 0
    Write-Record 'response_item' $asyncCall
    Write-Record 'response_item' @{type='function_call_output';call_id='test-call';output=@(@{status='pending'})}
    Write-Record 'response_item' @{type='function_call_output';call_id='test-call';output='[{"text":"{\"status\":\"accepted\"}"}]'}
    Write-Record 'event_msg' @{type='user_message';message='<send_user_message_question_reply>['}
    Assert-Event 'TurnComplete' $complete 'pending'
    $reply = '[{"questionItemId":"broken"},{"question_item_id":["request_user_input_async","test-call",1]}]'
    Write-Record 'event_msg' @{type='user_message';message="<send_user_message_question_reply>$reply</send_user_message_question_reply>"}
    if ((Get-ChimeTurnState $sessionPath 'wrapped').questions.Count) { throw 'Array answer did not resolve the pending question' }
    Write-Record 'response_item' $asyncCall
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id='empty';arguments='{"questions":[]}'}
    Write-Record 'response_item' @{type='custom_tool_call';name='request_user_input_async';call_id='empty-custom';input=@{questions=@()}}
    Write-Record 'response_item' @{type='function_call';name='request_user_input';call_id='resolved'}
    Write-Record 'response_item' @{type='function_call_output';call_id='resolved';output='{"skipped":true}'}
    Write-Record 'response_item' @{type='function_call';name='request_user_input';call_id='resolved'}
    Assert-Event 'TurnComplete' $complete 'disabled'

    # The asynchronous request is outside the bounded tail. Its partial reply
    # and a fresh task_started alone cannot establish that the session is clear.
    Write-Record 'event_msg' @{type='task_started';turn_id='large-start'}
    Write-Record 'event_msg' @{type='user_message';message='Start'}
    Write-Record 'response_item' $asyncCall
    $padding = '{"type":"ignored","payload":"' + ('x' * 1MB) + '"}' + [Environment]::NewLine
    for ($i = 0; $i -lt 33; $i++) { [IO.File]::AppendAllText($sessionPath, $padding, $encoding) }
    Write-Record 'event_msg' @{type='task_started';turn_id='large-answer'}
    Send-Answer 0
    Write-Record 'event_msg' @{type='task_complete';turn_id='large-answer'}
    $complete.'turn-id' = 'large-answer'
    Assert-Event 'TurnComplete' $complete 'invalid'
    Write-Record 'event_msg' @{type='task_started';turn_id='recovered'}
    Write-Record 'event_msg' @{type='user_message';message='Fresh work'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='recovered'}
    $complete.'turn-id' = 'recovered'
    Assert-Event 'TurnComplete' $complete 'disabled'

    $childId = [guid]::NewGuid().ToString()
    $sessionPath = Join-Path $sandbox "sessions\rollout-test-$childId.jsonl"
    Write-Record 'session_meta' @{id=$childId;thread_source='subagent';parent_thread_id=$session}
    Assert-Event 'Question' @{session_id=$childId;turn_id='child';tool_use_id='id'} 'child'

    # A native event's caller-supplied client must never override the validated session header.
    & {
        $id = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-source-$id.jsonl"
        Write-Record 'session_meta' @{id=$id;source='vscode';thread_source='user';originator='codex_work_desktop'}
        Write-Record 'event_msg' @{type='task_started';turn_id='origin'}
        Write-Record 'event_msg' @{type='task_complete';turn_id='origin';duration_ms=5500}
        $native = @{type='agent-turn-complete';'thread-id'=$id;'turn-id'='origin';client='vscode'}
        $hook = @{session_id=$id;turn_id='origin';tool_use_id='approval';client='vscode'}
        $policy = @{enabled=$false;sources=@{desktop=$false;cli=$false;vscode=$true}}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy), $encoding)
        $original = [IO.File]::ReadAllText($history)
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
        $hook.hook_event_name = 'PreToolUse'
        & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
        $hook.client = 'desktop'
        $hook.kind = 'question'
        & $scriptPath -Signal Repeat -EventJson (ConvertTo-Json $hook)
        $native.route = @{id='';session=$id;project=$sandbox}
        $native.client = 'cli'
        foreach ($name in 'Failed','AllDone','Stalled','Cancelled','Started','Disconnected','Quota','Recovered') {
            & $scriptPath -Signal $name -FromLog -EventJson (ConvertTo-Json $native)
        }
        if ([IO.File]::ReadAllText($history) -cne $original) { throw 'Excluded source entered history' }
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData), $encoding)
        Assert-Event 'TurnComplete' $native 'disabled'
        Assert-Event 'PermissionRequest' $hook 'disabled'
        $recent = Get-Content -LiteralPath $history -Tail 2 -Encoding UTF8 | ConvertFrom-Json
        if ($recent[0].client -ne 'desktop' -or $recent[1].client -ne 'desktop') {
            throw 'Missing native origin on legacy policy'
        }
        if (-not (Test-ChimeSourceDisabled $null 'desktop') -or -not (Test-ChimeSourceDisabled $null 'cli') -or
            (Test-ChimeSourceDisabled $null 'vscode') -or (Test-ChimeSourceDisabled $null 'remote') -or
            (Get-ChimeSessionClient @{source='vscode';originator='future_client'}) -or
            (Get-ChimeSessionClient @{source='vscode'}) -ne 'vscode' -or
            (Get-ChimeSessionClient @{source='vscode';originator='codex_vscode'}) -ne 'vscode' -or
            (Get-ChimeSessionClient @{source='exec'}) -ne 'cli' -or
            (Get-ChimeSessionClient @{source='cli'}) -ne 'cli') { throw 'Session source defaults differ' }
    }

    # Late asynchronous hooks must not affect other sessions or leak message data.
    $sibling = [guid]::NewGuid().ToString()
    $sessionPath = Join-Path $sandbox "sessions\rollout-test-$sibling.jsonl"
    Write-Record 'session_meta' @{id=$sibling;source='vscode';thread_source='user'}
    Write-Record 'event_msg' @{type='task_started';turn_id='turn-5'}
    $complete.'thread-id' = $sibling
    $complete.'turn-id' = 'turn-5'
    Assert-Event 'TurnComplete' $complete 'disabled'
    foreach ($file in Get-ChildItem -LiteralPath (Split-Path $history -Parent) -File) {
        if ([IO.File]::ReadAllText($file.FullName) -match "test-call|$session|$sibling|Continue") { throw 'Unexpected log data' }
    }
    # Two extension hosts share a main process. Both can resume a thread from a third folder.
    $registrations = Join-Path $sandbox 'codex-chime\workspaces'
    $first = Join-Path $sandbox 'First'
    $second = Join-Path $sandbox 'Second'
    foreach ($folder in @($registrations, $first, $second)) {
        [void][IO.Directory]::CreateDirectory($folder)
    }
    $firstFile = Join-Path $registrations '101.txt'
    [IO.File]::WriteAllText($firstFile, $first, $encoding)
    [IO.File]::WriteAllText((Join-Path $registrations '102.txt'), $second, $encoding)
    $started = [DateTime]::Now.AddMinutes(-1)
    $ownerId = 101
    function Get-CimInstance {
        $chain = @(
            @($PID, 201, 'powershell.exe'), @(201, 202, 'codex-computer-use.exe'),
            @(202, $ownerId, 'codex.exe'), @(101, 100, 'Code.exe'), @(102, 100, 'Code.exe'),
            @(103, 100, 'pwsh.exe'), @(100, 1, 'Code.exe')
        )
        foreach ($row in $chain) {
            [pscustomobject]@{ ProcessId = [uint32]$row[0]; ParentProcessId = [uint32]$row[1]
                Name = $row[2]; CreationDate = $started }
        }
    }
    $complete.cwd = Join-Path $sandbox 'Previous'
    $complete.'turn-id' = 'resumed'
    Assert-Event 'TurnComplete' $complete 'disabled' 'First'
    $ownerId = 102
    $approval.cwd = $complete.cwd
    $approval.tool_use_id = 'resumed-approval'
    Assert-Event 'PermissionRequest' $approval 'disabled' 'Second'
    $prompt.cwd = $complete.cwd
    $prompt.session_id = $sibling
    $prompt.turn_id = 'turn-6'
    $prompt.tool_use_id = 'resumed-question'
    Write-Record 'event_msg' @{type='task_started';turn_id=$prompt.turn_id}
    Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id=$prompt.tool_use_id}
    Assert-Event 'Question' $prompt 'disabled' 'Second'
    $prompt.chimeProject = $second
    $prompt.chimeId = Get-ChimeDigest $prompt.tool_use_id
    $ownerId = 101
    Assert-Event 'Repeat' $prompt 'disabled' 'Second'
    [IO.File]::SetLastWriteTime($firstFile, $started.AddSeconds(-5))
    Assert-Event 'TurnComplete' $complete 'duplicate' 'Previous'
    $ownerId = 103
    Assert-Event 'TurnComplete' $complete 'duplicate' 'Previous'
    $ownerId = 102
    $hostFile = Join-Path $registrations '102.json'
    $window = @{host=102;windowId=[guid]::NewGuid().ToString();roots=@($second);visiting=@($sibling)}
    [IO.File]::WriteAllText($hostFile, (ConvertTo-Json $window), $encoding)
    $visit = Resolve-ChimeRoute $first $sibling
    if ($visit.project -ne $first -or $visit.host -or $visit.source -ne 'session') {
        throw 'Fallback editor took ownership of a visiting conversation'
    }
    if ((Resolve-ChimeRoute $first $session).project -ne $second) { throw 'Resident conversation lost ownership' }
    [IO.File]::Delete($hostFile)
    $workspaceSettings = @{
        enabled = $true
        events = @{ approval = @{ enabled = $false } }
        projects = @(
            @{ path = $second; events = @{ approval = @{ volume = 0 } } }
            @{ path = "$second\Nested"; events = @{ approval = @{ enabled = $false } } }
        )
    }
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $workspaceSettings -Depth 6), $encoding)
    $approval.tool_use_id = 'workspace-rule'
    Assert-Event 'PermissionRequest' $approval 'silent' 'Second'
    $approval.tool_use_id = 'nested-rule'
    $approval.cwd = "$second\Nested\src".Replace('\', '/')
    Assert-Event 'PermissionRequest' $approval 'disabled' 'Second'

    # A broken custom WAV must not block the other channels or delayed reminders.
    $settingsData.enabled = $true
    $settingsData.desktop = $true
    $settingsData.voice = $true
    $settingsData.events = @{ approval = @{ sound = (Join-Path $sandbox 'missing.wav') } }
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData -Depth 6), $encoding)
    function Start-ChimeNotification { throw 'Test failure starting delivery worker' }
    $approval.tool_use_id = 'worker-error'
    $result = Invoke-ChimeEvent ([pscustomobject]$approval) 'approval' $sandbox
    if ($result -ne 'error') { throw 'Missing failed delivery status' }
    . (Join-Path (Split-Path $scriptPath -Parent) 'chime-queue.ps1')
    function Show-ChimeCard { $channels.desktop = 'ok' }
    function Start-ChimeSpeech { throw 'Test voice unavailable' }
    $job = @{
        id = [guid]::NewGuid().ToString()
        notice = @{ kind = 'approval'; chimeProject = $sandbox }
        voice = $true; desktop = $true; ring = $true; volume = 75
        clip = $settingsData.events.approval.sound
    }
    Invoke-ChimeWorker $job
    $report = Get-Content -Raw -LiteralPath (Join-Path $chimeDirectory "receipts\$($job.id).json") | ConvertFrom-Json
    if ($report.sound -ne 'error' -or $report.voice -ne 'error' -or $report.desktop -ne 'ok') {
        throw 'Missing independent channel status after failed audio playback'
    }
    Write-Output 'Codex Chime runtime tests passed'
} finally {
    $env:CODEX_HOME = $oldRoot
    if ((Split-Path $sandbox -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $sandbox -Leaf) -match '^chime-test-[0-9a-f-]{36}$') {
        for ($attempt = 0; $attempt -lt 5; $attempt++) {
            try {
                Remove-Item -LiteralPath $sandbox -Recurse -Force
                break
            } catch [IO.IOException] {
                if ($attempt -eq 4) { throw }
                Start-Sleep -Milliseconds 80
            }
        }
    }
}

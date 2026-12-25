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
    $previous = if ([IO.File]::Exists($history)) { [IO.File]::ReadAllText($history) }
    & $scriptPath -Signal $Name -EventJson (ConvertTo-Json $Payload -Compress)
    $last = Get-Content -LiteralPath $history -Tail 1 -Encoding UTF8 | ConvertFrom-Json
    if (-not $last.vscodeOnly -or -not $last.turnVerified -or $last.client -cne 'vscode' -or [IO.File]::ReadAllText($history) -ceq $previous) {
        throw "No new VS Code history entry for $Name"
    }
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
    . (Join-Path $PSScriptRoot 'native-host.ps1')
    $templateTest = @{ language = 'en'; template = '{project} / {event} / {duration}'; durationMs = 91000 }
    $spoken = Format-ChimeSpeech $templateTest 'First' 'Done'
    if ($spoken -ne 'First / Done / 1 min 31 sec') { throw 'Speech template failed' }
    Write-Record 'session_meta' @{id=$session;source='vscode';originator='codex_vscode';thread_source='user'}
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
    & {
        # Native notifications have no JS switch stamp. A turn started before
        # enabling can still finish afterwards. Only the completion time matters.
        $session = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-test-$session.jsonl"
        Write-Record 'session_meta' @{id=$session;source='vscode';originator='codex_vscode';thread_source='user'}
        $boundary = [DateTimeOffset]::UtcNow.AddHours(-1)
        $policy = @{enabled=$true;alertsSince=$boundary.ToUnixTimeMilliseconds();events=@{complete=@{volume=0}}}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $policy -Depth 4), $encoding)
        foreach ($offset in -1, 1) {
            $turn = "native-$offset"
            foreach ($kind in 'task_started','task_complete') {
                $time = if ($kind -eq 'task_started') { $boundary.AddMinutes(-1) } else { $boundary.AddSeconds($offset) }
                $row = @{type='event_msg';timestamp=$time.ToString('o');payload=@{type=$kind;turn_id=$turn}}
                [IO.File]::AppendAllText($sessionPath, (ConvertTo-Json $row -Compress) + [Environment]::NewLine, $encoding)
            }
            $expected = if ($offset -lt 0) { 'disabled' } else { 'silent' }
            Assert-Event 'TurnComplete' @{type='agent-turn-complete';'thread-id'=$session;'turn-id'=$turn} $expected
        }
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData), $encoding)
    }
    & {
        # A turn can begin with context alone. Finish the second independent
        # call first, and the first one in a later turn.
        $session = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-test-$session.jsonl"
        Write-Record 'turn_context' @{turn_id='context-only'}
        $q1 = @{session_id=$session; turn_id='context-only'; kind='question'; tool_use_id='first'}
        $q2 = $q1.Clone()
        $q2.tool_use_id = 'test-call'
        foreach ($call in $q1,$q2) {
            Write-Record 'response_item' @{type='function_call';name='request_user_input_async';call_id=$call.tool_use_id}
            Write-Record 'response_item' @{type='function_call_output';call_id=$call.tool_use_id;output='{"accepted":true}'}
        }
        foreach ($text in '  ','<environment_context>vars</environment_context>','<subagent_notification>done</subagent_notification>',
            '<user_instructions>read</user_instructions>','<send_user_message_question_reply>[') {
            Write-Record 'event_msg' @{type='user_message';message=$text}
        }
        if ((Get-ChimeTurnState $sessionPath 'context-only').questions.Count -ne 2) { throw 'Lost unanswered calls' }
        Send-Answer 0
        if (-not (Test-ChimeResolved $q2) -or (Test-ChimeResolved $q1) -or -not (Test-ChimePending $q1 'question')) {
            throw 'Independent asynchronous calls must resolve separately'
        }
        $late = $q1.Clone()
        $late.tool_use_id = 'buffered'
        if (Test-ChimeResolved $late) { throw 'A missing call was resolved by another answer' }
        $command = @{session_id=$session;turn_id='context-only';kind='approval';tool_use_id='command'}
        Write-Record 'response_item' @{type='function_call';name='exec_command';call_id='command'}
        if (-not (Test-ChimePending $command 'approval')) { throw 'Context-only approval missed' }
        Write-Record 'event_msg' @{type='exec_command_begin';call_id='command';turn_id='context-only'}
        if (-not (Test-ChimeResolved $command)) { throw 'Context-only approval not released' }
        Write-Record 'event_msg' @{type='task_complete';turn_id='context-only'}
        Write-Record 'turn_context' @{turn_id='next-context'}
        if (Test-ChimeResolved $q1) { throw 'New context closed an unanswered async prompt' }
        Write-Record 'event_msg' @{type='user_message';message='<button>Test</button> Please replace this'}
        if (-not (Test-ChimeResolved $q1) -or (Get-ChimeTurnState $sessionPath 'next-context').questions.Count) {
            throw 'User markup did not resume the conversation'
        }
    }
    $before = [IO.File]::ReadAllText($history)
    & $scriptPath -Signal PermissionRequest -EventJson '{}'
    if ([IO.File]::ReadAllText($history) -cne $before) { throw 'Hook without session entered history' }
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
    $prompt.client = 'vscode'
    $prompt.vscodeOnly = $true
    $prompt.turnVerified = $true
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
    & {
        $session = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-test-$session.jsonl"
        $notice = @{session_id=$session;turn_id='array';kind='approval';tool_use_id='target'}
        Write-Record 'turn_context' @{turn_id='array'}
        Write-Record 'response_item' @{type='custom_tool_call';name='apply_patch';call_id='target'}
        $head = '{"type":"response_item","payload":{"type":"custom_tool_call_output","output":[{"text":"'
        [IO.File]::AppendAllText($sessionPath, $head + ('a' * 3MB) + ' [1,2], text\" ]}', $encoding)
        if ((Test-ChimePending $notice 'approval') -or (Test-ChimeResolved $notice)) { throw 'Partial array was conclusive' }
        $tail = '"},{"data":[[1,2],[3,4]],"text":"[3], ..."}],"call_id":"target","turn_id":"array"}}'
        [IO.File]::AppendAllText($sessionPath, $tail + [Environment]::NewLine, $encoding)
        if (-not (Test-ChimeResolved $notice)) { throw 'Oversized array result lost its trailing call ID' }
    }

    # A new ordinary message can put the previous turn outside the read boundary.
    Write-Record 'event_msg' @{type='task_started';turn_id='short-turn'}
    Write-Record 'event_msg' @{type='user_message';message='First'}
    Write-Record 'event_msg' @{type='task_complete';turn_id='short-turn';duration_ms=1500}
    Write-Record 'event_msg' @{type='task_started';turn_id='next-turn'}
    Write-Record 'event_msg' @{type='user_message';message='Next'}
    $complete.'turn-id' = 'short-turn'
    $before = [IO.File]::ReadAllText($history)
    & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $complete)
    if ([IO.File]::ReadAllText($history) -cne $before) { throw 'Stale native turn was accepted' }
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

    # A new client may resume a long VS Code thread. Look beyond a normal
    # message boundary and a tool response that straddles a read block.
    & {
        $session = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-reopen-$session.jsonl"
        $header = @{id=$session;source='vscode';originator='codex_vscode'}
        Write-Record 'session_meta' $header
        $long = [IO.File]::OpenWrite($sessionPath)
        try { $long.SetLength(34MB) } finally { $long.Dispose() }
        [IO.File]::AppendAllText($sessionPath, [Environment]::NewLine, $encoding)
        Write-Record 'session_meta' $header
        Write-Record 'event_msg' @{type='user_message';message='session_meta'}
        if ((Get-ChimeMainSessionPath $session) -ne $sessionPath) { throw 'Matching metadata rejected' }
        [IO.File]::AppendAllText($sessionPath, '{"type":"ignored","payload":"' + ('x' * 3MB) + '"}' + [Environment]::NewLine, $encoding)
        $offset = [int]([IO.FileInfo]::new($sessionPath).Length % 2MB)
        [IO.File]::AppendAllText($sessionPath, (' ' * (2MB - $offset - 1)) + [Environment]::NewLine, $encoding)
        if ((Get-ChimeMainSessionPath $session) -ne $sessionPath) { throw 'Oversized output hid a valid VS Code thread' }
        $before = [IO.File]::ReadAllText($history)
        $header.originator = 'Codex Desktop'
        Write-Record 'session_meta' $header
        Write-Record 'event_msg' @{type='task_started';turn_id='desktop-resumed'}
        Write-Record 'event_msg' @{type='user_message';message='Current turn'}
        Write-Record 'event_msg' @{type='task_complete';turn_id='desktop-resumed'}
        $native = @{type='agent-turn-complete';'thread-id'=$session;'turn-id'='desktop-resumed'}
        $hook = @{session_id=$session;turn_id='desktop-resumed';tool_use_id='desktop-resumed'}
        $ownerId = 104
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
        & $scriptPath -Signal Question -EventJson (ConvertTo-Json $hook)
        $native.route = @{id='';session=$session;project=$sandbox}
        $native.client = 'vscode'
        $native.vscodeOnly = $true
        & $scriptPath -Signal Failed -FromLog -EventJson (ConvertTo-Json $native)
        if ([IO.File]::ReadAllText($history) -cne $before) { throw 'Resumed desktop session reached native delivery' }
    }

    # Metadata split across two read blocks must be checked after reassembly.
    & {
        $session = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-split-$session.jsonl"
        $header = @{id=$session;source='vscode';originator='codex_vscode'}
        Write-Record 'session_meta' $header
        $padding = '{"unused":"' + ('x' * (2MB - 64)) + '"}' + [Environment]::NewLine
        [IO.File]::AppendAllText($sessionPath, $padding, $encoding)
        $header.source = 'cli'
        Write-Record 'session_meta' $header
        if (Get-ChimeMainSessionPath $session) { throw 'Split conflicting header was skipped' }
    }

    # Opening a thread in VS Code cannot authenticate desktop or CLI hooks.
    # Use the same IDs for the positive case to catch leaked deduplication keys.
    & {
        $session = [guid]::NewGuid().ToString()
        $sessionPath = Join-Path $sandbox "sessions\rollout-native-$session.jsonl"
        Write-Record 'session_meta' @{id=$session;source='vscode';originator='codex_vscode'}
        $native = @{type='agent-turn-complete';'thread-id'=$session;'turn-id'='new';client='vscode';vscodeOnly=$true;turnVerified=$true}
        $hook = @{session_id=$session;turn_id='new';tool_use_id='approval';client='vscode';vscodeOnly=$true;turnVerified=$true}
        $before = [IO.File]::ReadAllText($history)
        Write-Record 'turn_context' @{turn_id='new'}
        Write-Record 'response_item' @{type='function_call';name='task_started';turn_id='new'}
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
        Write-Record 'event_msg' @{type='task_started';turn_id='new';turnId='previous'}
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        Write-Record 'event_msg' @{type='task_started';turn_id='new';threadId=[guid]::NewGuid().ToString()}
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        Write-Record 'event_msg' @{type='task_started';turn_id='new'}
        Write-Record 'turn_context' @{turn_id='other'}
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        Write-Record 'event_msg' @{type='task_started';turn_id='new'}
        Write-Record 'session_meta' @{id=$session;source='vscode';originator='codex_vscode'}
        & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        Write-Record 'event_msg' @{type='task_started';turnId='new';thread_id=$session}
        Write-Record 'turn_context' @{turn_id='new'}
        $visible = @{host=101;editorPid=100;windowId=[guid]::NewGuid().ToString();roots=@($sandbox)
            focused=$true;activeSession=$session;sessions=@($session)}
        $file = Join-Path $registrations '101.json'
        [IO.File]::WriteAllText($file, (ConvertTo-Json $visible))
        foreach ($ownerId in 103,104,105,106) {
            & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
            & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
            & $scriptPath -Signal Question -EventJson (ConvertTo-Json $hook)
        }
        $ownerId = 101
        & {
            foreach ($serverArgs in 'exec app-server','resume','app-server-test','-c "key=bad app-server advice" exec') {
                & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
            }
        }
        & {
            $serverPath = 'C:\Tools\codex.exe'
            & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        }
        foreach ($invalid in @(@{editorPid=999}, @{host=102}, @{windowId=''}, @{sourceId=[guid]::NewGuid().ToString()})) {
            $registration = $visible.Clone()
            foreach ($key in $invalid.Keys) { $registration[$key] = $invalid[$key] }
            [IO.File]::WriteAllText($file, (ConvertTo-Json $registration))
            & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
        }
        [IO.File]::WriteAllText($file, (ConvertTo-Json $visible))
        foreach ($wrong in $null,'','old','NEW') {
            $hook.turn_id = $wrong
            & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
        }
        if ([IO.File]::ReadAllText($history) -cne $before) { throw 'Native delivery accepted unverified client or turn' }
        $hook.turn_id = 'new'
        Assert-Event 'PermissionRequest' $hook 'disabled'
        Assert-Event 'TurnComplete' $native 'disabled'
        Write-TestRegistration 101 $sandbox
    }

    # With the monitor disabled, a registered native host can still prove a
    # new turn on a main thread that was originally created in another client.
    & {
        [IO.File]::WriteAllText($settingsPath, '{"enabled":false,"monitor":false,"remoteMonitor":false,"sources":{"vscode":false}}')
        foreach ($creator in @(
            @{source='vscode';originator='codex_work_desktop'},
            @{source='vscode';originator='Codex Desktop'},
            @{source='cli';originator='codex_cli_rs'}
        )) {
            $session = [guid]::NewGuid().ToString()
            $sessionPath = Join-Path $sandbox "sessions\rollout-resume-$session.jsonl"
            Write-Record 'session_meta' ($creator + @{id=$session})
            Write-Record 'event_msg' @{type='task_started';turn_id='prior'}
            Write-Record 'event_msg' @{type='task_started';turn_id='resumed'}
            $native = @{type='agent-turn-complete';'thread-id'=$session;'turn-id'='resumed'}
            $hook = @{session_id=$session;turn_id='resumed';tool_use_id='from-vscode'}
            Assert-Event 'PermissionRequest' $hook 'disabled'
            Assert-Event 'TurnComplete' $native 'disabled'
            Write-Record 'event_msg' @{type='task_started';turn_id='log-turn'}
            $log = @{client='vscode';vscodeOnly=$true;turnVerified=$true;'thread-id'=$session;'turn-id'='log-turn'
                route=@{id='';session=$session;project=$sandbox}}
            & $scriptPath -Signal Failed -FromLog -EventJson (ConvertTo-Json $log -Depth 4)
            $last = Get-Content -LiteralPath $history -Tail 1 -Encoding UTF8 | ConvertFrom-Json
            if ($last.trigger -ne 'log' -or $last.event -ne 'failed' -or -not $last.turnVerified) {
                throw 'Verified monitor turn rejected due to original creator'
            }
        }
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData), $encoding)
    }

    # Native input cannot claim VS Code provenance. Even old opt-in policies
    # must not let unsupported sessions consume history, pending or dedup slots.
    & {
        $oldPolicy = @{enabled=$false;sources=@{desktop=$true;cli=$true;vscode=$false;remote=$true}}
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $oldPolicy), $encoding)
        $before = [IO.File]::ReadAllText($history)
        $turns = Join-Path $chimeDirectory 'recent-turns.txt'
        $prompts = Join-Path $chimeDirectory 'recent-prompts.txt'
        $beforeTurns = [IO.File]::ReadAllText($turns)
        $beforePrompts = [IO.File]::ReadAllText($prompts)
        $refs = [IO.Directory]::CreateDirectory((Join-Path $chimeDirectory 'receipts'))
        $beforeRefs = $refs.GetFiles().Length
        foreach ($variant in @(
            @{source='vscode';originator='codex_cli_rs'},
            @{source='exec';originator='codex_cli_rs'}, @{source='mcp';originator='codex_vscode'},
            @{source='vscode';originator='future_client'},
            @{source='vscode'}, @{originator='codex_vscode'},
            @{source='cli';originator='codex_vscode'}, @{source='exec'}, @{source='mcp'},
            @{source='subagent'}, @{source=@{subagent=@{}}},
            @{source='vscode';originator='codex_vscode';thread_source='subagent'},
            @{source='vscode';originator='codex_vscode';thread_source='unknown'},
            @{source='vscode';originator='codex_vscode';agent_path='/root/child'},
            @{source='vscode';originator='codex_vscode';agentPath='/root/child'},
            @{source='vscode';originator='codex_vscode';parentThreadId=$session},
            @{source='vscode';originator='codex_vscode';thread_id=$session},
            @{source='vscode';originator='codex_vscode';threadSource='subagent'},
            @{source='vscode';originator='codex_vscode';parent_thread_id=$session},
            @{source='vscode';originator='codex_vscode';id=$session}, @{}
        )) {
            $id = [guid]::NewGuid().ToString()
            $sessionPath = Join-Path $sandbox "sessions\rollout-source-$id.jsonl"
            if ($variant.Count) {
                if (-not $variant.id) { $variant.id = $id }
                Write-Record 'session_meta' $variant
                Write-Record 'event_msg' @{type='task_started';turn_id='origin'}
                Write-Record 'event_msg' @{type='task_complete';turn_id='origin';duration_ms=5500}
            }
            $native = @{type='agent-turn-complete';'thread-id'=$id;'turn-id'='origin';client='vscode';vscodeOnly=$true;turnVerified=$true}
            $hook = @{session_id=$id;turn_id='origin';tool_use_id='approval';client='vscode';vscodeOnly=$true;turnVerified=$true}
            & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $native)
            & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
            $hook.hook_event_name = 'PreToolUse'
            & $scriptPath -Signal PermissionRequest -EventJson (ConvertTo-Json $hook)
            if ([IO.File]::ReadAllText($history) -cne $before) { throw "Unverified session accepted: $($variant.source) $($variant.originator)" }
        }

        $event = @{type='agent-turn-complete';'thread-id'=$session;'turn-id'='origin';route=@{id='';session=$session;project=$sandbox}}
        foreach ($invalid in @(@{client='desktop';vscodeOnly=$true},@{client='cli';vscodeOnly=$true},
            @{client='remote';vscodeOnly=$true;turnVerified=$true},@{client='vscode'},@{client='vscode';vscodeOnly='true';turnVerified=$true},
            @{client='vscode';vscodeOnly=$true},@{client='vscode';vscodeOnly=$true;turnVerified='true'},@{})) {
            $json = ConvertTo-Json ($event + $invalid) -Depth 3
            foreach ($name in 'TurnComplete','Failed','AllDone','Stalled','Cancelled','Started','Disconnected','Quota','Recovered') {
                & $scriptPath -Signal $name -FromLog -EventJson $json
            }
        }
        if ([IO.File]::ReadAllText($history) -cne $before -or
            [IO.File]::ReadAllText($turns) -cne $beforeTurns -or [IO.File]::ReadAllText($prompts) -cne $beforePrompts -or
            $refs.GetFiles().Length -ne $beforeRefs) {
            throw 'Filtered client left a receipt, pending request, history row or dedup entry'
        }
        foreach ($threadSource in $null,'user','implement_todo') {
            $id = [guid]::NewGuid().ToString()
            $sessionPath = Join-Path $sandbox "sessions\rollout-source-$id.jsonl"
            $meta = @{id=$id;source='vscode';originator='codex_vscode';agent_path='/root'}
            if ($threadSource) { $meta.thread_source = $threadSource }
            Write-Record 'session_meta' $meta
            Write-Record 'event_msg' @{type='task_started';turn_id='origin'}
            $hook = @{session_id=$id;turn_id='origin';tool_use_id='approval';client='desktop'}
            Assert-Event 'PermissionRequest' $hook 'disabled'
        }
        [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json $settingsData), $encoding)
    }

    # Late asynchronous hooks must not affect other sessions or leak message data.
    $sibling = [guid]::NewGuid().ToString()
    $sessionPath = Join-Path $sandbox "sessions\rollout-test-$sibling.jsonl"
    Write-Record 'session_meta' @{id=$sibling;source='vscode';originator='codex_vscode';thread_source='user'}
    Write-Record 'event_msg' @{type='task_started';turn_id='turn-5'}
    $complete.'thread-id' = $sibling
    $complete.'turn-id' = 'turn-5'
    Assert-Event 'TurnComplete' $complete 'disabled'
    foreach ($file in Get-ChildItem -LiteralPath (Split-Path $history -Parent) -File) {
        if ([IO.File]::ReadAllText($file.FullName) -match "test-call|$session|$sibling|Continue") { throw 'Unexpected log data' }
    }
    # Two extension hosts share a main process. Both can resume a thread from a third folder.
    $first = Join-Path $sandbox 'First'
    $second = Join-Path $sandbox 'Second'
    foreach ($folder in @($registrations, $first, $second)) {
        [void][IO.Directory]::CreateDirectory($folder)
    }
    $firstFile = Join-Path $registrations '101.json'
    Write-TestRegistration 101 $first
    Write-TestRegistration 102 $second
    $complete.cwd = Join-Path $sandbox 'Previous'
    $complete.'turn-id' = 'resumed'
    Write-Record 'event_msg' @{type='task_started';turn_id='resumed'}
    Assert-Event 'TurnComplete' $complete 'disabled' 'First'
    $ownerId = 102
    $approval.session_id = $sibling
    $approval.turn_id = 'resumed'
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
    $before = [IO.File]::ReadAllText($history)
    $complete.'turn-id' = $approval.turn_id = 'turn-6'
    & $scriptPath -Signal TurnComplete -EventJson (ConvertTo-Json $complete)
    if ([IO.File]::ReadAllText($history) -cne $before) { throw 'A reused PID authenticated a native notification' }
    $ownerId = 102
    $hostFile = Join-Path $registrations '102.json'
    $window = @{host=102;editorPid=100;windowId=[guid]::NewGuid().ToString();roots=@($second);visiting=@($sibling)}
    [IO.File]::WriteAllText($hostFile, (ConvertTo-Json $window), $encoding)
    $visit = Resolve-ChimeRoute $first $sibling
    if ($visit.project -ne $first -or $visit.host -or $visit.source -ne 'session') {
        throw 'Fallback editor took ownership of a visiting conversation'
    }
    if ((Resolve-ChimeRoute $first $session).project -ne $second) { throw 'Resident conversation lost ownership' }
    Write-TestRegistration 102 $second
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
    $nativeHost = $true
    $result = Invoke-ChimeEvent ([pscustomobject]$approval) 'approval' $sandbox
    if ($result -ne 'error') { throw 'Missing failed delivery status' }
    . (Join-Path (Split-Path $scriptPath -Parent) 'chime-queue.ps1')
    function Show-ChimeCard { $channels.desktop = 'ok' }
    function Start-ChimeSpeech { throw 'Test voice unavailable' }
    $job = @{
        id = [guid]::NewGuid().ToString()
        notice = @{ kind = 'approval'; client='vscode'; vscodeOnly=$true; turnVerified=$true; chimeProject = $sandbox }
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

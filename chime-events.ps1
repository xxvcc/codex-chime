. (Join-Path $PSScriptRoot 'chime-routing.ps1')

function Publish-ChimeFile([string]$Temporary, [string]$Destination) {
    # A reader may briefly prevent Windows from replacing the existing file.
    # Retry only the atomic publish, keeping the original mutex and payload.
    for ($attempt = 0; ; $attempt++) {
        try {
            if ([IO.File]::Exists($Destination)) {
                [IO.File]::Replace($Temporary, $Destination, [System.Management.Automation.Language.NullString]::Value)
            } else {
                [IO.File]::Move($Temporary, $Destination)
            }
            return
        } catch [IO.IOException] {
            if ($attempt -ge 5 -or -not [IO.File]::Exists($Temporary)) { throw }
            Start-Sleep -Milliseconds (15 * ($attempt + 1))
        }
    }
}

function Get-ChimeDigest {
    param([string]$Key)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Key))
        return [Convert]::ToBase64String($bytes)
    } finally { $sha.Dispose() }
}

# Merge only alerts admitted under the same switch state. Local groups are
# independent of SSH monitoring and retain the pre-upgrade key format.
function Get-ChimeAlertStamp($Notice) {
    $stamp = [string][long]$Notice.alertsSince
    if ($Notice.client -ceq 'remote' -and $Notice.remoteAlertsSince) {
        $stamp += '/' + [long]$Notice.remoteAlertsSince
    }
    return $stamp
}

function Register-ChimePrompt {
    param($Notification, [string]$Kind, [bool]$Repeat)
    if (-not $Notification.session_id -or -not $Notification.turn_id) { return (-not $Repeat) }

    $turn = Get-ChimeDigest ($Notification.session_id + '/' + $Notification.turn_id)
    $id = $Notification.chimeId
    if (-not $Repeat) {
        if ($Notification.tool_use_id) {
            $id = Get-ChimeDigest $Notification.tool_use_id
        } else {
            # Some PermissionRequest events omit the call id. Store only a digest.
            $inputJson = ConvertTo-Json -InputObject $Notification.tool_input -Compress -Depth 10
            $id = Get-ChimeDigest ($Notification.tool_name + '/' + $inputJson)
        }
        $Notification | Add-Member -NotePropertyName chimeId -NotePropertyValue $id -Force
    }
    if (-not $id) { return $false }
    $key = "$turn/$Kind/$id"
    if ($Repeat) { $key += '/repeat' }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    return Add-ChimeEntry 'recent-prompts.txt' "$key|$now" -Unique
}

function Get-ChimeSessionPath {
    param([string]$Session)
    $thread = [guid]::Empty
    if (-not [guid]::TryParse($Session, [ref]$thread)) { return }
    $sessions = Join-Path $codexDirectory 'sessions'
    if (-not (Test-Path -LiteralPath $sessions)) { return }
    # UUIDv7 encodes the creation date. Older or migrated sessions use the full search.
    if ($thread.ToString()[14] -eq '7') {
        $stamp = [Convert]::ToInt64($thread.ToString('N').Substring(0, 12), 16)
        if ($stamp -le 253402300799999L) {
            $date = [DateTimeOffset]::FromUnixTimeMilliseconds($stamp).LocalDateTime
            $day = Join-Path $sessions $date.ToString('yyyy\\MM\\dd')
            if ([IO.Directory]::Exists($day)) {
                $match = Get-ChildItem -LiteralPath $day -Filter "rollout-*-$thread.jsonl" -File | Select-Object -First 1
                if ($match) { return $match.FullName }
            }
        }
    }
    $entry = Get-ChildItem -LiteralPath $sessions -Filter "rollout-*-$thread.jsonl" -File -Recurse |
        Select-Object -First 1
    return $entry.FullName
}

function Test-ChimeNewMessage([string]$Text) {
    # Keep the reply boundary consistent with session-monitor.js. Codex also
    # records injected context under the user role when resuming a thread.
    return $Text.Trim() -and
        $Text -notmatch '^\s*(?:<(?:environment_context|user_instructions|permissions_instructions|turn_aborted|subagent_notification|send_user_message_question_reply)(?:\s|>)|# AGENTS\.md instructions\b)'
}

function Get-ChimeLargeOutput([string]$Head, [string]$Tail) {
    # Keep the JSON envelope, including a possible turn_id or trailing call_id.
    # A partial line or an unfamiliar output format cannot confirm resolution.
    $start = [regex]::Match($Head, '(?<!\\)"output"\s*:\s*(["\[])')
    if (-not $start.Success) { return }
    $ends = if ($start.Groups[1].Value -eq '"') {
        [regex]::Match($Tail, '(?<!\\)(?:\\\\)*"\s*(?=,|})')
    } else {
        # Text and nested items may themselves contain "]," or "]}". Work
        # backwards over the bounded suffix and verify the outer JSON.
        [regex]::Matches($Tail, '\]\s*(?=,|})', [Text.RegularExpressions.RegexOptions]::RightToLeft)
    }
    $prefix = $Head.Substring(0, $start.Groups[1].Index) + 'null'
    foreach ($end in $ends) {
        if (-not $end.Success) { continue }
        $json = $prefix + $Tail.Substring($end.Index + $end.Length)
        try { $record = ConvertFrom-Json -InputObject $json } catch { continue }
        if ($record.type -eq 'response_item' -and $record.payload.call_id -is [string] -and
            $record.payload.type -in @('function_call_output','custom_tool_call_output')) {
            return @{ type = 'response_item'; payload = $record.payload; omittedOutput = $true }
        }
    }
}

function Get-ChimeTurnRecords {
    param([string]$Path, [ref]$Truncated)
    # Scan complete lines backwards to the last ordinary user message. Leave
    # a split line for the next window, preserving UTF-8 and a fixed read cap.
    $file = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite, Delete')
    try {
        $end = $file.Length
        $limit = [Math]::Max(0L, $end - 32MB)
        $size = 256KB
        $records = [Collections.Generic.List[object]]::new()
        $resumed = $false
        :scan while ($end -gt $limit) {
            $position = [Math]::Max($limit, $end - $size)
            $length = [int]($end - $position)
            $bytes = [byte[]]::new($length)
            [void]$file.Seek($position, 'Begin')
            if ($file.Read($bytes, 0, $length) -ne $length) { throw 'Session changed during read.' }
            $first = 0
            if ($position -gt 0) {
                $first = [Array]::IndexOf($bytes, [byte]10, 0, $length - 1) + 1
                if (-not $first) {
                    if ($position -eq $limit) { break }
                    $size *= 2
                    continue
                }
            }
            $end = $position + $first
            $last = $length
            while ($last -gt $first) {
                $start = [Array]::LastIndexOf($bytes, [byte]10, $last - 1) + 1
                $count = $last - $start
                $last = $start - 1
                if ($count -gt 2MB) {
                    $head = [Text.Encoding]::UTF8.GetString($bytes, $start, 4096)
                    $tail = [Text.Encoding]::UTF8.GetString($bytes, $start + $count - 4096, 4096)
                    $record = Get-ChimeLargeOutput $head $tail
                    if ($record) { $records.Add($record) }
                    elseif (($head + $tail) -match '"type"\s*:\s*"(function_call_output|custom_tool_call_output)"') {
                        $records.Add(@{ uncertainOutput = $true })
                    }
                    continue
                }
                $line = [Text.Encoding]::UTF8.GetString($bytes, $start, $count)
                if ($line -notmatch '"type"\s*:\s*"(task_started|turn_context|task_complete|turn_complete|turn_aborted|task_aborted|task_cancelled|turn_cancelled|task_failed|turn_failed|error|function_call|function_call_output|custom_tool_call|custom_tool_call_output|user_message|message|exec_command_begin|exec_command_end|patch_apply_begin|patch_apply_end)"') { continue }
                if ($Matches[1] -eq 'message' -and $line -notmatch '"role"\s*:\s*"user"') { continue }
                try { $record = ConvertFrom-Json -InputObject $line } catch {
                    if ($Matches[1] -in @('function_call_output','custom_tool_call_output')) {
                        $records.Add(@{ uncertainOutput = $true })
                    }
                    continue
                }
                if ($record.type -notin @('event_msg','response_item','turn_context')) { continue }
                $item = $record.payload
                $records.Add($record)
                if ($item.type -eq 'user_message' -or ($item.type -eq 'message' -and $item.role -eq 'user')) {
                    $content = if ($item.type -eq 'user_message') { $item.message } else { $item.content }
                    foreach ($part in $content) {
                        $value = if ($part -is [string]) { $part } else { $part.text }
                        if (Test-ChimeNewMessage $value) { $resumed = $true }
                    }
                }
                if ($resumed -and $item.type -eq 'task_started') { break scan }
            }
        }
        if ($Truncated) { $Truncated.Value = $end -gt 0 -and -not $resumed }
        $records.Reverse()
        return $records
    } finally { $file.Dispose() }
}

function Resolve-ChimeQuestions {
    param([hashtable]$Waiting, [string]$Text, [hashtable]$Seen)
    if ($Text -notmatch '(?s)^\s*<send_user_message_question_reply>\s*(.+?)\s*</send_user_message_question_reply>\s*$') {
        # A regular user message can also resume a waiting turn.
        if (Test-ChimeNewMessage $Text) { $Waiting.Clear() }
        return
    }
    try {
        $json = $Matches[1]
        if ($json -notmatch '^\s*\[') { return }
        $answers = ConvertFrom-Json -InputObject $json
        foreach ($answer in $answers) {
            $parts = $answer.questionItemId
            if ($null -eq $parts) { $parts = $answer.question_item_id }
            if ($parts -is [string]) {
                try { $parts = ConvertFrom-Json -InputObject $parts } catch { continue }
            }
            if ($parts -isnot [array] -or $parts.Count -ne 3 -or $parts[0] -ne 'request_user_input_async' -or
                $parts[1] -isnot [string]) { continue }
            $call = $Waiting[$parts[1]]
            $index = $parts[2]
            if ($call.async -and ($index -is [int] -or $index -is [long]) -and $index -ge 0 -and $index -lt $call.count) {
                $call.answered[[int]$index] = $true
                if ($call.answered.Count -ge $call.count) {
                    $Waiting.Remove($parts[1])
                    if ($null -ne $Seen) { $Seen[$parts[1]] = $true }
                }
            }
        }
    } catch { return }
}

function Test-ChimeQuestionAcknowledged($Output) {
    if ($Output -is [string]) {
        try { $Output = ConvertFrom-Json -InputObject $Output } catch { return $false }
    }
    foreach ($part in $Output) {
        if ($null -ne $part.text) { $part = $part.text }
        if ($part -is [string]) {
            try { $part = ConvertFrom-Json -InputObject $part } catch { continue }
        }
        if (($part.accepted -is [bool] -and $part.accepted) -or $part.status -in @('pending','accepted')) { return $true }
    }
    return $false
}

function Get-ChimeTurnState {
    param([string]$Path, [string]$Turn, [string]$ApprovalId, [string]$ApprovalNameHash, [switch]$ForPrompt)
    $state = @{ questions = [hashtable]::new([StringComparer]::Ordinal); duration = $null; approval = $false; started = $false; stale = $false; done = $false; asked = $false; resolved = $false }
    if (-not $Path -or -not $Turn) { return $state }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $tools = [hashtable]::new([StringComparer]::Ordinal)
    $matchingCalls = [hashtable]::new([StringComparer]::Ordinal)
    $seenCalls = [hashtable]::new([StringComparer]::Ordinal)
    $current = $Turn
    $targetQuestion = $null
    $hasUserInput = $false
    $truncated = $false
    foreach ($record in (Get-ChimeTurnRecords $Path ([ref]$truncated))) {
        if ($record.uncertainOutput) {
            # A partial result may belong to any open tool. Pause its reminder
            # without removing the call until the complete output is readable.
            foreach ($key in @($tools.Keys)) { $tools[$key] = $false }
            continue
        }
        $item = $record.payload
        $id = $item.call_id
        $recordTurn = if ($item.turn_id) { $item.turn_id } else { $item.turnId }
        if ($recordTurn -and $recordTurn -ne $current) {
            if ($record.type -ne 'turn_context' -and $item.type -ne 'task_started') { continue }
            $current = $recordTurn
            $tools.Clear()
            $seenCalls.Clear()
            foreach ($key in @($state.questions.Keys)) {
                if (-not $state.questions[$key].async) { $state.questions.Remove($key) }
            }
        }
        if ($record.type -eq 'turn_context') {
            if ($recordTurn -eq $Turn) { $state.started = $true }
            continue
        }
        switch ($item.type) {
            'task_started' {
                if (-not $recordTurn -or $current -ne $Turn) { continue }
                $state.started = $true
                if ($record.timestamp) {
                    $started = [DateTimeOffset]::Parse($record.timestamp).ToUnixTimeMilliseconds()
                    $state.duration = $now - $started
                } elseif ($item.started_at) {
                    $state.duration = $now - 1000L * $item.started_at
                }
            }
            { $_ -in @('task_complete','turn_complete') } {
                $failed = $item.error -or $item.status -in @('failed','cancelled','interrupted')
                if ($failed) { $state.questions.Clear() }
                if ($current -ne $Turn) { continue }
                $state.done = $true
                $completed = [DateTimeOffset]::MinValue
                if ($record.timestamp -and [DateTimeOffset]::TryParse($record.timestamp, [ref]$completed)) {
                    $state.completedAt = $completed.ToUnixTimeMilliseconds()
                }
                if ($failed) { $state.aborted = $true }
                if ($null -ne $item.duration_ms) { $state.duration = $item.duration_ms }
            }
            { $_ -in @('turn_aborted','task_aborted','task_cancelled','turn_cancelled','task_failed','turn_failed','error') } {
                if ($item.type -eq 'error') {
                    $retry = @($item.will_retry, $item.willRetry) | Where-Object { $_ -is [bool] }
                    if ($retry -contains $true -or $retry -notcontains $false) { continue }
                }
                if ($current -eq $Turn) {
                    $state.done = $true
                    $state.aborted = $true
                }
                $state.questions.Clear()
            }
            { $_ -in @('function_call','custom_tool_call') } {
                # A replayed request must not reopen an answered question or a finished tool.
                if (-not $id -or $seenCalls.ContainsKey($id)) { continue }
                $seenCalls[$id] = $true
                if ($item.name -notmatch '(^|[._])request_user_input(_async)?$') {
                    if ($current -ne $Turn) { continue }
                    $tools[$id] = $true
                    if ($ApprovalNameHash -and (Get-ChimeDigest $item.name) -ceq $ApprovalNameHash) {
                        $matchingCalls[$id] = $true
                    }
                    continue
                }
                if ($current -eq $Turn -and (-not $ApprovalId -or $id -ceq $ApprovalId)) { $state.asked = $true }
                if ($record.timestamp -and ($now - [DateTimeOffset]::Parse($record.timestamp).ToUnixTimeMilliseconds()) -ge 86400000) { continue }
                $count = 1
                try {
                    $argsData = $item.arguments
                    if ($null -eq $argsData) { $argsData = $item.input }
                    if ($argsData -is [string]) { $argsData = ConvertFrom-Json -InputObject $argsData }
                    if ($argsData.questions -is [array]) { $count = $argsData.questions.Count }
                } catch { }
                if ($count -eq 0) { continue }
                $state.questions[$id] = @{ turn = $current; async = $item.name.EndsWith('_async'); count = $count; answered = @{} }
                if ($current -eq $Turn -and $id -ceq $ApprovalId) { $targetQuestion = $state.questions[$id] }
            }
            { $_ -in @('function_call_output','custom_tool_call_output','exec_command_begin','exec_command_end','patch_apply_begin','patch_apply_end') } {
                if (-not $id) { continue }
                $seenCalls[$id] = $true
                $tools.Remove($id)
                if ($state.questions[$id]) {
                    # An async acknowledgement only confirms delivery of the question.
                    if ($state.questions[$id].async -and
                        ($record.omittedOutput -or (Test-ChimeQuestionAcknowledged $item.output))) { continue }
                    $state.questions.Remove($id)
                }
                if ($current -eq $Turn -and $ApprovalId -and $id -ceq $ApprovalId) { $state.resolved = $true }
            }
            'message' {
                if ($item.role -eq 'user') {
                    foreach ($part in $item.content) {
                        $value = if ($part -is [string]) { $part } else { $part.text }
                        if (Test-ChimeNewMessage $value) { $hasUserInput = $true }
                        if ($state.questions.Count) { Resolve-ChimeQuestions $state.questions $value $seenCalls }
                    }
                }
            }
            'user_message' {
                if (Test-ChimeNewMessage $item.message) { $hasUserInput = $true }
                if ($state.questions.Count) { Resolve-ChimeQuestions $state.questions $item.message $seenCalls }
            }
        }
    }
    if ($current -ne $Turn) {
        # The newest ordinary message bounds the read, so the old start can be outside
        # the records. A lone unrelated start can also precede a buffered notification.
        $state.stale = $state.started -or $hasUserInput
        foreach ($key in @($state.questions.Keys)) {
            if ($state.questions[$key].turn -ne $Turn) { $state.questions.Remove($key) }
        }
    }
    # Track the requested call separately. Other questions can remain open
    # after this one is answered or superseded, even in a later turn.
    if ($targetQuestion -and -not [object]::ReferenceEquals($targetQuestion, $state.questions[$ApprovalId])) {
        $state.resolved = $true
    }
    # A missing prefix blocks completion but cannot dismiss an observed prompt.
    if ($truncated -and -not $ForPrompt) { $state.stale = $true }
    # Some hooks omit the call ID. A second call to the same tool, even after
    # the first finished, makes a name-only match ambiguous for a reminder.
    if (-not $ApprovalId -and $matchingCalls.Count -eq 1) {
        $ApprovalId = @($matchingCalls.Keys)[0]
        $state.resolved = -not $tools.ContainsKey($ApprovalId)
    }
    $state.approval = $state.started -and -not $state.stale -and -not $state.done -and
        $ApprovalId -and $tools[$ApprovalId]
    return $state
}

# A missing snapshot or disconnected collector leaves remote requests unconfirmed.
# Only an online snapshot can establish either resolution or a pending reminder.
function Get-ChimeRemoteTask($Route) {
    $live = Read-ChimeLive -Remote
    $task = $live.remoteState.($Route.session)
    if ($task.online -eq $true) { return $task }
}

function Get-ChimeRemotePrompt($Notice, $Kind) {
    $task = Get-ChimeRemoteTask $Notice.route
    if (-not $task -or -not $Notice.tool_use_id) { return 'offline' }
    $field = if ($Kind -eq 'question') { 'questionIds' } else { 'approvalIds' }
    if ($null -eq $task.$field) { return 'offline' }
    if ($task.$field -ccontains $Notice.tool_use_id) { return 'pending' }
    return 'resolved'
}

function Get-ChimeNoticeState($Notice) {
    $path = Get-ChimeSessionPath $Notice.session_id
    $nameHash = $Notice.toolNameHash
    if (-not $Notice.tool_use_id -and $Notice.tool_name) {
        $nameHash = Get-ChimeDigest $Notice.tool_name
    }
    return Get-ChimeTurnState $path $Notice.turn_id $Notice.tool_use_id $nameHash -ForPrompt
}

function Get-ChimeApprovalProject($Notice) {
    $route = $Notice.route
    if (-not (Test-ChimeRouteId $route.windowId) -or $route.session -or $Notice.session_id) { return }
    $live = Read-ChimeLive -Remote
    $group = $live.approvalProjects.($route.windowId)
    if ($group.approvalKey -ceq $Notice.tool_use_id -and $group.project -ceq $route.project -and
        $group.candidates.Count -ge 2) { return $group }
}

function Test-ChimeCard($Notice) {
    if ($Notice.route.approvalProject) { return [bool](Get-ChimeApprovalProject $Notice) }
    $live = Read-ChimeLive -Remote
    return $Notice.tool_use_id -and $live.approvalCards.($Notice.session_id) -ceq $Notice.tool_use_id
}

function Test-ChimeResolved {
    param($Notice)
    if ($Notice.route.approvalCard) { return -not (Test-ChimeCard $Notice) }
    if ($Notice.route.remote) { return (Get-ChimeRemotePrompt $Notice $Notice.kind) -eq 'resolved' }
    if (-not $Notice.session_id -or -not $Notice.turn_id) { return $false }
    try {
        $state = Get-ChimeNoticeState $Notice
        if ($Notice.kind -eq 'question' -and $Notice.tool_use_id -and
            $state.questions.ContainsKey($Notice.tool_use_id)) { return $false }
        # A detached async acknowledgement alone cannot prove an answer.
        if ($state.resolved -and ($Notice.kind -eq 'approval' -or $state.asked)) { return $true }
        if (-not $state.started) { return [bool]$state.stale }
        if ($Notice.kind -eq 'approval') { return $state.done -or $state.stale }
        if (-not $state.asked) { return $state.done }
        return $state.questions.Count -eq 0
    } catch { return $false }
}

function Test-ChimePending {
    param($Notification, [string]$Kind)
    if ($Notification.route.approvalCard) { return Test-ChimeCard $Notification }
    if ($Notification.route.remote) { return (Get-ChimeRemotePrompt $Notification $Kind) -eq 'pending' }
    $state = Get-ChimeNoticeState $Notification
    if ($Kind -eq 'approval') { return $state.approval }
    if ($Notification.tool_use_id) { return $state.questions.ContainsKey($Notification.tool_use_id) }
    return $state.questions.Count -gt 0
}

function Test-ChimeRecentQuestion {
    param([string]$Session, [string]$Turn)
    # Bridge a short gap between the asynchronous hook and a buffered session write.
    $cache = Join-Path $chimeDirectory 'recent-prompts.txt'
    if (-not [IO.File]::Exists($cache)) { return $false }
    $prefix = (Get-ChimeDigest "$Session/$Turn") + '/question/'
    $threshold = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 15000
    foreach ($entry in [IO.File]::ReadAllLines($cache)) {
        if ($entry.StartsWith($prefix, [StringComparison]::Ordinal) -and [long]$entry.Split('|')[-1] -gt $threshold) { return $true }
    }
    return $false
}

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
    param([string]$Key, [switch]$Hex)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Key))
        if ($Hex) { return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant() }
        return [Convert]::ToBase64String($bytes)
    } finally { $sha.Dispose() }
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

function Get-ChimeTurnRecords {
    param([string]$Path, [string]$Turn, [ref]$Truncated)
    # A structured answer can span many turns. Seek back to an ordinary
    # user message instead of stopping after a fixed number of turn starts.
    $file = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite, Delete')
    $reader = [IO.StreamReader]::new($file, [Text.Encoding]::UTF8)
    try {
        $size = 256KB
        do {
            $position = [Math]::Max(0L, $file.Length - $size)
            [void]$file.Seek($position, 'Begin')
            $reader.DiscardBufferedData()
            if ($position -gt 0) { [void]$reader.ReadLine() }
            $text = $reader.ReadToEnd()
            $size *= 2
            $boundary = [regex]::Match($text, '(?m)^(?![^\n]*send_user_message_question_reply)[^\n]*"(?:type"\s*:\s*"user_message|role"\s*:\s*"user)"')
            $complete = $boundary.Success -and $text.Substring(0, $boundary.Index) -match '"type"\s*:\s*"task_started"'
        } while ($position -gt 0 -and $size -le 32MB -and -not $complete)

        $lines = $text.Split([char]10)
        $records = [Collections.Generic.List[object]]::new()
        $resumed = $false
        for ($index = $lines.Count - 1; $index -ge 0; $index--) {
            $line = $lines[$index]
            if ($line -notmatch '"type"\s*:\s*"(task_started|turn_context|task_complete|turn_complete|turn_aborted|task_aborted|task_cancelled|turn_cancelled|task_failed|turn_failed|function_call|function_call_output|custom_tool_call|custom_tool_call_output|user_message|message|exec_command_begin|exec_command_end)"') { continue }
            if ($Matches[1] -eq 'message' -and $line -notmatch '"role"\s*:\s*"user"') { continue }
            if ($line.Length -gt 2MB) { continue }
            if ($line -match '"type"\s*:\s*"(custom_tool_call_output|function_call_output)"' -and
                $line -notmatch 'accepted|pending') {
                # Tool results can be very large. Only the call id is needed for resolution.
                if ($line -match '"call_id"\s*:\s*"([a-z0-9_-]+)"') {
                    $records.Add(@{ payload = @{ type = 'function_call_output'; call_id = $Matches[1] } })
                    continue
                }
            }
            try { $record = ConvertFrom-Json -InputObject $line } catch { continue }
            if ($record.type -notin @('event_msg','response_item','turn_context')) { continue }
            $item = $record.payload
            $records.Add($record)
            if ($item.type -eq 'user_message' -or ($item.type -eq 'message' -and $item.role -eq 'user')) {
                $content = if ($item.type -eq 'user_message') { $item.message } else { $item.content }
                foreach ($part in $content) {
                    $value = if ($part -is [string]) { $part } else { $part.text }
                    if ($value -match '\S' -and $value -notmatch '<send_user_message_question_reply>') { $resumed = $true }
                }
            }
            if ($resumed -and $item.type -eq 'task_started') { break }
        }
        # A reply can cover only one of several questions asked before the read limit.
        if ($Truncated) { $Truncated.Value = $position -gt 0 -and -not $resumed }
        $records.Reverse()
        return $records
    } finally { $reader.Dispose() }
}

function Resolve-ChimeQuestions {
    param([hashtable]$Waiting, [string]$Text, [hashtable]$Seen)
    if ($Text -notmatch '(?s)^\s*<send_user_message_question_reply>\s*(.+?)\s*</send_user_message_question_reply>\s*$') {
        # A regular user message can also resume a waiting turn.
        if ($Text.Trim() -and $Text -notmatch '<send_user_message_question_reply>') { $Waiting.Clear() }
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
            if ($call -and ($index -is [int] -or $index -is [long]) -and $index -ge 0 -and $index -lt $call.count) {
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
    $state = @{ questions = @{}; duration = $null; approval = $false; started = $false; stale = $false; done = $false; asked = $false; resolved = $false }
    if (-not $Path -or -not $Turn) { return $state }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $tools = @{}
    $matchingCalls = @{}
    $seenCalls = @{}
    $current = $Turn
    $hasUserInput = $false
    $truncated = $false
    foreach ($record in (Get-ChimeTurnRecords $Path $Turn ([ref]$truncated))) {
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
        if ($record.type -eq 'turn_context') { continue }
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
                if ($current -ne $Turn) { continue }
                $state.done = $true
                if ($item.error -or $item.status -in @('failed','cancelled','interrupted')) { $state.aborted = $true }
                if ($null -ne $item.duration_ms) { $state.duration = $item.duration_ms }
            }
            { $_ -in @('turn_aborted','task_aborted','task_cancelled','turn_cancelled','task_failed','turn_failed') } {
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
                    $tools[$id] = $item.name
                    if ($ApprovalNameHash -and (Get-ChimeDigest $item.name) -ceq $ApprovalNameHash) {
                        $matchingCalls[$id] = $true
                    }
                    continue
                }
                if ($current -eq $Turn) { $state.asked = $true }
                if ($record.timestamp -and ($now - [DateTimeOffset]::Parse($record.timestamp).ToUnixTimeMilliseconds()) -gt 86400000) { continue }
                $count = 1
                try {
                    $argsData = $item.arguments
                    if ($null -eq $argsData) { $argsData = $item.input }
                    if ($argsData -is [string]) { $argsData = ConvertFrom-Json -InputObject $argsData }
                    if ($argsData.questions -is [array]) { $count = $argsData.questions.Count }
                } catch { }
                if ($count -eq 0) { continue }
                $state.questions[$id] = @{ turn = $current; async = $item.name.EndsWith('_async'); count = $count; answered = @{} }
            }
            { $_ -in @('function_call_output','custom_tool_call_output','exec_command_begin','exec_command_end') } {
                if (-not $id) { continue }
                $seenCalls[$id] = $true
                $tools.Remove($id)
                if ($state.questions[$id]) {
                    # An async acknowledgement only confirms delivery of the question.
                    if ($state.questions[$id].async -and (Test-ChimeQuestionAcknowledged $item.output)) { continue }
                    $state.questions.Remove($id)
                }
                if ($ApprovalId -and $id -eq $ApprovalId) { $state.resolved = $true }
            }
            'message' {
                if ($item.role -eq 'user') {
                    $hasUserInput = $true
                    if (-not $state.questions.Count) { continue }
                    foreach ($part in $item.content) {
                        if ($part -is [string]) { Resolve-ChimeQuestions $state.questions $part $seenCalls }
                        elseif ($part.text) { Resolve-ChimeQuestions $state.questions $part.text $seenCalls }
                    }
                }
            }
            'user_message' {
                $hasUserInput = $true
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
    # A missing prefix blocks completion but cannot dismiss an observed prompt.
    if ($truncated -and -not $ForPrompt) { $state.stale = $true }
    # Some hooks omit the call ID. A second call to the same tool, even after
    # the first finished, makes a name-only match ambiguous for a reminder.
    if (-not $ApprovalId -and $matchingCalls.Count -eq 1) {
        $ApprovalId = @($matchingCalls.Keys)[0]
        $state.resolved = -not $tools.ContainsKey($ApprovalId)
    }
    $state.approval = $state.started -and -not $state.stale -and -not $state.done -and
        $ApprovalId -and $tools.ContainsKey($ApprovalId)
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
        if (-not $state.started) { return [bool]$state.stale }
        if ($Notice.kind -eq 'approval') { return $state.done -or $state.stale -or $state.resolved }
        if (-not $state.asked) { return $state.done }
        if ($Notice.tool_use_id -and $state.questions.ContainsKey($Notice.tool_use_id)) { return $false }
        return $state.questions.Count -eq 0 -or $state.resolved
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

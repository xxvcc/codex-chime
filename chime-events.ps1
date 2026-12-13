function Get-ChimeExtensionHost {
    # notify may go through a helper and hooks may go through a shell.
    $processes = @{}
    foreach ($item in (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate -ErrorAction Stop)) {
        $processes[$item.ProcessId] = $item
    }
    $child = $processes[[uint32]$PID]
    for ($depth = 0; $child -and $depth -lt 8; $depth++) {
        $parent = $processes[$child.ParentProcessId]
        if (-not $parent -or $parent.CreationDate -gt $child.CreationDate) { return }
        if ($child.Name -eq 'codex.exe') {
            if ($parent.Name -in @('Code.exe', 'Code - Insiders.exe')) { return $parent }
            return
        }
        if ($parent.Name -in @('Code.exe', 'Code - Insiders.exe')) { return }
        $child = $parent
    }
}

function Get-ChimeWorkspace {
    $hosts = Join-Path $chimeDirectory 'workspaces'
    if (-not [IO.Directory]::Exists($hosts)) { return }
    try {
        $owner = Get-ChimeExtensionHost
        if (-not $owner -or -not $owner.CreationDate) { return }
        $file = [IO.FileInfo]::new((Join-Path $hosts "$($owner.ProcessId).txt"))
        # Ignore stale registrations after a crash or PID reuse.
        if (-not $file.Exists -or $file.LastWriteTimeUtc -lt $owner.CreationDate.ToUniversalTime()) { return }
        $folder = [IO.File]::ReadAllText($file.FullName).TrimEnd('\')
        if ($folder -match '^[a-z]:\\.' -and [IO.Directory]::Exists($folder)) { return $folder }
    } catch {
        # Missing process information or inaccessible files fall back to the event cwd.
    }
}

function Get-ChimeDigest {
    param([string]$Key)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        return [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Key)))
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
    param([string]$Path, [string]$Turn)
    # Seek from the end. Avoid parsing older prompts, tool results or earlier rounds.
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
        } while ($position -gt 0 -and $text -notmatch '"type"\s*:\s*"task_started"')

        $lines = $text.Split([char]10)
        $records = [Collections.Generic.List[object]]::new()
        for ($index = $lines.Count - 1; $index -ge 0; $index--) {
            $line = $lines[$index]
            if ($line -notmatch '"type"\s*:\s*"(task_started|turn_context|task_complete|turn_aborted|function_call|function_call_output|custom_tool_call|custom_tool_call_output|user_message|message|exec_command_begin|exec_command_end)"') { continue }
            if ($Matches[1] -eq 'message' -and $line -notmatch '"role"\s*:\s*"user"') { continue }
            try { $record = ConvertFrom-Json -InputObject $line } catch { continue }
            if ($record.type -notin @('event_msg','response_item','turn_context')) { continue }
            $item = $record.payload
            if ($record.type -eq 'turn_context' -or $item.type -eq 'task_started') {
                if ($item.turn_id -and $item.turn_id -ne $Turn) { return }
                if ($record.type -eq 'turn_context') { continue }
            }
            $records.Add($record)
            if ($item.type -eq 'task_started') { break }
        }
        $records.Reverse()
        return $records
    } finally { $reader.Dispose() }
}

function Resolve-ChimeQuestions {
    param([hashtable]$Waiting, [string]$Text)
    if ($Text -notmatch '(?s)^\s*<send_user_message_question_reply>\s*(.+?)\s*</send_user_message_question_reply>\s*$') {
        # A regular user message can also resume a waiting turn.
        if ($Text.Trim()) { $Waiting.Clear() }
        return
    }
    try {
        $answers = ConvertFrom-Json -InputObject $Matches[1]
        foreach ($answer in $answers) {
            $parts = ConvertFrom-Json -InputObject $answer.questionItemId
            if ($parts.Count -ne 3 -or $parts[0] -ne 'request_user_input_async') { continue }
            $call = $Waiting[$parts[1]]
            $index = $parts[2]
            if ($call -and ($index -is [int] -or $index -is [long]) -and $index -ge 0 -and $index -lt $call.count) {
                $call.answered[[int]$index] = $true
                if ($call.answered.Count -ge $call.count) { $Waiting.Remove($parts[1]) }
            }
        }
    } catch { return }
}

function Get-ChimeTurnState {
    param([string]$Path, [string]$Turn, [string]$ApprovalId)
    $state = @{ questions = @{}; duration = $null; approval = $false; started = $false; done = $false; asked = $false }
    if (-not $Path -or -not $Turn) { return $state }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $tools = @{}
    foreach ($record in (Get-ChimeTurnRecords $Path $Turn)) {
        $item = $record.payload
        $id = $item.call_id
        switch ($item.type) {
            'task_started' {
                $state.started = $true
                if ($record.timestamp) {
                    $started = [DateTimeOffset]::Parse($record.timestamp).ToUnixTimeMilliseconds()
                    $state.duration = $now - $started
                } elseif ($item.started_at) {
                    $state.duration = $now - 1000L * $item.started_at
                }
            }
            'task_complete' {
                $state.done = $true
                if ($null -ne $item.duration_ms) { $state.duration = $item.duration_ms }
            }
            'turn_aborted' {
                $state.done = $true
                $state.questions.Clear()
            }
            { $_ -in @('function_call','custom_tool_call') } {
                if (-not $id) { continue }
                if ($item.name -notmatch '(^|[._])request_user_input(_async)?$') {
                    $tools[$id] = $item.name
                    continue
                }
                $state.asked = $true
                if ($record.timestamp -and ($now - [DateTimeOffset]::Parse($record.timestamp).ToUnixTimeMilliseconds()) -gt 86400000) { continue }
                $count = 1
                try {
                    $argsData = $item.arguments
                    if ($argsData -is [string]) { $argsData = ConvertFrom-Json -InputObject $argsData }
                    if ($argsData.questions) { $count = @($argsData.questions).Count }
                } catch { }
                $state.questions[$id] = @{ async = $item.name.EndsWith('_async'); count = $count; answered = @{} }
            }
            { $_ -in @('function_call_output','custom_tool_call_output','exec_command_begin','exec_command_end') } {
                if (-not $id) { continue }
                $tools.Remove($id)
                if ($state.questions[$id]) {
                    # An async acknowledgement only confirms delivery of the question.
                    if ($state.questions[$id].async -and [string]$item.output -match '"accepted"\s*:\s*true|"status"\s*:\s*"pending"') { continue }
                    $state.questions.Remove($id)
                }
            }
            'message' {
                if ($item.role -eq 'user' -and $state.questions.Count) {
                    foreach ($part in $item.content) {
                        if ($part -is [string]) { Resolve-ChimeQuestions $state.questions $part }
                        elseif ($part.text) { Resolve-ChimeQuestions $state.questions $part.text }
                    }
                }
            }
            'user_message' {
                if ($state.questions.Count) { Resolve-ChimeQuestions $state.questions $item.message }
            }
        }
    }
    $state.approval = $state.started -and -not $state.done -and
        (($ApprovalId -and $tools.ContainsKey($ApprovalId)) -or (-not $ApprovalId -and $tools.Count -eq 1))
    return $state
}

function Test-ChimePending {
    param($Notification, [string]$Kind)
    $path = Get-ChimeSessionPath $Notification.session_id
    $state = Get-ChimeTurnState $path $Notification.turn_id $Notification.tool_use_id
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

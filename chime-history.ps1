# Called under the history mutex during both manual clears and ring-buffer rotation.
function Remove-ChimeHistoryItem($Item) {
    if (-not $Item.id) { return }
    $id = ([guid]$Item.id).ToString()
    $file = Join-Path $chimeDirectory "receipts\$id"
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $Item.at
    if ($Item.event -in @('approval','question') -and $age -lt 86400000 -and
        [IO.File]::Exists("$file.ref") -and -not [IO.File]::Exists("$file.done")) {
        $notice = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$file.ref"))
        $resolved = $false
        if ([IO.File]::Exists("$file.json")) {
            $channels = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$file.json"))
            $resolved = $channels.outcome -eq 'resolved'
        }
        if ($notice.waiting -and -not $resolved) {
            $pending = @{
                at = $Item.at; kind = $Item.event; waiting = $true
                session_id = $notice.session_id; turn_id = $notice.turn_id; tool_use_id = $notice.tool_use_id
                toolNameHash = $notice.toolNameHash
                route = @{session = $notice.route.session; project = $notice.route.project}
            }
            if ($notice.client) { $pending.client = $notice.client }
            if ($notice.approvalDelay) { $pending.approvalDelay = $notice.approvalDelay }
            if ($notice.route.approvalCard) { $pending.route.approvalCard = $true }
            if ($notice.route.remote) {
                $pending.route.remote = $true
                $pending.route.sourceId = $notice.route.sourceId
                $pending.route.remoteLabel = $notice.route.remoteLabel
            }
            $temp = "$file.pending.tmp"
            try {
                [IO.File]::WriteAllText($temp, (ConvertTo-Json $pending -Compress -Depth 4))
                Publish-ChimeFile $temp "$file.pending"
            } finally {
                [IO.File]::Delete($temp)
            }
        }
    }
    foreach ($suffix in 'json','read','done','ref') { [IO.File]::Delete("$file.$suffix") }
}

function Clear-ChimeHistory {
    $mutex = [Threading.Mutex]::new($false, 'Local\CodexChimeHistory')
    $locked = $false
    try {
        try { $locked = $mutex.WaitOne(5000) }
        catch [Threading.AbandonedMutexException] { $locked = $true }
        if (-not $locked) { throw 'History is busy.' }
        $path = Join-Path $chimeDirectory 'history.jsonl'
        if (-not [IO.File]::Exists($path)) { return }
        foreach ($line in [IO.File]::ReadAllLines($path)) {
            try { $item = ConvertFrom-Json -InputObject $line } catch { continue }
            if ($item.id -match '^[a-f0-9-]{36}$') { Remove-ChimeHistoryItem $item }
        }
        [IO.File]::Delete($path)
    } finally {
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

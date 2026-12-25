# Only verified receipts can remain pending. Old history stays readable,
# but clearing it must not upgrade a session-only receipt into a reminder.
function Get-ChimePendingClient($Item, $Notice) {
    if (-not $Notice) { return }
    $client = $Notice.client
    if ($null -eq $client) { $client = $Item.client }
    if ($client -isnot [string] -or $client -cnotin @('vscode','remote')) { return }
    if ($null -ne $Item.client -and $Item.client -cne $client) { return }
    foreach ($record in $Item,$Notice) {
        if (-not $record) { continue }
        if (-not (Test-ChimeTurnVerified $record)) { return }
        if ($record.route -and [bool]$record.route.remote -ne ($client -ceq 'remote')) { return }
        if ($record.trigger -ceq 'remote' -and $client -cne 'remote') { return }
    }
    return $client
}

# Called under the history mutex during both manual clears and ring-buffer rotation.
function Remove-ChimeHistoryItem($Item) {
    $parsed = [guid]::Empty
    if ($Item.id -isnot [string] -or -not [guid]::TryParseExact($Item.id, 'D', [ref]$parsed)) { return }
    $id = $parsed.ToString()
    $file = Join-Path $chimeDirectory "receipts\$id"
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($Item.event -in @('approval','question') -and ($Item.at -is [int] -or $Item.at -is [long]) -and
        $Item.at -gt $now - 86400000 -and
        [IO.File]::Exists("$file.ref") -and -not [IO.File]::Exists("$file.done")) {
        $notice = Read-ChimeHistoryMetadata "$file.ref"
        $resolved = $false
        if ([IO.File]::Exists("$file.json")) {
            $channels = Read-ChimeHistoryMetadata "$file.json"
            $resolved = $channels.outcome -eq 'resolved'
        }
        $client = Get-ChimePendingClient $Item $notice
        if ($client -and $notice.waiting -and -not $resolved) {
            $pending = @{
                at = $Item.at; kind = $Item.event; waiting = $true; client = $client
                vscodeOnly = $true; turnVerified = $true
                session_id = $notice.session_id; turn_id = $notice.turn_id; tool_use_id = $notice.tool_use_id
                toolNameHash = $notice.toolNameHash
                route = @{session = $notice.route.session; project = $notice.route.project}
            }
            if ($null -ne $notice.approvalDelay) { $pending.approvalDelay = $notice.approvalDelay }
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
    foreach ($suffix in 'json','done','ref') { [IO.File]::Delete("$file.$suffix") }
    # Older releases left an optional marker. A lock on it must not block history rotation.
    try { [IO.File]::Delete("$file.read") } catch { }
}

# Malformed metadata must not wedge the 100-entry buffer. A damaged reference
# cannot prove a prompt is pending, and a damaged result cannot prove it was
# resolved. Propagate file access errors so a temporary lock never loses data.
function Read-ChimeHistoryMetadata([string]$File) {
    $json = [IO.File]::ReadAllText($File)
    if ($json -notmatch '^\s*\{') { return }
    try { return ConvertFrom-Json -InputObject $json -ErrorAction Stop }
    catch { return }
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

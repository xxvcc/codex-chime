param([switch]$ClearHistory)

$ErrorActionPreference = 'Stop'
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$chimeDirectory = Join-Path $codexDirectory 'codex-chime'
. (Join-Path $PSScriptRoot 'chime-events.ps1')
. (Join-Path $PSScriptRoot 'chime-history.ps1')
. (Join-Path $PSScriptRoot 'chime-delivery.ps1')

function Test-ChimeFinished($Notice, $Age, $Kind) {
    if ($Age -lt 5000) { return $false }
    return $Age -gt 86400000 -or (Test-ChimeResolved $Notice) -or
        (-not $Notice.route.remote -and $Age -gt 30000 -and $Notice.turn_id -and $Notice.session_id -and
            -not (Test-ChimePending $Notice $Kind))
}

# All windows share this check. Reading a card is independent of resolving a prompt.
$lock = [Threading.Mutex]::new($false, 'Local\CodexChimePending')
$owned = $false
try {
    $wait = if ($ClearHistory) { 9000 } else { 0 }
    try { $owned = $lock.WaitOne($wait) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if ($ClearHistory) {
        if (-not $owned) { throw 'Pending checks are busy.' }
        Clear-ChimeHistory
        return
    }
    if (-not $owned) { return }
    $folder = Join-Path $chimeDirectory 'receipts'
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ([IO.Directory]::Exists($folder)) {
        foreach ($file in [IO.Directory]::GetFiles($folder, '*.pending')) {
            try {
                $notice = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file))
                if (Test-ChimeFinished $notice ($now - $notice.at) $notice.kind) { [IO.File]::Delete($file) }
            } catch { continue }
        }
    }
    $history = Join-Path $chimeDirectory 'history.jsonl'
    if (-not [IO.File]::Exists($history)) { return }
    foreach ($line in [IO.File]::ReadAllLines($history)) {
        try {
            $item = ConvertFrom-Json -InputObject $line
            if ($item.event -eq 'complete' -or -not $item.id) { continue }
            $file = Join-Path $folder ([guid]$item.id).ToString()
            if ([IO.File]::Exists("$file.done") -or -not [IO.File]::Exists("$file.ref")) { continue }
            $notice = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$file.ref"))
            if (-not $notice.waiting) { continue }
            if (Test-ChimeFinished $notice ($now - $item.at) $item.event) {
                [IO.File]::WriteAllText("$file.done", '')
            }
        } catch { continue }
    }
} finally {
    if ($owned) { $lock.ReleaseMutex() }
    $lock.Dispose()
}

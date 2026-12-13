$ErrorActionPreference = 'Stop'
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$chimeDirectory = Join-Path $codexDirectory 'codex-chime'
. (Join-Path $PSScriptRoot 'chime-events.ps1')

# All windows share this check. Reading a card is independent of resolving a prompt.
$lock = [Threading.Mutex]::new($false, 'Local\CodexChimePending')
$owned = $false
try {
    try { $owned = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) { return }
    $folder = Join-Path $chimeDirectory 'receipts'
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    foreach ($line in [IO.File]::ReadAllLines((Join-Path $chimeDirectory 'history.jsonl'))) {
        try {
            $item = ConvertFrom-Json -InputObject $line
            if ($item.event -eq 'complete' -or -not $item.id) { continue }
            $file = Join-Path $folder ([guid]$item.id).ToString()
            if ([IO.File]::Exists("$file.done") -or -not [IO.File]::Exists("$file.ref")) { continue }
            $notice = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText("$file.ref"))
            if (-not $notice.waiting) { continue }
            $age = $now - $item.at
            if ($age -lt 5000) { continue }
            if ($age -gt 86400000 -or (Test-ChimeResolved $notice) -or
                ($age -gt 30000 -and $notice.turn_id -and $notice.session_id -and
                    -not (Test-ChimePending $notice $item.event))) {
                [IO.File]::WriteAllText("$file.done", '')
            }
        } catch { continue }
    }
} finally {
    if ($owned) { $lock.ReleaseMutex() }
    $lock.Dispose()
}

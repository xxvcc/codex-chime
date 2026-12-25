param([switch]$ClearHistory)

$ErrorActionPreference = 'Stop'
$codexDirectory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$chimeDirectory = Join-Path $codexDirectory 'codex-chime'
. (Join-Path $PSScriptRoot 'chime-events.ps1')
. (Join-Path $PSScriptRoot 'chime-history.ps1')
. (Join-Path $PSScriptRoot 'chime-delivery.ps1')

function Test-ChimeFinished($Notice, $Age, $Item) {
    if (-not (Get-ChimePendingClient $Item $Notice)) { return $true }
    if ($Age -lt 5000) { return $false }
    # Missing or incomplete local logs cannot prove a prompt was answered.
    return $Age -ge 86400000 -or (Test-ChimeResolved $Notice)
}

# Serialize prompt resolution and history cleanup across windows.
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
                if (Test-ChimeFinished $notice ($now - $notice.at)) { [IO.File]::Delete($file) }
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
            if (Test-ChimeFinished $notice ($now - $item.at) $item) {
                [IO.File]::WriteAllText("$file.done", '')
            }
        } catch { continue }
    }
} finally {
    if ($owned) { $lock.ReleaseMutex() }
    $lock.Dispose()
}

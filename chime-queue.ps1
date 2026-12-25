# Windows' performance counter is shared by processes and unaffected by clock changes.
function Get-ChimeQueueTime {
    return [long]([Diagnostics.Stopwatch]::GetTimestamp() * 1000.0 / [Diagnostics.Stopwatch]::Frequency)
}

function Enter-ChimePlayback {
    param([string]$Kind, [string]$Directory, [bool]$Merge, [string]$Client, $Notice)

    $mergeWindow = 600
    $maxWait = 20000
    $queue = Join-Path $chimeDirectory 'queue'
    $lockFile = Join-Path $queue 'playback.lock'
    $batch = $Kind -eq 'complete' -and $Merge -and $Directory
    $group = 'single'
    if ($batch) {
        $project = $Directory.Replace('/', '\').TrimEnd('\').ToUpperInvariant()
        # A still-running worker from an older release has no turn proof.
        $group = (Get-ChimeDigest ("turn/$Client/" + (Get-ChimeAlertStamp $Notice) + '/' + $project)).Substring(0, 20).Replace('/', '-')
    }

    # Sort by arrival, giving questions and approvals a five-second head start.
    # Older completions eventually precede newly arriving prompts.
    $start = Get-ChimeQueueTime
    $rank = if ($Kind -in @('approval','question','timeout')) { $start } else { $start + 5000 }
    $name = '{0:D16}_{1}_{2}_{3}.wait' -f $rank, $start, $group, [guid]::NewGuid().ToString('N')
    $path = Join-Path $queue $name
    $ticket = @{ status = 'expired'; count = 1; lease = $null }
    $marker = $null
    try {
        # Both handles disappear on process exit, including an unclean shutdown.
        [void][IO.Directory]::CreateDirectory($queue)
        $marker = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite,
            [IO.FileShare]::Delete, 1, [IO.FileOptions]::DeleteOnClose)
        $denials = 0
        $checkAt = $start + 200
        if ($batch) { Start-Sleep -Milliseconds $mergeWindow }
        do {
            if ([IO.File]::Exists("$path.merged")) {
                $ticket.status = 'merged'
                return $ticket
            }
            $now = Get-ChimeQueueTime
            if ($now - $start -ge $maxWait) { return $ticket }
            if ($Notice -and $now -ge $checkAt) {
                if (Test-ChimeWorkerCancelled $Notice) {
                    $ticket.status = 'disabled'
                    return $ticket
                }
                $checkAt = $now + 200
            }
            $lease = $null
            try {
                $lease = [IO.FileStream]::new($lockFile, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite,
                    [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose)
                $denials = 0
                $waiting = [IO.Directory]::GetFiles($queue, '*.wait')
                [Array]::Sort($waiting, [StringComparer]::Ordinal)
                foreach ($entry in $waiting) {
                    $parts = [IO.Path]::GetFileName($entry).Split('_')
                    if ($parts.Length -ne 4 -or $parts[1] -notmatch '^\d{1,16}$') { continue }
                    $arrival = [long]$parts[1]
                    if ($now - $arrival -ge $maxWait) { continue }
                    if (-not $ticket.lease) {
                        if ($entry -ne $path) { break }
                        $ticket.lease = $lease
                        $ticket.status = 'ready'
                        if (-not $batch) { break }
                    } elseif ($parts[2] -ceq $group -and $arrival - $start -le $mergeWindow) {
                        # Only count peers whose open marker was successfully claimed.
                        try {
                            [IO.File]::Move($entry, "$entry.merged")
                            $ticket.count++
                        } catch [IO.IOException], [UnauthorizedAccessException] { }
                    }
                }
                if ($ticket.lease) { return $ticket }
            } catch [UnauthorizedAccessException] {
                # DeleteOnClose can briefly deny the next open during handoff.
                # Keep the waiting marker but bound retries for a real ACL failure.
                if ($lease -or ++$denials -gt 3) { throw }
            } catch [IO.IOException] {
                $denials = 0
                # A different process is playing a chime or speaking.
            } finally {
                if ($lease -and -not $ticket.lease) { $lease.Dispose() }
            }
            Start-Sleep -Milliseconds 50
        } while ($true)
    } catch {
        Exit-ChimePlayback $ticket
        $ticket.status = 'expired'
        return $ticket
    } finally {
        if ($marker) { $marker.Dispose() }
    }
}

function Exit-ChimePlayback {
    param($Ticket)
    if ($Ticket.lease) {
        $Ticket.lease.Dispose()
        $Ticket.lease = $null
    }
}

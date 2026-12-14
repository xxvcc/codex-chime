param([string]$Sandbox, [string]$Worker)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'chime-events.ps1')
. (Join-Path $root 'chime-queue.ps1')

if ($Worker) {
    $chimeDirectory = $Sandbox
    $project = 'C:\One\App'
    $kind = 'complete'
    switch ($Worker) {
        'peer' { $project = 'c:/one/APP/' }
        'other' { $project = 'C:\Two\App' }
        'approval' { $kind = 'approval' }
        'question' { $kind = 'question' }
    }
    [IO.File]::WriteAllText((Join-Path $Sandbox "$Worker.ready"), '')
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not [IO.File]::Exists((Join-Path $Sandbox "$Worker.go"))) {
        if ($clock.Elapsed.TotalSeconds -gt 12) { throw 'Startup barrier timed out.' }
        Start-Sleep -Milliseconds 20
    }
    $client = if ($Worker -eq 'desktop') { 'desktop' } else { 'vscode' }
    $ticket = Enter-ChimePlayback $kind $project ($Worker -ne 'separate') $client
    if ($ticket.status -eq 'ready') {
        $record = Join-Path $Sandbox 'playback.txt'
        [IO.File]::AppendAllText($record, "$Worker $($ticket.count) start" + [Environment]::NewLine)
        Start-Sleep -Milliseconds 100
        [IO.File]::AppendAllText($record, "$Worker end" + [Environment]::NewLine)
    }
    [IO.File]::WriteAllText((Join-Path $Sandbox "$Worker.result"), $ticket.status)
    # Simulate a process exiting with no explicit lease release.
    if ($Worker -ne 'approval') { Exit-ChimePlayback $ticket }
    return
}

function Wait-ChimeFiles([string]$Directory, [string]$Pattern, [int]$Count) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ([IO.Directory]::GetFiles($Directory, $Pattern).Length -lt $Count) {
        if ($clock.Elapsed.TotalSeconds -gt 10) { throw "Timed out waiting for $Count $Pattern" }
        Start-Sleep -Milliseconds 20
    }
}

$chimeDirectory = Join-Path ([IO.Path]::GetTempPath()) ('chime-queue-' + [Guid]::NewGuid())
$queue = Join-Path $chimeDirectory 'queue'
$workers = @('first', 'peer', 'other', 'separate', 'desktop', 'approval', 'question')
$processes = @()
$holder = Enter-ChimePlayback 'complete' 'C:\Holder' $false
try {
    if ($holder.status -ne 'ready') { throw 'Initial lease unavailable.' }
    foreach ($name in $workers) {
        $arguments = '-NoProfile -NonInteractive -File "' + $PSCommandPath + '" -Sandbox "' + $chimeDirectory + '" -Worker ' + $name
        $executable = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $processes += Start-Process -FilePath $executable -ArgumentList $arguments -WindowStyle Hidden -PassThru
    }
    Wait-ChimeFiles $chimeDirectory '*.ready' $workers.Count
    foreach ($name in $workers) {
        [IO.File]::WriteAllText((Join-Path $chimeDirectory "$name.go"), '')
        if ($name -eq 'separate') { Wait-ChimeFiles $queue '*.wait' 4 }
    }
    Wait-ChimeFiles $queue '*.wait' $workers.Count
    Start-Sleep -Milliseconds 650
    if ([IO.File]::Exists((Join-Path $chimeDirectory 'playback.txt'))) { throw 'Concurrent playback.' }
    Exit-ChimePlayback $holder
    foreach ($workerProcess in $processes) {
        if (-not $workerProcess.WaitForExit(10000) -or $workerProcess.ExitCode) { throw 'Worker failed.' }
    }
    $played = [IO.File]::ReadAllLines((Join-Path $chimeDirectory 'playback.txt'))
    if ($played.Length -ne 12) { throw "Unexpected playback count: $played" }
    for ($index = 0; $index -lt $played.Length; $index += 2) {
        $name, $count, $state = $played[$index].Split(' ')
        if ($state -ne 'start' -or $played[$index + 1] -ne "$name end") { throw 'Overlapping playback.' }
        if ($index -lt 4 -and $name -notin @('approval','question')) { throw 'Waiting prompt lost priority.' }
        $expected = if ($name -in @('first','peer')) { 2 } else { 1 }
        if ([int]$count -ne $expected) { throw "Wrong batch for $name" }
    }
    $results = foreach ($name in $workers) { [IO.File]::ReadAllText((Join-Path $chimeDirectory "$name.result")) }
    if (@($results -eq 'merged').Count -ne 1 -or $results -contains 'expired') { throw 'Incorrect merge result.' }

    # Advance only the test clock to cover timeout without a real 20-second wait.
    $holder = Enter-ChimePlayback 'approval' 'C:\Holder' $false
    $script:tick = Get-ChimeQueueTime
    function Get-ChimeQueueTime {
        $script:tick += 10000
        return $script:tick
    }
    $expired = Enter-ChimePlayback 'complete' 'C:\Other' $false
    if ($expired.status -ne 'expired' -or $expired.lease) { throw 'Busy queue should expire.' }
    Exit-ChimePlayback $holder
    if ([IO.Directory]::GetFiles($queue).Length) { throw 'Queue handles leaked.' }
    Write-Output 'Codex Chime playback queue tests passed'
} finally {
    Exit-ChimePlayback $holder
    foreach ($workerProcess in $processes) {
        [void]$workerProcess.WaitForExit(15000)
        $workerProcess.Dispose()
    }
    if ((Split-Path $chimeDirectory -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        (Split-Path $chimeDirectory -Leaf) -match '^chime-queue-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $chimeDirectory -Recurse -Force
    }
}

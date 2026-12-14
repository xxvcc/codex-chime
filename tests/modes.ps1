$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path $PSScriptRoot -Parent) 'chime-modes.ps1')

function Assert-ChimeMode($Settings, $Profile, [string]$Kind, [string]$Expected) {
    $actual = Get-ChimeMode $Settings $Profile $Kind
    if ($actual -ne $Expected) { throw "Expected $Expected, got $actual for $Kind" }
}

Assert-ChimeMode $null $null 'complete' 'normal'
foreach ($mode in @('normal', 'office', 'meeting', 'silent')) {
    Assert-ChimeMode @{mode=$mode} $null 'complete' $mode
    Assert-ChimeMode @{mode=$mode} $null 'approval' $mode
}
Assert-ChimeMode @{mode='focus'} $null 'complete' 'meeting'
Assert-ChimeMode @{mode='focus'} $null 'approval' 'normal'
Assert-ChimeMode @{mode='focus'} $null 'question' 'normal'

$now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
Assert-ChimeMode @{presentation=$true} $null 'complete' 'silent'
foreach ($until in @(0, -1, '1', 1.5, $true, ($now + 60000))) {
    Assert-ChimeMode @{presentation=$true; presentationUntil=$until} $null 'approval' 'silent'
}
Assert-ChimeMode @{presentation=$false; presentationUntil=$now + 60000} $null 'complete' 'normal'
Assert-ChimeMode @{presentation=$true; presentationUntil=$now; mode='office'} $null 'complete' 'office'
Assert-ChimeMode @{presentation=$true; presentationUntil=$now; mode='silent'} $null 'question' 'silent'

$project = @{muteUntil=[DateTimeOffset]::UtcNow.AddMinutes(15).ToUnixTimeMilliseconds()}
Assert-ChimeMode @{mode='office'} $project 'complete' 'quiet'
Assert-ChimeMode @{mode='office'} $project 'approval' 'office'
Assert-ChimeMode @{mode='office'} $project 'question' 'office'
Assert-ChimeMode @{mode='office'} @{muteUntil=1} 'complete' 'office'

if (-not (Test-ChimeQuietHours '09:30' '10:00' '09:30')) { throw 'Missed start minute.' }
if (Test-ChimeQuietHours '09:30' '10:00' '10:00') { throw 'Late end minute.' }
foreach ($time in @('22:00','23:59','00:00','07:59')) {
    if (-not (Test-ChimeQuietHours '22:00' '08:00' $time)) { throw "Missed quiet minute $time" }
}
foreach ($time in @('08:00','13:00','21:59')) {
    if (Test-ChimeQuietHours '22:00' '08:00' $time) { throw "Unexpected quiet minute $time" }
}
foreach ($time in @('', '08:00', '24:00', '9:00', '12:60')) {
    if (Test-ChimeQuietHours $time '08:00' '02:00') { throw "Invalid schedule accepted: $time" }
}

# Exercise the read-only OS query, then test both outcomes without changing Windows settings.
if ((Test-ChimeSystemQuiet) -isnot [bool]) { throw 'Invalid DND query result.' }
function Test-ChimeSystemQuiet { return $true }
Assert-ChimeMode @{followDnd=$true} $null 'question' 'quiet'
Assert-ChimeMode @{followDnd=$false} $null 'question' 'normal'
function Test-ChimeSystemQuiet { return $false }
Assert-ChimeMode @{followDnd=$true; mode='meeting'} $null 'question' 'meeting'
$legacy = @{repeatSeconds=60; inheritTimeout=$true; events=@{
    approval=@{sound='wood-pair';volume=83}; question=@{sound='glass-pair';volume=0}
    timeout=@{sound='glass-pair';volume=0}
}}
$approvalRepeat = Get-ChimeRule $legacy $legacy 'timeout' 'approval'
if ($approvalRepeat.volume -ne 83 -or $approvalRepeat.sound -ne 'wood-pair') { throw 'Approval repeat lost its own sound' }
if ((Get-ChimeRule $legacy $legacy 'timeout' 'question').volume -ne 0) { throw 'Question repeat should stay muted' }
$legacy.Remove('inheritTimeout')
if ((Get-ChimeRule $legacy $legacy 'timeout' 'approval').volume -ne 0) { throw 'Explicit timeout rule ignored' }
Write-Output 'Codex Chime notification mode tests passed'

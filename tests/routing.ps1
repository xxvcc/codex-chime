param([string]$ChimeDirectory, [uint32]$OwnerId, [string]$Session, [string]$Id)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path $PSScriptRoot -Parent) 'chime-routing.ps1')

$started = [DateTime]::Now.AddMinutes(-1)
function Get-ChimeExtensionHost {
    [pscustomobject]@{ ProcessId = $OwnerId; CreationDate = $started }
}

$file = Join-Path $ChimeDirectory "workspaces\$OwnerId.json"
$registration = ConvertFrom-Json ([IO.File]::ReadAllText($file))
$root, $nested = $registration.roots
$route = Resolve-ChimeRoute "$nested\src".ToUpperInvariant().Replace('\', '/') $Session $Id
if ($route.source -ne 'multi' -or $route.project -cne $nested -or $route.name -ne 'Demo' -or
    $route.focused -ne $false -or $route.host -ne $OwnerId) { throw 'Wrong multi-root workspace' }
if ((Resolve-ChimeRoute "$nested-sibling").project -ne $root) { throw 'Prefix boundary ignored' }
$external = Resolve-ChimeRoute "$root-sibling" $Session $Id
if ($external.source -ne 'session' -or $external.windowId -or $null -ne $external.focused) {
    throw 'A thread outside a multi-root workspace must keep its own directory'
}
$started = [DateTime]::Now.AddMinutes(1)
if ((Resolve-ChimeRoute $nested).source -ne 'session') { throw 'Reused PID accepted a stale registration' }
$invalid = $route.Clone()
$invalid.session = 'untrusted'
if (Request-ChimeOpen $invalid) { throw 'Invalid session accepted' }
$invalid = $route.Clone()
$invalid.project = "$root-sibling"
if (Request-ChimeOpen $invalid) { throw 'Wrong root accepted' }
if (-not (Request-ChimeOpen $route)) { throw 'The extension did not accept the click' }
for ($i = 0; $i -lt 20; $i++) {
    Refresh-ChimeRouteFocus $route
    if ($route.activeSession -eq $Session) { break }
    Start-Sleep -Milliseconds 30
}
if (-not $route.focused -or $route.activeSession -ne $Session) { throw 'Stale focus on repeat' }
$route.windowId = [guid]::NewGuid().ToString()
Refresh-ChimeRouteFocus $route
if ($route.focused -or $route.activeSession) { throw 'Focus leaked to another window' }

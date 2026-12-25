function Get-ChimeExtensionHost {
    # notify may go through a helper and hooks may go through a shell.
    $processes = @{}
    foreach ($item in (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate -ErrorAction Stop)) {
        $processes[$item.ProcessId] = $item
    }
    $child = $processes[[uint32]$PID]
    for ($depth = 0; $child -and $depth -lt 8; $depth++) {
        $parent = $processes[$child.ParentProcessId]
        if (-not $parent.CreationDate -or -not $child.CreationDate -or $parent.CreationDate -gt $child.CreationDate) { return }
        if ($child.Name -eq 'codex.exe') {
            # An integrated terminal also descends from Code, but codex.exe
            # there is not a direct child of the registered extension host.
            $editor = $processes[$parent.ParentProcessId]
            if ($parent.Name -notin @('Code.exe', 'Code - Insiders.exe') -or $editor.Name -ne $parent.Name -or
                -not $editor.CreationDate -or $editor.CreationDate -gt $parent.CreationDate) { return }

            # Other extensions can start a CLI in the same host. Inspect only
            # this PID and never persist its arguments. Config flags may precede
            # app-server. A CLI prompt containing that word is not sufficient.
            $fields = 'ProcessId','CreationDate','ExecutablePath','CommandLine'
            $server = Get-CimInstance Win32_Process -Filter "ProcessId=$($child.ProcessId)" -Property $fields -ErrorAction Stop
            $binary = '\\\.vscode(?:-insiders)?\\extensions\\openai\.chatgpt-\d[\w.+-]*\\bin\\(?:windows|win32)-(?:x86_64|aarch64|x64|arm64)\\codex\.exe$'
            $mode = '^\s*(?:"[^"]+"|[^\s"]+)\s+(?:(?:-c|--config)\s+(?:"(?:[^"\\]|\\.)*"|[^"\s]\S*)\s+)*app-server(?:\s|$)'
            if ($server.ProcessId -eq $child.ProcessId -and $server.CreationDate -eq $child.CreationDate -and
                $server.ExecutablePath -match $binary -and $server.CommandLine -cmatch $mode) { return $parent }
            return
        }
        if ($parent.Name -in @('Code.exe', 'Code - Insiders.exe')) { return }
        $child = $parent
    }
}

function Test-ChimeRouteId([string]$Value) {
    $parsed = [guid]::Empty
    return $Value.Length -eq 36 -and [guid]::TryParseExact($Value, 'D', [ref]$parsed) -and $parsed -ne [guid]::Empty
}

function Get-ChimeSessionTitle([string]$Session) {
    if (-not (Test-ChimeRouteId $Session)) { return }
    $file = Join-Path $codexDirectory 'session_index.jsonl'
    if (-not [IO.File]::Exists($file)) { return }
    try {
        $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite, Delete')
        [void]$stream.Seek([Math]::Max(0L, $stream.Length - 1MB), 'Begin')
        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8)
        $lines = $reader.ReadToEnd().Split([char]10)
        for ($i = $lines.Length - 1; $i -ge 0; $i--) {
            if (-not $lines[$i].Contains($Session)) { continue }
            try { $row = ConvertFrom-Json -InputObject $lines[$i] } catch { continue }
            if ($row.id -eq $Session -and $row.thread_name) {
                $title = ([string]$row.thread_name -replace '\s+', ' ').Trim()
                return $title.Substring(0, [Math]::Min(80, $title.Length))
            }
        }
    } catch { return }
    finally {
        if ($reader) { $reader.Dispose() }
        if ($stream) { $stream.Dispose() }
    }
}

function Resolve-ChimeRoute([string]$Directory, [string]$Session, [string]$Id, [ref]$VerifiedHost) {
    if ($VerifiedHost) { $VerifiedHost.Value = $false }
    $directoryPath = $Directory.Replace('/', '\').TrimEnd('\') -replace '^\\\\\?\\', ''
    $route = @{
        project = $directoryPath
        host = 0
        windowId = ''
        session = if (Test-ChimeRouteId $Session) { $Session } else { '' }
        id = if (Test-ChimeRouteId $Id) { $Id } else { '' }
        focused = $null
        activeSession = ''
        source = 'session'
        name = ''
    }
    try {
        $hosts = Join-Path $chimeDirectory 'workspaces'
        if (-not [IO.Directory]::Exists($hosts)) { return $route }
        $owner = Get-ChimeExtensionHost
        if (-not $owner -or -not $owner.CreationDate) { return $route }
        $file = [IO.FileInfo]::new((Join-Path $hosts "$($owner.ProcessId).json"))
        # A crashed extension host can leave a file behind after PID reuse.
        if (-not $file.Exists -or $file.LastWriteTimeUtc -lt $owner.CreationDate.ToUniversalTime()) { return $route }
        $registration = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file.FullName)) -ErrorAction Stop
        $roots = $registration.roots
        if (($registration.host -isnot [int] -and $registration.host -isnot [long]) -or
            $registration.host -ne $owner.ProcessId -or $registration.windowId -isnot [string] -or
            -not (Test-ChimeRouteId $registration.windowId) -or $roots -isnot [array] -or -not $roots.Count -or
            $registration.sourceId -or $registration.remote) { return $route }
        # Verify the process independently of project routing. Visiting a
        # conversation can change its route but cannot authenticate a hook.
        if ($VerifiedHost -and ($registration.editorPid -is [int] -or $registration.editorPid -is [long]) -and
            $registration.editorPid -eq $owner.ParentProcessId) { $VerifiedHost.Value = $true }
        # Opening a notification in a fallback editor does not transfer project ownership.
        if ($route.session -and $registration.visiting -contains $route.session) { return $route }

        # A resumed thread may be outside a single-root window. Multi-root
        # windows require an actual path match, including the separator.
        $best = ''
        foreach ($root in $roots) {
            $folder = ([string]$root).TrimEnd('\')
            if ($folder -notmatch '^[a-z]:\\.' -or $folder.Length -le $best.Length) { continue }
            if ($roots.Count -eq 1 -or $directoryPath -eq $folder -or
                $directoryPath.StartsWith("$folder\", [StringComparison]::OrdinalIgnoreCase)) {
                $best = $folder
            }
        }
        if (-not $best -or -not [IO.Directory]::Exists($best)) { return $route }
        $route.project = $best
        $route.source = if ($roots.Count -gt 1) { 'multi' } else { 'workspace' }
        $route.name = [IO.Path]::GetFileName($best)
        $route.host = $owner.ProcessId
        $route.windowId = $registration.windowId
        if ($registration.name) { $route.name = [string]$registration.name }
        if ($registration.focused -is [bool]) { $route.focused = $registration.focused }
        if (Test-ChimeRouteId $registration.activeSession) { $route.activeSession = $registration.activeSession }
        elseif (Test-ChimeRouteId $registration.visibleSidebar) { $route.activeSession = $registration.visibleSidebar }
    } catch {
        # Missing process information or inaccessible files fall back to the event cwd.
    }
    return $route
}

function Refresh-ChimeRouteFocus($Route) {
    if (-not $Route -or -not (Test-ChimeRouteId $Route.windowId)) { return }
    # The reminder worker has a different parent. Recheck only the original
    # registration, never the window currently in front or a same-named folder.
    $Route.focused = $false
    $Route.activeSession = ''
    try {
        $target = [uint32]$Route.host
        $file = [IO.FileInfo]::new((Join-Path $chimeDirectory "workspaces\$target.json"))
        if (-not $file.Exists) { return }
        $owner = Get-Process -Id $target -ErrorAction Stop
        if ($file.LastWriteTimeUtc -lt $owner.StartTime.ToUniversalTime()) { return }
        $registration = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file.FullName)) -ErrorAction Stop
        if ($registration.host -ne $target -or $registration.windowId -cne $Route.windowId -or
            $registration.roots -notcontains $Route.project) { return }
        if ($registration.focused -is [bool]) { $Route.focused = $registration.focused }
        if (Test-ChimeRouteId $registration.activeSession) { $Route.activeSession = $registration.activeSession }
        elseif (Test-ChimeRouteId $registration.visibleSidebar) { $Route.activeSession = $registration.visibleSidebar }
    } catch {
        # A closed or restarted window cannot suppress the reminder.
    }
}

function Request-ChimeOpen($Route) {
    $pipe = $null
    try {
        $target = [uint32]$Route.host
        if (-not $target -or -not (Test-ChimeRouteId $Route.windowId) -or
            -not (Test-ChimeRouteId $Route.session) -or -not (Test-ChimeRouteId $Route.id)) { return $false }
        $request = @{
            host = $target
            windowId = $Route.windowId
            session = $Route.session
            project = $Route.project
            id = $Route.id
        }
        $name = "CodexChime-$target-$($Route.windowId)"
        $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $name, [IO.Pipes.PipeDirection]::InOut,
            [IO.Pipes.PipeOptions]::Asynchronous, [Security.Principal.TokenImpersonationLevel]::Identification)
        $pipe.Connect(300)
        $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $request -Compress) + [char]10)
        $reply = [byte[]]::new(1)
        if (-not $pipe.WriteAsync($bytes, 0, $bytes.Length).Wait(500)) { return $false }
        $read = $pipe.ReadAsync($reply, 0, 1)
        return $read.Wait(1000) -and $read.Result -eq 1 -and $reply[0] -eq 49
    } catch {
        return $false
    } finally {
        if ($pipe) { $pipe.Dispose() }
    }
}

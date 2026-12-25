# A deterministic local extension host. Never inspect the test runner's
# actual ancestors or use the user's workspace registrations.
$registrations = Join-Path $chimeDirectory 'workspaces'
[void][IO.Directory]::CreateDirectory($registrations)
$started = [DateTime]::Now.AddMinutes(-1)
$ownerId = 101
$serverPath = 'C:\Test User\.vscode\extensions\openai.chatgpt-1.0.0-win32-x64\bin\windows-x86_64\codex.exe'
$serverArgs = '-c x=1 -c "title=VS Code" app-server --listen stdio://'
function Get-CimInstance($ClassName, $Filter, $Property) {
    if ($Filter) {
        if ($Filter -ne 'ProcessId=202') { throw 'Unexpected process command line query' }
        return [pscustomobject]@{ ProcessId=[uint32]202;CreationDate=$started;ExecutablePath=$serverPath
            CommandLine='"' + $serverPath + '" ' + $serverArgs }
    }
    $chain = @(
        @($PID, 201, 'powershell.exe'), @(201, 202, 'codex-computer-use.exe'),
        @(202, $ownerId, 'codex.exe'), @(101, 100, 'Code.exe'), @(102, 100, 'Code.exe'),
        @(103, 101, 'pwsh.exe'), @(104, 1, 'ChatGPT.exe'), @(105, 100, 'Code.exe'),
        @(106, 1, 'Code.exe'), @(100, 1, 'Code.exe')
    )
    foreach ($row in $chain) {
        [pscustomobject]@{ ProcessId = [uint32]$row[0]; ParentProcessId = [uint32]$row[1]
            Name = $row[2]; CreationDate = $started }
    }
}
function Write-TestRegistration($Id, $Root) {
    $registration = @{host=$Id;editorPid=100;windowId=[guid]::NewGuid().ToString();roots=@($Root)}
    [IO.File]::WriteAllText((Join-Path $registrations "$Id.json"), (ConvertTo-Json $registration))
}
Write-TestRegistration 101 $sandbox

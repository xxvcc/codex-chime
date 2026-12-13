# Loaded by the notification worker. Never raise or activate a window to flash it.
function Initialize-ChimeFlash {
    if ('ChimeFlash' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ChimeFlash {
    [StructLayout(LayoutKind.Sequential)]
    struct FlashInfo {
        public uint size;
        public IntPtr window;
        public uint flags;
        public uint count;
        public uint timeout;
    }

    [DllImport("user32.dll")] static extern bool FlashWindowEx(ref FlashInfo info);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);

    public static string Title(IntPtr window, uint owner) {
        uint id;
        GetWindowThreadProcessId(window, out id);
        if (id != owner) return "";
        var title = new StringBuilder(1024);
        GetWindowText(window, title, title.Capacity);
        return title.ToString();
    }

    public static void Pulse(IntPtr window) {
        var info = new FlashInfo();
        info.size = (uint)Marshal.SizeOf(typeof(FlashInfo));
        info.window = window;
        info.flags = 2; // FLASHW_TRAY
        info.count = 3;
        // The return value reports the *previous* active state.
        FlashWindowEx(ref info);
    }
}
'@
}

function Get-ChimeFlashTarget($Route) {
    if (-not $Route.host -or -not (Test-ChimeRouteId $Route.windowId) -or -not $Route.project) { return }
    $ownerId = [uint32]$Route.host
    $file = [IO.FileInfo]::new((Join-Path $chimeDirectory "workspaces\$ownerId.json"))
    if (-not $file.Exists) { return }
    $registration = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file.FullName))
    if ($registration.host -ne $ownerId -or $registration.windowId -cne $Route.windowId -or
        $registration.focused -or $registration.roots -notcontains $Route.project) { return }

    # VS Code's native window belongs to the parent of its extension host.
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" -Property ParentProcessId,Name,CreationDate
    if ($owner.Name -notin @('Code.exe', 'Code - Insiders.exe') -or -not $owner.CreationDate -or
        $file.LastWriteTimeUtc -lt $owner.CreationDate.ToUniversalTime()) { return }

    # The shared title matcher refuses ties. Require an exact title segment too:
    # flashing an ancestor window could point the user at another project.
    $folder = if ($registration.roots.Count -gt 1) { $registration.name } else { $Route.project }
    if (-not $folder) { return }
    Initialize-ChimeWindows
    $target = [ChimeWindows]::Target($folder)
    if ($target -eq [IntPtr]::Zero -or $target -eq [ChimeWindows]::GetForegroundWindow()) { return }
    Initialize-ChimeFlash
    $title = [ChimeFlash]::Title($target, $owner.ParentProcessId)
    if ([ChimeWindows]::Rank($title, $folder) -eq $folder.Length) { return $target }
}

function Invoke-ChimeFlash($Route) {
    try {
        $target = Get-ChimeFlashTarget $Route
        if (-not $target) { return 'skipped' }
        [ChimeFlash]::Pulse($target)
        return 'ok'
    } catch {
        return 'error'
    }
}

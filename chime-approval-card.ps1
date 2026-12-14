param([int]$EditorProcess)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$assemblies = @(
    'System.dll'
    [System.Windows.Automation.AutomationElement].Assembly.Location
    [System.Windows.Automation.ControlType].Assembly.Location
    [System.Windows.Rect].Assembly.Location
)
Add-Type -ReferencedAssemblies $assemblies -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;

public static class ChimeApprovalCard {
    delegate bool Visitor(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr param);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);

    static readonly Condition ActiveFrame = new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
        new PropertyCondition(AutomationElement.AutomationIdProperty, "active-frame"));
    static readonly Condition Codex = new AndCondition(ActiveFrame,
        new PropertyCondition(AutomationElement.NameProperty, "Codex"));

    static Condition Button(string name) {
        return new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.NameProperty, name),
            new PropertyCondition(AutomationElement.IsEnabledProperty, true));
    }

    static readonly Condition Options = new OrCondition(Button("Approval options"), Button("审批选项"));

    static bool HasCard(IntPtr hwnd, bool editor) {
        var window = AutomationElement.FromHandle(hwnd);
        // A verified Codex custom editor can name its document after the
        // conversation. Sidebar-only checks still require the exact name.
        var frames = window.FindAll(TreeScope.Descendants, editor ? ActiveFrame : Codex);
        if (!editor && frames.Count != 1) return false;
        foreach (AutomationElement frame in frames) {
            foreach (AutomationElement options in frame.FindAll(TreeScope.Descendants, Options)) {
                var group = TreeWalker.ControlViewWalker.GetParent(options);
                if (group == null || group.Current.ControlType != ControlType.Group ||
                    !group.Current.ClassName.Contains("/approval-card:")) continue;
                bool chinese = options.Current.Name == "审批选项";
                if (group.FindFirst(TreeScope.Descendants, Button(chinese ? "允许一次" : "Allow once")) != null &&
                    group.FindFirst(TreeScope.Descendants, Button(chinese ? "拒绝" : "Deny")) != null) return true;
            }
        }
        return false;
    }

    static readonly Regex EditorSuffix = new Regex(@" - Visual Studio Code(?: - Insiders)?(?: \[[^\]]+\])*$");

    // Match each supplied workspace against exactly one HWND, and vice versa.
    public static int[] Find(int editor, string[] titles, bool[] editors) {
        using (var process = Process.GetProcessById(editor)) {
            if (process.ProcessName != "Code" && process.ProcessName != "Code - Insiders") return new int[0];
        }
        var handles = new IntPtr[titles.Length];
        var counts = new int[titles.Length];
        bool complete = EnumWindows(delegate(IntPtr hwnd, IntPtr ignored) {
            int pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != editor) return true;
            var buffer = new StringBuilder(2048);
            GetClassName(hwnd, buffer, buffer.Capacity);
            if (buffer.ToString() != "Chrome_WidgetWin_1") return true;
            buffer.Clear();
            if (GetWindowText(hwnd, buffer, buffer.Capacity) == 0) return true;
            string caption = buffer.ToString();
            var suffix = EditorSuffix.Match(caption);
            if (!suffix.Success) return true;
            string workspace = " - " + Regex.Replace(caption.Substring(0, suffix.Index).Trim(),
                @"^\[Extension Development Host\] ", "");
            int match = -1;
            for (int i = 0; i < titles.Length; i++) {
                if (String.IsNullOrWhiteSpace(titles[i])) continue;
                string target = " - " + titles[i].Trim();
                if (!workspace.EndsWith(target, StringComparison.OrdinalIgnoreCase)) continue;
                counts[i]++;
                match = match == -1 ? i : -2;
            }
            if (match >= 0) handles[match] = hwnd;
            return true;
        }, IntPtr.Zero);
        var found = new List<int>();
        if (complete) {
            for (int i = 0; i < titles.Length; i++) {
                if (counts[i] != 1 || handles[i] == IntPtr.Zero) continue;
                try {
                    if (HasCard(handles[i], editors[i])) found.Add(i);
                } catch (ElementNotAvailableException) {
                    // The editor closed or rerendered while reading the card.
                } catch (COMException) { }
            }
        }
        return found.ToArray();
    }
}
'@

while ($null -ne ($line = [Console]::ReadLine())) {
    $result = '[]'
    try {
        $request = ConvertFrom-Json -InputObject $line
        $windows = $request.windows
        if ($windows -is [array] -and $windows.Count -gt 0) {
            $titles = foreach ($window in $windows) {
                $id = $window.id
                if ($id -is [string] -and $id -match '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' -and
                    @($windows.id -eq $id).Count -eq 1 -and $window.title -is [string]) {
                    $window.title
                } else {
                    ''
                }
            }
            [bool[]]$editors = @($windows | ForEach-Object { $_.editor -eq $true })
            $ids = foreach ($index in [ChimeApprovalCard]::Find($EditorProcess, [string[]]$titles, $editors)) {
                $windows[$index].id
            }
            if ($ids) { $result = ConvertTo-Json -InputObject @($ids) -Compress }
        }
    } catch {
        # A missed sample leaves the next request free to retry.
    }
    [Console]::WriteLine($result)
}

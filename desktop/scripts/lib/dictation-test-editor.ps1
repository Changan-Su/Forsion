param([Parameter(Mandatory)][string]$Evidence)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_JOB -notin @('native-plugin','native-clipboard')) {
    throw 'Only run on the disposable Windows job.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DictationEditor {
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    public static void ClickOwned(IntPtr hwnd, int x, int y) {
        if (GetAncestor(WindowFromPoint(new Point { X = x, Y = y }), 2) != hwnd || !SetCursorPos(x, y)) return;
        if (GetAncestor(WindowFromPoint(new Point { X = x, Y = y }), 2) != hwnd) return;
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }
}
'@
$window = [Windows.Forms.Form]::new()
$window.TopMost = $true
$window.Text = 'Forsion dictation input result fixture'
$window.Width = 500
$window.Height = 160
$edit = [Windows.Forms.TextBox]::new()
$edit.AccessibleName = 'Forsion synthetic plain text field'
$edit.Dock = 'Fill'
$edit.Multiline = $true
$window.Controls.Add($edit)
$otherWindow = [Windows.Forms.Form]::new()
$otherWindow.TopMost = $true
$otherWindow.Text = 'Forsion second synthetic dictation window'
$other = [Windows.Forms.TextBox]::new()
$other.AccessibleName = 'Forsion second synthetic plain text field'
$other.Dock = 'Fill'
$otherWindow.Controls.Add($other)
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 100
$utf8 = [Text.UTF8Encoding]::new($false)
function Write-Frame([string]$Name, $State) {
    [IO.File]::WriteAllText((Join-Path $Evidence $Name), ($State | ConvertTo-Json -Compress), $utf8)
}
function Observe-Editor([switch]$SkipClipboard) {
    $front = [DictationEditor]::GetForegroundWindow()
    $activeWindow = if ($otherWindow.Visible) { $otherWindow } else { $window }
    $activeEdit = if ($otherWindow.Visible) { $other } else { $edit }
    $state = @{ target = @{ pid = $PID; window = $activeWindow.Handle.ToInt64() }; foreground = ($front -eq $activeWindow.Handle); foregroundWindow = $front.ToInt64(); focused = $activeEdit.Focused; text = $edit.Text; otherText = $other.Text }
    if (!$SkipClipboard) {
        $state.clipboard = [Windows.Forms.Clipboard]::GetText()
        $state.html = [Windows.Forms.Clipboard]::GetData('HTML Format')
        $state.clipboardSequence = [DictationEditor]::GetClipboardSequenceNumber()
    }
    return $state
}
$window.Add_Shown({
    [void][DictationEditor]::SetForegroundWindow($window.Handle)
    [void]$edit.Focus()
    Write-Frame 'editor.json' (Observe-Editor)
})
$timer.Add_Tick({
    foreach ($mode in 'seed', 'switch', 'read', 'inspect', 'close') {
        $request = Join-Path $Evidence "$mode.request"
        if (!(Test-Path -LiteralPath $request)) { continue }
        [IO.File]::Delete($request)
        if ($mode -eq 'close') { $window.Close(); return }
        try {
            if ($mode -eq 'seed') {
                $otherWindow.Hide()
                $edit.Clear()
                $other.Clear()
                [void][DictationEditor]::SetForegroundWindow($window.Handle)
                [void]$edit.Focus()
                if ($env:GITHUB_JOB -eq 'native-clipboard' -and [DictationEditor]::GetForegroundWindow() -ne $window.Handle) {
                    $window.Activate()
                    $hit = $edit.PointToScreen([Drawing.Point]::new(12, 12))
                    [DictationEditor]::ClickOwned($window.Handle, $hit.X, $hit.Y)
                    Start-Sleep -Milliseconds 120
                }
                $clipboard = [Windows.Forms.DataObject]::new()
                $clipboard.SetText('synthetic prior clipboard')
                $clipboard.SetData('HTML Format', '<b>synthetic prior clipboard</b>')
                [Windows.Forms.Clipboard]::SetDataObject($clipboard, $true, 0, 0)
            }
            if ($mode -eq 'switch') {
                $otherWindow.Show()
                $otherWindow.Activate()
                [void][DictationEditor]::SetForegroundWindow($otherWindow.Handle)
                [void]$other.Focus()
            }
            Write-Frame "$mode.json" (Observe-Editor -SkipClipboard:($mode -eq 'inspect'))
        } catch { Write-Frame "$mode.json" @{ error=$_.Exception.Message } }
    }
})
try {
    $timer.Start()
    [Windows.Forms.Application]::Run($window)
} finally {
    $timer.Dispose()
    $window.Dispose()
    $otherWindow.Dispose()
    [Windows.Forms.Clipboard]::Clear()
}

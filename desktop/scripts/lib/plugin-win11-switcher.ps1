param([long]$Window, [int]$OwnerPid, [string]$Shot)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_WORKFLOW -ne 'probe-windows-plugin-desktop' -or $env:GITHUB_JOB -ne 'native-plugin') {
  throw 'The task switcher probe requires the dedicated GitHub-hosted Windows desktop.'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PluginWin11Switcher {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,int x,int y,uint data,UIntPtr extra);
}
'@

function Save-Screen([string]$File) {
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bitmap = [Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
  try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size) }
    finally { $graphics.Dispose() }
    $bitmap.Save($File, [Drawing.Imaging.ImageFormat]::Png)
  } finally { $bitmap.Dispose() }
}

$owner = [IntPtr]$Window
$actualPid = 0
if ([PluginWin11Switcher]::GetWindowThreadProcessId($owner, [ref]$actualPid) -eq 0 -or
    $actualPid -ne $OwnerPid) { throw 'Unexpected window owner for the positive control.' }
[void][PluginWin11Switcher]::SetThreadDpiAwarenessContext([IntPtr](-4))
if ([PluginWin11Switcher]::GetForegroundWindow() -ne $owner) {
  Save-Screen ([IO.Path]::ChangeExtension($Shot,'.before.png'))
  $point = New-Object PluginWin11Switcher+Point
  $point.x = 150
  $point.y = 110
  if (![PluginWin11Switcher]::ClientToScreen($owner,[ref]$point) -or
      ![PluginWin11Switcher]::SetCursorPos($point.x,$point.y) -or
      [PluginWin11Switcher]::GetAncestor([PluginWin11Switcher]::WindowFromPoint($point),2) -ne $owner) {
    throw ('The control {0} is covered at {1},{2}; observed top-level window {3}' -f $Window,$point.x,$point.y,[PluginWin11Switcher]::GetAncestor([PluginWin11Switcher]::WindowFromPoint($point),2).ToInt64())
  }
  [PluginWin11Switcher]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  [PluginWin11Switcher]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
}
if ([PluginWin11Switcher]::GetForegroundWindow() -ne $owner) {
  throw 'The disposable positive control must own the foreground.'
}

function Read-Names([IntPtr]$Hwnd) {
  $element = [Windows.Automation.AutomationElement]::FromHandle($Hwnd)
  if ($null -eq $element) { return }
  $children = $element.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
  foreach ($child in $children) {
    $name = $child.Current.Name
    if ($name -and $name.Length -le 80) { $name }
  }
}

$names = @()
$shell = [IntPtr]::Zero
[PluginWin11Switcher]::keybd_event(0x12, 0x38, 0, [UIntPtr]::Zero)
try {
  [PluginWin11Switcher]::keybd_event(0x09, 0x0F, 0, [UIntPtr]::Zero)
  [PluginWin11Switcher]::keybd_event(0x09, 0x0F, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 650
  Save-Screen $Shot
  $foreground = [PluginWin11Switcher]::GetForegroundWindow()
  foreach ($class in 'XamlExplorerHostIslandWindow', 'MultitaskingViewFrame', 'MultitaskingViewFrameWindow', 'TaskSwitcherWnd') {
    $candidate = [PluginWin11Switcher]::FindWindowW($class, $null)
    if ($candidate -ne [IntPtr]::Zero -and [PluginWin11Switcher]::IsWindowVisible($candidate)) {
      $shell = $candidate
      break
    }
  }
  if ($shell -eq [IntPtr]::Zero -and $foreground -ne $owner) { $shell = $foreground }
  if ($shell -ne [IntPtr]::Zero) { $names = @(Read-Names $shell | Sort-Object -Unique) }
} finally {
  [PluginWin11Switcher]::keybd_event(0x1b, 0x01, 0, [UIntPtr]::Zero)
  [PluginWin11Switcher]::keybd_event(0x1b, 0x01, 2, [UIntPtr]::Zero)
  [PluginWin11Switcher]::keybd_event(0x12, 0x38, 2, [UIntPtr]::Zero)
}

@{ switcher = $shell.ToInt64(); names = $names } | ConvertTo-Json -Compress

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
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
}
'@

$owner = [IntPtr]$Window
$actualPid = 0
if ([PluginWin11Switcher]::GetWindowThreadProcessId($owner, [ref]$actualPid) -eq 0 -or
    $actualPid -ne $OwnerPid -or [PluginWin11Switcher]::GetForegroundWindow() -ne $owner) {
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
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bitmap = [Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
  try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size) }
    finally { $graphics.Dispose() }
    $bitmap.Save($Shot, [Drawing.Imaging.ImageFormat]::Png)
  } finally { $bitmap.Dispose() }
  foreach ($class in 'XamlExplorerHostIslandWindow', 'MultitaskingViewFrame') {
    $candidate = [PluginWin11Switcher]::FindWindowW($class, 'Task Switching')
    if ($candidate -ne [IntPtr]::Zero -and [PluginWin11Switcher]::IsWindowVisible($candidate)) {
      $shell = $candidate
      break
    }
  }
  if ($shell -ne [IntPtr]::Zero) { $names = @(Read-Names $shell | Sort-Object -Unique) }
} finally {
  [PluginWin11Switcher]::keybd_event(0x1b, 0x01, 0, [UIntPtr]::Zero)
  [PluginWin11Switcher]::keybd_event(0x1b, 0x01, 2, [UIntPtr]::Zero)
  [PluginWin11Switcher]::keybd_event(0x12, 0x38, 2, [UIntPtr]::Zero)
}

@{ switcher = $shell.ToInt64(); names = $names } | ConvertTo-Json -Compress

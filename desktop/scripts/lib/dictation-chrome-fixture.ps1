param([int]$BrowserPid,[long]$BrowserWindow,[ValidateSet('activate','address','content','read','capture')][string]$Action,[int]$X,[int]$Y,[string]$Screenshot)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_JOB -ne 'native-clipboard') {
  throw 'Browser inputs require a disposable GitHub Windows job.'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DictationChromeFixture {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint relation);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref Point p);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr h);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,int x,int y,uint data,UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,uint flags,UIntPtr extra);
}
'@
$owner = [IntPtr]$BrowserWindow
$actualPid = 0
if ([DictationChromeFixture]::GetWindowThreadProcessId($owner, [ref]$actualPid) -eq 0 -or $actualPid -ne $BrowserPid) {
  throw 'The browser fixture does not own the supplied window.'
}
[void][DictationChromeFixture]::SetThreadDpiAwarenessContext([IntPtr](-4))
if ($Action -eq 'activate' -and [DictationChromeFixture]::GetForegroundWindow() -ne $owner) {
  [void][DictationChromeFixture]::SetForegroundWindow($owner)
  Start-Sleep -Milliseconds 150
  if ([DictationChromeFixture]::GetForegroundWindow() -ne $owner) {
    $point = New-Object DictationChromeFixture+Point
    $point.x = 200
    $point.y = 300
    if (![DictationChromeFixture]::ClientToScreen($owner,[ref]$point) -or
        [DictationChromeFixture]::GetAncestor([DictationChromeFixture]::WindowFromPoint($point),2) -ne $owner) {
      throw 'The owned Chrome fixture is not exposed for a click.'
    }
    [void][DictationChromeFixture]::SetCursorPos($point.x,$point.y)
    [DictationChromeFixture]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
    [DictationChromeFixture]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    Start-Sleep -Milliseconds 200
  }
}
if ([DictationChromeFixture]::GetForegroundWindow() -ne $owner) {
  throw 'The owned Chrome fixture did not reach the foreground.'
}
if ($Action -eq 'address') {
  [DictationChromeFixture]::keybd_event(0xa2,0x1d,0,[UIntPtr]::Zero)
  try {
    [DictationChromeFixture]::keybd_event(0x4c,0x26,0,[UIntPtr]::Zero)
    [DictationChromeFixture]::keybd_event(0x4c,0x26,2,[UIntPtr]::Zero)
  } finally { [DictationChromeFixture]::keybd_event(0xa2,0x1d,2,[UIntPtr]::Zero) }
  Start-Sleep -Milliseconds 200
}
if ($Action -eq 'content') {
  [DictationChromeFixture]::keybd_event(0x1b,0x01,0,[UIntPtr]::Zero)
  [DictationChromeFixture]::keybd_event(0x1b,0x01,2,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 150
  $point = New-Object DictationChromeFixture+Point
  $point.x = $X
  $point.y = $Y
  if ([DictationChromeFixture]::GetForegroundWindow() -ne $owner -or
      ![DictationChromeFixture]::ClientToScreen($owner,[ref]$point) -or
      [DictationChromeFixture]::GetAncestor([DictationChromeFixture]::WindowFromPoint($point),2) -ne $owner -or
      ![DictationChromeFixture]::SetCursorPos($point.x,$point.y)) {
    throw 'The synthetic page target is not exposed in the owned Chrome window.'
  }
  [DictationChromeFixture]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  [DictationChromeFixture]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 200
}
if ($Action -eq 'capture') {
  $rect = New-Object DictationChromeFixture+Rect
  if (![DictationChromeFixture]::GetWindowRect($owner, [ref]$rect)) { throw 'The owned editor rectangle was not available.' }
  Add-Type -AssemblyName System.Drawing
  $bitmap = New-Object Drawing.Bitmap ($rect.right - $rect.left), ($rect.bottom - $rect.top)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($rect.left, $rect.top, 0, 0, $bitmap.Size)
    $bitmap.Save($Screenshot,[Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}
$field = [Windows.Automation.AutomationElement]::FocusedElement
$value = $null
$pattern = $null
if ($null -ne $field -and $field.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) {
  $value = $pattern.Current.Value
}
@{
  name=$field.Current.Name; password=$field.Current.IsPassword; value=$value;
  control=$field.Current.ControlType.ProgrammaticName; foreground=$owner.ToInt64()
} | ConvertTo-Json -Compress

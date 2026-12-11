param([int]$OwnerPid, [ValidateSet('hide','show','close')][string]$Operation, [string]$ParentLabels, [string]$ActionLabels)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_WORKFLOW -ne 'probe-windows-plugin-desktop' -or $env:GITHUB_JOB -ne 'native-plugin') {
  throw 'The notification-area probe requires the dedicated GitHub-hosted Windows desktop.'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ForsionTrayProbe {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr handle,uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,int x,int y,uint data,UIntPtr extra);
}
'@
[void][ForsionTrayProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
$root = [Windows.Automation.AutomationElement]::RootElement
$byPid = [Windows.Automation.AutomationElement]::ProcessIdProperty
$byName = [Windows.Automation.AutomationElement]::NameProperty

function Named-Child($container, [string]$name) {
  if ($null -eq $container) { return }
  $condition = [Windows.Automation.PropertyCondition]::new($byName, $name, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $item = $container.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
  if ($item -and !$item.Current.IsOffscreen -and !$item.Current.BoundingRectangle.IsEmpty) { $item }
  else {
    foreach ($child in $container.FindAll([Windows.Automation.TreeScope]::Descendants,
        [Windows.Automation.Condition]::TrueCondition)) {
      $value = $child.Current
      if (!$value.IsOffscreen -and !$value.BoundingRectangle.IsEmpty -and ([string]$value.Name).Trim() -eq $name) {
        return $child
      }
    }
  }
}
function Owned-Windows([int]$ProcessId) {
  $owned = [Windows.Automation.PropertyCondition]::new($byPid, $ProcessId)
  $root.FindAll([Windows.Automation.TreeScope]::Children, $owned)
}
function Read-Window([IntPtr]$Hwnd) {
  if ($Hwnd -ne [IntPtr]::Zero) { [Windows.Automation.AutomationElement]::FromHandle($Hwnd) }
}
function Read-Elements($container) {
  if ($null -eq $container) { return }
  foreach ($item in $container.FindAll([Windows.Automation.TreeScope]::Descendants,
      [Windows.Automation.Condition]::TrueCondition)) {
    $v = $item.Current
    if (!$v.IsOffscreen -and !$v.BoundingRectangle.IsEmpty -and ($v.Name -or $v.AutomationId)) {
      $rect = $v.BoundingRectangle
      @{ name = $v.Name; id = $v.AutomationId; class = $v.ClassName; pid = $v.ProcessId; x = $rect.X; y = $rect.Y; width = $rect.Width; height = $rect.Height }
    }
  }
}
function Save-Diagnostics([string]$label, [object[]]$Windows) {
  $dir = Join-Path $PWD 'outputs/desktop-window-native'
  $data = @($Windows | ForEach-Object { Read-Elements $_ })
  ConvertTo-Json -InputObject $data -Depth 4 | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $dir ($label + '.json'))
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bitmap = [Drawing.Bitmap]::new($bounds.Width,$bounds.Height)
  try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($bounds.Location,[Drawing.Point]::Empty,$bounds.Size) }
    finally { $graphics.Dispose() }
    $bitmap.Save((Join-Path $dir ($label + '.png')),[Drawing.Imaging.ImageFormat]::Png)
  } finally { $bitmap.Dispose() }
}
function Search-Windows([object[]]$Windows, [string[]]$Names) {
  foreach ($window in $Windows) {
    foreach ($name in $Names) {
      $item = Named-Child $window $name
      if ($item) { return $item }
    }
  }
}
function Move-ToItem($item, [int]$ProcessId) {
  $rect = $item.Current.BoundingRectangle
  $target = New-Object ForsionTrayProbe+Point
  $target.x = [int]($rect.X + $rect.Width / 2)
  $target.y = [int]($rect.Y + $rect.Height / 2)
  $window = [ForsionTrayProbe]::GetAncestor([ForsionTrayProbe]::WindowFromPoint($target),2)
  $actual = 0
  [void][ForsionTrayProbe]::GetWindowThreadProcessId($window,[ref]$actual)
  if (!$actual -or $actual -ne $ProcessId -or ![ForsionTrayProbe]::SetCursorPos($target.x,$target.y)) {
    throw ('{0} is covered or unavailable (expected owner {1}, actual {2}).' -f $item.Current.Name,$ProcessId,$actual)
  }
}
function Click-Item($item, [int]$ProcessId, [switch]$Right) {
  Move-ToItem $item $ProcessId
  $down = if ($Right) { 8 } else { 2 }
  [ForsionTrayProbe]::mouse_event($down,0,0,0,[UIntPtr]::Zero)
  [ForsionTrayProbe]::mouse_event(($down * 2),0,0,0,[UIntPtr]::Zero)
}

$shell = Get-Process explorer | Where-Object SessionId -eq ([Diagnostics.Process]::GetCurrentProcess().SessionId)
if (@($shell).Count -ne 1) { throw 'Expected a single Explorer shell for this runner session.' }
$bar = Read-Window ([ForsionTrayProbe]::FindWindowW('Shell_TrayWnd',$null))
$shellWindows = @($bar) + @(Owned-Windows $shell.Id)
$icon = Search-Windows $shellWindows @('Forsion')
if (!$icon) {
  $overflow = Search-Windows $shellWindows @('Show hidden icons', 'Notification Chevron', 'System tray overflow menu', 'System tray overflow', 'Hidden icons')
  if (!$overflow) {
    $idProperty = [Windows.Automation.AutomationElement]::AutomationIdProperty
    foreach ($id in 'SystemTrayIconOverflowButton', 'NotifyIconOverflowButton', 'OverflowButton') {
      if (!$bar) { break }
      $condition = [Windows.Automation.PropertyCondition]::new($idProperty, $id)
      $candidate = $bar.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
      if ($candidate -and !$candidate.Current.IsOffscreen -and !$candidate.Current.BoundingRectangle.IsEmpty) {
        $overflow = $candidate
        break
      }
    }
  }
  if (!$overflow) {
    Save-Diagnostics ("tray-" + $Operation + "-bar") $shellWindows
    throw 'The Explorer notification overflow button was unavailable.'
  }
  Click-Item $overflow $shell.Id
  Start-Sleep -Milliseconds 500
  $overflowWindows = foreach ($class in 'TopLevelWindowForOverflowXamlIsland','NotifyIconOverflowWindow','XamlExplorerHostIslandWindow') {
    Read-Window ([ForsionTrayProbe]::FindWindowW($class,$null))
  }
  $shellWindows = @($overflowWindows) + @(Owned-Windows $shell.Id)
  $icon = Search-Windows $shellWindows @('Forsion', 'Forsion notification', 'Forsion - Running')
}
if (!$icon) {
  Save-Diagnostics ("tray-" + $Operation + "-overflow") $shellWindows
  throw 'No visible Forsion notification icon.'
}
Click-Item $icon $icon.Current.ProcessId -Right
Start-Sleep -Milliseconds 500
$menuWindows = @(Owned-Windows $OwnerPid)
$menu = Search-Windows $menuWindows ($ParentLabels -split '\|')
if (!$menu) {
  Save-Diagnostics ("tray-" + $Operation + "-menu") $menuWindows
  throw 'Native Forsion tray menu does not expose Desktop windows.'
}
Move-ToItem $menu $OwnerPid
Start-Sleep -Milliseconds 600
$labels = $ActionLabels -split '\|'
$item = Search-Windows @(Owned-Windows $OwnerPid) $labels
if (!$item) {
  Save-Diagnostics ("tray-" + $Operation + "-submenu") @(Owned-Windows $OwnerPid)
  throw ('The actual submenu action was unavailable: ' + ($labels -join ', '))
}
$name = $item.Current.Name
Click-Item $item $OwnerPid
@{ action = $Operation; actualLabel = $name } | ConvertTo-Json -Compress

param([string]$AppId, [string]$ShortcutName)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class IconPixels {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
}
'@

function Measure-Colors([Drawing.Bitmap]$image) {
  $blue = 0
  $red = 0
  for ($y = 0; $y -lt $image.Height; $y++) {
    for ($x = 0; $x -lt $image.Width; $x++) {
      $color = $image.GetPixel($x, $y)
      if ($color.B -gt 220 -and $color.R -lt 50 -and $color.G -lt 50) { $blue++ }
      if ($color.R -gt 220 -and $color.B -lt 50 -and $color.G -lt 50) { $red++ }
    }
  }
  @{ blue = $blue; red = $red }
}

[void][IconPixels]::SetThreadDpiAwarenessContext([IntPtr](-4))
$tree = [Windows.Automation.TreeScope]::Descendants
$desktop = [Windows.Automation.AutomationElement]::RootElement.FindFirst(
  [Windows.Automation.TreeScope]::Children, [Windows.Automation.PropertyCondition]::new(
    [Windows.Automation.AutomationElement]::ClassNameProperty, 'Progman'))
$desktopItems = $desktop.FindAll($tree, [Windows.Automation.Condition]::TrueCondition)
$list = $desktopItems | Where-Object { $_.Current.ClassName -eq 'SysListView32' } | Select-Object -First 1
$shortcut = $desktopItems |
  Where-Object { $_.Current.Name -in @($ShortcutName, "$ShortcutName.lnk") } | Select-Object -First 1
$tray = [Windows.Automation.AutomationElement]::FromHandle([IconPixels]::FindWindow('Shell_TrayWnd', $null))
$group = $tray.FindFirst($tree, [Windows.Automation.PropertyCondition]::new(
  [Windows.Automation.AutomationElement]::AutomationIdProperty, "Appid: $AppId"))
$result = @{}
if ($group) {
  $item = $group.Current.BoundingRectangle
  $bitmap = [Drawing.Bitmap]::new([int]$item.Width, [int]$item.Height)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen([int]$item.X, [int]$item.Y, 0, 0, $bitmap.Size)
    $result.taskbar = Measure-Colors $bitmap
  } finally { $graphics.Dispose(); $bitmap.Dispose() }
}
if ($shortcut) {
  $area = $list.Current.BoundingRectangle
  $item = $shortcut.Current.BoundingRectangle
  $bitmap = [Drawing.Bitmap]::new([int]$area.Width, [int]$area.Height)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $dc = $graphics.GetHdc()
    try { $printed = [IconPixels]::PrintWindow([IntPtr]$list.Current.NativeWindowHandle, $dc, 0) }
    finally { $graphics.ReleaseHdc($dc) }
    if (!$printed) { throw 'Unable to capture the Windows desktop list view' }
    $crop = $bitmap.Clone([Drawing.Rectangle]::new([int]($item.X - $area.X), [int]($item.Y - $area.Y),
      [int]$item.Width, [int]$item.Height), [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try { $result.desktop = Measure-Colors $crop } finally { $crop.Dispose() }
  } finally { $graphics.Dispose(); $bitmap.Dispose() }
}
$result | ConvertTo-Json -Compress

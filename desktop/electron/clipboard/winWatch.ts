/**
 * Clipboard watcher, Windows half: one long-lived PowerShell (-STA: the clipboard needs a single-threaded apartment).
 * Same rules, order and output framing as macWatch.ts; the counter is GetClipboardSequenceNumber.
 *
 * "Don't record this" on Windows: the format `ExcludeClipboardContentFromMonitorProcessing` (any contents),
 * `CanIncludeInClipboardHistory` with value 0, and `Clipboard Viewer Ignore` (KeePass). They are looked up by name
 * before anything is read.
 *
 * A copy synced from another device is not recognised: it is reported like any other, with the app in front here.
 */
import type { WatchArgs } from './macWatch'

export const WIN_WATCH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$cfg = $watch | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ForsionClipboardWatch {
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  private static string Class(IntPtr h) { var s = new StringBuilder(64); GetClassName(h, s, 64); return s.ToString(); }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormat(string name);
  [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
  public static bool Has(string format) { return IsClipboardFormatAvailable(RegisterClipboardFormat(format)); }
  public static int Pid(IntPtr h) { uint p = 0; if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out p); return (int)p; }
  // Taskbar, Start, Search, Alt+Tab, the desktop: they come to the front on the way from one app to the next, and nobody
  // means them by "the app I was in". File Explorer's folder windows belong to the shell process too, and do count.
  public static bool Shell(IntPtr h) {
    var c = Class(h);
    return c == "Windows.UI.Core.CoreWindow" || (c != "CabinetWClass" && Pid(h) == Pid(GetShellWindow()));
  }
  // The app the user sees in this window. Store apps are drawn inside a frame that belongs to ApplicationFrameHost.exe, the
  // same process for all of them; the app itself owns the window inside. Not there (still starting) = 0, not known.
  public static int App(IntPtr h) {
    return Class(h) == "ApplicationFrameWindow" ? Pid(FindWindowEx(h, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null)) : Pid(h);
  }
  public static bool Titled(IntPtr h) { return GetWindowTextLength(h) > 0; }
}
"@
$utf8 = New-Object System.Text.UTF8Encoding $false
$stdout = [Console]::OpenStandardOutput()
function Send($o, [byte[]]$data) {
  $line = $utf8.GetBytes(($o | ConvertTo-Json -Compress -Depth 4) + [char]10)
  $stdout.Write($line, 0, $line.Length)
  if ($null -ne $data) { $stdout.Write($data, 0, $data.Length) }
  $stdout.Flush()
}
function Seq { return [ForsionClipboardWatch]::GetClipboardSequenceNumber() }
# The app in front, 0 = not known. The poll reads only this number; names are looked up when something was copied.
$told = [IntPtr]::Zero
function Front {
  $h = [ForsionClipboardWatch]::GetForegroundWindow()
  $p = [ForsionClipboardWatch]::Pid($h)
  if ($p -and $h -ne $script:told) {
    $script:told = $h
    if (-not [ForsionClipboardWatch]::Shell($h)) {
      $e = @{ t = 'front'; pid = $p }
      # Pasting only ever goes to a window with a title: without one, the process is all there is to compare.
      if ([ForsionClipboardWatch]::Titled($h)) { $e.window = $h.ToInt64() }
      Send $e $null
    }
  }
  return [ForsionClipboardWatch]::App($h)
}
function Get-App([int]$p) {
  if (-not $p) { return $null }
  try {
    $proc = Get-Process -Id $p
    $name = $proc.ProcessName
    try { if ($proc.MainModule.FileVersionInfo.FileDescription) { $name = $proc.MainModule.FileVersionInfo.FileDescription } } catch {}
    return @{ id = $proc.ProcessName + '.exe'; name = $name; pid = $p }
  } catch { return $null }
}
# The apps this change may have come from, kept over its retries, and their names. Forgotten at the next change: Windows
# gives a process id to a new program once the old one is gone.
$from = @(); $names = @{}
function Add-From([int]$p) {
  if ($script:names.ContainsKey($p)) { return }
  $script:names[$p] = Get-App $p
  $script:from += $p
}
# Asked of Windows directly: the list of formats a data object gives comes back short when another program has the
# clipboard open at that moment.
function Test-Marked($obj) {
  if ([ForsionClipboardWatch]::Has('ExcludeClipboardContentFromMonitorProcessing') -or [ForsionClipboardWatch]::Has('Clipboard Viewer Ignore')) { return $true }
  if ([ForsionClipboardWatch]::Has('CanIncludeInClipboardHistory')) {
    # Present but unreadable counts as "leave it out".
    try {
      $s = $obj.GetData('CanIncludeInClipboardHistory')
      if ($s -isnot [System.IO.Stream]) { return $true }
      $b = New-Object byte[] 4
      if ($s.Read($b, 0, 4) -lt 4) { return $true }
      return ([BitConverter]::ToInt32($b, 0) -eq 0)
    } catch { return $true }
  }
  return $false
}
# A hashtable for one event, or $null when there is nothing usable (yet).
function Read-Clip($count) {
  $obj = [System.Windows.Forms.Clipboard]::GetDataObject()
  if ($null -eq $obj) { return $null }
  if (Test-Marked $obj) { return @{ event = @{ t = 'skip'; reason = 'concealed'; count = $count } } }
  $apps = @(foreach ($p in $from) { $names[$p] })
  if ($obj.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
    $files = @($obj.GetData([System.Windows.Forms.DataFormats]::FileDrop))
    if ($files.Count) { return @{ event = @{ t = 'files'; files = $files; from = $apps; count = $count } } }
  }
  if ($obj.GetDataPresent([System.Windows.Forms.DataFormats]::UnicodeText)) {
    $text = [string]$obj.GetData([System.Windows.Forms.DataFormats]::UnicodeText)
    if ($text.Trim().Length) {
      if ($text.Length -gt [int]$cfg.maxTextChars) { return @{ event = @{ t = 'skip'; reason = 'too-large'; count = $count } } }
      return @{ event = @{ t = 'text'; text = $text; from = $apps; count = $count } }
    }
  }
  if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
    $img = [System.Windows.Forms.Clipboard]::GetImage()
    if ($null -eq $img) { return $null }
    try {
      $ms = New-Object System.IO.MemoryStream
      $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      if ($ms.Length -gt [int64]$cfg.maxImageBytes) { return @{ event = @{ t = 'skip'; reason = 'too-large'; count = $count } } }
      return @{ event = @{ t = 'image'; bytes = [int]$ms.Length; width = $img.Width; height = $img.Height; from = $apps; count = $count }; data = $ms.ToArray() }
    } finally { $img.Dispose() }
  }
  return $null
}
$parent = $null
try { $parent = Get-Process -Id ([int]$cfg.parent) } catch {}
# The process in front is always looked up before the counter; see macWatch.ts.
$h = [ForsionClipboardWatch]::GetForegroundWindow()
$app = [ForsionClipboardWatch]::App($h)
$now = Seq
$last = if ([int64]$cfg.since -ge 0) { [uint32]$cfg.since } else { $now }
Send @{ t = 'ready'; count = $last } $null
[void](Front)
# The apps seen in front since the counter was last known not to have moved again, for the next change.
$recent = @($app)
if ($now -ne $last) { $recent = @(0) } # copied while no watcher was running: nobody saw where
$tries = 0
$noticed = $last
while ($null -ne $parent -and -not $parent.HasExited) {
  Start-Sleep -Milliseconds ([int]$cfg.intervalMs)
  $app = Front
  $count = Seq
  if ($count -eq $last) { $recent = @($app); continue }
  if ($count -ne $noticed) {
    # Another copy, also when the one before could not be read yet.
    $noticed = $count
    $tries = 0
    $from = @(); $names = @{}
    foreach ($p in $recent) { Add-From $p }
    Send @{ t = 'noticed' } $null
  }
  Add-From $app
  Start-Sleep -Milliseconds 120
  $later = Front
  Add-From $later
  $recent = @($app, $later)
  $res = $null
  try { $res = Read-Clip $count } catch {}
  # The clipboard moved on while it was being read: what was read may be a mix. Look again.
  if ((Seq) -ne $count) { continue }
  $recent = @($later)
  if ($null -eq $res) { $tries += 1; if ($tries -lt 6) { continue } }
  $tries = 0
  $last = $count
  if ($null -ne $res) { Send $res.event $res.data } else { Send @{ t = 'none'; count = $count } $null }
}
`

/** -EncodedCommand leaves no argv for the script, so the arguments are set as a variable on its first line. */
export const winWatchCommand = (args: WatchArgs): [string, string[]] => {
  const cfg = JSON.stringify({ ...args, parent: process.pid }).replace(/'/g, "''")
  const script = `$watch = '${cfg}'\n${WIN_WATCH_SCRIPT}`
  return ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]]
}

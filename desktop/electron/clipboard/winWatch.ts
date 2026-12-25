/**
 * Clipboard watcher, Windows half: one long-lived PowerShell (-STA: the clipboard needs a single-threaded apartment).
 * Same rules, order and output framing as macWatch.ts; the counter is GetClipboardSequenceNumber.
 *
 * "Don't record this" on Windows: the format `ExcludeClipboardContentFromMonitorProcessing` (any contents),
 * `CanIncludeInClipboardHistory` with value 0, and `Clipboard Viewer Ignore` (KeePass). They are looked up by name
 * before anything is read.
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
public static class ForsionClipboardWatch {
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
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
function Get-App {
  try {
    $p = [uint32]0
    [void][ForsionClipboardWatch]::GetWindowThreadProcessId([ForsionClipboardWatch]::GetForegroundWindow(), [ref]$p)
    $proc = Get-Process -Id $p
    $name = $proc.ProcessName
    try { if ($proc.MainModule.FileVersionInfo.FileDescription) { $name = $proc.MainModule.FileVersionInfo.FileDescription } } catch {}
    return @{ id = $proc.ProcessName + '.exe'; name = $name; pid = [int]$p }
  } catch { return $null }
}
function Test-Marked($obj, $formats) {
  if ($formats -contains 'ExcludeClipboardContentFromMonitorProcessing' -or $formats -contains 'Clipboard Viewer Ignore') { return $true }
  if ($formats -contains 'CanIncludeInClipboardHistory') {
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
  $formats = @($obj.GetFormats($false))
  if (Test-Marked $obj $formats) { return @{ event = @{ t = 'skip'; reason = 'concealed'; count = $count } } }
  $app = Get-App
  if ($obj.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
    $files = @($obj.GetData([System.Windows.Forms.DataFormats]::FileDrop))
    if ($files.Count) { return @{ event = @{ t = 'files'; files = $files; app = $app; count = $count } } }
  }
  if ($obj.GetDataPresent([System.Windows.Forms.DataFormats]::UnicodeText)) {
    $text = [string]$obj.GetData([System.Windows.Forms.DataFormats]::UnicodeText)
    if ($text.Trim().Length) {
      if ($text.Length -gt [int]$cfg.maxTextChars) { return @{ event = @{ t = 'skip'; reason = 'too-large'; count = $count } } }
      return @{ event = @{ t = 'text'; text = $text; app = $app; count = $count } }
    }
  }
  if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
    $img = [System.Windows.Forms.Clipboard]::GetImage()
    if ($null -eq $img) { return $null }
    try {
      $ms = New-Object System.IO.MemoryStream
      $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      if ($ms.Length -gt [int64]$cfg.maxImageBytes) { return @{ event = @{ t = 'skip'; reason = 'too-large'; count = $count } } }
      return @{ event = @{ t = 'image'; bytes = [int]$ms.Length; width = $img.Width; height = $img.Height; app = $app; count = $count }; data = $ms.ToArray() }
    } finally { $img.Dispose() }
  }
  return $null
}
$parent = $null
try { $parent = Get-Process -Id ([int]$cfg.parent) } catch {}
$last = if ([int64]$cfg.since -ge 0) { [uint32]$cfg.since } else { Seq }
Send @{ t = 'ready'; count = $last } $null
$tries = 0
while ($null -ne $parent -and -not $parent.HasExited) {
  Start-Sleep -Milliseconds ([int]$cfg.intervalMs)
  $count = Seq
  if ($count -eq $last) { continue }
  Start-Sleep -Milliseconds 120
  $res = $null
  try { $res = Read-Clip $count } catch {}
  # The clipboard moved on while it was being read: what was read may be a mix. Look again.
  if ((Seq) -ne $count) { $tries = 0; continue }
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

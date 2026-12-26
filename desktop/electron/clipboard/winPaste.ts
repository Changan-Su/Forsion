/**
 * Windows: paste into the app the user was in before Forsion, and put file references on the clipboard.
 * Its own PowerShell worker rather than more ops in dictation/winDriver.ts: scripts travel in -EncodedCommand and a
 * Windows command line ends at 32767 characters, which that script already comes close to (winScripts.test.ts).
 * Compiling the C# takes a while, so the worker stays for two minutes after a request.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pasteLastResult, type PasteLastResult } from '../dictation/macDriver'
import type { FrontApp } from './watcher'

export const WIN_PASTE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ForsionPaste {
  [StructLayout(LayoutKind.Sequential)] private struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] private static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLong")] private static extern int ExStyle(IntPtr h, int index);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll")] private static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] private static extern bool CloseClipboard();
  [DllImport("user32.dll")] private static extern bool EmptyClipboard();
  [DllImport("user32.dll")] private static extern IntPtr SetClipboardData(uint format, IntPtr mem);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormat(string name);
  [DllImport("kernel32.dll")] private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr mem);
  [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr mem);
  [DllImport("kernel32.dll")] private static extern IntPtr GlobalFree(IntPtr mem);
  private static bool Put(uint format, byte[] data) {
    var mem = GlobalAlloc(2, (UIntPtr)data.Length);
    Marshal.Copy(data, 0, GlobalLock(mem), data.Length);
    GlobalUnlock(mem);
    if (SetClipboardData(format, mem) != IntPtr.Zero) return true;
    GlobalFree(mem);
    return false;
  }
  // Written without .NET's Clipboard: that leaves this process as the owner, and Explorer pastes nothing from an owner
  // that does not answer window messages. This one waits for its next line of input.
  public static bool Files(string[] paths) {
    if (!OpenClipboard(IntPtr.Zero)) return false;
    try {
      EmptyClipboard();
      var names = Encoding.Unicode.GetBytes(string.Join("\0", paths) + "\0\0");
      var drop = new byte[20 + names.Length]; // DROPFILES: where the names start, a point, not in use, wide characters
      drop[0] = 20; drop[16] = 1;
      names.CopyTo(drop, 20);
      return Put(15, drop) && Put(RegisterClipboardFormat("Preferred DropEffect"), new byte[] { 1, 0, 0, 0 }); // CF_HDROP; copy, not move
    } finally { CloseClipboard(); }
  }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static bool ModifiersDown() { foreach (int k in new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }) { if ((GetAsyncKeyState(k) & 0x8000) != 0) return true; } return false; }
  // An elevated app silently drops keys sent from here. PROCESS_QUERY_INFORMATION is refused across that line.
  public static bool Elevated(uint pid) { var p = OpenProcess(0x0400, false, pid); if (p == IntPtr.Zero) return true; CloseHandle(p); return false; }
  // Front to back: the first ordinary window that is not skip. Always-on-top and tool windows (Mini cards) never count.
  public static IntPtr Behind(IntPtr skip) {
    for (var h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2)) {
      if (h == skip || !IsWindowVisible(h) || IsIconic(h) || GetWindowTextLength(h) == 0) continue;
      if ((ExStyle(h, -20) & (0x8 | 0x80)) != 0) continue;
      int cloaked;
      if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) continue;
      RECT r;
      if (!GetWindowRect(h, out r) || r.R - r.L < 60 || r.B - r.T < 60) continue;
      return h;
    }
    return IntPtr.Zero;
  }
  // Windows lets a process change the foreground window when it sent the latest input: a mouse move by nothing qualifies.
  public static void Nudge() { mouse_event(1, 0, 0, 0, UIntPtr.Zero); }
  public static void Paste() { keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(0x56, 0, 0, UIntPtr.Zero); keybd_event(0x56, 0, 2, UIntPtr.Zero); keybd_event(0x11, 0, 2, UIntPtr.Zero); }
}
"@
function Invoke-PasteLast($req) {
  $h = [ForsionPaste]::GetForegroundWindow()
  if ([ForsionPaste]::Pid($h) -eq [int]$req.self) { $h = [ForsionPaste]::Behind([IntPtr][int64]$req.skip) }
  if ($h -eq [IntPtr]::Zero) { return @{ outcome = 'no-target' } }
  $target = [ForsionPaste]::Pid($h)
  if ($target -eq [int]$req.self) { return @{ outcome = 'self'; window = $h.ToInt64() } }
  # The window the user was in was minimized or closed: the one behind it is not where they expect the text.
  if ($req.last -and ($target -ne [int]$req.last.pid -or ($req.last.window -and $h.ToInt64() -ne [int64]$req.last.window))) { return @{ outcome = 'target-changed' } }
  if ([ForsionPaste]::Elevated($target)) { return @{ outcome = 'no-permission' } }
  $name = ''
  try { $proc = Get-Process -Id $target; $name = $proc.ProcessName; if ($proc.MainModule.FileVersionInfo.FileDescription) { $name = $proc.MainModule.FileVersionInfo.FileDescription } } catch {}
  if ([ForsionPaste]::GetForegroundWindow() -ne $h) { [void][ForsionPaste]::SetForegroundWindow($h) }
  for ($i = 0; $i -lt 30 -and ([ForsionPaste]::GetForegroundWindow() -ne $h -or [ForsionPaste]::ModifiersDown()); $i++) {
    # Refused: this worker was started before the click that asked for the paste. Only while Forsion is still in front.
    if ($i % 6 -eq 3 -and [ForsionPaste]::Pid([ForsionPaste]::GetForegroundWindow()) -eq [int]$req.self) { [ForsionPaste]::Nudge(); [void][ForsionPaste]::SetForegroundWindow($h) }
    Start-Sleep -Milliseconds 50
  }
  Start-Sleep -Milliseconds 80
  $late = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -gt [int64]$req.deadline
  if ($late -or [ForsionPaste]::GetForegroundWindow() -ne $h -or [ForsionPaste]::ModifiersDown()) { return @{ outcome = 'target-changed' } }
  [ForsionPaste]::Paste()
  return @{ outcome = 'pasted'; app = $name }
}
function Set-Files($paths) {
  for ($i = 0; $i -lt 30; $i++) { if ([ForsionPaste]::Files([string[]]@($paths))) { return $true }; Start-Sleep -Milliseconds 30 }
  return $false
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    if ($req.op -eq 'pasteLast') { $r = Invoke-PasteLast $req } else { $r = @{ ok = (Set-Files $req.paths) } }
  } catch { $r = @{ error = $_.Exception.Message } }
  $r.id = $id
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress))
}
`

export interface WinPaste {
  /** `skip`: the caller's own window handle. `last`: the window that was in front before Forsion, when known; if another
   *  one is found instead, nothing is pressed. */
  pasteLast(self: number, skip: number, last?: FrontApp | null): Promise<PasteLastResult>
  copyFiles(paths: string[]): Promise<boolean>
  dispose(): void
}

const IDLE_MS = 120_000

export function createWinPaste(spawnPs: () => ChildProcessWithoutNullStreams = () => spawn('powershell.exe', [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
  '-EncodedCommand', Buffer.from(WIN_PASTE_SCRIPT, 'utf16le').toString('base64'),
], { windowsHide: true })): WinPaste {
  let child: ChildProcessWithoutNullStreams | null = null
  let idle: ReturnType<typeof setTimeout> | null = null
  let seq = 0
  const waiting = new Map<number, (r: Record<string, unknown> | null) => void>()
  const stop = (): void => {
    if (idle) { clearTimeout(idle); idle = null }
    const c = child
    child = null
    for (const done of waiting.values()) done(null)
    waiting.clear()
    try { c?.kill() } catch { /* already gone */ }
  }
  const call = (payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    if (!child) {
      const c = child = spawnPs()
      createInterface({ input: c.stdout }).on('line', (line) => {
        let r: Record<string, unknown>
        try { r = JSON.parse(line.replace(/^\uFEFF/, '')) as Record<string, unknown> } catch { return }
        const done = waiting.get(Number(r.id))
        waiting.delete(Number(r.id))
        done?.(r)
      })
      c.stderr.on('data', () => { /* PowerShell progress records */ })
      c.stdin.on('error', () => { /* reported by exit */ })
      c.on('error', () => { if (child === c) stop() })
      c.on('exit', () => { if (child === c) stop() })
    }
    const c = child, id = ++seq
    // A worker that is still busy after the deadline must not press keys later: end it.
    const timer = setTimeout(() => { if (child === c) stop() }, timeoutMs)
    waiting.set(id, (r) => {
      clearTimeout(timer)
      if (!r || typeof r.error === 'string') reject(new Error(r ? String(r.error) : 'clipboard helper stopped'))
      else resolve(r)
    })
    if (idle) clearTimeout(idle)
    idle = setTimeout(stop, IDLE_MS)
    idle.unref?.()
    c.stdin.write(JSON.stringify({ ...payload, id }) + '\n', 'utf8')
  })
  return {
    pasteLast: async (self, skip, last) => pasteLastResult(await call({ op: 'pasteLast', self, skip, ...(last ? { last } : {}), deadline: Date.now() + 12_000 }, 15_000)),
    copyFiles: async (paths) => (await call({ op: 'copyFiles', paths }, 15_000)).ok === true,
    dispose: stop,
  }
}

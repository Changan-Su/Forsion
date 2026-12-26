# Acts as "another app" for windows-clipboard.check.cjs: writes the clipboard, clicks, types, looks at windows.
# One JSON request per stdin line, one JSON reply per stdout line. Run with powershell.exe -STA.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class ClipUser {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetClipboardData(uint format, IntPtr mem);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr mem);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr mem);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hgt, bool repaint);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  static IntPtr Global(byte[] data) {
    var mem = GlobalAlloc(2, (UIntPtr)(uint)data.Length);
    Marshal.Copy(data, 0, GlobalLock(mem), data.Length);
    GlobalUnlock(mem);
    return mem;
  }
  static void Put(uint format, byte[] data) { if (SetClipboardData(format, Global(data)) == IntPtr.Zero) throw new Exception("SetClipboardData " + Marshal.GetLastWin32Error()); }
  // Text and marks go on in one open/close, the way a password manager writes them; hold keeps the clipboard open afterwards.
  public static void Text(IntPtr owner, string text, string[] marks, int[] values, int hold) {
    for (int i = 0; !OpenClipboard(owner); i++) { if (i > 200) throw new Exception("OpenClipboard"); Thread.Sleep(10); }
    try {
      EmptyClipboard();
      Put(13, Encoding.Unicode.GetBytes(text + "\0"));
      for (int i = 0; i < marks.Length; i++) Put(RegisterClipboardFormat(marks[i]), BitConverter.GetBytes(values[i]));
      if (hold > 0) Thread.Sleep(hold);
    } finally { CloseClipboard(); }
  }
  // Another program that keeps opening the clipboard for a moment.
  public static void Busy(int ms) {
    new Thread(() => {
      var r = new Random();
      for (int end = Environment.TickCount + ms; Environment.TickCount < end;) {
        if (OpenClipboard(IntPtr.Zero)) { Thread.SpinWait(r.Next(20000)); CloseClipboard(); }
        Thread.SpinWait(r.Next(60000));
      }
    }) { IsBackground = true }.Start();
  }
  public static uint FrontPid() { uint p; GetWindowThreadProcessId(GetForegroundWindow(), out p); return p; }
  public static void Place(IntPtr h, int x, int y, int w, int hgt) { ShowWindow(h, 9); MoveWindow(h, x, y, w, hgt, true); }
  public static void Minimize(IntPtr h) { ShowWindow(h, 6); }
  public static void Click(int x, int y) { SetCursorPos(x, y); Thread.Sleep(60); mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); mouse_event(4, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(250); }
  public static void Ctrl(byte key) { keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(key, 0, 0, UIntPtr.Zero); keybd_event(key, 0, 2, UIntPtr.Zero); keybd_event(0x11, 0, 2, UIntPtr.Zero); Thread.Sleep(150); }
  public static string EditText(IntPtr window) {
    var edit = FindWindowEx(window, IntPtr.Zero, "Edit", null);
    if (edit == IntPtr.Zero) throw new Exception("no Edit control");
    var text = new StringBuilder((int)SendMessage(edit, 0x000E, IntPtr.Zero, IntPtr.Zero) + 1);
    SendMessage(edit, 0x000D, (IntPtr)text.Capacity, text);
    return text.ToString();
  }
}
"@
$owner = New-Object System.Windows.Forms.Form
$handle = $owner.Handle
function New-Picture($w, $h, $seed) {
  $bmp = New-Object System.Drawing.Bitmap ([int]$w), ([int]$h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(255, ($seed * 9) % 256, 40, 200)), ([System.Drawing.Color]::White), 30
  $g.FillRectangle($brush, $rect)
  $font = New-Object System.Drawing.Font 'Arial', 14
  for ($y = 0; $y -lt $h; $y += 24) { $g.DrawString(("synthetic line $seed $y " * 12), $font, [System.Drawing.Brushes]::Black, 0, $y) }
  $g.Dispose()
  return $bmp
}
function Invoke-Op($r) {
  switch ($r.op) {
    'text' { [ClipUser]::Text($handle, [string]$r.text, [string[]]@($r.marks), [int[]]@($r.values), [int]$r.hold); return @{} }
    'dotnet' {
      $data = New-Object System.Windows.Forms.DataObject
      $data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, [string]$r.text)
      $data.SetData([string]$r.mark, (New-Object System.IO.MemoryStream (, [BitConverter]::GetBytes([int]$r.value))))
      [System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 20, 50)
      return @{}
    }
    'images' {
      for ($i = 1; $i -le [int]$r.count; $i++) {
        $bmp = New-Picture $r.width $r.height $i
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        [System.Windows.Forms.Clipboard]::SetImage($bmp)
        $bmp.Dispose()
        if ($i -lt [int]$r.count) { Start-Sleep -Milliseconds ([int]$r.gap) }
      }
      return @{ at = $at }
    }
    'files' { $l = New-Object System.Collections.Specialized.StringCollection; foreach ($p in $r.paths) { [void]$l.Add([string]$p) }; [System.Windows.Forms.Clipboard]::SetFileDropList($l); return @{} }
    'pasteFolder' { (New-Object -ComObject Shell.Application).NameSpace([string]$r.dir).Self.InvokeVerb('Paste'); return @{} }
    'notepad' {
      $p = Start-Process notepad.exe -ArgumentList ('"' + $r.file + '"') -PassThru
      for ($i = 0; $i -lt 100 -and $p.MainWindowHandle -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 100; $p.Refresh() }
      [ClipUser]::Place($p.MainWindowHandle, [int]$r.x, [int]$r.y, [int]$r.w, [int]$r.h)
      return @{ pid = $p.Id; window = $p.MainWindowHandle.ToInt64() }
    }
    'minimize' { [ClipUser]::Minimize([IntPtr][int64]$r.window); Start-Sleep -Milliseconds 400; return @{} }
    'click' { [ClipUser]::Click([int]$r.x, [int]$r.y); return @{ front = [ClipUser]::FrontPid() } }
    'ctrl' { [ClipUser]::Ctrl([byte][char]([string]$r.key)); return @{} }
    'busy' { [ClipUser]::Busy([int]$r.ms); return @{} }
    'settings' {
      if ($r.close) { Get-Process SystemSettings -ErrorAction SilentlyContinue | Stop-Process; return @{} }
      Start-Process ms-settings:about
      return @{}
    }
    'front' { return @{ front = [ClipUser]::FrontPid() } }
    'editText' { return @{ text = [ClipUser]::EditText([IntPtr][int64]$r.window) } }
    'children' {
      return @{ list = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$([int]$r.pid) AND Name='powershell.exe'" | ForEach-Object {
        $q = Get-Process -Id $_.ProcessId
        @{ pid = [int]$_.ProcessId; mb = [math]::Round($q.WorkingSet64 / 1MB); privateMb = [math]::Round($q.PrivateMemorySize64 / 1MB); cpu = $q.TotalProcessorTime.TotalSeconds; window = $q.MainWindowHandle.ToInt64() }
      }) }
    }
    default { throw "unknown op $($r.op)" }
  }
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $req = $line | ConvertFrom-Json
  try { $res = Invoke-Op $req } catch { $res = @{ error = $_.Exception.Message } }
  $res.id = $req.id
  [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 4))
}

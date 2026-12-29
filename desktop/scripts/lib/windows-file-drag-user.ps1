# The person at the desk for windows-plugin-files.check.cjs: drags with the real mouse, opens Explorer, answers dialogs.
# One JSON request per stdin line, one JSON reply per stdout line. Run with powershell.exe -STA.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class DragUser {
  [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public Mouse mouse; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Union value; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int n);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flag);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  static int lastX, lastY;
  static void Send(uint flags, int x, int y) {
    var input = new Input { value = new Union { mouse = new Mouse { x = x, y = y, flags = flags } } };
    if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input))) != 1) throw new Exception("mouse input refused");
  }
  static void Move(int x, int y) {
    int l = GetSystemMetrics(76), t = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79);
    Send(0xE001, (int)((((long)x - l) * 65536 + 32768) / w), (int)((((long)y - t) * 65536 + 32768) / h));
    lastX = x; lastY = y;
  }
  static void Wait(double ms) {
    var clock = Stopwatch.StartNew();
    if (ms > 20) Thread.Sleep((int)ms - 16);
    while (clock.Elapsed.TotalMilliseconds < ms) Thread.SpinWait(50);
  }
  // Steps, separated by spaces: m:x,y jump; g:x,y,ms glide; d / u button down / up; u:hwnd guarded drop; w:ms wait; a / A Alt and c / C Ctrl down / up; e Esc.
  public static void Play(string steps) {
    bool down = false, alt = false, ctrl = false;
    try {
      foreach (var step in steps.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries)) {
        var n = step.Length > 2 && step[0] != 'u' ? Array.ConvertAll(step.Substring(2).Split(','), int.Parse) : new int[0];
        switch (step[0]) {
          case 'm': Move(n[0], n[1]); break;
          case 'g': {
            int fx = lastX, fy = lastY, count = Math.Max(1, n[2] / 16);
            for (int i = 1; i <= count; i++) { Move(fx + (n[0] - fx) * i / count, fy + (n[1] - fy) * i / count); Wait(16); }
            break;
          }
          case 'd': Send(2, 0, 0); down = true; break;
          case 'u': {
            if (step != "u") {
              long expected;
              Point p;
              var actual = GetCursorPos(out p) ? GetAncestor(WindowFromPoint(p), 2).ToInt64() : 0;
              if (!step.StartsWith("u:") || !long.TryParse(step.Substring(2), out expected) || expected == 0 || actual != expected) {
                throw new Exception("Cancelled file drop at " + p.x + "," + p.y + ". Expected " + step + ", found HWND " + actual);
              }
            }
            Send(4, 0, 0); down = false; break;
          }
          case 'w': Wait(n[0]); break;
          case 'a': keybd_event(0x12, 0, 0, UIntPtr.Zero); alt = true; break;
          case 'A': keybd_event(0x12, 0, 2, UIntPtr.Zero); alt = false; break;
          case 'c': keybd_event(0x11, 0, 0, UIntPtr.Zero); ctrl = true; break;
          case 'C': keybd_event(0x11, 0, 2, UIntPtr.Zero); ctrl = false; break;
          case 'e': keybd_event(0x1B, 0, 0, UIntPtr.Zero); keybd_event(0x1B, 0, 2, UIntPtr.Zero); break;
          default: throw new Exception("unknown step " + step);
        }
      }
    } finally {
      if (down) {
        // Abort incomplete guarded drags before releasing, even when a move failed before the target check.
        if (steps.Contains("u:")) {
          keybd_event(0x1B, 0, 0, UIntPtr.Zero); keybd_event(0x1B, 0, 2, UIntPtr.Zero);
          Wait(200);
        }
        Send(4, 0, 0);
      }
      if (alt) keybd_event(0x12, 0, 2, UIntPtr.Zero);
      if (ctrl) keybd_event(0x11, 0, 2, UIntPtr.Zero);
    }
  }
  public static void Front(IntPtr h) { SetForegroundWindow(h); Thread.Sleep(150); if (GetForegroundWindow() != h) throw new Exception("the dialog did not come to the front"); }
  public static uint PidAt(int x, int y) { uint pid; GetWindowThreadProcessId(GetAncestor(WindowFromPoint(new Point { x = x, y = y }), 2), out pid); return pid; }
  public static void Place(IntPtr h, int x, int y, int w, int hgt) { SetWindowPos(h, IntPtr.Zero, x, y, w, hgt, 0x40); SetForegroundWindow(h); }
}
"@
[void][DragUser]::SetProcessDPIAware()
$shell = New-Object -ComObject Shell.Application
$ui = [System.Windows.Automation.AutomationElement]
function Find-Explorer($dir) {
  foreach ($w in @($shell.Windows())) { try { if ([string]$w.Document.Folder.Self.Path -ieq $dir) { return $w } } catch { } }
}
function Get-Box($element) { $r = $element.Current.BoundingRectangle; return @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
function Invoke-Op($r) {
  switch ($r.op) {
    'play' { [DragUser]::Play([string]$r.steps); return @{} }
    'pidAt' { return @{ pid = [int][DragUser]::PidAt([int]$r.x, [int]$r.y) } }
    'explorer' {
      if (!(Find-Explorer $r.dir)) { $shell.Open([string]$r.dir) }
      $w = $null
      for ($i = 0; $i -lt 100 -and !$w; $i++) { Start-Sleep -Milliseconds 100; $w = Find-Explorer $r.dir }
      if (!$w) { throw "Explorer did not open $($r.dir)" }
      Start-Sleep -Milliseconds 800
      try { $w.Document.CurrentViewMode = 4 } catch { }
      [DragUser]::Place([IntPtr][int64]$w.HWND, [int]$r.x, [int]$r.y, [int]$r.w, [int]$r.h)
      Start-Sleep -Milliseconds 700
      return @{ window = [int64]$w.HWND }
    }
    'closeExplorer' { $w = Find-Explorer $r.dir; if ($w) { $w.Quit() }; return @{} }
    'select' {
      $w = Find-Explorer $r.dir
      $first = $true
      foreach ($name in $r.names) { $w.Document.SelectItem($w.Document.Folder.ParseName([string]$name), $(if ($first) { 1 + 4 + 8 + 16 } else { 1 })); $first = $false }
      Start-Sleep -Milliseconds 300
      return @{ selected = $w.Document.SelectedItems().Count }
    }
    'item' {
      $root = $ui::FromHandle([IntPtr][int64](Find-Explorer $r.dir).HWND)
      $shown = (Find-Explorer $r.dir).Document.Folder.ParseName([string]$r.name).Name # the extension may be hidden
      $cond = New-Object System.Windows.Automation.PropertyCondition $ui::NameProperty, $shown
      foreach ($e in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
        if ($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::ListItem) { return @{ box = (Get-Box $e) } }
      }
      throw "Explorer does not show $($r.name)"
    }
    'answer' {
      # The buttons of this dialog are not in the UI Automation tree. Its default button has the focus.
      $byPid = New-Object System.Windows.Automation.PropertyCondition $ui::ProcessIdProperty, ([int]$r.pid)
      $byClass = New-Object System.Windows.Automation.PropertyCondition $ui::ClassNameProperty, '#32770'
      for ($i = 0; $i -lt 100; $i++) {
        foreach ($w in $ui::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $byPid)) {
          $d = if ($w.Current.ClassName -eq '#32770') { $w } else { $w.FindFirst([System.Windows.Automation.TreeScope]::Children, $byClass) }
          if (!$d) { continue }
          Start-Sleep -Milliseconds 600
          [DragUser]::Front([IntPtr]$d.Current.NativeWindowHandle)
          [System.Windows.Forms.SendKeys]::SendWait([string]$r.keys)
          return @{}
        }
        Start-Sleep -Milliseconds 100
      }
      throw 'no dialog'
    }
    'capture' {
      $s = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $bmp = New-Object System.Drawing.Bitmap $s.Width, $s.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($s.Left, $s.Top, 0, 0, $bmp.Size)
      $small = New-Object System.Drawing.Bitmap $bmp, ([int]($s.Width / 2)), ([int]($s.Height / 2))
      $small.Save([string]$r.path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
      $g.Dispose(); $bmp.Dispose(); $small.Dispose()
      return @{}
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

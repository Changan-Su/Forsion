param(
  [Parameter(Mandatory)] [ValidateSet('Inventory', 'Set', 'Window')] [string]$Action,
  [string]$Device, [int]$Percent, [long]$Hwnd, [long]$OwnerPid, [string]$Shot
)
$ErrorActionPreference = 'Stop'
if ($Action -eq 'Set' -and (
    $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_WORKFLOW -ne 'probe-windows-plugin-desktop' -or $env:GITHUB_JOB -ne 'native-plugin')) {
  throw 'Display settings can only change during the dedicated hosted probe.'
}
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class PluginWindowDpi {
  [StructLayout(LayoutKind.Sequential)] struct Luid { public uint low; public int high; }
  [StructLayout(LayoutKind.Explicit, Size = 72)] struct Path {
    [FieldOffset(0)] public Luid adapter;
    [FieldOffset(8)] public uint source;
  }
  [StructLayout(LayoutKind.Explicit, Size = 64)] struct Mode {
    [FieldOffset(0)] public uint type;
  }
  [StructLayout(LayoutKind.Sequential)] struct Header {
    public int type; public uint size; public Luid adapter; public uint source;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SourceName {
    public Header header;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string name;
  }
  [StructLayout(LayoutKind.Sequential)] struct ScaleInfo {
    public Header header; public int minimum, current, maximum;
  }
  [StructLayout(LayoutKind.Sequential)] struct ScaleSet {
    public Header header; public int value;
  }
  [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MonitorInfo {
    public int size; public Rect monitor, work; public int flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string device;
  }
  delegate bool EnumMonitor(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr context);
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint pathCount, [Out] Path[] paths, ref uint modeCount, [Out] Mode[] modes, IntPtr topology);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref SourceName request);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref ScaleInfo request);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(ref ScaleSet request);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, EnumMonitor callback, IntPtr context);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
  [DllImport("shcore.dll")] static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("dwmapi.dll")] static extern int DwmFlush();

  static void Check(string operation, int result) {
    if (result != 0) throw new InvalidOperationException(operation + " failed with " + result);
  }
  static Header Request(int type, int size, Path path) {
    return new Header { type = type, size = (uint)size, adapter = path.adapter, source = path.source };
  }
  static Dictionary<string, Path> Sources() {
    const uint activePaths = 2;
    uint pathsCount, modesCount;
    Check("GetDisplayConfigBufferSizes", GetDisplayConfigBufferSizes(activePaths, out pathsCount, out modesCount));
    var paths = new Path[pathsCount];
    Check("QueryDisplayConfig", QueryDisplayConfig(activePaths, ref pathsCount, paths, ref modesCount, new Mode[modesCount], IntPtr.Zero));
    var sources = new Dictionary<string, Path>(StringComparer.OrdinalIgnoreCase);
    for (int i = 0; i < pathsCount; i++) {
      var name = new SourceName { header = Request(1, Marshal.SizeOf(typeof(SourceName)), paths[i]) };
      Check("Get source device", DisplayConfigGetDeviceInfo(ref name));
      sources[name.name] = paths[i];
    }
    return sources;
  }
  static ScaleInfo ReadConfig(Path path) {
    // Private CCD request used by the Windows per-monitor Scale setting.
    var config = new ScaleInfo { header = Request(-3, Marshal.SizeOf(typeof(ScaleInfo)), path) };
    Check("Get per-monitor DPI option range", DisplayConfigGetDeviceInfo(ref config));
    return config;
  }
  static MonitorInfo ReadMonitor(IntPtr monitor) {
    var info = new MonitorInfo { size = Marshal.SizeOf(typeof(MonitorInfo)) };
    if (!GetMonitorInfo(monitor, ref info)) throw new InvalidOperationException("GetMonitorInfo failed.");
    return info;
  }
  static int ReadScale(IntPtr monitor) {
    int scale;
    Check("GetScaleFactorForMonitor", GetScaleFactorForMonitor(monitor, out scale));
    return scale;
  }
  public static object[] Inventory() {
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) throw new InvalidOperationException("No per-monitor DPI awareness.");
    var sources = Sources();
    var displays = new List<object>();
    if (!EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (monitor, hdc, rect, context) => {
      var info = ReadMonitor(monitor);
      if (!sources.ContainsKey(info.device)) return true;
      var dpi = ReadConfig(sources[info.device]);
      displays.Add(new {
        device = info.device, scale = ReadScale(monitor), primary = (info.flags & 1) != 0,
        x = info.monitor.left, y = info.monitor.top, width = info.monitor.right - info.monitor.left,
        height = info.monitor.bottom - info.monitor.top,
        minimumOffset = dpi.minimum, currentOffset = dpi.current, maximumOffset = dpi.maximum
      });
      return true;
    }, IntPtr.Zero)) throw new InvalidOperationException("EnumDisplayMonitors failed.");
    return displays.ToArray();
  }
  public static void Set(string device, int percent) {
    var path = Sources()[device];
    var config = ReadConfig(path);
    var scales = new[] { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
    int index = Array.IndexOf(scales, percent);
    if (index < 0 || index + config.minimum > config.maximum) throw new ArgumentOutOfRangeException("percent", "DPI is outside the range advertised by Windows.");
    var request = new ScaleSet { header = Request(-4, Marshal.SizeOf(typeof(ScaleSet)), path), value = index + config.minimum };
    Check("Set per-monitor DPI", DisplayConfigSetDeviceInfo(ref request));
  }
  public static object Window(long handle, uint expectedProcess, string shot) {
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) throw new InvalidOperationException("No per-monitor DPI awareness.");
    var hwnd = new IntPtr(handle);
    uint owner;
    if (GetWindowThreadProcessId(hwnd, out owner) == 0 || owner != expectedProcess || !IsWindowVisible(hwnd)) {
      throw new InvalidOperationException("The visible HWND must belong to the launched test process.");
    }
    var monitor = MonitorFromWindow(hwnd, 2);
    var info = ReadMonitor(monitor);
    Rect client;
    var origin = new Point();
    if (!GetClientRect(hwnd, out client) || !ClientToScreen(hwnd, ref origin)) throw new InvalidOperationException("Cannot read the pet's physical client bounds.");
    int width = client.right - client.left, height = client.bottom - client.top;
    const int padding = 8;
    Check("DwmFlush", DwmFlush());
    using (var bitmap = new Bitmap(width + padding * 2, height + padding * 2)) {
      using (var graphics = Graphics.FromImage(bitmap)) {
        graphics.CopyFromScreen(origin.x - padding, origin.y - padding, 0, 0, bitmap.Size);
      }
      bitmap.Save(shot, ImageFormat.Png);
      Func<int, int, int> rgb = (x, y) => bitmap.GetPixel(x, y).ToArgb() & 0xffffff;
      return new {
        hwnd = handle, process = owner, display = info.device, scale = ReadScale(monitor), dpi = GetDpiForWindow(hwnd),
        x = origin.x, y = origin.y, width = width, height = height,
        backdrop = new[] { rgb(2, 2), rgb(bitmap.Width - 3, 2), rgb(2, bitmap.Height - 3), rgb(bitmap.Width - 3, bitmap.Height - 3) },
        corners = new[] { rgb(9, 9), rgb(bitmap.Width - 10, 9), rgb(9, bitmap.Height - 10), rgb(bitmap.Width - 10, bitmap.Height - 10) },
        center = rgb(bitmap.Width / 2, bitmap.Height / 2)
      };
    }
  }
}
'@ -ErrorAction Stop

switch ($Action) {
  Inventory { ConvertTo-Json -InputObject @([PluginWindowDpi]::Inventory()) -Depth 4 -Compress }
  Set { [PluginWindowDpi]::Set($Device, $Percent) }
  Window { [PluginWindowDpi]::Window($Hwnd, $OwnerPid, $Shot) | ConvertTo-Json -Depth 4 -Compress }
}


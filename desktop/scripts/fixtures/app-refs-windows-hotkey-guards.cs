using System;

// Test a copy of the production handoff methods with a deterministic clock and no Win32 imports.
public static class HotkeyGuards {
  const int Source = 101, Target = 202, Other = 303, StoreChild = 404;
  const uint SourceThread = 11, WorkerThread = 99;
  const long Deadline = 1500;
  static string scenario;
  static long clock;
  static IntPtr foreground;
  static int newerForegroundReads, directRequests, attachments, detachments, bringAt;
  static uint targetOwner;
  static bool queue, attached, targetVisible, showingTarget;

  struct FsnMessage {}
  delegate bool EnumProc(IntPtr child, IntPtr unused);
  static void Sleep(int ms) {
    clock += ms;
    if (showingTarget) {
      targetOwner = 789;
      targetVisible = true;
      showingTarget = false;
    }
  }
  static bool IsIconic(IntPtr window) { return false; }
  static bool IsWindowVisible(IntPtr window) { return targetVisible; }
  static bool ShowWindowAsync(IntPtr window, int flag) {
    if (scenario != "revealed-owner-changed" || window.ToInt64() != Target || flag != 4) {
      throw new Exception("Unexpected target show");
    }
    showingTarget = true;
    return true;
  }
  static IntPtr GetAncestor(IntPtr window, uint command) {
    if (command != 2) return IntPtr.Zero;
    if (scenario == "reparent-after-direct" && directRequests > 0 && window.ToInt64() == Target) {
      return new IntPtr(Other);
    }
    return window;
  }
  static uint GetCurrentThreadId() { return WorkerThread; }

  static IntPtr GetForegroundWindow() {
    if (newerForegroundReads > 0) {
      newerForegroundReads--;
      return new IntPtr(Other);
    }
    return foreground;
  }

  static uint GetWindowThreadProcessId(IntPtr window, out uint pid) {
    switch (window.ToInt64()) {
      case Source: pid = 10; return SourceThread;
      case Target: pid = targetOwner; return 22;
      case StoreChild: pid = 40; return 44;
      default: pid = 0; return 0;
    }
  }

  static string ClassName(IntPtr window) {
    return window.ToInt64() == Source && scenario == "store-expiry" ? "ApplicationFrameWindow" : "Window";
  }

  static void EnumChildWindows(IntPtr source, EnumProc callback, IntPtr state) {
    if (attached) clock = Deadline + 1;
    callback(new IntPtr(StoreChild), state);
  }

  static bool SetForegroundWindow(IntPtr window) {
    directRequests++;
    if (scenario == "newer-foreground") newerForegroundReads = 2;
    if (scenario == "revealed-owner-changed") { foreground = window; return true; }
    return false;
  }

  static bool PeekMessageW(out FsnMessage message, IntPtr window, uint first, uint last, uint flags) {
    message = new FsnMessage();
    queue = true;
    return false; // There is a message queue but no message to return.
  }

  static bool AttachThreadInput(uint caller, uint source, bool enable) {
    if (!queue || caller != WorkerThread || source != SourceThread || attached == enable) {
      throw new Exception("The fixture only permits a balanced attachment to the actual source thread");
    }
    attached = enable;
    if (enable) {
      attachments++;
      if (scenario == "deadline-boundary") clock = Deadline;
    } else detachments++;
    return true;
  }

  static bool BringWindowToTop(IntPtr window) {
    if (!attached || window.ToInt64() != Target) throw new Exception("Unexpected target or attachment");
    bringAt = (int)clock;
    foreground = window;
    return true;
  }

  // PRODUCTION_HANDOFF_METHODS

  public static string Run(string name) {
    scenario = name;
    clock = 0;
    foreground = new IntPtr(Source);
    newerForegroundReads = directRequests = attachments = detachments = 0;
    bringAt = -1;
    targetOwner = 20;
    targetVisible = name != "revealed-owner-changed";
    queue = attached = showingTarget = false;
    string step;
    bool focused = FocusFromHotkey(Target, 20, Source, name == "store-expiry" ? 40 : 10, Deadline, out step);
    return string.Join("|", name, focused, step, directRequests, attachments, detachments, bringAt);
  }
}

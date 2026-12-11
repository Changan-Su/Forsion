$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_WORKFLOW -ne 'probe-app-refs-windows' -or $env:GITHUB_JOB -ne 'native-appref') {
  throw 'This disposable test requires the named GitHub-hosted Windows job.'
}
Add-Type -ReferencedAssemblies System, System.Drawing, System.Windows.Forms -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed class RegisterCtrlPairProbe : Form {
  const uint MOD_ALT = 1, MOD_CONTROL = 2, MOD_NOREPEAT = 0x4000;
  const byte LeftControl = 0xa2, RightControl = 0xa3;
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll", SetLastError=true)] static extern bool RegisterHotKey(IntPtr hwnd, int id, uint mods, uint key);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd, int id);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  readonly List<string> events = new List<string>();

  protected override void WndProc(ref Message msg) {
    if (msg.Msg == 0x0312) events.Add("WM_HOTKEY");
    base.WndProc(ref msg);
  }

  static void Key(byte key, byte scan, bool up, bool extended=false) {
    keybd_event(key, scan, (up ? 2u : 0u) | (extended ? 1u : 0u), UIntPtr.Zero);
  }
  static void Control(byte key, bool up) { Key(key, 0x1d, up, key == RightControl); }

  static void Pump() {
    var deadline = System.Diagnostics.Stopwatch.StartNew();
    while (deadline.ElapsedMilliseconds < 230) {
      Application.DoEvents();
      System.Threading.Thread.Sleep(10);
    }
  }

  void Observe(Form fixture, string scenario, Action type) {
    events.Clear();
    if (GetForegroundWindow() != fixture.Handle) throw new InvalidOperationException("The owned text fixture must have foreground.");
    type();
    Pump();
    Console.WriteLine(scenario + " hotkey messages=" + events.Count);
  }

  public static void Measure() {
    using (var receiver = new RegisterCtrlPairProbe())
    using (var fixture = new Form { Text = "Forsion Ctrl-pair probe — owned input fixture", Width = 480, Height = 300 }) {
      fixture.Controls.Add(new TextBox { Dock = DockStyle.Fill, Multiline = true });
      fixture.Show();
      SetForegroundWindow(fixture.Handle);
      Pump();
      foreach (uint code in new uint[] { 0x77, 0x11, LeftControl, RightControl }) {
        bool positive = code == 0x77;
        uint mods = MOD_CONTROL | MOD_NOREPEAT | (positive ? MOD_ALT : 0u);
        bool registered = RegisterHotKey(receiver.Handle, 1, mods, code);
        Console.WriteLine("RegisterHotKey vk=0x" + code.ToString("X2") + " registered=" + registered +
          " error=" + (registered ? 0 : Marshal.GetLastWin32Error()));
        if (!registered) continue;
        try {
          if (positive) {
            receiver.Observe(fixture, "Control+Alt+F8 positive", () => {
              Control(LeftControl,false); Key(0xa4,0x38,false);
              try { Key(0x77,0x42,false); Key(0x77,0x42,true); }
              finally { Key(0xa4,0x38,true); Control(LeftControl,true); }
            });
            if (receiver.events.Count != 1) throw new InvalidOperationException("The conventional hotkey positive control failed.");
            continue;
          }
          foreach (byte first in new byte[] { LeftControl, RightControl }) {
            byte second = first == LeftControl ? RightControl : LeftControl;
            receiver.Observe(fixture, "vk=" + code + " single-" + first, () => { Control(first,false); Control(first,true); });
            receiver.Observe(fixture, "vk=" + code + " pair-" + first + "-" + second, () => {
              Control(first,false);
              try { Pump(); Control(second,false); Control(second,true); }
              finally { Control(first,true); }
            });
          }
        } finally { UnregisterHotKey(receiver.Handle, 1); }
      }
    }
  }
}
'@
[RegisterCtrlPairProbe]::Measure()

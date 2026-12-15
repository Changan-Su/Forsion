param([ValidateSet('fixture','activate','foreground','dictation-hotkey','dictation-escape','dictation-text','dictation-click','capture','styles')] [string]$Action,
  [string]$Window, [int]$X, [int]$Y, [string]$Path, [uint32]$OwnerPid, [long]$ForegroundWindow,
  [ValidateRange(0,6500)][int]$HoldShiftMs)
$ErrorActionPreference='Stop'
$qaScope = "$env:GITHUB_WORKFLOW/$env:GITHUB_JOB/$env:GITHUB_REF_NAME"
$allowedScope = @('probe-windows-plugin-desktop/native-plugin/codex/qa-535-capsule-native', 'probe-app-refs-windows/app-refs/codex/qa-535-capsule-win-v')
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $qaScope -notin $allowedScope -or $env:FORSION_DICTATION_NATIVE_PROBE -ne '1' -or
    ![Environment]::UserInteractive) { throw 'Dictation native input requires the disposable Windows QA session' }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System,System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class MiniNativeInput {
  [StructLayout(LayoutKind.Sequential)] struct Point { public int x,y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int l,t,r,b; }
  [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x,y; public uint data,flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct Keyboard { public ushort key,scan; public uint flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public Mouse mouse; [FieldOffset(0)] public Keyboard keyboard; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Union value; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int n);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point p);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flag);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern uint ReadWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int command);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
  delegate bool EnumWindow(IntPtr h,IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow callback,IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder name,int size);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string name,string title);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,UIntPtr capacity,System.Text.StringBuilder data,uint flags,uint timeout,out UIntPtr result);
  public static IntPtr FindOwnedNotepad(uint ownedPid) {
    IntPtr result=IntPtr.Zero;
    EnumWindows((h,p)=>{uint pid;GetWindowThreadProcessId(h,out pid);if(pid!=ownedPid)return true;
      var name=new System.Text.StringBuilder(128);GetClassName(h,name,name.Capacity);
      if(name.ToString()!="Notepad")return true;result=h;return false;},IntPtr.Zero);
    return result;
  }
  static void Send(uint flags,int x=0,int y=0) {
    var input=new Input{value=new Union{mouse=new Mouse{x=x,y=y,flags=flags}}};
    if(SendInput(1,new[]{input},Marshal.SizeOf(typeof(Input)))!=1) throw new Exception("SendInput refused");
  }
  static void Move(int x,int y) {
    Send(0xE001,(int)(((long)x-GetSystemMetrics(76))*65536+32768)/GetSystemMetrics(78),
      (int)(((long)y-GetSystemMetrics(77))*65536+32768)/GetSystemMetrics(79));
  }
  static Point Resolve(long window,int x,int y) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var h=new IntPtr(window); double scale=GetDpiForWindow(h)/96.0;
    var p=new Point{x=(int)Math.Round(x*scale),y=(int)Math.Round(y*scale)};
    if(!ClientToScreen(h,ref p)) throw new Exception("Owned window origin unavailable");
    return p;
  }
  public static void Activate(long window) {
    ShowWindow(new IntPtr(window),9);
    // Expose the owned fixture's caption before the physical click. Showing
    // Forsion in the main panel may have covered Notepad since the last case.
    if(!SetWindowPos(new IntPtr(window),IntPtr.Zero,0,0,0,0,0x13)) throw new Exception("Cannot expose owned fixture caption");
    var h=new IntPtr(window); Rect r; var origin=Resolve(window,0,0);
    if(!GetWindowRect(h,out r)||origin.y<=r.t) throw new Exception("Expected owned native caption");
    var point=new Point{x=r.l+40,y=r.t+(origin.y-r.t)/2};
    Move(point.x,point.y);System.Threading.Thread.Sleep(100);
    if(GetAncestor(WindowFromPoint(point),2)!=h) throw new Exception("Owned Notepad caption was not under the pointer");
    Send(2);System.Threading.Thread.Sleep(40);Send(4);
    System.Threading.Thread.Sleep(200);
    if(GetForegroundWindow()!=h) throw new Exception("Owned main window did not receive foreground");
  }
  public static bool IsForeground(long window) {return GetForegroundWindow()==new IntPtr(window);}
  static IntPtr RequireOwner(long window,uint expectedPid) {
    var hwnd=new IntPtr(window);
    uint owner;
    GetWindowThreadProcessId(hwnd,out owner);
    if(expectedPid==0||owner!=expectedPid) throw new Exception("Expected the probe-owned window");
    return hwnd;
  }
  public static void ActivateNotepad(long window,uint expectedPid) {
    RequireOwner(window,expectedPid);
    Activate(window);
  }
  public static uint ExtendedStyles(long window,uint expectedPid) {
    return ReadWindowLong(RequireOwner(window,expectedPid),-20);
  }
  static Input Key(ushort key,bool release) {
    return new Input{type=1,value=new Union{keyboard=new Keyboard{key=key,flags=release?2u:0u}}};
  }
  public static long DictationKey(long window,uint expectedPid,bool escape) {
    var hwnd=RequireOwner(window,expectedPid);
    if(GetForegroundWindow()!=hwnd) throw new Exception("Refusing a key outside the owned Notepad foreground");
    var sequence=escape?new[]{Key(0x1b,false),Key(0x1b,true)}:
      new[]{Key(0x12,false),Key(0x10,false),Key(0x20,false),Key(0x20,true),Key(0x10,true),Key(0x12,true)};
    long started=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    int inputSize=Marshal.SizeOf(typeof(Input));
    if(SendInput((uint)sequence.Length,sequence,inputSize)!=(uint)sequence.Length) {
      SendInput(3,new[]{Key(0x20,true),Key(0x10,true),Key(0x12,true)},inputSize);
      throw new Exception("Windows did not accept the full test keystroke");
    }
    return started;
  }
  public static string DictationText(long window,uint expectedPid) {
    var hwnd=RequireOwner(window,expectedPid);
    var edit=FindWindowEx(hwnd,IntPtr.Zero,"Edit",null);
    if(edit==IntPtr.Zero) throw new Exception("Owned Notepad Edit control is unavailable");
    var text=new System.Text.StringBuilder(1024);
    UIntPtr read;
    if(SendMessageTimeout(edit,0x000D,new UIntPtr(1024),text,2,2000,out read)==IntPtr.Zero) throw new Exception("Owned Notepad text did not respond");
    return text.ToString();
  }
  public sealed class ClickTrace {
    public int x,y;
    public long before,whileDown,afterUp,afterInput;
  }
  public static ClickTrace DictationClick(long window,uint expectedPid,long foreground,int x,int y,int heldMs) {
    var hwnd=RequireOwner(window,expectedPid);
    var p=Resolve(window,x,y);
    Move(p.x,p.y);
    Thread.Sleep(100);
    if(!IsForeground(foreground)||GetAncestor(WindowFromPoint(p),2)!=hwnd) throw new Exception("Refusing a click outside the owned capsule with Notepad foreground");
    var trace=new ClickTrace{x=p.x,y=p.y,before=GetForegroundWindow().ToInt64()};
    Action click=()=>{
      Send(2);
      try {
        Thread.Sleep(36);
        trace.whileDown=GetForegroundWindow().ToInt64();
      } finally { Send(4); }
      Thread.Sleep(40);
      trace.afterUp=GetForegroundWindow().ToInt64();
    };
    if(heldMs==0) { click();trace.afterInput=GetForegroundWindow().ToInt64();return trace; }
    int size=Marshal.SizeOf(typeof(Input));
    if(SendInput(1,new[]{Key(0x10,false)},size)!=1) throw new Exception("Windows did not accept owned Shift down");
    try {
      Thread.Sleep(40);
      if((GetAsyncKeyState(0x10)&0x8000)==0) throw new Exception("Shift did not become held");
      click();
      Thread.Sleep(heldMs);
      if((GetAsyncKeyState(0x10)&0x8000)==0) throw new Exception("Shift did not stay held");
    } finally {
      if(SendInput(1,new[]{Key(0x10,true)},size)!=1) throw new Exception("Windows did not accept owned Shift release");
    }
    trace.afterInput=GetForegroundWindow().ToInt64();
    return trace;
  }
}
'@
if ($Action -eq 'fixture') {
  $fixture=Start-Process -FilePath (Join-Path $env:WINDIR 'System32/notepad.exe') -WindowStyle Hidden -PassThru
  for($i=0;$i -lt 60;$i++) {
    $fixtureWindow=[MiniNativeInput]::FindOwnedNotepad($fixture.Id)
    if($fixtureWindow -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 100
  }
  if($fixtureWindow -eq [IntPtr]::Zero) { throw 'Owned Notepad fixture window missing' }
  [void][MiniNativeInput]::ShowWindow($fixtureWindow,9)
  @{pid=$fixture.Id;hwnd=$fixtureWindow.ToInt64().ToString()} | ConvertTo-Json -Compress
  exit
}
if ($Action -eq 'activate') { [MiniNativeInput]::ActivateNotepad([long]$Window,$OwnerPid) }
if ($Action -eq 'styles') { [MiniNativeInput]::ExtendedStyles([long]$Window,$OwnerPid) }
if ($Action -eq 'foreground') { [MiniNativeInput]::IsForeground([long]::Parse($Window)) }
if ($Action -in 'dictation-hotkey','dictation-escape') {
  [MiniNativeInput]::DictationKey([long]$Window,$OwnerPid,($Action -eq 'dictation-escape'))
}
if ($Action -eq 'dictation-text') { [MiniNativeInput]::DictationText([long]$Window,$OwnerPid) }
if ($Action -eq 'dictation-click') {
    [MiniNativeInput]::DictationClick([long]$Window,$OwnerPid,$ForegroundWindow,$X,$Y,$HoldShiftMs) | ConvertTo-Json -Compress
}
if ($Action -eq 'capture') {
  $r=[System.Windows.Forms.SystemInformation]::VirtualScreen
  $b=[System.Drawing.Bitmap]::new($r.Width,$r.Height)
  try {
    $g=[System.Drawing.Graphics]::FromImage($b)
    try {$g.CopyFromScreen($r.Left,$r.Top,0,0,$b.Size)} finally {$g.Dispose()}
    $b.Save($Path,[System.Drawing.Imaging.ImageFormat]::Png)
  } finally {$b.Dispose()}
}

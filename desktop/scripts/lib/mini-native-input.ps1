param([ValidateSet('drag','move-resize','activate','capture','fixture','click','hover','hotkey','foreground')] [string]$Action,
  [string]$Window, [int]$X, [int]$Y, [int]$Dx, [int]$Dy, [string]$Path, [string]$FrameDir, [string]$BackdropWindow,
  [int]$TitleX, [int]$TitleY, [int]$TitleDx, [int]$TitleDy, [int]$AnchorX, [int]$AnchorY, [int]$AreaRight,
  [ValidateRange(20,500)][int]$HoverMs=100, [switch]$VisibleRegion, [switch]$VerifyHandoff, [switch]$QuickResize)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Native input is restricted to a dedicated GitHub runner' }
$mini = $env:GITHUB_WORKFLOW -eq 'probe-windows-mini-native' -and $env:GITHUB_JOB -eq 'native-mini'
$plugin = $env:GITHUB_WORKFLOW -eq 'probe-windows-plugin-desktop' -and $env:GITHUB_JOB -eq 'native-plugin'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !($mini -or $plugin) -or ![Environment]::UserInteractive) {
  throw 'Native input requires a dedicated interactive GitHub-hosted job'
}
if ($FrameDir) {
  if (!$env:RUNNER_TEMP -or !$BackdropWindow) { throw 'RUNNER_TEMP and the owned backdrop are required to record frames' }
  $tempRoot = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'
  $FrameDir = [IO.Path]::GetFullPath($FrameDir)
  if (!$FrameDir.StartsWith($tempRoot,[StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $FrameDir)) {
    throw 'Frames need a fresh directory under RUNNER_TEMP'
  }
}
if ($QuickResize -and (!$mini -or !$VerifyHandoff -or !$FrameDir)) { throw 'Quick resize needs the Mini compositor fixture' }
if ($Action -eq 'move-resize' -and (!$mini -or !$VisibleRegion -or !$VerifyHandoff -or !$FrameDir -or $TitleDx -eq 0)) {
  throw 'The chained title and edge drag requires the dedicated Mini compositor fixture'
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System,System.Drawing,System.Windows.Forms -TypeDefinition @'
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
  [StructLayout(LayoutKind.Sequential)] struct GuiThreadInfo {
    public uint size,flags;
    public IntPtr active,focus,capture,menuOwner,moveSize,caret;
    public Rect caretRect;
  }
  [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x,y; public uint data,flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public Mouse mouse; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Union value; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int n);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point p);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern int GetWindowRgnBox(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window,uint message,IntPtr wParam,
    IntPtr lParam,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flag);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref GuiThreadInfo info);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint command);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int command);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
  delegate bool EnumWindow(IntPtr h,IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow callback,IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder name,int size);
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
    Move(r.l+40,r.t+(origin.y-r.t)/2);System.Threading.Thread.Sleep(100);
    Send(2);System.Threading.Thread.Sleep(40);Send(4);
    System.Threading.Thread.Sleep(200);
    if(GetForegroundWindow()!=h) throw new Exception("Owned main window did not receive foreground");
  }
  public sealed class Frame {
    public string phase,phaseAfter;
    public int timeMs,durationMs,x,y,width,height,clientX,clientY,clientWidth,clientHeight,nextClientWidth,nextClientHeight,cursorX,cursorY,roundedCorners,filledSides,lightInterior,leftHeaderInk,rightHeaderInk;
    public bool stableGeometry,clearBackdrop,coverMatchesCard;
    public long coverHwnd,foreground,hitOwner,hitOwnerAgain;
    public long hitOwnerReadNs,hitOwnerAgainReadNs;
    public int hitX,hitY;
    public GeometryRead beforeCapture,afterCapture;
    public long coverCenterReadNs,coverCenterHit;
    public int coverCenterX,coverCenterY;
  }
  public sealed class GeometryRead {
    public long clientReadNs,originReadNs,regionReadNs,windowReadNs;
    public int regionKind,regionLeft,regionTop,regionRight,regionBottom,windowLeft,windowTop,windowRight,windowBottom;
  }
  static long TimestampNs() { return (long)(Stopwatch.GetTimestamp() * (1000000000.0 / Stopwatch.Frequency)); }
  static bool Light(Color pixel) { return pixel.R > 160 && pixel.G > 160 && pixel.B > 160; }
  static int LightInset(Bitmap bitmap,int x,int y,int dx,int dy) {
    for(int i=0;i<24;i++) if(Light(bitmap.GetPixel(x+i*dx,y+i*dy))) return i;
    return 24;
  }
  static bool Rounded(Bitmap bitmap,int x,int y,int dx,int dy) {
    int upper=LightInset(bitmap,x,y+2*dy,dx,0), lower=LightInset(bitmap,x,y+8*dy,dx,0);
    int outer=LightInset(bitmap,x+2*dx,y,0,dy), inner=LightInset(bitmap,x+8*dx,y,0,dy);
    return upper>=3 && upper-lower>=2 && lower<=5 && outer>=3 && outer-inner>=2 && inner<=5;
  }
  static int FilledSides(Bitmap bitmap) {
    int left=0,right=0,top=0,bottom=0;
    for(int i=3;i<=7;i++) {
      int x=bitmap.Width*i/10,y=bitmap.Height*i/10;
      if(Light(bitmap.GetPixel(3,y))) left++;
      if(Light(bitmap.GetPixel(bitmap.Width-4,y))) right++;
      if(Light(bitmap.GetPixel(x,3))) top++;
      if(Light(bitmap.GetPixel(x,bitmap.Height-4))) bottom++;
    }
    return (left>=4?1:0)+(right>=4?1:0)+(top>=4?1:0)+(bottom>=4?1:0);
  }
  static int HeaderInk(Bitmap card,int left,int right) {
    int count=0;
    for(int y=14;y<36;y++) for(int x=left;x<right;x++) {
      var pixel=card.GetPixel(x,y);
      if(pixel.R<150 && pixel.G<150 && pixel.B<150) count++;
    }
    return count;
  }
  static Rectangle VisibleBounds(IntPtr window,Point origin,Rect client,bool useRegion,GeometryRead trace) {
    var clientBounds=new Rectangle(origin.x,origin.y,client.r,client.b);
    if(!useRegion) return clientBounds;
    Rect region,windowRect;
    var regionKind=GetWindowRgnBox(window,out region);
    if(trace!=null) {
      trace.regionReadNs=TimestampNs(); trace.regionKind=regionKind;
      trace.regionLeft=region.l; trace.regionTop=region.t; trace.regionRight=region.r; trace.regionBottom=region.b;
    }
    if(regionKind<2) return clientBounds;
    if(!GetWindowRect(window,out windowRect)) throw new Exception("Cannot measure the owned Mini input region");
    if(trace!=null) {
      trace.windowReadNs=TimestampNs();
      trace.windowLeft=windowRect.l; trace.windowTop=windowRect.t; trace.windowRight=windowRect.r; trace.windowBottom=windowRect.b;
    }
    var crop=new Rectangle(windowRect.l+region.l,windowRect.t+region.t,region.r-region.l,region.b-region.t);
    // Position, client rect and region are separate Win32 reads. A handoff can
    // interleave with them; mark that sample unstable instead of mixing them.
    return clientBounds.Contains(crop)?crop:Rectangle.Empty;
  }
  static IntPtr VisibleOwnedCoverAbove(IntPtr mini) {
    for(var candidate=GetWindow(mini,3); candidate!=IntPtr.Zero; candidate=GetWindow(candidate,3)) {
      if(GetWindow(candidate,4)==mini && IsWindowVisible(candidate)) return candidate;
    }
    return IntPtr.Zero;
  }
  static Rectangle CoverBounds(IntPtr cover) {
    if(cover==IntPtr.Zero) return Rectangle.Empty;
    Rect size; Point position=new Point();
    if(!GetClientRect(cover,out size)||!ClientToScreen(cover,ref position)) return Rectangle.Empty;
    return new Rectangle(position.x,position.y,size.r,size.b);
  }
  static Frame Sample(long window,Rectangle backdrop,string phase,int time,bool useRegion,bool verifyHandoff,
                      Point? hitAnchor,out Bitmap image) {
    var hwnd=new IntPtr(window); Rect client; Point pointer;
    var beforeCapture=verifyHandoff?new GeometryRead():null;
    if(!GetClientRect(hwnd,out client)||client.r<=0||client.b<=0) throw new Exception("Cannot sample the owned card");
    if(beforeCapture!=null) beforeCapture.clientReadNs=TimestampNs();
    if(!GetCursorPos(out pointer)) throw new Exception("Cannot sample the pointer");
    var origin=Resolve(window,0,0);
    if(beforeCapture!=null) beforeCapture.originReadNs=TimestampNs();
    var nativeCard=VisibleBounds(hwnd,origin,client,useRegion,beforeCapture);
    var validGeometry=!nativeCard.IsEmpty;
    if(!validGeometry) {
      nativeCard=new Rectangle(origin.x,origin.y,client.r,client.b);
      // During a viewport transition the native region and client bounds may
      // be from different frames. Keep the independent hit probe and record
      // only a clipped crop for diagnostics. This frame is still unstable.
      if(hitAnchor.HasValue) nativeCard=Rectangle.Intersect(nativeCard,backdrop);
    }
    var coverBefore=verifyHandoff?VisibleOwnedCoverAbove(hwnd):IntPtr.Zero;
    var coverRect=CoverBounds(coverBefore);
    var card=coverRect.IsEmpty?nativeCard:coverRect;
    var frame=new Frame{phase=phase,timeMs=time,x=card.X,y=card.Y,width=card.Width,height=card.Height,
      clientX=origin.x,clientY=origin.y,clientWidth=client.r,clientHeight=client.b,cursorX=pointer.x,cursorY=pointer.y,beforeCapture=beforeCapture};
    if(!backdrop.Contains(card)) throw new Exception("The capture escaped the owned backdrop");
    // The cover shows the complete card even when the owner uses a smaller
    // region. Inspect the owner's extent too, since a stray frame can escape it.
    var clip=Rectangle.Intersect(Rectangle.Inflate(Rectangle.Union(card,nativeCard),6,6),backdrop);
    var bitmap=new Bitmap(clip.Width,clip.Height);
    try {
      using(var graphics=Graphics.FromImage(bitmap)) graphics.CopyFromScreen(clip.X,clip.Y,0,0,bitmap.Size);
      var afterCapture=verifyHandoff?new GeometryRead():null;
      Rect next; var nextOrigin=Resolve(window,0,0);
      if(afterCapture!=null) afterCapture.originReadNs=TimestampNs();
      var haveNext=GetClientRect(hwnd,out next);
      if(afterCapture!=null) afterCapture.clientReadNs=TimestampNs();
      var nextCard=haveNext?VisibleBounds(hwnd,nextOrigin,next,useRegion,afterCapture):Rectangle.Empty;
      frame.afterCapture=afterCapture;
      frame.nextClientWidth=next.r; frame.nextClientHeight=next.b;
      frame.stableGeometry=validGeometry&&haveNext&&next.r==client.r&&next.b==client.b&&
        nextOrigin.x==origin.x&&nextOrigin.y==origin.y&&
        nextCard==nativeCard;
      if(verifyHandoff) {
        var coverAfter=VisibleOwnedCoverAbove(hwnd);
        frame.coverHwnd=coverAfter.ToInt64();
        var expandedCover=Rectangle.Inflate(coverRect,2,2);
        frame.coverMatchesCard=validGeometry&&!coverRect.IsEmpty&&coverBefore==coverAfter&&CoverBounds(coverAfter)==coverRect&&
          expandedCover.Contains(nativeCard)&&expandedCover.Contains(nextCard)&&!nextCard.IsEmpty;
        frame.stableGeometry=frame.stableGeometry&&coverBefore==coverAfter;
        frame.foreground=GetForegroundWindow().ToInt64();
        var center=hitAnchor??new Point{x=card.X+card.Width/2,y=card.Y+card.Height/2};
        frame.hitX=center.x; frame.hitY=center.y;
        frame.hitOwner=GetAncestor(WindowFromPoint(center),2).ToInt64();
        frame.hitOwnerReadNs=TimestampNs();
        frame.hitOwnerAgain=GetAncestor(WindowFromPoint(center),2).ToInt64();
        frame.hitOwnerAgainReadNs=TimestampNs();
        Rect coverSize; var coverOrigin=new Point();
        if(coverAfter!=IntPtr.Zero&&GetClientRect(coverAfter,out coverSize)&&ClientToScreen(coverAfter,ref coverOrigin)) {
          coverOrigin.x+=coverSize.r/2; coverOrigin.y+=coverSize.b/2;
          frame.coverCenterX=coverOrigin.x; frame.coverCenterY=coverOrigin.y;
          frame.coverCenterHit=GetAncestor(WindowFromPoint(coverOrigin),2).ToInt64();
          frame.coverCenterReadNs=TimestampNs();
        }
      }
      card.Offset(-clip.X,-clip.Y);
      frame.clearBackdrop=true;
      for(int y=0;y<bitmap.Height&&frame.clearBackdrop;y++) {
        bool acrossCard=y>=card.Top&&y<card.Bottom;
        for(int x=0;x<bitmap.Width;x++) {
          if(acrossCard&&x==card.Left) x=card.Right;
          if(x<bitmap.Width&&Light(bitmap.GetPixel(x,y))) { frame.clearBackdrop=false; break; }
        }
      }
      using(var clientImage=bitmap.Clone(card,bitmap.PixelFormat)) {
        foreach(int dx in new[]{1,-1})
          foreach(int dy in new[]{1,-1})
            if(Rounded(clientImage,dx==1?0:frame.width-1,dy==1?0:frame.height-1,dx,dy)) frame.roundedCorners++;
        frame.filledSides=FilledSides(clientImage);
        // ToDo's two fixed top capsules supply dark icon/text pixels. This
        // catches a translated renderer even when the rounded crop is filled.
        if(frame.width>=180 && frame.height>=36) {
          frame.leftHeaderInk=HeaderInk(clientImage,14,97);
          frame.rightHeaderInk=HeaderInk(clientImage,frame.width-96,frame.width-13);
        }
        foreach(int x in new[]{frame.width/4,frame.width/3,frame.width/2,2*frame.width/3,3*frame.width/4})
          foreach(int y in new[]{frame.height/4,frame.height/3,frame.height/2,2*frame.height/3,3*frame.height/4})
            if(Light(clientImage.GetPixel(x,y))) frame.lightInterior++;
      }
    } catch { bitmap.Dispose(); throw; }
    image=bitmap;
    return frame;
  }
  sealed class Recorder {
    readonly long window;
    readonly Rectangle backdrop;
    readonly string frameDir;
    readonly bool useRegion;
    readonly bool verifyHandoff;
    readonly Point? hitAnchor;
    readonly Thread thread;
    readonly List<Frame> frames=new List<Frame>();
    readonly List<Bitmap> images=new List<Bitmap>();
    volatile bool stop;
    public volatile string phase="before";
    Exception failure;
    public Recorder(long window,long backdropWindow,string frameDir,bool useRegion,bool verifyHandoff,Point? hitAnchor) {
      this.window=window; this.frameDir=frameDir; this.useRegion=useRegion; this.verifyHandoff=verifyHandoff; this.hitAnchor=hitAnchor;
      Rect size; uint owner,backdropOwner;
      GetWindowThreadProcessId(new IntPtr(window),out owner);
      GetWindowThreadProcessId(new IntPtr(backdropWindow),out backdropOwner);
      if(owner==0||owner!=backdropOwner||window==backdropWindow||!GetClientRect(new IntPtr(backdropWindow),out size))
        throw new Exception("The capture requires an owned backdrop for the Mini");
      var origin=Resolve(backdropWindow,0,0);
      backdrop=new Rectangle(origin.x,origin.y,size.r,size.b);
      Directory.CreateDirectory(frameDir);
      thread=new Thread(Capture) { IsBackground=true };
      thread.Start();
    }
    void Capture() {
      var watch=Stopwatch.StartNew();
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      try {
        while(!stop && frames.Count<260) {
          int start=(int)watch.ElapsedMilliseconds;
          Bitmap image;
          var sample=Sample(window,backdrop,phase,start,useRegion,verifyHandoff,hitAnchor,out image);
          sample.phaseAfter=phase;
          sample.durationMs=(int)watch.ElapsedMilliseconds-start;
          frames.Add(sample);
          images.Add(image);
          int delay=16-(int)watch.ElapsedMilliseconds+start;
          if(delay>0) Thread.Sleep(delay);
        }
      } catch(Exception error) { failure=error; }
    }
    public Frame[] Finish() {
      stop=true;
      if(!thread.Join(2000)) throw new Exception("Mini compositor capture could not stop");
      try {
        if(failure!=null) throw failure;
        for(int i=0;i<frames.Count;i++) images[i].Save(Path.Combine(frameDir,i.ToString("000")+"-"+frames[i].phase+".png"),ImageFormat.Png);
        return frames.ToArray();
      } finally { foreach(var image in images) image.Dispose(); }
    }
  }
  static void RequireMiniAtPointer(long window) {
    Point actual;
    if(!GetCursorPos(out actual)||GetAncestor(WindowFromPoint(actual),2)!=new IntPtr(window))
      throw new Exception("Mouse down must hit the owned Mini window");
  }
  public static Frame[] Drag(long window,int x,int y,int dx,int dy,string frameDir,long backdrop,
                              bool useRegion,bool verifyHandoff,bool quickResize,Action onDown=null,int[] anchor=null) {
    var start=Resolve(window,x,y); var end=Resolve(window,x+dx,y+dy);
    Point? hitAnchor=anchor==null?(Point?)null:Resolve(window,anchor[0],anchor[1]);
    return DragAtScreen(window,start,end,frameDir,backdrop,useRegion,verifyHandoff,quickResize,onDown,hitAnchor,false);
  }
  static Frame[] DragAtScreen(long window,Point start,Point end,string frameDir,long backdrop,
                             bool useRegion,bool verifyHandoff,bool quickResize,Action onDown,Point? hitAnchor,
                             bool recordBeforeHover) {
    Recorder recorder=null;
    Frame[] frames=null;
    try {
      if(recordBeforeHover) recorder=new Recorder(window,backdrop,frameDir,useRegion,verifyHandoff,hitAnchor);
      Move(start.x,start.y);
      Thread.Sleep(120);
      RequireMiniAtPointer(window);
      if(recorder==null&&!String.IsNullOrWhiteSpace(frameDir))
        recorder=new Recorder(window,backdrop,frameDir,useRegion,verifyHandoff,hitAnchor);
      if(recorder!=null) Thread.Sleep(160);
      RequireMiniAtPointer(window);
      Send(2);
      try {
        if(onDown!=null) onDown();
        Thread.Sleep(quickResize?5:150);
        if(recorder!=null) recorder.phase="drag";
        int steps=quickResize?5:recorder==null?24:40;
        for(int i=1;i<=steps;i++) {
          Move(start.x+(end.x-start.x)*i/steps,start.y+(end.y-start.y)*i/steps);
          Thread.Sleep(quickResize?12:25);
          // Keep the fast native moves and give the independent recorder
          // time at several distinct intermediate rects before the next burst.
          if(recorder!=null && !quickResize && i<steps && i%4==0) Thread.Sleep(220);
        }
        if(!quickResize) Thread.Sleep(150);
        if(recorder!=null && !quickResize) {
          recorder.phase="clamped";
          for(int i=0;i<12;i++) {
            int wiggle=i%2==0 ? -6 : 6;
            Move(end.x+wiggle,end.y+wiggle);
            Thread.Sleep(35);
          }
          Move(end.x,end.y);
          Thread.Sleep(50);
        }
      } finally { Send(4); }
      if(recorder!=null) { recorder.phase="released"; Thread.Sleep(quickResize?650:verifyHandoff?420:200); }
    } finally { if(recorder!=null) frames=recorder.Finish(); }
    return frames??new Frame[0];
  }
  public sealed class MoveResizeResult {
    public int beforeTitleX,beforeTitleY,afterTitleX,afterTitleY,backingRight,translatedBackingRight,
      eastStartX,eastEndX,eastY,eastDx,targetWidth,titleHit,anchorX,anchorY;
    public long titleSettledUtcMs,edgeDownUtcMs,anchorOwner;
    public long titleReleasedNs,titleSettledNs,edgeDownNs;
    public TitleSample titleBefore,titleAfter;
    public TitleSample[] titleSamples;
    public Frame[] frames;
  }
  public sealed class TitleSample {
    public long readNs,utcMs,foreground,moveSize;
    public int x,y,width,height,left,top,right,bottom;
    public int cardX,cardY,cardWidth,cardHeight;
    public uint flags;
    public bool leftDown;
    public bool SameGeometry(TitleSample other) {
      return other!=null&&x==other.x&&y==other.y&&width==other.width&&height==other.height&&
        left==other.left&&top==other.top&&right==other.right&&bottom==other.bottom&&
        cardX==other.cardX&&cardY==other.cardY&&cardWidth==other.cardWidth&&cardHeight==other.cardHeight;
    }
  }
  static TitleSample ReadTitle(long window,uint thread,uint ownedPid) {
    var h=new IntPtr(window);
    uint owner;
    if(GetWindowThreadProcessId(h,out owner)!=thread||owner!=ownedPid||!IsWindowVisible(h))
      throw new Exception("The expected Mini identity changed after the title input");
    var origin=Resolve(window,0,0);
    Rect client,outer;
    if(!GetClientRect(h,out client)||!GetWindowRect(h,out outer))
      throw new Exception("Cannot read the moved Mini's native geometry");
    var gui=new GuiThreadInfo{size=(uint)Marshal.SizeOf(typeof(GuiThreadInfo))};
    if(!GetGUIThreadInfo(thread,ref gui)) throw new Exception("Cannot read the owned Mini GUI thread");
    var card=VisibleBounds(h,origin,client,true,null);
    return new TitleSample{readNs=TimestampNs(),utcMs=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
      x=origin.x,y=origin.y,width=client.r,height=client.b,cardX=card.X,cardY=card.Y,cardWidth=card.Width,cardHeight=card.Height,
      left=outer.l,top=outer.t,right=outer.r,bottom=outer.b,foreground=GetForegroundWindow().ToInt64(),
      flags=gui.flags,moveSize=gui.moveSize.ToInt64(),leftDown=(GetAsyncKeyState(1)&0x8000)!=0};
  }
  static void SaveSettledTitle(string frameDir) {
    var display=System.Windows.Forms.SystemInformation.VirtualScreen;
    using(var bitmap=new Bitmap(display.Width,display.Height)) {
      using(var graphic=Graphics.FromImage(bitmap)) graphic.CopyFromScreen(display.X,display.Y,0,0,bitmap.Size);
      bitmap.Save(frameDir+".title-settled.png",ImageFormat.Png);
    }
  }
  public static MoveResizeResult MoveResize(long window,int titleX,int titleY,int titleDx,int titleDy,
                                             int x,int y,int areaRight,int anchorX,int anchorY,string frameDir,long backdrop) {
    uint ownedPid,backdropPid;
    uint thread=GetWindowThreadProcessId(new IntPtr(window),out ownedPid);
    GetWindowThreadProcessId(new IntPtr(backdrop),out backdropPid);
    if(thread==0||window==backdrop||ownedPid==0||ownedPid!=backdropPid||GetDpiForWindow(new IntPtr(window))!=96)
      throw new Exception("The Mini and test backdrop must belong to the same isolated app");
    var before=ReadTitle(window,thread,ownedPid);
    if(before.cardWidth<=0||before.cardHeight<=0||before.x+x<before.cardX+before.cardWidth-5||
       before.x+x>=before.cardX+before.cardWidth)
      throw new Exception("The initial east grip does not agree with the native card region");
    var title=Resolve(window,titleX,titleY);
    IntPtr probe;
    int titleHit=SendMessageTimeout(new IntPtr(window),0x84,IntPtr.Zero,
      new IntPtr(unchecked((title.y&0xffff)<<16 | (title.x&0xffff))),2,250,out probe)==IntPtr.Zero ? -1 : probe.ToInt32();
    if(titleHit!=2) throw new Exception("The starting title point did not return HTCAPTION: "+titleHit);
    Drag(window,titleX,titleY,titleDx,titleDy,null,0,false,false,false);
    long titleReleasedNs=TimestampNs();
    var titleSamples=new List<TitleSample>();
    TitleSample after=null,previous=null;
    int consecutive=0;
    var wait=Stopwatch.StartNew();
    do {
      after=ReadTitle(window,thread,ownedPid);
      titleSamples.Add(after);
      bool translated=Math.Abs(after.cardX-before.cardX-titleDx)<=9&&Math.Abs(after.cardY-before.cardY-titleDy)<=9&&
        after.cardWidth==before.cardWidth&&after.cardHeight==before.cardHeight&&
        after.width==before.width&&after.height==before.height;
      bool released=after.foreground==window&&!after.leftDown&&after.moveSize==0&&(after.flags&2)==0;
      consecutive=translated&&released?(after.SameGeometry(previous)?consecutive+1:1):0;
      if(consecutive>=3) break;
      previous=after;
      Thread.Sleep(14);
    } while(wait.ElapsedMilliseconds<1250);
    if(consecutive<3)
      throw new Exception("No stable released Mini viewport after the title drag: "+before.x+","+before.y+" -> "+
        after.x+","+after.y+"; card "+before.cardX+","+before.cardY+" -> "+after.cardX+","+after.cardY+
        "; requested "+titleDx+","+titleDy+"; client "+after.width+"x"+after.height+
        "; foreground "+after.foreground+"; move-loop HWND "+after.moveSize+"; flags "+after.flags);
    int movedX=after.cardX-before.cardX;
    int movedY=after.cardY-before.cardY;
    // Capture screen points once. The product can rebase its native origin
    // without moving either the logical grip or the observer's hit anchor.
    var anchor=new Point{x=before.x+anchorX+movedX,y=before.y+anchorY+movedY};
    var edgeStart=new Point{x=before.x+x+movedX,y=before.y+y+movedY};
    long anchorOwner=GetAncestor(WindowFromPoint(anchor),2).ToInt64();
    if(anchorOwner!=window) throw new Exception("The moved card's independent center hit did not belong to the Mini");
    int backingRight=after.x+after.width;
    int translatedBackingRight=before.x+before.width+(after.cardX-before.cardX);
    int targetWidth=Math.Min(620,areaRight-after.cardX-24);
    int eastDx=targetWidth-after.cardWidth;
    int eastEndX=edgeStart.x+eastDx;
    if(eastDx<80||eastEndX<=translatedBackingRight+20||eastEndX>=areaRight)
      throw new Exception("The proposed east gesture would not cover the former translated viewport boundary");
    var result=new MoveResizeResult{beforeTitleX=before.x,beforeTitleY=before.y,
      afterTitleX=after.x,afterTitleY=after.y,titleReleasedNs=titleReleasedNs,titleSettledNs=after.readNs,
      titleSettledUtcMs=after.utcMs,anchorOwner=anchorOwner,titleBefore=before,titleAfter=after,
      backingRight=backingRight,translatedBackingRight=translatedBackingRight,eastStartX=edgeStart.x,eastEndX=eastEndX,eastY=edgeStart.y,
      anchorX=anchor.x,anchorY=anchor.y,eastDx=eastDx,
      targetWidth=targetWidth,titleHit=titleHit,titleSamples=titleSamples.ToArray()};
    SaveSettledTitle(frameDir);
    result.frames=DragAtScreen(window,edgeStart,new Point{x=eastEndX,y=edgeStart.y},frameDir,backdrop,true,true,false,
                       ()=>{result.edgeDownNs=TimestampNs();result.edgeDownUtcMs=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();},
                       anchor,true);
    return result;
  }
  public static void Click(long window,int x,int y,int hoverMs) {
    var p=Resolve(window,x,y);Move(p.x,p.y);System.Threading.Thread.Sleep(hoverMs);
    Send(2);System.Threading.Thread.Sleep(40);Send(4);
  }
  public static void Hover(long window,int x,int y) {
    var point=Resolve(window,x,y);
    Move(point.x,point.y);
  }
  public static bool IsForeground(long window) {return GetForegroundWindow()==new IntPtr(window);}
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
if ($Action -eq 'activate') { [MiniNativeInput]::Activate([long]::Parse($Window)) }
if ($Action -eq 'drag') {
  $frames=[MiniNativeInput]::Drag([long]::Parse($Window),$X,$Y,$Dx,$Dy,$FrameDir,[long]$BackdropWindow,$VisibleRegion.IsPresent,$VerifyHandoff.IsPresent,$QuickResize.IsPresent,$null,$null)
  if ($FrameDir) { ConvertTo-Json -Compress -Depth 3 -InputObject @($frames) }
}
if ($Action -eq 'move-resize') {
  $trace=[MiniNativeInput]::MoveResize([long]::Parse($Window),$TitleX,$TitleY,$TitleDx,$TitleDy,$X,$Y,$AreaRight,$AnchorX,$AnchorY,$FrameDir,[long]$BackdropWindow)
  ConvertTo-Json -Compress -Depth 5 -InputObject $trace
}
if ($Action -eq 'click') { [MiniNativeInput]::Click([long]::Parse($Window),$X,$Y,$HoverMs) }
if ($Action -eq 'hover') { [MiniNativeInput]::Hover([long]::Parse($Window),$X,$Y) }
if ($Action -eq 'foreground') { [MiniNativeInput]::IsForeground([long]::Parse($Window)) }
if ($Action -eq 'hotkey') {
  [MiniNativeInput]::Activate([long]::Parse($Window))
  [System.Windows.Forms.SendKeys]::SendWait('^+m')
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

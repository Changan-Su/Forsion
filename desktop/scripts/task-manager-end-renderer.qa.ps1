param(
    [ValidateRange(1,2147483647)][int]$RendererId,
    [ValidateRange(1,2147483647)][int]$OwnerId,
    [Parameter(Mandatory)][string]$AppExe,
    [switch]$CaptureOnly,
    [switch]$VerifyVisualEnd,
    [string]$PictureDir
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_REF -ne 'refs/heads/codex/qa-787-task-manager' -or !$env:RUNNER_TEMP) {
    throw 'Task Manager probe is restricted to the isolated hosted QA run.'
}
$runnerRoot = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'
$AppExe = [IO.Path]::GetFullPath($AppExe)
if (!$AppExe.StartsWith($runnerRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The disposable renderer executable must be inside RUNNER_TEMP.'
}
$sessionId = (Get-Process -Id $PID).SessionId
if ($sessionId -eq 0) { throw 'The hosted runner is attached to session 0.' }
if ($CaptureOnly -or $VerifyVisualEnd) {
    if ($env:ImageOS -notlike 'win25*') {
        throw 'Task Manager capture is restricted to the hosted Server 2025 image.'
    }
    $expected = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $PSScriptRoot) 'outputs/app-refs-windows/taskmgr-screens'))
    if (!$PictureDir -or [IO.Path]::GetFullPath($PictureDir) -ne $expected -or ![IO.Directory]::Exists($expected)) {
        throw 'The existing capture directory must be exactly the workflow artifact directory.'
    }
    $PictureDir = $expected
}
Write-Output "RUNNER interactive-object session=$sessionId"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$all = [System.Windows.Automation.Condition]::TrueCondition
$invoke = [System.Windows.Automation.InvokePattern]::Pattern
$select = [System.Windows.Automation.SelectionItemPattern]::Pattern
$value = [System.Windows.Automation.ValuePattern]::Pattern
$selection = [System.Windows.Automation.SelectionPattern]::Pattern
$scrollItem = [System.Windows.Automation.ScrollItemPattern]::Pattern
$scroll = [System.Windows.Automation.ScrollPattern]::Pattern
$controlType = [System.Windows.Automation.ControlType]
Add-Type -ReferencedAssemblies System,System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public static class TaskManagerProbeNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);

    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);

    public static bool IsOwnedForeground(IntPtr hwnd, uint pid) {
        return OwnsVisibleWindow(hwnd, pid) && GetForegroundWindow() == hwnd;
    }
    public static bool IsOwnedForegroundDialog(IntPtr dialog, IntPtr root, uint pid) {
        uint actual;
        return dialog != IntPtr.Zero && dialog != root && GetForegroundWindow() == dialog &&
            GetAncestor(dialog, 3) == root && GetWindowThreadProcessId(dialog, out actual) != 0 && actual == pid;
    }

    public static bool ClientPoint(IntPtr hwnd, uint pid, int x, int y, out Point point) {
        point = new Point { X = x, Y = y };
        Rect size;
        if (!IsOwnedForeground(hwnd, pid) || !GetClientRect(hwnd, out size) ||
            x < 0 || x >= size.Right || y < 0 || y >= size.Bottom || !ClientToScreen(hwnd, ref point)) return false;
        IntPtr actual = WindowFromPoint(point);
        return actual != IntPtr.Zero && GetAncestor(actual, 2) == hwnd;
    }

    public static bool ClickClientPoint(IntPtr hwnd, uint pid, int x, int y) {
        Point previous, current;
        if (!ClientPoint(hwnd, pid, x, y, out previous) || !SetCursorPos(previous.X, previous.Y) ||
            !ClientPoint(hwnd, pid, x, y, out current) || previous.X != current.X || previous.Y != current.Y) return false;
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
        return true;
    }

    public static bool SelectClientPoint(IntPtr hwnd, uint pid, int x, int y, int leaveX, int leaveY) {
        Point leave;
        return ClientPoint(hwnd, pid, leaveX, leaveY, out leave) && ClickClientPoint(hwnd, pid, x, y) &&
            ClientPoint(hwnd, pid, leaveX, leaveY, out leave) && SetCursorPos(leave.X, leave.Y);
    }

    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    public static string DescribeWindow(IntPtr hwnd) {
        uint owner;
        GetWindowThreadProcessId(hwnd, out owner);
        var className = new StringBuilder(96);
        GetClassName(hwnd, className, className.Capacity);
        return String.Format("hwnd={0}; pid={1}; class={2}; ownerRoot={3}",
            hwnd.ToInt64(), owner, className, GetAncestor(hwnd, 3).ToInt64());
    }

    static int PixelDifference(Bitmap before, Bitmap after, int x, int y) {
        var a = before.GetPixel(x, y);
        var b = after.GetPixel(x, y);
        return Math.Max(Math.Abs(a.R-b.R), Math.Max(Math.Abs(a.G-b.G), Math.Abs(a.B-b.B)));
    }
    public static bool SelectionBandsChanged(string beforeFile, string afterFile, int xName, int xPid, int y) {
        using (var before = new Bitmap(beforeFile))
        using (var after = new Bitmap(afterFile)) {
            if (before.Width != after.Width || before.Height != after.Height ||
                xName < 3 || xPid <= xName || xPid > before.Width-3 || y < 3 || y + 40 >= before.Height) return false;
            foreach (int x in new int[]{xName, xPid}) {
                int changed = 0;
                for (int dx = -2; dx <= 2; dx++)
                    if (PixelDifference(before, after, x+dx, y) >= 6) changed++;
                if (changed < 4 || PixelDifference(before, after, x, y+40) > 3) return false;
            }
            return true;
        }
    }

    static bool IsBlue(Color c) { return c.B > 105 && c.B-c.R >= 65 && c.G-c.R >= 35; }
    public static bool InlineControlsMatch(string file, int xName, int xPid, int rowY, int left, int right, int buttonY, int cancelX) {
        using (var bitmap = new Bitmap(file)) {
            if (xName < 3 || xPid <= xName || xPid > bitmap.Width-3 || rowY < 2 || rowY+21 >= buttonY ||
                left < 20 || right <= left || right+20 >= cancelX || cancelX >= bitmap.Width ||
                buttonY < 5 || buttonY+5 >= bitmap.Height) return false;
            if (!IsBlue(bitmap.GetPixel(left-18,buttonY)) || !IsBlue(bitmap.GetPixel(right+18,buttonY)) ||
                IsBlue(bitmap.GetPixel(cancelX,buttonY-5))) return false;
            foreach (int x in new int[]{xName, xPid}) {
                var a = bitmap.GetPixel(x,rowY);
                var b = bitmap.GetPixel(x,rowY+20);
                if (Math.Abs(a.R-b.R) < 6 && Math.Abs(a.G-b.G) < 6 && Math.Abs(a.B-b.B) < 6) return false;
            }
            return true;
        }
    }

    static bool OwnsVisibleWindow(IntPtr hwnd, uint pid) {
        uint process;
        return GetWindowThreadProcessId(hwnd, out process) != 0 && process == pid &&
            GetAncestor(hwnd, 2) == hwnd && IsWindowVisible(hwnd) && !IsIconic(hwnd);
    }

    static bool HasForeignOverlap(IntPtr hwnd, Rectangle crop, uint pid) {
        var seen = new HashSet<IntPtr>();
        for (IntPtr item = GetWindow(hwnd, 3); item != IntPtr.Zero; item = GetWindow(item, 3)) {
            if (!seen.Add(item) || seen.Count > 512) return true;
            uint owner;
            if (GetWindowThreadProcessId(item, out owner) == 0 || owner == pid || !IsWindowVisible(item) || IsIconic(item)) continue;
            int cloaked;
            if (DwmGetWindowAttribute(item, 14, out cloaked, 4) == 0 && cloaked != 0) continue;
            Rect other;
            if (GetWindowRect(item, out other) && crop.IntersectsWith(Rectangle.FromLTRB(other.Left, other.Top, other.Right, other.Bottom))) return true;
        }
        return false;
    }

    public static string Capture(IntPtr hwnd, uint pid, string file, bool foregroundCrop) {
        if (!OwnsVisibleWindow(hwnd, pid)) return "not-owned-or-visible";
        Rect size;
        if (!GetClientRect(hwnd, out size) || size.Right < 80 || size.Bottom < 50 ||
            size.Right > 4096 || size.Bottom > 4096) return "invalid-client-size";
        using (var bitmap = new Bitmap(size.Right, size.Bottom, PixelFormat.Format32bppRgb))
        using (var graphics = Graphics.FromImage(bitmap)) {
            if (foregroundCrop) {
                Point origin = new Point();
                if (!ClientToScreen(hwnd, ref origin)) return "client-position-unavailable";
                var crop = new Rectangle(origin.X, origin.Y, size.Right, size.Bottom);
                var desktop = new Rectangle(GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79));
                if (!desktop.Contains(crop) || GetForegroundWindow() != hwnd || HasForeignOverlap(hwnd, crop, pid))
                    return "not-an-unobscured-owned-foreground-client";
                graphics.CopyFromScreen(crop.Location, System.Drawing.Point.Empty, crop.Size, CopyPixelOperation.SourceCopy);
                if (GetForegroundWindow() != hwnd || !OwnsVisibleWindow(hwnd, pid) || HasForeignOverlap(hwnd, crop, pid))
                    return "owned-foreground-changed-during-capture";
            } else {
                IntPtr hdc = graphics.GetHdc();
                bool printed;
                try { printed = PrintWindow(hwnd, hdc, 3); } // PW_CLIENTONLY | PW_RENDERFULLCONTENT
                finally { graphics.ReleaseHdc(hdc); }
                if (!printed) return "PrintWindow-denied";
                if (!OwnsVisibleWindow(hwnd, pid)) return "owned-window-changed-during-print";
            }
            var colors = new HashSet<int>();
            for (int y = 0; y < bitmap.Height; y += 13)
                for (int x = 0; x < bitmap.Width; x += 13)
                    colors.Add(bitmap.GetPixel(x, y).ToArgb());
            bitmap.Save(file, ImageFormat.Png);
            return String.Format("{0}x{1}; sampledColors={2}", bitmap.Width, bitmap.Height, colors.Count);
        }
    }
}
'@

$script:rendererCreated = $null
function Assert-IsolatedRenderer {
    $winProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$RendererId"
    if (!$winProcess -or $winProcess.SessionId -ne $sessionId -or $winProcess.ParentProcessId -ne $OwnerId -or
        $winProcess.ExecutablePath -ne $AppExe -or $winProcess.CommandLine -notmatch '(?:^| )--type=renderer(?: |$)') {
        throw 'Renderer PID no longer belongs to the isolated packaged test instance.'
    }
    if (!$winProcess.CreationDate) { throw 'Missing isolated renderer creation timestamp.' }
    if ($null -eq $script:rendererCreated) { $script:rendererCreated = $winProcess.CreationDate }
    elseif ($winProcess.CreationDate -ne $script:rendererCreated) { throw 'The renderer PID was reused.' }
}

function Descendants($rootElement) {
    $collection = $rootElement.FindAll($scope::Descendants, $all)
    for ($index = 0; $index -lt $collection.Count; $index++) { $collection[$index] }
}

function Try-Pattern($element, $pattern) {
    if ($element -eq $null) { return $null }
    $method = $null
    if ($element.TryGetCurrentPattern($pattern, [ref]$method)) { return $method }
    return $null
}

function Wait-UI([scriptblock]$read, [int]$seconds, [string]$purpose) {
    $limit = (Get-Date).AddSeconds($seconds)
    do {
        try {
            $found = & $read
            if ($null -ne $found) { return $found }
        } catch [System.Windows.Automation.ElementNotAvailableException] {}
        Start-Sleep -Milliseconds 225
    } while ((Get-Date) -lt $limit)
    throw "Timed out waiting for $purpose."
}

function Labels($element) {
    $element.Current.Name
    $element.Current.ItemStatus
    $element.Current.HelpText
    if ($field = Try-Pattern $element $value) { $field.Current.Value }
}

function Is-ExactRendererRow($element) {
    $cells = @(Descendants $element)
    $labels = @(Labels $element) + @($cells | ForEach-Object { Labels $_ })
    if (!($labels -match '(?i)(?<![\w.])Forsion\.exe(?![\w.])')) { return $false }
    if ($labels -match "(?i)\b(?:PID|Process ID)\s*[:= ]\s*$RendererId(?![\d.,])") { return $true }
    foreach ($cell in $cells) {
        if (!(@(Labels $cell) -contains [string]$RendererId)) { continue }
        $bounds = $cell.Current.BoundingRectangle
        if ($bounds.IsEmpty -or $bounds.Width -le 0) { continue }
        $center = $bounds.Left + $bounds.Width / 2
        foreach ($header in $script:pidHeaders) {
            $column = $header.Current.BoundingRectangle
            if (!$column.IsEmpty -and $center -ge $column.Left -and $center -le $column.Right -and $bounds.Top -ge $column.Bottom) { return $true }
        }
    }
    return $false
}

function Is-Selected($element) {
    if ($item = Try-Pattern $element $select) { return $item.Current.IsSelected }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $parent = $walker.GetParent($element)
    while ($parent -and $parent.Current.ProcessId -eq $taskMgr.Id -and $parent.Current.ControlType -ne $controlType::Window) {
        if ($container = Try-Pattern $parent $selection) {
            $selectedItems = @($container.Current.GetSelection())
            return $selectedItems.Count -eq 1 -and (Is-ExactRendererRow $selectedItems[0])
        }
        $parent = $walker.GetParent($parent)
    }
    return $false
}

function Is-Row($element) {
    $element.Current.ControlType -in @($controlType::DataItem, $controlType::ListItem) -or
        $element.Current.ClassName -match '(?:DataGridRow|ListViewItem|ProcessItem|DetailsItem|DetailsRow)$'
}

function Select-ExactRendererRow($row) {
    if ($item = Try-Pattern $row $select) {
        $item.Select()
        return
    }
    $click = $row.GetClickablePoint()
    $point = [TaskManagerProbeNative+Point]::new()
    $point.X = [int]$click.X
    $point.Y = [int]$click.Y
    $ownedHandle = $taskMgr.MainWindowHandle
    [void][TaskManagerProbeNative]::SetForegroundWindow($ownedHandle)
    $hit = [TaskManagerProbeNative]::WindowFromPoint($point)
    if (!$hit -or [TaskManagerProbeNative]::GetAncestor($hit, 2) -ne $ownedHandle -or
        [TaskManagerProbeNative]::GetForegroundWindow() -ne $ownedHandle -or
        ![TaskManagerProbeNative]::SetCursorPos($point.X, $point.Y)) {
        throw 'The exact renderer row did not hit the owned Task Manager window.'
    }
    [TaskManagerProbeNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    [TaskManagerProbeNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    Write-Output 'DETAILS sent a native click to the exact matching row'
}

function Find-TargetRow($rootElement) {
    $items = @(Descendants $rootElement)
    $script:pidHeaders = @($items | Where-Object {
        $_.Current.ControlType -in @($controlType::HeaderItem, $controlType::Button) -and
        $_.Current.Name -match '^(?:PID|Process ID)$' -and !$_.Current.IsOffscreen
    })
    $rows = @($items | Where-Object { (Is-Row $_) -and (Is-ExactRendererRow $_) })
    if ($rows.Count -gt 1) { throw 'More than one Task Manager row matched the exact PID and process image.' }
    if ($rows.Count -eq 1) { return $rows[0] }
}

function Show-ViewState($rootElement) {
    $elements = @(Descendants $rootElement)
    $rows = @($elements | Where-Object { Is-Row $_ })
    $labels = @($elements | ForEach-Object { Labels $_ })
    $types = ($elements | Group-Object { $_.Current.ControlType.ProgrammaticName } |
        ForEach-Object { "$($_.Name)=$($_.Count)" }) -join ','
    Write-Output ("VIEW controls=$($elements.Count) rows=$($rows.Count) " +
        "pidHeaders=$(@($script:pidHeaders).Count) " +
        "imageMatches=$(@($labels -match '(?i)(?<![\w.])Forsion\.exe(?![\w.])').Count) " +
        "pidMatches=$(@($labels -match "(?<![\d.])$RendererId(?![\d.])").Count) types=$types")
}

function Save-TaskManagerView([string]$phase) {
    $taskMgr.Refresh()
    if ($taskMgr.HasExited -or $taskMgr.SessionId -ne $sessionId -or $taskMgr.MainWindowHandle.ToInt64() -eq 0) {
        throw 'The owned Task Manager window is no longer available.'
    }
    $h = $taskMgr.MainWindowHandle
    [void][TaskManagerProbeNative]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 500
    foreach ($method in @('print-window', 'foreground-client')) {
        $file = Join-Path $pictureDir "$phase-$method.png"
        $observation = [TaskManagerProbeNative]::Capture($h, [uint32]$taskMgr.Id, $file, ($method -eq 'foreground-client'))
        Write-Output "CAPTURE phase=$phase method=$method renderer=$RendererId taskMgr=$($taskMgr.Id) hwnd=$($h.ToInt64()) $observation"
    }
}

function Find-VisualEndButton($visual, [bool]$enabled) {
    $handle = $taskMgr.MainWindowHandle
    $point = [TaskManagerProbeNative+Point]::new()
    if (![TaskManagerProbeNative]::ClientPoint($handle, [uint32]$taskMgr.Id, [int]$visual.toolbar.x, [int]$visual.toolbar.y, [ref]$point)) {
        return
    }
    $isEndButton = {
        $_.Current.Name -ceq 'End task' -and $_.Current.ProcessId -eq $taskMgr.Id -and
        $_.Current.ControlType -eq $controlType::Button -and $_.Current.IsEnabled -eq $enabled -and
        !$_.Current.IsOffscreen -and $_.Current.BoundingRectangle.Contains([double]$point.X, [double]$point.Y)
    }
    $hitElement = $ae::FromPoint([System.Windows.Point]::new($point.X, $point.Y))
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    for ($depth=0; $hitElement -and $hitElement.Current.ProcessId -eq $taskMgr.Id -and $depth -lt 10; $depth++) {
        $matched = $hitElement | Where-Object $isEndButton
        if ($matched) { return $matched }
        $hitElement = $walker.GetParent($hitElement)
    }
    $matchingButtons = @(Descendants $taskManagerWindow | Where-Object $isEndButton)
    if ($matchingButtons.Count -eq 1) { return $matchingButtons[0] }
}

function Save-EndActionForeground([string]$phase, [IntPtr]$main, [uint32]$processId) {
    $front = [TaskManagerProbeNative]::GetForegroundWindow()
    $description = [TaskManagerProbeNative]::DescribeWindow($front)
    Write-Output "ACTION WINDOW phase=$phase $description"
    $ownMain = $front -eq $main -and [TaskManagerProbeNative]::IsOwnedForeground($front, $processId)
    if (!$ownMain -and ![TaskManagerProbeNative]::IsOwnedForegroundDialog($front, $main, $processId)) { return }
    foreach ($method in @('foreground-client', 'print-window')) {
        $image = Join-Path $PictureDir "$phase-$method.png"
        $capture = [TaskManagerProbeNative]::Capture($front, $processId, $image, ($method -eq 'foreground-client'))
        Write-Output "ACTION CAPTURE phase=$phase method=$method $capture"
    }
}

function Invoke-RendererFromVisualProof($searchValue) {
    if (!$searchValue -or $searchValue.Current.IsReadOnly) { throw 'No Details filter input was available; no selection was sent.' }
    Save-TaskManagerView 'details-initial'
    $searchValue.SetValue([string]$RendererId)
    Start-Sleep -Milliseconds 1800
    if ($searchValue.Current.Value -ne [string]$RendererId) { throw 'The Details filter did not retain the renderer PID.' }
    Save-TaskManagerView 'details-filtered'
    . (Join-Path $PSScriptRoot 'task-manager-visual-proof.qa.ps1')
    $beforeFile = Join-Path $PictureDir 'details-filtered-foreground-client.png'
    $before = Read-TaskManagerVisualRow $beforeFile $RendererId (Join-Path $PictureDir 'ocr-before.json')
    if (!(Find-VisualEndButton $before $false)) { throw 'The matching End task button was not independently disabled before selection.' }

    Assert-IsolatedRenderer
    $handle = $taskMgr.MainWindowHandle
    if (![TaskManagerProbeNative]::SelectClientPoint($handle, [uint32]$taskMgr.Id,
        [int]$before.image.x, [int]$before.image.y, [int]$before.title.x, [int]$before.title.y)) {
        throw 'The verified renderer row selection did not stay in the owned foreground Task Manager.'
    }
    $null = Wait-UI { Find-VisualEndButton $before $true } 4 'the matching End task button to enable'
    Save-TaskManagerView 'details-selected'
    $afterFile = Join-Path $PictureDir 'details-selected-foreground-client.png'
    $after = Read-TaskManagerVisualRow $afterFile $RendererId (Join-Path $PictureDir 'ocr-selected.json')
    if ([Math]::Abs($before.image.y-$after.image.y) -gt 2 -or [Math]::Abs($before.pidCell.x-$after.pidCell.x) -gt 3 -or
        ![TaskManagerProbeNative]::SelectionBandsChanged($beforeFile, $afterFile, $before.nameSample, $before.pidSample, [int]$before.image.y)) {
        throw 'The verified PID row did not have a persistent visual selection in both columns.'
    }
    $focus = $ae::FocusedElement
    if (!$focus -or $focus.Current.ProcessId -ne $taskMgr.Id -or $searchValue.Current.Value -ne [string]$RendererId) {
        throw 'The verified selected renderer no longer had safe focus in Task Manager.'
    }
    Assert-IsolatedRenderer
    [ordered]@{ rendererPid=$RendererId; rendererCreated=$script:rendererCreated; ownerPid=$OwnerId;
        taskManagerPid=$taskMgr.Id; taskManagerHwnd=$handle.ToInt64(); exactImage=$before.image.text; exactPid=$before.pidCell.text;
        visualSelection=$true; enabledFromDisabled=$true; focusOwnerPid=$focus.Current.ProcessId } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $PictureDir 'verified-selection.json')
    if ($taskMgr.MainWindowHandle -ne $handle -or ![TaskManagerProbeNative]::IsOwnedForeground($handle, [uint32]$taskMgr.Id)) {
        throw 'The Task Manager foreground changed before the action.'
    }
    $button = Find-VisualEndButton $after $true
    $action = Try-Pattern $button $invoke
    if (!$action -or !$button.Current.IsEnabled) { throw 'The verified End task control is no longer enabled.' }
    Assert-IsolatedRenderer
    if (![TaskManagerProbeNative]::IsOwnedForeground($handle, [uint32]$taskMgr.Id)) {
        throw 'The verified foreground was lost before the End task action.'
    }
    if (![TaskManagerProbeNative]::ClickClientPoint($handle, [uint32]$taskMgr.Id, [int]$after.toolbar.x, [int]$after.toolbar.y)) {
        throw 'The OCR End task center did not hit the owned foreground button.'
    }
    Write-Output "SELECTED visual exact Forsion.exe PID=$RendererId owner=$OwnerId TaskManager=$($taskMgr.Id)"
    Write-Output "END TASK native click x=$([int]$after.toolbar.x) y=$([int]$after.toolbar.y)"
    Start-Sleep -Milliseconds 300
    Save-EndActionForeground 'action-immediate' $handle ([uint32]$taskMgr.Id)
    if (!(Get-Process -Id $RendererId -ErrorAction SilentlyContinue)) { return }
    if (![TaskManagerProbeNative]::IsOwnedForeground($handle, [uint32]$taskMgr.Id)) {
        throw 'The expected inline confirmation is no longer in the same foreground Task Manager.'
    }
    $dialogFile = Join-Path $PictureDir 'action-immediate-foreground-client.png'
    $confirm = Read-TaskManagerInlineConfirmation $dialogFile $RendererId $after (Join-Path $PictureDir 'ocr-inline-confirmation.json')
    if (![TaskManagerProbeNative]::InlineControlsMatch($dialogFile, $after.nameSample, $after.pidSample, [int]$after.image.y,
        [int]$confirm.left, [int]$confirm.right, [int]$confirm.y, [int]$confirm.cancelX)) {
        throw 'The same selected row and blue End process control were not independently visible.'
    }
    $dialogPoint = [TaskManagerProbeNative+Point]::new()
    if (![TaskManagerProbeNative]::ClientPoint($handle, [uint32]$taskMgr.Id, [int]$confirm.x, [int]$confirm.y, [ref]$dialogPoint)) {
        throw 'The inline End process confirmation point did not hit the owned Task Manager.'
    }
    $exactFocus = $ae::FocusedElement
    if (!$exactFocus -or $exactFocus.Current.ProcessId -ne $taskMgr.Id) {
        throw 'The inline End process confirmation lost Task Manager focus.'
    }
    Assert-IsolatedRenderer
    if (![TaskManagerProbeNative]::ClickClientPoint($handle, [uint32]$taskMgr.Id, [int]$confirm.x, [int]$confirm.y)) {
        throw 'The verified inline confirmation moved before its one native click.'
    }
    Write-Output "CONFIRMED inline exact Forsion.exe PID=$RendererId owner=$OwnerId TaskManager=$($taskMgr.Id)"
    Start-Sleep -Milliseconds 180
    Save-EndActionForeground 'action-after-confirm' $handle ([uint32]$taskMgr.Id)
}

Assert-IsolatedRenderer
$existing = @(Get-Process -Name Taskmgr -ErrorAction SilentlyContinue)
if ($existing.Count -gt 0) {
    throw 'Existing Task Manager session detected. The probe needs a new owned window.'
}
$taskMgr = Start-Process -FilePath (Join-Path $env:windir 'System32\Taskmgr.exe') -PassThru
$taskManagerWindow = $null
try {
    $taskManagerWindow = Wait-UI {
        $taskMgr.Refresh()
        $windowHandle = $taskMgr.MainWindowHandle
        if ($null -ne $windowHandle -and $windowHandle.ToInt64() -ne 0) {
            $window = $ae::FromHandle([IntPtr]$windowHandle)
            if ($window.Current.ProcessId -eq $taskMgr.Id -and $taskMgr.SessionId -eq $sessionId) { return $window }
        }
    } 15 'the Task Manager window we launched'
    $ownedTaskMgrHandle = $taskMgr.MainWindowHandle
    Write-Output "TASKMGR owned pid=$($taskMgr.Id) hwnd=$($ownedTaskMgrHandle.ToInt64()) controls=$(@(Descendants $taskManagerWindow).Count)"
    $expand = Descendants $taskManagerWindow |
        Where-Object { $_.Current.Name -match '^(More details|详细信息)$' -and $_.Current.ControlType -eq $controlType::Button } |
        Where-Object { Try-Pattern $_ $invoke } | Select-Object -First 1
    if ($expand) { (Try-Pattern $expand $invoke).Invoke() }
    $details = Wait-UI {
        Descendants $taskManagerWindow |
            Where-Object { $_.Current.Name -match '^(Details|详细信息)$' } |
            Where-Object { (Try-Pattern $_ $select) -or (Try-Pattern $_ $invoke) } |
            Select-Object -First 1
    } 12 'the Details navigation control'
    if ($selectDetails = Try-Pattern $details $select) {
        $selectDetails.Select()
        $null = Wait-UI { if ($selectDetails.Current.IsSelected) { $true } } 5 'Details reports selected'
    } else {
        (Try-Pattern $details $invoke).Invoke()
    }
    Write-Output 'DETAILS selected'
    $search = Descendants $taskManagerWindow |
        Where-Object { $_.Current.ControlType -eq $controlType::Edit -and $_.Current.Name -match 'search|搜索|筛选' } |
        Where-Object { Try-Pattern $_ $value } | Select-Object -First 1
    $row = $null
    $searchValue = Try-Pattern $search $value
    if ($VerifyVisualEnd) {
        Invoke-RendererFromVisualProof $searchValue
    } elseif ($CaptureOnly) {
        Save-TaskManagerView 'details-initial'
        if ($searchValue -and !$searchValue.Current.IsReadOnly) {
            $searchValue.SetValue([string]$RendererId)
            Start-Sleep -Milliseconds 1800
            Write-Output "DETAILS searchReadbackMatches=$($searchValue.Current.Value -eq [string]$RendererId)"
            Save-TaskManagerView 'details-filtered'
        } else {
            Write-Output 'DETAILS searchReadbackMatches=unavailable'
        }
        Assert-IsolatedRenderer
        $elements = @(Descendants $taskManagerWindow)
        $summary = @($elements | ForEach-Object {
            $element = $_
            $bounds = $element.Current.BoundingRectangle
            $matchingLabels = @(Labels $element | Where-Object {
                $_ -match '(?i)(?<![\w.])Forsion\.exe(?![\w.])' -or $_ -match "(?<![\d.])$RendererId(?![\d.])" -or $_ -match '^(PID|Process ID)$'
            })
            if ($matchingLabels.Count) {
                @{
                    labels = $matchingLabels
                    type = $element.Current.ControlType.ProgrammaticName
                    className = $element.Current.ClassName
                    offscreen = $element.Current.IsOffscreen
                    rect = $(if (!$bounds.IsEmpty) { @($bounds.Left,$bounds.Top,$bounds.Width,$bounds.Height) } else { $null })
                }
            }
        })
        $readbackPath = Join-Path $pictureDir 'details-readback.json'
        $evidence = [ordered]@{
            rendererPid = $RendererId
            ownerPid = $OwnerId
            taskManagerPid = $taskMgr.Id
            taskManagerHwnd = $taskMgr.MainWindowHandle.ToInt64()
            searchReadbackMatches = ($searchValue -and $searchValue.Current.Value -eq [string]$RendererId)
            detailsSelected = $(if ($selectDetails) { $selectDetails.Current.IsSelected } else { $null })
            exactUiaRow = $null
            endTaskInvoked = $false
            controls = $elements.Count
            matches = $summary
        }
        $evidence | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $readbackPath
        $evidence.exactUiaRow = [bool](Find-TargetRow $taskManagerWindow)
        $evidence | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $readbackPath
        Write-Output "DETAILS exactUiaRow=$($evidence.exactUiaRow) endTaskInvoked=False"
        return
    } else {
        if ($searchValue -and !$searchValue.Current.IsReadOnly) {
            $searchValue.SetValue([string]$RendererId)
            Write-Output "DETAILS searchReadbackMatches=$($searchValue.Current.Value -eq [string]$RendererId)"
            try { $row = Wait-UI { Find-TargetRow $taskManagerWindow } 9 'exact filtered Details row' }
            catch {
                Show-ViewState $taskManagerWindow
                if ($_.Exception.Message -ne 'Timed out waiting for exact filtered Details row.') { throw }
                $searchValue.SetValue('')
            }
        }
        if (!$row) {
            try {
                $row = Wait-UI {
                    $found = Find-TargetRow $taskManagerWindow
                    if ($found) { return $found }
                    $view = Descendants $taskManagerWindow |
                        Where-Object {
                            !$_.Current.IsOffscreen -and
                            $_.Current.ControlType -in @($controlType::DataGrid, $controlType::List, $controlType::Table, $controlType::Pane)
                        } |
                        ForEach-Object { Try-Pattern $_ $scroll } |
                        Where-Object { $_ -and $_.Current.VerticallyScrollable } | Select-Object -First 1
                    if ($view -and $view.Current.VerticalScrollPercent -lt 100) {
                        $view.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, [System.Windows.Automation.ScrollAmount]::LargeIncrement)
                    }
                } 20 'one Details row with the exact renderer PID'
            } catch {
                Show-ViewState $taskManagerWindow
                throw
            }
        }
        if ($row.Current.IsOffscreen) {
            $visible = Try-Pattern $row $scrollItem
            if (!$visible) { throw 'The exact Task Manager row is outside the visible Details pane.' }
            $visible.ScrollIntoView()
        }
        Assert-IsolatedRenderer
        Select-ExactRendererRow $row
        $null = Wait-UI { if (!$row.Current.IsOffscreen -and (Is-Selected $row)) { $true } } 4 'Task Manager to select the visible match'
        Assert-IsolatedRenderer
        $end = Wait-UI {
            Descendants $taskManagerWindow |
                Where-Object { $_.Current.Name -match '^(End process|End task|结束进程|结束任务)$' -and $_.Current.ControlType -eq $controlType::Button -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen } |
                Where-Object { Try-Pattern $_ $invoke } |
                Select-Object -First 1
        } 6 'the enabled End task button'
        $selected = Find-TargetRow $taskManagerWindow
        if (!$selected -or !(Is-Selected $selected)) { throw 'Exact PID selection changed.' }
        Assert-IsolatedRenderer
        Write-Output "SELECTED Forsion.exe PID=$RendererId owner=$OwnerId TaskManager=$($taskMgr.Id)"
        (Try-Pattern $end $invoke).Invoke()
    }
    # The visual route already handled its exact inline dialog. Never confirm it twice.
    $confirmed = [bool]$VerifyVisualEnd
    $limit = (Get-Date).AddSeconds(12)
    do {
        if (!(Get-Process -Id $RendererId -ErrorAction SilentlyContinue)) {
            Write-Output 'PASS renderer exited after the exact Task Manager Details action'
            return
        }
        $ownedDialogs = @($ae::RootElement.FindAll($scope::Children, $all) | Where-Object { $_.Current.ProcessId -eq $taskMgr.Id })
        $modal = @($ownedDialogs) + @(Descendants $taskManagerWindow) |
            Where-Object {
                $_.Current.ControlType -eq $controlType::Window -and $_.Current.ProcessId -eq $taskMgr.Id -and
                ($_.Current.Name -match '^(End process|End task|结束进程|结束任务)$' -or
                    ($_.Current.ClassName -eq '#32770' -and $_.Current.Name -eq 'Task Manager'))
            } |
            Select-Object -First 1
        if ($modal -and !$confirmed) {
            if ($VerifyVisualEnd) { Save-EndActionForeground 'action-confirmation' $ownedTaskMgrHandle ([uint32]$taskMgr.Id) }
            $modalLabels = @(Descendants $modal | ForEach-Object { $_.Current.Name })
            if (!($modalLabels -match '(?i)(?<![\w.])Forsion\.exe(?![\w.])')) {
                throw 'The exact Task Manager confirmation was not unambiguous. No confirmation was sent.'
            }
            if ($VerifyVisualEnd -and ![TaskManagerProbeNative]::IsOwnedForegroundDialog(
                [IntPtr]$modal.Current.NativeWindowHandle, $ownedTaskMgrHandle, [uint32]$taskMgr.Id)) {
                throw 'The confirmation is not the owned foreground Task Manager dialog.'
            }
            Assert-IsolatedRenderer
            $confirm = Descendants $modal |
                Where-Object { $_.Current.ControlType -eq $controlType::Button -and $_.Current.Name -match '^(End process|End task|结束进程|结束任务)$' } |
                Where-Object { Try-Pattern $_ $invoke } |
                Select-Object -First 1
            if (!$confirm) { throw 'The confirmed app name is correct, but there is no matching action.' }
            Write-Output "CONFIRMED Task Manager dialog for Forsion.exe PID=$RendererId"
            $confirmed = $true
            (Try-Pattern $confirm $invoke).Invoke()
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $limit)
    if ($VerifyVisualEnd) {
        Save-EndActionForeground 'action-timeout' $ownedTaskMgrHandle ([uint32]$taskMgr.Id)
        Assert-IsolatedRenderer
        Write-Output 'END TASK target remained the same isolated renderer at timeout'
    }
    throw 'Task Manager did not end the isolated renderer.'
} finally {
    $taskMgr.Refresh()
    if (!$taskMgr.HasExited) { $taskMgr.CloseMainWindow() | Out-Null }
}

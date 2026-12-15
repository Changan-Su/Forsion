param(
    [ValidateRange(1,2147483647)][int]$RendererId,
    [ValidateRange(1,2147483647)][int]$OwnerId,
    [Parameter(Mandatory)][string]$AppExe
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
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaskManagerProbeNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@

function Assert-IsolatedRenderer {
    $winProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$RendererId"
    if (!$winProcess -or $winProcess.SessionId -ne $sessionId -or $winProcess.ParentProcessId -ne $OwnerId -or
        $winProcess.ExecutablePath -ne $AppExe -or $winProcess.CommandLine -notmatch '(?:^| )--type=renderer(?: |$)') {
        throw 'Renderer PID no longer belongs to the isolated packaged test instance.'
    }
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
    Write-Output "TASKMGR owned pid=$($taskMgr.Id) hwnd=$($taskMgr.MainWindowHandle.ToInt64()) controls=$(@(Descendants $taskManagerWindow).Count)"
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
        if ($modal) {
            $modalLabels = @(Descendants $modal | ForEach-Object { $_.Current.Name })
            if (!($modalLabels -match 'Forsion\.exe')) { throw 'Unexpected confirmation text. No confirmation was sent.' }
            Assert-IsolatedRenderer
            $confirm = Descendants $modal |
                Where-Object { $_.Current.ControlType -eq $controlType::Button -and $_.Current.Name -match '^(End process|End task|结束进程|结束任务)$' } |
                Where-Object { Try-Pattern $_ $invoke } |
                Select-Object -First 1
            if (!$confirm) { throw 'The confirmed app name is correct, but there is no matching action.' }
            Write-Output "CONFIRMED Task Manager dialog for Forsion.exe PID=$RendererId"
            (Try-Pattern $confirm $invoke).Invoke()
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $limit)
    throw 'Task Manager did not end the isolated renderer.'
} finally {
    $taskMgr.Refresh()
    if (!$taskMgr.HasExited) { $taskMgr.CloseMainWindow() | Out-Null }
}

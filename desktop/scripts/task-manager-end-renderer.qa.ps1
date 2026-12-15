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
$scrollItem = [System.Windows.Automation.ScrollItemPattern]::Pattern
$scroll = [System.Windows.Automation.ScrollPattern]::Pattern
$controlType = [System.Windows.Automation.ControlType]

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

function Find-TargetRow($rootElement) {
    $rows = @(Descendants $rootElement |
        Where-Object { $_.Current.ControlType -in @($controlType::DataItem, $controlType::ListItem) -and (Try-Pattern $_ $select) } |
        Where-Object {
            $labels = @($_.Current.Name) + @(Descendants $_ | ForEach-Object { $_.Current.Name })
            $labels -contains 'Forsion.exe' -and $labels -contains [string]$RendererId
        })
    if ($rows.Count -gt 1) { throw 'More than one Task Manager row matched the exact PID and process image.' }
    if ($rows.Count -eq 1) { return $rows[0] }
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
    } else {
        (Try-Pattern $details $invoke).Invoke()
    }
    Write-Output 'DETAILS selected'
    $search = Descendants $taskManagerWindow |
        Where-Object { $_.Current.ControlType -eq $controlType::Edit -and $_.Current.Name -match 'search|搜索|筛选' } |
        Where-Object { Try-Pattern $_ $value } | Select-Object -First 1
    if ($search) {
        (Try-Pattern $search $value).SetValue([string]$RendererId)
    }
    $row = Wait-UI {
        $found = Find-TargetRow $taskManagerWindow
        if ($found -or $search) { return $found }
        $view = Descendants $taskManagerWindow |
            Where-Object { !$_.Current.IsOffscreen -and $_.Current.ControlType -in @($controlType::DataGrid, $controlType::List, $controlType::Table) } |
            ForEach-Object { Try-Pattern $_ $scroll } | Where-Object { $_ -and $_.Current.VerticallyScrollable } | Select-Object -First 1
        if ($view -and $view.Current.VerticalScrollPercent -lt 100) {
            $view.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, [System.Windows.Automation.ScrollAmount]::LargeIncrement)
        }
    } 18 'one Details row with the exact renderer PID'
    if ($row.Current.IsOffscreen) {
        $visible = Try-Pattern $row $scrollItem
        if (!$visible) { throw 'The exact Task Manager row is outside the visible Details pane.' }
        $visible.ScrollIntoView()
    }
    (Try-Pattern $row $select).Select()
    if ($row.Current.IsOffscreen -or !(Try-Pattern $row $select).Current.IsSelected) {
        throw 'Task Manager did not select the visible match.'
    }
    Assert-IsolatedRenderer
    $end = Wait-UI {
        Descendants $taskManagerWindow |
            Where-Object { $_.Current.Name -match '^(End process|End task|结束进程|结束任务)$' -and $_.Current.ControlType -eq $controlType::Button -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen } |
            Where-Object { Try-Pattern $_ $invoke } |
            Select-Object -First 1
    } 6 'the enabled End task button'
    $selected = Find-TargetRow $taskManagerWindow
    if (!$selected -or !(Try-Pattern $selected $select).Current.IsSelected) { throw 'Exact PID selection changed.' }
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

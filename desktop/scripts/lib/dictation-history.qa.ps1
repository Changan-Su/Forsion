param(
    [Parameter(Mandatory)][string]$Evidence,
    [Parameter(Mandatory)][ValidateSet('enable','query','panel','restore')][string]$Mode,
    [string]$Positive, [string]$Protected,
    [long]$Since, [long]$TargetHandle, [uint32]$TargetOwner
)
$ErrorActionPreference = 'Stop'
$qaScope = "$env:GITHUB_WORKFLOW/$env:GITHUB_JOB/$env:GITHUB_REF_NAME"
$allowedScope = @('probe-windows-plugin-desktop/native-plugin/codex/qa-535-capsule-native', 'probe-app-refs-windows/app-refs/codex/qa-535-capsule-win-v')
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $qaScope -notin $allowedScope -or $env:FORSION_DICTATION_NATIVE_PROBE -ne '1' -or
    ![Environment]::UserInteractive) {
    throw 'Clipboard history can be observed only on the dedicated GitHub Windows desktop.'
}

if ($Mode -in 'enable','query') {
    $null = [Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime]
    $null = [Windows.ApplicationModel.DataTransfer.ClipboardHistoryItemsResult, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime]
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Length -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
}

function Await-Operation($Operation, [type]$ResultType) {
    $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    if (!$task.Wait(6000)) { throw 'Timed out awaiting Windows clipboard history.' }
    $task.Result
}

$key = 'HKCU:\Software\Microsoft\Clipboard'
$name = 'EnableClipboardHistory'
$receipt = Join-Path $Evidence 'history-setting-before.json'
if ($Mode -eq 'enable') {
    $existing = Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue
    $policy = (Get-ItemProperty 'HKLM:\Software\Policies\Microsoft\Windows\System' -Name AllowClipboardHistory -ErrorAction SilentlyContinue).AllowClipboardHistory
    $enabled = [Windows.ApplicationModel.DataTransfer.Clipboard]::IsHistoryEnabled()
    @{ enabled = $enabled; existing = ($null -ne $existing); value = $existing.$name; policy = $policy } |
        ConvertTo-Json -Compress | Set-Content -Encoding utf8 -LiteralPath $receipt
    if (!$enabled -and ($null -eq $policy -or $policy -ne 0)) {
        if (!(Test-Path -LiteralPath $key)) { New-Item -Path $key | Out-Null }
        New-ItemProperty -LiteralPath $key -Name $name -Value 1 -PropertyType DWord -Force | Out-Null
        for ($attempt = 0; $attempt -lt 20 -and ![Windows.ApplicationModel.DataTransfer.Clipboard]::IsHistoryEnabled(); $attempt++) {
            Start-Sleep -Milliseconds 200
        }
    }
    @{ enabled = [Windows.ApplicationModel.DataTransfer.Clipboard]::IsHistoryEnabled(); roaming = [Windows.ApplicationModel.DataTransfer.Clipboard]::IsRoamingEnabled(); policy = $policy } | ConvertTo-Json -Compress
    exit
}
if ($Mode -eq 'restore') {
    if (!(Test-Path -LiteralPath $receipt)) { throw 'The original fixture history setting was not recorded.' }
    $previous = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
    if ($previous.existing) {
        New-ItemProperty -LiteralPath $key -Name $name -Value $previous.value -PropertyType DWord -Force | Out-Null
    } elseif (Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue) {
        Remove-ItemProperty -LiteralPath $key -Name $name
    }
    @{ storedValue = (Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue).$name; previouslyEnabled = $previous.enabled } | ConvertTo-Json -Compress
    exit
}

if ($Mode -eq 'query') {
    $result = Await-Operation ([Windows.ApplicationModel.DataTransfer.Clipboard]::GetHistoryItemsAsync()) ([Windows.ApplicationModel.DataTransfer.ClipboardHistoryItemsResult])
    $facts = [ordered]@{ status = $result.Status.ToString(); positive = $false; protected = $false; recentItems = 0 }
    foreach ($item in $result.Items) {
        if ($item.Timestamp.ToUnixTimeMilliseconds() -lt $Since -or !$item.Content.Contains('Text')) { continue }
        $facts.recentItems++
        $text = Await-Operation ($item.Content.GetTextAsync()) ([string])
        if ($text -eq $Positive) { $facts.positive = $true }
        if ($text -eq $Protected) { $facts.protected = $true }
    }
    $facts | ConvertTo-Json -Compress
    exit
}

Add-Type -AssemblyName 'UIAutomationClient','UIAutomationTypes'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DictationHistoryPanel {
    [StructLayout(LayoutKind.Sequential)] struct Keyboard {
        public ushort key, scan;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int x,y;
        public uint data,flags,time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] struct Union {
        [FieldOffset(0)] public Keyboard key;
        [FieldOffset(0)] public Mouse mouse;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input {
        public uint type;
        public Union value;
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern uint SendInput(uint count,Input[] input,int size);
    static Input Key(ushort key,uint flags) {
        return new Input{type=1,value=new Union{key=new Keyboard{key=key,flags=flags}}};
    }
    public static uint Open() {
        var chord=new[]{Key(0x5B,1),Key(0x56,0),Key(0x56,2),Key(0x5B,3)};
        var size=Marshal.SizeOf(typeof(Input));
        var accepted=SendInput(4,chord,size);
        if(accepted!=4) SendInput(2,new[]{Key(0x56,2),Key(0x5B,3)},size);
        return accepted;
    }
    public static void Dismiss() {
        SendInput(2,new[]{Key(0x1B,0),Key(0x1B,2)},Marshal.SizeOf(typeof(Input)));
    }
}
'@
[uint32]$targetPid = 0
[void][DictationHistoryPanel]::GetWindowThreadProcessId([IntPtr]$TargetHandle, [ref]$targetPid)
if (!$TargetOwner -or $targetPid -ne $TargetOwner -or [DictationHistoryPanel]::GetForegroundWindow().ToInt64() -ne $TargetHandle) {
    @{ observed = $false; cause = 'owned editor is not foreground' } | ConvertTo-Json -Compress
    exit
}
$accepted = [DictationHistoryPanel]::Open()
if ($accepted -ne 4) {
    @{ observed = $false; acceptedInputs = $accepted; cause = 'Win+V did not enter the isolated desktop input stream' } |
        ConvertTo-Json -Compress
    exit
}
Start-Sleep -Milliseconds 850

$panelFacts = [ordered]@{ observed = $false; positive = $false; protected = $false; acceptedInputs = $accepted;
    foregroundBefore = $TargetHandle; shellRoots = 0; visibleNodes = 0; sawTurnOn = $false }
$shellNames = @('TextInputHost','ShellExperienceHost','WindowsInternal.ComposableShell.Experiences.TextInput.InputApp','explorer')
$shellPids = @()
for ($attempt=0; $attempt-lt 8; $attempt++) {
    $shells = @(Get-Process -Name $shellNames -ErrorAction SilentlyContinue)
    $shellPids = @($shells.Id)
    foreach ($shell in $shells) {
        $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$shell.Id)
        $roots = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)
        foreach ($root in $roots) {
            if ($root.Current.IsOffscreen) { continue }
            $panelFacts.shellRoots++
            foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, [System.Windows.Automation.Condition]::TrueCondition)) {
                if ($element.Current.IsOffscreen) { continue }
                $panelFacts.visibleNodes++
                $caption = $element.Current.Name
                if ($caption -eq 'Clipboard') { $panelFacts.observed = $true }
                if ($caption -eq 'Turn on') { $panelFacts.sawTurnOn = $true }
                if ($caption -and $Positive -and $caption.Contains($Positive)) { $panelFacts.positive = $true; $panelFacts.observed = $true }
                if ($caption -and $Protected -and $caption.Contains($Protected)) { $panelFacts.protected = $true; $panelFacts.observed = $true }
            }
        }
    }
    if ($panelFacts.positive) { break }
    Start-Sleep -Milliseconds 250
}
$after = [DictationHistoryPanel]::GetForegroundWindow()
[uint32]$afterPid = 0
[void][DictationHistoryPanel]::GetWindowThreadProcessId($after, [ref]$afterPid)
$panelFacts.foregroundAfter = $after.ToInt64()
$panelFacts.foregroundIsKnownShell = $afterPid -in $shellPids
try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $rect = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = New-Object System.Drawing.Bitmap $rect.Width,$rect.Height
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        try { $graphics.CopyFromScreen($rect.Left,$rect.Top,0,0,$bitmap.Size) } finally { $graphics.Dispose() }
        $bitmap.Save((Join-Path $Evidence '535-win-v-panel.png'),[System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $bitmap.Dispose() }
} finally {
    if ($panelFacts.foregroundIsKnownShell -or $after.ToInt64() -eq $TargetHandle) {
        if ([DictationHistoryPanel]::GetForegroundWindow() -eq $after) { [DictationHistoryPanel]::Dismiss() }
    }
}
$panelFacts | ConvertTo-Json -Compress

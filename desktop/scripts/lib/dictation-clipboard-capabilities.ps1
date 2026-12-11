param([Parameter(Mandatory)][string]$Evidence)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_JOB -ne 'native-clipboard') {
    throw 'The fixture requires a dedicated GitHub-hosted Windows desktop.'
}

$os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$result = [ordered]@{
    product = $os.ProductName
    edition = $os.EditionID
    build = "$($os.CurrentBuild).$($os.UBR)"
    architecture = $env:PROCESSOR_ARCHITECTURE
    shellProcesses = @(Get-Process -Name 'explorer','TextInputHost','ShellExperienceHost' -ErrorAction SilentlyContinue | Select-Object Name, SessionId)
}
try {
    $null = [Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime]
    $result.historyEnabled = [Windows.ApplicationModel.DataTransfer.Clipboard]::IsHistoryEnabled()
    $result.roamingEnabled = [Windows.ApplicationModel.DataTransfer.Clipboard]::IsRoamingEnabled()
} catch { $result.clipboardApiError = $_.Exception.Message }
try {
    $result.languages = @(Get-WinUserLanguageList | Select-Object LanguageTag, InputMethodTips)
    $result.chineseRegisteredLayouts = @(Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Keyboard Layouts' |
        Where-Object PSChildName -Match '0804$' | ForEach-Object PSChildName)
    $result.chineseInputCapabilities = @(Get-WindowsCapability -Online -Name 'Language.Basic~~~zh-CN~0.0.1.0' | Select-Object Name,State)
} catch { $result.inputInventoryError = $_.Exception.Message }
$result | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 (Join-Path $Evidence 'capabilities.json')
$result | ConvertTo-Json -Depth 5

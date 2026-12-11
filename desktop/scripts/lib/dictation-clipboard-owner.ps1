param([Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_JOB -ne 'native-clipboard') {
    throw 'The fixture requires a dedicated GitHub-hosted Windows desktop.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Path (Join-Path $PSScriptRoot 'dictation-clipboard-owner.cs') -ReferencedAssemblies 'System.dll','System.Windows.Forms.dll','System.Drawing.dll'
$owner = New-Object DictationClipboardOwner($Evidence)
try { [Windows.Forms.Application]::Run() }
finally { $owner.Dispose() }

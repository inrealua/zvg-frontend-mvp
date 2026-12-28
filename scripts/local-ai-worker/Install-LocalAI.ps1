# Run in the directory containing the worker; no parser or Ollama config changes.
param([switch]$Schedule)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$python = Get-Command python.exe -ErrorAction Stop
if (!(Test-Path '.venv\Scripts\python.exe')) {
    & $python.Source -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw 'venv failed' }
}
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
& $py -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'dependency install failed' }
if (!(Test-Path 'worker-config.json')) {
    Copy-Item 'worker-config.example.json' 'worker-config.json'
    Write-Host 'Set token in worker-config.json (do not commit or share).'
}
$config=Get-Content 'worker-config.json' -Raw | ConvertFrom-Json
if ($config.token.Length -lt 32) { Write-Host 'Configure API token first; scheduler not installed.'; exit }
if ($Schedule) {
    $runner = Join-Path $PSScriptRoot 'Run-LocalAI.ps1'
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $runner + '"') -WorkingDirectory $PSScriptRoot
    $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
    $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName 'ZVG-DE-LocalAI-NI-BY-V1' -Action $action -Trigger $trigger -Settings $settings -User $user -RunLevel Limited -Force | Out-Null
    Write-Host 'Task registered for current user logon. Start manually after pilot.'
}

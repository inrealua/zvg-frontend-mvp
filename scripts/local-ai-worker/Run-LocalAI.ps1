param([int]$MaxJobs=0)
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$logDir=Join-Path $PSScriptRoot 'logs'
New-Item $logDir -ItemType Directory -Force | Out-Null
$log=Join-Path $logDir ('worker-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
& (Join-Path $PSScriptRoot '.venv\Scripts\python.exe') -u worker.py --max-jobs $MaxJobs 2>&1 | Tee-Object -FilePath $log
exit $LASTEXITCODE

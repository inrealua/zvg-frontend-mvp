param([switch]$RetryFailed)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:PYTHONUTF8='1'
if (-not (Test-Path '.venv\Scripts\python.exe')) {
    if (Get-Command py.exe -ErrorAction SilentlyContinue) {
        & py.exe -3 -m venv .venv
    } else {
        & python.exe -m venv .venv
    }
    if ($LASTEXITCODE -ne 0) { throw 'Virtual environment creation failed.' }
}
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
& $python -m pip install --disable-pip-version-check -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
$pilotArgs = @('pilot.py')
if ($RetryFailed) { $pilotArgs += '--retry-failed' }
& $python @pilotArgs
if ($LASTEXITCODE -ne 0) { throw 'Pilot stopped. Run again to resume.' }
$manifestHash = (Get-FileHash -LiteralPath 'pilot-manifest.json' -Algorithm SHA256).Hash.Substring(0,16).ToLowerInvariant()
$review = Join-Path $PSScriptRoot "pilot-results\$manifestHash\pilot-review.html"
if (Test-Path -LiteralPath $review) { Start-Process -FilePath $review }

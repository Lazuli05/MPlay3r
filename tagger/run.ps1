# Starts MPlay3r Tagger, creating its Python environment the first time.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $here ".venv"
if (-not (Test-Path (Join-Path $venv "Scripts\python.exe"))) {
    Write-Host "Setting up the Python environment (first run only)..."
    python -m venv $venv
    & (Join-Path $venv "Scripts\python.exe") -m pip install -q -r (Join-Path $here "requirements.txt")
}
Set-Location $here
Start-Process -FilePath (Join-Path $venv "Scripts\pythonw.exe") -ArgumentList "-m", "mplay3r_tagger" -WorkingDirectory $here

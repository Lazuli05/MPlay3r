# Build the per-user installer and standalone Windows executable.
param([string]$MakeNSIS, [switch]$PackageOnly)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $py = ".venv\Scripts\python.exe"
    if (!(Test-Path $py)) {
        python -m venv .venv
        if ($LASTEXITCODE) { throw 'Could not create the Python environment' }
    }
    if (!$MakeNSIS) {
        $MakeNSIS = (Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
        if (!$MakeNSIS) {
            $MakeNSIS = Get-ChildItem "$env:USERPROFILE\AppData\Local\electron-builder\Cache\nsis*" -Filter makensis.exe -Recurse -ErrorAction SilentlyContinue |
                Where-Object { Test-Path (Join-Path $_.DirectoryName 'Include\LogicLib.nsh') } |
                Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
        }
    }
    if (!$MakeNSIS) { throw 'Install NSIS 3 or pass -MakeNSIS with the full path to makensis.exe' }
    if (!$PackageOnly) {
        & $py -m pip install -q --disable-pip-version-check -r requirements.txt 'pyinstaller>=6.22,<7'
        if ($LASTEXITCODE) { throw 'Dependency installation failed' }
    }
    $version = & $py -c 'from mplay3r_tagger import __version__; print(__version__)'
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Tagger version' }
    $portable = "dist\MPlay3r-Tagger-$version-portable.exe"
    if (!$PackageOnly) {
        New-Item -ItemType Directory -Force build | Out-Null
        & $py -c "from PIL import Image; Image.open('mplay3r_tagger/ui/tagger.png').save('build/icon.ico')"
        if ($LASTEXITCODE) { throw 'Icon generation failed' }
        # Extract modules at startup so lazy imports never reread an updated EXE.
        & $py -m PyInstaller --noconfirm --onefile --windowed --debug noarchive --name MPlay3r-Tagger --specpath build --workpath build\work --distpath dist `
            --icon "$PSScriptRoot\build\icon.ico" --add-data "$PSScriptRoot\mplay3r_tagger\ui;mplay3r_tagger\ui" `
            --collect-submodules aioslsk --hidden-import webview.platforms.winforms --hidden-import webview.platforms.edgechromium `
            --hidden-import keyring.backends.Windows --copy-metadata keyring launcher.py
        if ($LASTEXITCODE) { throw 'PyInstaller failed' }
        Move-Item -Force -LiteralPath dist\MPlay3r-Tagger.exe -Destination $portable
    }
    & $MakeNSIS /V2 "/DVERSION=$version" installer.nsi
    if ($LASTEXITCODE) { throw 'NSIS failed' }
    Get-Item $portable, "dist\MPlay3r-Tagger-$version-installer.exe"
} finally {
    Pop-Location
}

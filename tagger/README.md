# MPlay3r Tagger

The Python app in `mplay3r_tagger/` scans music folders, edits tags and downloads
songs and albums through Soulseek. Run `./run.ps1` from this directory for development.

In **Auto**, search for `Artist - Album` or an album title, select a web release
and check its tracklist. **Get Best** downloads a complete match in your chosen
format, applies the selected release and moves it to your configured music library.
Auto works independently of the Soulseek tab's auto-lookup and auto-save settings.
If any track is uncertain, review the album in Tagger. **Browse folders** opens
the same tracklist in Soulseek for manual selection.

## Linux and macOS

`sh build.sh` builds `dist/MPlay3r-Tagger`, which the player build bundles. Run
`.venv/bin/python -m mplay3r_tagger` for development.

## Windows release

Use 64-bit Python 3.12, Microsoft Edge WebView2 and NSIS 3. The build also
recognizes the NSIS compiler cached by the player's electron-builder build.

```powershell
./build.ps1
./.venv/Scripts/python.exe -m unittest -v test_tagger
$app = Get-ChildItem dist/*-portable.exe | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$check = Start-Process $app.FullName -ArgumentList '--smoke-test' -Wait -PassThru -WindowStyle Hidden
if ($check.ExitCode) { throw "Packaged startup check failed" }
```

The build reads the version from `mplay3r_tagger/__init__.py` and writes a
portable executable and one-click installer to `dist/`. Pass
`-MakeNSIS 'C:\Program Files (x86)\NSIS\makensis.exe'` for a custom compiler.
`-PackageOnly` reuses the existing portable build and icon.

The installer adds desktop and Start menu shortcuts for the current user.
Uninstalling leaves music, settings and backups in place. The Tagger uses
`%APPDATA%\MPlay3r Tagger` for its data and Windows Credential Manager for
the Soulseek password. The hidden startup check uses temporary data and
does not sign in.

# MPlay3r Tagger for Windows

The Python app in `mplay3r_tagger/` scans music folders, edits tags and downloads
songs and albums through Soulseek. Run `./run.ps1` from this directory for development.

In **Auto**, search for `Artist - Album` or an album title, select a web release
and check its tracklist. **Get Best** downloads a complete match in your chosen
format, applies the selected release and moves it to your configured music library.
Auto works independently of the Soulseek tab's auto-lookup and auto-save settings.
If any track is uncertain, review the album in Tagger. **Browse folders** opens
the same tracklist in Soulseek for manual selection.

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

# Legacy MuQ Tagger (Electron + Rust)

High-usability rebuild of the MuQ DJ Tagger on the new **Electron + Svelte 5 + Rust (`napi-rs`)** stack.

## Architecture
- **`engine/`** — Native Rust addon (`muq-tagger-engine`) built with `napi-rs`:
  - `lofty` multi-format tag reading & writing (MP3, FLAC, M4A/MP4, OGG, Opus, WAV, AIFF, WavPack, APE)
  - `rayon` parallel library scanning (scans thousands of tracks in ~1–2 seconds)
  - `image` cover art normalization (auto-resize <= 1200px, opaque alpha flattening, 4 MB cap)
  - Kuhn-Munkres / Hungarian track-to-release matching & filename/folder template renderer
  - Atomic backup journal with per-track verification, two-phase swap-safe renaming, and one-click session rollback
  - `rusqlite` direct sync to `music.db` (library root auto-detection + instant metadata & path updates without re-encoding)
- **`app/`** — Electron + Svelte 5 + TypeScript UI styled in pure dark liquid glass:
  - Album-first master-detail diff viewer with health filter pills (*Changes, No Genre, Remaster, No Cover, No Lyrics, Unmatched*)
  - **Granular per-part apply**: apply **Tags**, **Cover**, **Lyrics**, **Rename**, or **All** independently (or to selected tracks only)
  - **Multi-source metadata**: MusicBrainz (with `first-release-date` original year & multi-value genres/artist tags) + Deezer (1000px art, BPM, ISRC) + iTunes + Cover Art Archive + LRCLIB + optional Last.fm microgenre enrichment
  - Interactive **Pick Match** browser, **Cover Art** picker, **Lyrics** viewer/editor, **Bulk Editor**, quick-clean tools, and built-in audio preview.

## Development & Build

```powershell
# 1. Build the Rust native engine
cd tagger/engine
npm install
npm run build

# 2. Run the Electron app in dev mode
cd ../app
npm install
npm run dev

# Type-check & production build
npm run check
npm run build
```

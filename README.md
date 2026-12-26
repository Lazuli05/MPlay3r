<p align="center">
  <img src="app/build/icon.png" alt="MPlay3r icon" width="88">
</p>

<h1 align="center">MPlay3r</h1>

<p align="center">
  <b>A local music player with a frosted-glass UI, gapless Rust audio engine, companion metadata tagger, and zero-hardcoding AI-free DJ.</b><br>
  Rust (`symphonia`, `cpal`, `napi-rs`) · Electron &amp; Svelte 5 · Android &amp; Raspberry Pi server.
</p>

<p align="center">
  <a href="https://github.com/Lazuli05/MPlay3r/releases/latest"><b>⬇ Download Latest Release</b></a>
  &nbsp;·&nbsp; Windows x64 &amp; Android &nbsp;·&nbsp; Includes MPlay3r Tagger &nbsp;·&nbsp; Local-first
</p>

<p align="center">
  <img src="docs/screenshots/now-playing.jpg" alt="MPlay3r Now Playing view with album-art frosted glass background, synced lyrics, queue, and visualizer">
</p>

---

## Highlights

### The Player
- **Gapless Rust audio engine**: Native `napi-rs` module (`symphonia` decoding, `cpal` output) supporting FLAC, MP3, AAC, ALAC, Ogg, WAV, and more, with format, bit-depth, and sample-rate readout.
- **Album-adaptive frosted glass**: Blurred album art drives the background while text and accent shades automatically adjust per region for legibility and cross-fade smoothly between albums.
- **Modular Now Playing**: Resizable, toggleable panels for cover art, queue, synced lyrics, spectrum visualizer, and a kick/snare beat meter that adapt cleanly to any window size.
- **Library browsing & smart sorting**: Browse by album or playlist, sort by last listened, most listened, recently added, release date, album, or artist, and search locally (plus inline online results from MusicBrainz, Deezer, and iTunes).
- **Zero-hardcoding local DJ**: Keeps music going automatically from your own library without any hand-written genre tables, hardcoded synonym maps, or cloud models (details below).
- **Broken-file resilience**: Empty or half-downloaded files are safely skipped, listed in Settings, and restored with play counts intact once complete.
- **Android app & home library server**: Includes a phone-native Android player (`mobile/`) and a lightweight Rust HTTP server (`server/`) for streaming from a Raspberry Pi or home PC alongside local files, complete with versioned DSP feature caching that survives USB drive unplugs.

<p align="center">
  <img src="docs/screenshots/albums.jpg" alt="MPlay3r album grid view" width="49%">
  <img src="docs/screenshots/album.jpg" alt="MPlay3r album detail page" width="49%">
</p>

### MPlay3r Tagger (Companion App)
- **Multi-source metadata & artwork matching**: Matches albums as a whole (and loose tracks individually) against **MusicBrainz**, **Deezer**, and **iTunes**, fetches high-res cover art from the **Cover Art Archive** and **Deezer**, and pulls synced lyrics from **LRCLIB**.
- **Two-pane diff & selective save**: Preview old vs. new values for every tag and choose whether to write tags, cover art, lyrics, or template-based file/folder renames (e.g., `{track:02} - {title}`).
- **Safe undo history**: Every save snapshots metadata before writing so changes can be rolled back cleanly without copying audio files.
- **Integrated Soulseek downloads**: Search and download individual songs or complete albums in FLAC or MP3 320 via **Get Best** (from Tagger or directly inside MPlay3r's Online Results), with automatic tagging, renaming, and filing into your library.
- **Optional Soulseek sharing**: A switch in MPlay3r's Library settings shares your music folders for as long as the player is open. It is off by default and uses your login from Tagger.

---

## How It Works

```mermaid
flowchart LR
    A[Local Files & Library Servers] --> B[Rust DSP Analysis: 40-D Vector + Loudness]
    A --> C[Zero-Hardcoding Tag Parser]
    C --> D[Exact + Sub-word TF-IDF & Latent Tag-SVD]
    B --> E[ZCA-Whitened Sound & Genre-Sound Profiles]
    D --> F[Weighted Multi-Signal DJ Scorer]
    E --> F
    F --> G[Softmax Pick -> Gapless Rust Engine]
```

### Inside the Zero-Hardcoding DJ
Instead of maintaining brittle genre lookup tables or calling external APIs, MPlay3r learns the structure of *your* library automatically:
1. **Deterministic 40-D Rust DSP analysis (`dj/`)**: Decodes excerpts of each track via `symphonia` and extracts 7 log-spaced frequency band energy means & standard deviations, spectral centroid/bandwidth/flatness/rolloff/flux, zero-crossing rate, dynamic range (RMS std), rhythmic periodicity, harmonic share, onset rate, 12 level-free MFCCs, autocorrelation tempo & confidence, plus EBU R128 loudness and loudness range into `music.db`.
2. **Tag TF-IDF + Latent Tag-SVD (`app/src/shared/dj/`)**: Splits multi-tag metadata cleanly into exact tags plus sub-word tokens (so e.g. `alternative metal` naturally shares structure with `nu metal` or `alternative rock` without hardcoded rules), then runs truncated SVD so tags that co-occur across your collection form continuous latent genre vectors.
3. **ZCA-whitened audio & learned genre-sound centroids**: Z-scores and ZCA-whitens the DSP vectors across your library so correlated acoustic features don't dominate, and computes cross-album acoustic centroids for each tag so even distinct genre labels that *sound* alike connect automatically.
4. **Continuity-aware picking**: Blends tag similarity, latent Tag-SVD similarity, whitened sound similarity, genre-sound proximity, library-calibrated intensity/dynamic contrast, tempo matching (including half/double-time), and release-year era — subtracting artist/album cooldowns and skip repulsion — and samples the next track via temperature-scaled softmax.

---

## Quick Start

### Install prebuilt apps (Windows & Android)
Download the latest release from **[GitHub Releases](https://github.com/Lazuli05/MPlay3r/releases/latest)**:
- **MPlay3r (Windows x64)**: Run `MPlay3r-<version>-installer.exe` (adds Start Menu & Desktop shortcuts and preserves your library on updates) or `MPlay3r-<version>-portable.exe`.
- **MPlay3r Tagger (Windows x64)**: Download `MPlay3r-Tagger-<version>-installer.exe` (or the portable EXE) from the same release.
- **Android**: Install the APK from the releases page (allow installs from your browser or file manager if prompted).
- **Library Server**: See [`server/README.md`](server/README.md) for setting up `mplay3r-server` on a Raspberry Pi or home machine.

> *Note: Windows EXEs are not code-signed, so SmartScreen may show a warning on first run — choose **More info → Run anyway**.*

### Build from source
Requires [Node.js](https://nodejs.org/), [Rust](https://rustup.rs/) (MSVC toolchain on Windows), and Python 3.12 (64-bit) for building Tagger, plus NSIS 3 on Windows.

On Linux (with the ALSA headers, e.g. `libasound2-dev`) and macOS:

```sh
sh tagger/build.sh
npm --prefix engine install && npm --prefix dj install && npm --prefix app install
npm --prefix app run dist
```

On Windows:

```powershell
# 1. Build the companion Tagger (required before packaging the Windows player)
cd tagger
./run.ps1            # run Tagger from source
./build.ps1          # build portable + installer EXEs in tagger/dist

# 2. Build or preview the Electron player + Rust native crates (engine/ and dj/)
cd ../app
npm install
npm run dev:web      # browser preview at http://localhost:5180
npm run dist:fast    # unpacked test build in app/dist/win-unpacked
npm run dist         # Windows x64 installer + portable EXEs in app/dist
```

---

## Project Layout

| Path | Description |
|---|---|
| `app/` | Desktop player UI and orchestration (Electron, Svelte 5, TypeScript) |
| `engine/` | Gapless Rust audio decoding & playback engine (`symphonia`, `cpal`, `napi-rs`) |
| `dj/` | Rust DSP feature extraction & SQLite `music.db` crate (`napi-rs`) |
| `tagger/` | MPlay3r Tagger companion app (Python + pywebview); see [`tagger/README.md`](tagger/README.md) |
| `mobile/` | Android companion app (Capacitor, Media3); see [`mobile/README.md`](mobile/README.md) |
| `server/` | Lightweight Rust HTTP library server for Raspberry Pi / LAN; see [`server/README.md`](server/README.md) |
| `docs/` | Screenshots and architecture notes (including the [DJ module spec](docs/dj-module-spec.md)) |

---

## Privacy & Data

- **Local-first library**: Your music library, play history, and 40-D DSP features stay locally in `music.db` under `%APPDATA%\MPlay3r` (Linux: `~/.config/MPlay3r`, macOS: `~/Library/Application Support/MPlay3r`).
- **On-demand metadata lookups only**: Network requests are only made when you explicitly use Tagger lookup, Online Results search, Soulseek sharing, or a configured home Library Server.
- **Safe credential storage**: Tagger settings and undo backups live in `%APPDATA%\MPlay3r Tagger` (`~/.config/mplay3r-tagger` on Linux and macOS), and Soulseek credentials are stored in the system keychain.

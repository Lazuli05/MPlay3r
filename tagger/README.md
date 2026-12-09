# MuQ Tagger (Electron + Rust)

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

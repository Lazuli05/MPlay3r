<h1 align="center">MPlay3r</h1>

<p align="center">
  A local music player for your own library: a frosted-glass interface that takes its colours from the album art, over a gapless Rust audio engine.
</p>

<p align="center">
  <a href="https://github.com/Lazuli05/MPlay3r/releases/latest"><b>Download for Windows</b></a>
</p>

![Now Playing](docs/screenshots/now-playing.jpg)

## Features

- **Gapless playback** from a Rust engine (Symphonia decoding, cpal output) that plays FLAC, MP3, AAC, ALAC, Ogg, WAV and more, and shows each track's format, bit depth and sample rate.
- **Colours from the album.** The background is the blurred cover art. Text and accents adjust their shade for each part of the screen so they stay readable on any album, and everything fades smoothly when the album changes.
- **Now Playing** with cover, queue, synced lyrics, a visualizer and a kick/snare beat meter. Each part can be shown, hidden or resized, and the layout adapts to any window size.
- **DJ mode.** When the queue runs out, it keeps playing songs from your library that sound like what you were listening to. It matches on tags (genre, artist, year) and on the audio itself (tempo, key, loudness, timbre).
- **Your library, browsed by album or playlist**, with search across albums, artists and songs.
- **Two themes:** Liquid Glass and Tuner, a darker hardware-style faceplate.

| Albums | Album page |
|---|---|
| ![Album grid](docs/screenshots/albums.jpg) | ![Album page](docs/screenshots/album.jpg) |

**Tuner theme**

![Tuner theme](docs/screenshots/tuner.jpg)

## Install

Download `MPlay3r-<version>-portable.exe` from the [latest release](https://github.com/Lazuli05/MPlay3r/releases/latest) and run it. Nothing needs installing. Add your music folders in Settings.

The exe isn't code-signed, so Windows SmartScreen may warn you the first time. Choose **More info → Run anyway**.

## Building from source

You need Node and Rust (with the MSVC toolchain on Windows).

```
cd app
npm install
npm run dist        # portable exe in app/dist
npm run dist:fast   # unpacked build in app/dist/win-unpacked, for testing
npm run dev:web     # browser preview at http://localhost:5180
```

## Project layout

| Folder | What it is |
|---|---|
| `app/` | The player (Electron, Svelte 5, TypeScript) |
| `engine/` | Its Rust audio engine, loaded through napi-rs |
| `dj/` | The DJ's audio analysis and song picking, in Rust |
| `tagger/` | A tag, cover and lyrics editor, on the same stack |
| `docs/` | Design notes, such as the [DJ module spec](docs/dj-module-spec.md) |

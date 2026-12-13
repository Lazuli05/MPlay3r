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
- **Android app** laid out for phones. Swipe between Library, Now Playing and Settings, and between lyrics, queue and visualizer under the cover. It plays music on the phone and from library servers, with the DJ and spectrum included.
- **Library servers.** [mplay3r-server](server/README.md) shares a music folder from a Raspberry Pi or another computer, and the desktop and phone apps play from it alongside your own music.

| Albums | Album page |
|---|---|
| ![Album grid](docs/screenshots/albums.jpg) | ![Album page](docs/screenshots/album.jpg) |

## Install

Choose a Windows x64 download from the [latest release](https://github.com/Lazuli05/MPlay3r/releases/latest).

- **Installer** — Run `MPlay3r-<version>-installer.exe` to install for your Windows account. It adds a desktop shortcut and a Start Menu entry you can find by searching for MPlay3r. To update, close the player and run the newer installer. It replaces the installed copy and keeps your library and settings.
- **Portable** — Run `MPlay3r-<version>-portable.exe` directly. When switching to the installer, you can delete old portable EXEs yourself.

The exe isn't code-signed, so Windows SmartScreen may warn you the first time. Choose **More info → Run anyway**.

**Android:** install the APK from [v0.2.4](https://github.com/Lazuli05/MPlay3r/releases/tag/v0.2.4) or a newer release that includes one. Android asks you to allow installs from your browser or file manager first.

**Library server:** see [server/README.md](server/README.md) for setting it up on a Raspberry Pi.

## Building from source

You need Node and Rust (with the MSVC toolchain on Windows).

```
cd app
npm install
npm run dist        # Windows x64 installer and portable EXEs in app/dist on Windows
npm run dist:fast   # unpacked build in app/dist/win-unpacked, for testing
npm run dev:web     # browser preview at http://localhost:5180
```

For Windows releases, keep the app ID (`app.mplay3r`), package name (`mplay3r`), and per-user install scope stable so the installer recognizes the previous version. Upload both EXEs from `app/dist` to the release.

## Project layout

| Folder | What it is |
|---|---|
| `app/` | The player (Electron, Svelte 5, TypeScript) |
| `engine/` | Its Rust audio engine, loaded through napi-rs |
| `dj/` | The DJ's audio analysis and song picking, in Rust |
| `mobile/` | The Android app (Capacitor, Media3); see [mobile/README.md](mobile/README.md) |
| `server/` | The library server for a Raspberry Pi; see [server/README.md](server/README.md) |
| `tagger/` | A tag, cover and lyrics editor, on the same stack |
| `docs/` | Design notes, such as the [DJ module spec](docs/dj-module-spec.md) |

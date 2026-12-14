<h1 align="center">MPlay3r</h1>

<p align="center">
  A local music player for your own library: a frosted-glass interface that takes its colours from the album art, over a gapless Rust audio engine.
  <br>
  It comes with <b>MPlay3r Tagger</b>, a companion app that fixes tags, covers and lyrics and fetches music through Soulseek.
</p>

<p align="center">
  <a href="https://github.com/Lazuli05/MPlay3r/releases/latest"><b>Download for Windows</b></a>
</p>

![Now Playing](docs/screenshots/now-playing.jpg)

## The player

- **Gapless playback** from a Rust engine (Symphonia decoding, cpal output) that plays FLAC, MP3, AAC, ALAC, Ogg, WAV and more, and shows each track's format, bit depth and sample rate.
- **Colours from the album.** The background is the blurred cover art. Text and accents adjust their shade for each part of the screen so they stay readable on any album, and everything fades smoothly when the album changes.
- **Now Playing** with cover, queue, synced lyrics, a visualizer and a kick/snare beat meter. Each part can be shown, hidden or resized, and the layout adapts to any window size.
- **DJ mode.** When the queue runs out, it keeps playing songs from your library that sound like what you were listening to. It matches on tags (genre, artist, year) and on the audio itself (tempo, key, loudness, timbre).
- **Your library, browsed by album or playlist**, with search across albums, artists and songs.
- **Android app** laid out for phones. Swipe between Library, Now Playing and Settings, and between lyrics, queue and visualizer under the cover. It plays music on the phone and from library servers, with the DJ and spectrum included.
- **Skips broken files.** Empty or half-downloaded files are left out of the library and listed under Settings, and they come back on their own once the full file is there, with their play counts intact.
- **Library servers.** [mplay3r-server](server/README.md) shares a music folder from a Raspberry Pi or another computer, and the desktop and phone apps play from it alongside your own music.

| Albums | Album page |
|---|---|
| ![Album grid](docs/screenshots/albums.jpg) | ![Album page](docs/screenshots/album.jpg) |

## The tagger

MPlay3r Tagger is a separate Windows app for getting a music folder into shape before the player reads it.

- **Two-pane layout.** Your files, grouped into albums, are on the left; the releases they match are on the right; a table at the bottom shows each tag's old and new value.
- **Online lookup** from MusicBrainz, Deezer and iTunes, with covers from the Cover Art Archive and Deezer and synced lyrics from LRCLIB. Albums are matched as a whole, and loose songs one by one.
- **Save only what you want:** tags, cover, lyrics or the rename, for the whole selection or single tracks. Files and folders are renamed from templates such as `{track:02} - {title}`.
- **Undo.** Every save is recorded in History and can be rolled back. Only the metadata is backed up, never the audio.
- **Soulseek search and download.** Find a song or a whole album in FLAC or MP3 320, or paste a list of songs and let **Get best** pick each one. Downloads are tagged, renamed and filed into your library automatically.

Its settings and backups live in `%APPDATA%\MPlay3r Tagger`, and the Soulseek password is kept in Windows Credential Manager.

On Windows, a library search also sends the search text to MusicBrainz, Deezer
and iTunes. **Online Results** groups pressings and formats by artist and album
while keeping named editions such as Deluxe separate. Click the cover to see
the tracklist. Use the download button on a card for the album or beside one
track for just that song.

Sign in once in Tagger and set your preferred format and music folder. The
player runs its bundled Tagger worker in the background. It checks local files,
downloads missing tracks, and tags and organizes the album together. If the
files need review, open Tagger and check Untagged. Use Tagger History to undo
saved changes.

## Install

Choose a Windows x64 download from the [latest release](https://github.com/Lazuli05/MPlay3r/releases/latest).

- **Installer** — Run `MPlay3r-<version>-installer.exe` to install for your Windows account. It adds a desktop shortcut and a Start Menu entry you can find by searching for MPlay3r. To update, close the player and run the newer installer. It replaces the installed copy and keeps your library and settings.
- **Portable** — Run `MPlay3r-<version>-portable.exe` directly. When switching to the installer, you can delete old portable EXEs yourself.

**Tagger:** download `MPlay3r-Tagger-<version>-installer.exe` (or the portable EXE) from the same release. It installs for your account with its own desktop and Start Menu shortcuts. Uninstalling it leaves your music, settings and backups in place.

The EXEs aren't code-signed, so Windows SmartScreen may warn you the first time. Choose **More info → Run anyway**.

**Android:** install the APK from [v0.2.4](https://github.com/Lazuli05/MPlay3r/releases/tag/v0.2.4) or a newer release that includes one. Android asks you to allow installs from your browser or file manager first.

**Library server:** see [server/README.md](server/README.md) for setting it up on a Raspberry Pi.

## Building from source

Before packaging the Windows player, build [Tagger](tagger/README.md) with
`./tagger/build.ps1`. The Windows resources in `app/package.json` reference its
versioned portable executable. For development, the player launches the Python
worker from `tagger/.venv`.

You need Node and Rust (with the MSVC toolchain on Windows).

```
cd app
npm install
npm run dist        # Windows x64 installer and portable EXEs in app/dist on Windows
npm run dist:fast   # unpacked build in app/dist/win-unpacked, for testing
npm run dev:web     # browser preview at http://localhost:5180
```

The tagger is Python (3.12, 64-bit) with a pywebview interface. You also need NSIS 3 for its installer:

```
cd tagger
./run.ps1            # run from source
./build.ps1          # portable and installer EXEs in tagger/dist
```

For Windows releases, keep the app ID (`app.mplay3r`), package name (`mplay3r`), and per-user install scope stable so the installer recognizes the previous version. Upload both EXEs from `app/dist` and both from `tagger/dist` to the release.

## Project layout

| Folder | What it is |
|---|---|
| `app/` | The player (Electron, Svelte 5, TypeScript) |
| `engine/` | Its Rust audio engine, loaded through napi-rs |
| `dj/` | The DJ's audio analysis and song picking, in Rust |
| `mobile/` | The Android app (Capacitor, Media3); see [mobile/README.md](mobile/README.md) |
| `server/` | The library server for a Raspberry Pi; see [server/README.md](server/README.md) |
| `tagger/` | MPlay3r Tagger, in Python; see [tagger/README.md](tagger/README.md). `tagger/app` and `tagger/engine` hold the older Electron tagger |
| `docs/` | Design notes, such as the [DJ module spec](docs/dj-module-spec.md) |

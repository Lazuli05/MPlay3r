# MPlay3r

A local music player: an Electron + Svelte 5 interface over a gapless Rust audio engine.

| Folder | What it is |
|---|---|
| `app/` | The player (Electron, Svelte 5, TypeScript) |
| `engine/` | Its Rust audio engine, loaded through napi-rs |
| `tagger/` | The tag, cover and lyrics editor, on the same stack |

## Building

Needs Node and Rust (MSVC toolchain on Windows).

```
cd app
npm install
npm run dist        # portable exe in app/dist
npm run dist:fast   # unpacked build in app/dist/win-unpacked, for testing
npm run dev:web     # browser preview at http://localhost:5180
```

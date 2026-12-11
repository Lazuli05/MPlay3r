# MPlay3r for Android

The same Svelte interface as the desktop app, laid out for phones, inside a [Capacitor](https://capacitorjs.com) shell. Playback uses Android's own media player (Media3 ExoPlayer), so it keeps playing in the background with lock-screen and headset controls.

- **Music on the phone:** read through Android's media library. The app asks for permission on first launch.
- **Library servers:** stream from [mplay3r-server](../server/README.md), for example on a Raspberry Pi.
- **Spectrum:** taken from the decoded audio inside the player.
- **DJ:** for songs on the phone, the same Rust analysis as the desktop, compiled to WebAssembly (`djwasm/`) and run in the background. For server songs, the server's own analysis.

## Building

You need Node, Rust with the `wasm32-unknown-unknown` target, and Android Studio (its JDK and the Android SDK).

```powershell
rustup target add wasm32-unknown-unknown
cd mobile
npm install
.\build.ps1          # signed release APK into dist\
.\build.ps1 -Debug   # debug APK
```

A release build needs a signing key. Put it in `android\keystore.properties`:

```
storeFile=mplay3r-release.jks
storePassword=...
keyAlias=mplay3r
keyPassword=...
```

Both files are git-ignored. **Back up the key.** Android only installs an update over an existing app if it is signed with the same key, so a lost key means uninstalling and losing the app's settings.

## Not supported on Android

- ALAC (Apple Lossless) files. Android's decoders don't support them; the desktop app does.
- Lyrics from `.lrc` files next to songs stored on the phone, because Android doesn't let apps read them alongside the music. Embedded lyrics work, and so do `.lrc` files for songs on a server.

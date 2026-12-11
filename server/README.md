# mplay3r-server

Shares a music folder over your home network, so MPlay3r on your phone and other computers can play it. Small enough for a Raspberry Pi Zero.

It reads tags, covers and lyrics, streams the files themselves (with seeking), and analyses each song for the DJ in the background. The players do the decoding and play back the original files, so the Pi doesn't transcode anything.

```
mplay3r-server --music /srv/music [--music /mnt/usb/music] [--port 8723] [--bind 0.0.0.0]
               [--data ~/.local/share/mplay3r-server] [--key SECRET]
               [--name "Living room Pi"] [--no-analysis] [--rescan-minutes 30]
```

| Option | Meaning |
|---|---|
| `--music` | A folder to share. Give it more than once for several. |
| `--port` | Port to listen on. Default 8723. |
| `--bind` | Address to listen on. Default `0.0.0.0` (every network the machine is on). |
| `--data` | Where the index, DJ analysis and cover thumbnails are kept. |
| `--key` | Optional shared secret. Players must enter it to connect. Can also be set with the `MPLAY3R_KEY` environment variable. |
| `--name` | Name shown in the players. Default: the machine's hostname. |
| `--no-analysis` | Skip the DJ analysis. Use this if the Pi is needed for other work. The DJ then matches on tags only. |
| `--rescan-minutes` | How often to look for new or changed files. Default 30. |

The server is plain HTTP with no encryption. Keep it on your home network and don't forward its port to the internet.

## Raspberry Pi setup

### 1. Build it (on your PC)

The Pi is too slow to compile this comfortably, so cross-compile on your PC with [cargo-zigbuild](https://github.com/rust-cross/cargo-zigbuild). It needs [Zig](https://ziglang.org/download/) on your PATH.

```powershell
rustup target add arm-unknown-linux-gnueabihf aarch64-unknown-linux-gnu
cargo install cargo-zigbuild --locked
```

Pick the target for your Pi and its OS:

| Pi | OS | Target |
|---|---|---|
| Pi Zero, Pi Zero W (ARMv6) | Raspberry Pi OS 32-bit | `arm-unknown-linux-gnueabihf` |
| Pi Zero 2 W, Pi 3/4/5 | Raspberry Pi OS 64-bit | `aarch64-unknown-linux-gnu` |
| Pi Zero 2 W, Pi 3/4/5 | Raspberry Pi OS 32-bit | `arm-unknown-linux-gnueabihf` |

```powershell
cd server
cargo zigbuild --release --target arm-unknown-linux-gnueabihf
```

The program is `target/<target>/release/mplay3r-server`.

If your Windows user folder has a space in it, linking fails with "'C:/Users/…' is not recognized". Point zigbuild's cache somewhere without spaces first:

```powershell
$env:CARGO_ZIGBUILD_CACHE_DIR = 'C:\Users\Public\zigbuild-cache'
```

### 2. Copy it to the Pi

```powershell
scp target/arm-unknown-linux-gnueabihf/release/mplay3r-server pi@raspberrypi.local:/tmp/
```

On the Pi:

```sh
sudo install -m 755 /tmp/mplay3r-server /usr/local/bin/
mplay3r-server --music /path/to/music   # try it; Ctrl+C to stop
```

### 3. Start it with the Pi

Save this as `/etc/systemd/system/mplay3r.service`, with your own user and music folder:

```ini
[Unit]
Description=MPlay3r library server
Wants=network-online.target
After=network-online.target

[Service]
User=pi
ExecStart=/usr/local/bin/mplay3r-server --music /home/pi/Music --name "Living room Pi"
# Optional: Environment=MPLAY3R_KEY=choose-a-secret
Nice=10
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now mplay3r
journalctl -u mplay3r -f   # watch it scan
```

For music on a USB drive, mount it at a fixed path (for example `/mnt/music` via `/etc/fstab`) and add `RequiresMountsFor=/mnt/music` under `[Unit]`.

### 4. Add it in MPlay3r

In **Settings → Library servers → Add a server**, enter the Pi's address, such as `raspberrypi.local` or `192.168.1.20`. The port defaults to 8723. Enter the key too if you set one. Its albums then appear in the library next to your own.

## How long it takes on a Pi Zero

- **Reading tags:** quick, a few minutes for thousands of songs.
- **DJ analysis:** decodes a few short excerpts of every song, so on a single-core Pi Zero the first pass can take many hours for a large library. It works one song at a time (the systemd unit above also gives it low priority) and saves as it goes, so restarts don't lose progress. Playback and browsing work the whole time.
- **Cover thumbnails:** made the first time each one is asked for, then kept in the data folder.

## API

Everything is JSON over HTTP. With a key set, each request needs `?k=KEY` or an `X-MPlay3r-Key` header.

| Endpoint | Returns |
|---|---|
| `GET /api/info` | Server id, name, version, track count, scan state |
| `GET /api/tracks` | Every track's tags and duration |
| `GET /api/features` | DJ analysis results |
| `GET /api/lyrics?p=PATH` | Sidecar `.lrc` or embedded lyrics |
| `GET /api/cover?p=PATH&s=160\|320\|640` | Cover thumbnail (JPEG) |
| `GET /api/stream?p=PATH` | The file itself, with Range support |
| `POST /api/rescan` | Looks for new and changed files now |

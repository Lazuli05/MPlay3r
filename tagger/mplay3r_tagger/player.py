"""Private desktop worker. Only the launching player gets a connection."""
import json
import ctypes
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

from .app import Api, Controller
from .settings import load_settings


def selection(full, index):
    if index is None:
        return full, f"{full.artist} - {full.title}"
    if type(index) is not int or not 0 <= index < len(full.tracks):
        raise ValueError("Unknown track")
    track = full.tracks[index]
    # Preserve the release's original disc, track number and total for tagging.
    return replace(full, tracks=[track]), f"{track.artist or full.artist} - {track.title}"


class Player:
    def __init__(self):
        self.c = Controller(headless=True)
        self.api = Api(self.c)

    def request(self, method, value, index=None):
        if method == "search":
            return self.api.web_releases(value)
        if not re.fullmatch(r"(?:mb:[a-f0-9-]{36}|(?:dz|it):[0-9]+)", value):
            raise ValueError("Invalid release")
        if method == "tracks":
            return self.api.preview_release(value)["tracks"]
        if method != "download":
            raise ValueError("Unknown operation")
        c = self.c
        c.settings = load_settings()
        if not c.settings.library_dir:
            raise ValueError("Choose a music library folder in Tagger.")
        if value not in c.album_cands:
            self.api.preview_release(value)
        full = c.album_cands[value]
        release, query = selection(full, index)
        owned = c.local.matches(full, c.settings)
        if index in owned or len(owned) == len(full.tracks):
            return {"folder": c.settings.library_dir, "moved": {}}
        if c.slsk.status != "online":
            state = c.slsk_connect()
            if state["status"] != "online":
                raise ValueError("Tagger could not sign in. " + state["text"])
        result = c.get_best_album(query, c.settings.soulseek.preferred_format, release)
        if result.get("owned"):
            return {"folder": c.settings.library_dir, "moved": {}}
        if not result["ok"]:
            raise ValueError("No complete match in your Tagger format. Try another release or format.")
        job = c.slsk.albums[result["download"]]
        last_change = time.monotonic()
        previous = None
        while True:
            if job.state != "complete":
                progress = (job.attempts, [(d.state, d.progress) for d in c.slsk._album_files(job)])
                if previous != progress:
                    previous, last_change = progress, time.monotonic()
                elif time.monotonic() - last_change > 900 or c.slsk.status != "online":
                    c.slsk.abort(job.id)
                    raise ValueError("Transfer stalled or disconnected. Try again.")
            if job.state in ("failed", "aborted"):
                raise ValueError(job.error or "Transfer stopped")
            if job.import_status == "In library":
                return {"folder": c.settings.library_dir, "moved": job.moved}
            if job.import_status in ("Review in Tagger", "Import failed"):
                c.review_signal.touch()
                reason = job.error or "Could not verify every track."
                raise ValueError(f"{reason} Check Files in Tagger.")
            time.sleep(0.5)


def serve(name):
    import msvcrt
    if not re.fullmatch(r"mplay3r-[0-9a-f]{32}", name):
        raise ValueError("Invalid player pipe")
    with open("\\\\.\\pipe\\" + name, "r+b", buffering=0) as pipe:
        player = Player()
        lock = threading.Lock()
        handle = ctypes.c_void_p(msvcrt.get_osfhandle(pipe.fileno()))
        available = ctypes.c_ulong()

        def respond(msg):
            try:
                reply = {"result": player.request(msg["method"], msg["value"], msg.get("index"))}
            except Exception as exc:
                reply = {"error": str(exc) or "Tagger request failed"}
            with lock:
                pipe.write((json.dumps({"id": msg["id"], **reply}) + "\n").encode())

        # Keep browsing responsive during a transfer. Serialize writes and
        # account use, and finish accepted imports if the player closes.
        with ThreadPoolExecutor(2) as searches, ThreadPoolExecutor(1) as downloads:
            pending = b""
            # A synchronous Windows pipe read also blocks writes on that
            # handle. Read only available bytes so replies can go out.
            while ctypes.windll.kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None):
                if not available.value:
                    time.sleep(0.05)
                    continue
                try:
                    chunk = pipe.read(65536)
                except OSError:
                    break
                if not chunk:
                    break
                pending += chunk
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    msg = json.loads(line)
                    pool = downloads if msg["method"] == "download" else searches
                    pool.submit(respond, msg)
        if player.c.slsk.client:
            player.c.slsk.disconnect()

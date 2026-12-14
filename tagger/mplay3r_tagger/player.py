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


def _name(path):
    return re.split(r"[\\/]", path or "")[-1].casefold()


def job_progress(job, files, missing, write=None):
    """Per-song progress of an album job for the player: {"phase", "tracks"}.
    Each track is {"i": index in the player's tracklist, "state", "pct"}.
    `missing` maps the job's tracklist positions to the player's indices."""
    hits = {h.path: h.id for h in job.folder.files}
    saved = {_name(r["path"]) for r in write.results if r.get("ok")} if write else set()
    tracks = []
    for d in files:
        if d.extra:
            continue
        pos = job.folder.track_of.get(hits.get(d.path, ""), -1)
        if not 0 <= pos < len(missing):
            continue
        if job.import_status in ("Saving", "In library"):
            done = job.import_status == "In library" or (d.local_path and any(
                n.endswith(_name(d.local_path)) for n in saved))
            state, pct = ("tagged" if done else "tagging"), 100
        elif job.import_status:
            state, pct = "tagging", 100
        elif d.state == "complete":
            state, pct = "downloaded", 100
        elif d.state == "downloading":
            state, pct = "downloading", max(0, min(99, int(d.progress * 100)))
        elif d.state == "failed":
            state, pct = "failed", 0
        else:
            state, pct = "queued", 0
        tracks.append({"i": missing[pos], "state": state, "pct": pct})
    if job.state == "listing":
        phase = "connecting"
    elif job.import_status == "Saving":
        phase = "saving"
    elif job.import_status:
        phase = "tagging"
    else:
        phase = "downloading"
    return {"phase": phase, "attempt": job.attempts, "tracks": tracks}


class Player:
    def __init__(self):
        self.c = Controller(headless=True)
        self.api = Api(self.c)

    def request(self, method, value, index=None, report=lambda progress: None):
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
        wanted = range(len(full.tracks)) if index is None else [index]
        waiting = [{"i": i, "state": "queued", "pct": 0} for i in wanted if i not in owned]
        if c.slsk.status != "online":
            report({"phase": "signing-in", "tracks": waiting})
            state = c.slsk_connect()
            if state["status"] != "online":
                raise ValueError("Tagger could not sign in. " + state["text"])
        report({"phase": "searching", "tracks": waiting})
        result = c.get_best_album(query, c.settings.soulseek.preferred_format, release)
        if result.get("owned"):
            return {"folder": c.settings.library_dir, "moved": {}}
        if not result["ok"]:
            raise ValueError("No complete match in your Tagger format. Try another release or format.")
        job = c.slsk.albums[result["download"]]
        # The job's tracklist is the release's tracks minus the ones already owned.
        local = [i for i in range(len(release.tracks)) if i not in job.existing]
        missing = local if index is None else [index for _ in local]
        last_change = time.monotonic()
        previous = sent = None
        while True:
            write = next((w for w in list(c.writer.jobs) if c.auto_writes.get(w.id) is job), None)
            snapshot = job_progress(job, c.slsk._album_files(job), missing, write)
            if snapshot != sent:
                sent = snapshot
                report(snapshot)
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

        def send(msg_id, reply):
            with lock:
                pipe.write((json.dumps({"id": msg_id, **reply}) + "\n").encode())

        def respond(msg):
            def report(progress):
                try:
                    send(msg["id"], {"progress": progress})
                except OSError:
                    pass        # the player closed; keep importing
            try:
                reply = {"result": player.request(msg["method"], msg["value"], msg.get("index"), report)}
            except Exception as exc:
                reply = {"error": str(exc) or "Tagger request failed"}
            send(msg["id"], reply)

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

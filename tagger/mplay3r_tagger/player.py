import json
import os
import re
import socket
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
    return replace(full, tracks=[track]), f"{track.artist or full.artist} - {track.title}"


def _name(path):
    return re.split(r"[\\/]", path or "")[-1].casefold()


def job_progress(job, files, missing, write=None):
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
        self.shares = []
        self.signing_in = threading.Lock()

    def sign_in(self):
        c = self.c
        with self.signing_in:
            c.settings = load_settings()
            if c.slsk.status != "online":
                state = c.slsk_connect(shares=[])
                if state["status"] != "online":
                    raise ValueError("Tagger could not sign in. " + state["text"])
            c.slsk.share(self.shares)

    def share(self):
        slsk = self.c.slsk
        if not self.shares:
            slsk.kicked = False
            slsk.share([])
        elif slsk.kicked:
            raise ValueError("Your Soulseek account signed in elsewhere. Turn sharing off and on to resume.")
        else:
            self.sign_in()
        return f"Sharing as {slsk.username}"

    def request(self, method, value, index=None, report=lambda progress: None):
        if method == "share":
            return self.share()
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
            self.sign_in()
        report({"phase": "searching", "tracks": waiting})
        result = c.get_best_album(query, c.settings.soulseek.preferred_format, release)
        if result.get("owned"):
            return {"folder": c.settings.library_dir, "moved": {}}
        if not result["ok"]:
            raise ValueError("No complete match in your Tagger format. Try another release or format.")
        job = c.slsk.albums[result["download"]]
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


def serve(port):
    with socket.create_connection(("127.0.0.1", port)) as conn, conn.makefile(encoding="utf-8") as lines:
        conn.sendall((os.environ.pop("MPLAY3R_PLAYER_TOKEN") + "\n").encode())
        player = Player()
        lock = threading.Lock()

        def send(msg_id, reply):
            with lock:
                conn.sendall((json.dumps({"id": msg_id, **reply}) + "\n").encode())

        def respond(msg):
            def report(progress):
                try:
                    send(msg["id"], {"progress": progress})
                except OSError:
                    pass
            try:
                reply = {"result": player.request(msg["method"], msg["value"], msg.get("index"), report)}
            except Exception as exc:
                reply = {"error": str(exc) or "Tagger request failed"}
            send(msg["id"], reply)

        with ThreadPoolExecutor(3) as requests, ThreadPoolExecutor(1) as downloads:
            try:
                for line in lines:
                    msg = json.loads(line)
                    if msg["method"] == "share":
                        player.shares = msg["value"]
                    (downloads if msg["method"] == "download" else requests).submit(respond, msg)
            except OSError:
                pass
            player.shares = []
            player.share()
        player.c.slsk.disconnect()
    os._exit(0)

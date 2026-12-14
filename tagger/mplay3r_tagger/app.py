"""Controller: owns the loaded clusters, runs lookups and Soulseek work in the
background, and exposes everything to the web UI through pywebview's js_api."""

from __future__ import annotations

import json
import os
import shutil
import queue
import threading
import time
import traceback
from pathlib import Path

from . import __version__
from . import planner
from . import settings as settings_mod
from .covers import CoverStore
from .lookup import Aborted, Lookup
from .local_library import LocalLibrary, album_folder
from .models import FIELD_LABELS, FIELDS, AlbumCandidate, Folder, SongCandidate, Track, to_jsonable
from .server import MediaServer
from .soulseek import AlbumJob, Soulseek, parse_entry, split_query
from .textmatch import sanitize_component
from .tags import discover, read_track
from .writer import Journal, WriteQueue, build_job, run_job


def default_download_dir() -> str:
    return str(Path.home() / "Downloads" / "Untagged")


def old_download_dir() -> Path:
    return Path.home() / "Downloads" / "Soulseek"


def _inside(path: str, root: str) -> bool:
    try:
        return os.path.commonpath([os.path.normcase(os.path.abspath(path)),
                                   os.path.normcase(os.path.abspath(root))]) == os.path.normcase(os.path.abspath(root))
    except ValueError:
        return False


def album_moves(files, dest: Path) -> list[tuple[str, Path]]:
    """Where each finished file of an album goes inside dest. aioslsk saves flat and may add
    " (1)" to names, so a track's .lrc takes the track's final name (the tagger then keeps
    them together when it renames). Covers and lyrics never overwrite an existing file."""
    audio = [d for d in files if not getattr(d, "extra", False)]
    multi = len({d.path.rsplit("\\", 2)[-2] for d in audio if "\\" in d.path}) > 1
    out, taken, stem_of = [], set(), {}

    def remote_key(d):      # same remote folder and name without extension
        head, _, name = d.path.rpartition("\\")
        return head.lower(), name.rsplit(".", 1)[0].lower()

    for d in sorted(files, key=lambda d: getattr(d, "extra", False)):
        if not d.local_path or not os.path.exists(d.local_path):
            continue
        fname = Path(d.local_path).name
        if multi:       # CD1/CD2 files often share names: keep them apart
            fname = f"{sanitize_component(d.path.rsplit(chr(92), 2)[-2])} - {fname}"
        if not getattr(d, "extra", False):
            stem_of[remote_key(d)] = Path(fname).stem
        elif fname.lower().endswith(".lrc") and remote_key(d) in stem_of:
            fname = stem_of[remote_key(d)] + ".lrc"
        target = dest / fname
        if getattr(d, "extra", False):
            n = 2
            while target.exists() or os.path.normcase(str(target)) in taken:
                target = dest / f"{Path(fname).stem} ({n}){Path(fname).suffix}"
                n += 1
        taken.add(os.path.normcase(str(target)))
        out.append((d.local_path, target))
    return out


class Controller:
    def __init__(self, *, headless=False):
        self.data = settings_mod.data_dir()
        self.settings = settings_mod.load_settings()
        self.covers = CoverStore(self.data / ("player-covers" if headless else "cover-cache"))
        self.covers.clear()
        self.lookup = Lookup(self.covers, self.data)
        self.server = None if headless else MediaServer(self.covers)
        self.journal = Journal(self.data / "backups")
        self.folders: dict[str, Folder] = {}
        self.lock = threading.RLock()
        self.scan_lock = threading.Lock()
        self.window = None
        self.events: queue.Queue = queue.Queue()
        self.cancel = threading.Event()
        self.lookup_q: queue.Queue = queue.Queue()
        self.lookup_busy = ""
        self.lookup_pending: set[str] = set()
        self.album_cands: dict[str, AlbumCandidate] = {}
        self.release_titles = {}
        self.local = LocalLibrary()
        self.auto_writes: dict[str, AlbumJob] = {}
        self.song_cands: dict[str, SongCandidate] = {}
        self.writer = WriteQueue(self.journal, lambda: self.emit("queue", self.writer.state()), self._job_done)
        self.slsk = Soulseek(self.emit, self._download_done)
        self.slsk.on_album_complete = self._album_done
        self.untagged_loaded = False
        self.review_signal = self.data / "pending-review"
        if not headless:
            threading.Thread(target=self._event_pump, name="events", daemon=True).start()
            threading.Thread(target=self._lookup_loop, name="lookup-worker", daemon=True).start()

    # ------------------------------------------------------------ events
    def emit(self, kind: str, payload) -> None:
        if self.server:
            self.events.put((kind, payload))

    def _event_pump(self):
        while True:
            batch = [self.events.get()]
            time.sleep(0.06)
            while not self.events.empty():
                batch.append(self.events.get_nowait())
            # coalesce: keep only the newest of each kind/id
            seen, out = set(), []
            for kind, payload in reversed(batch):
                key = (kind, payload.get("id") if isinstance(payload, dict) and kind == "folder" else None)
                if key in seen and kind not in ("toast", "removed", "slsk-best"):
                    continue
                seen.add(key)
                out.append({"kind": kind, "payload": payload})
            out.reverse()
            self.server.broadcast(json.dumps(out))

    def toast(self, text: str, level: str = "info"):
        self.emit("toast", {"text": text, "level": level})

    # ------------------------------------------------------------ views
    def cover_view(self, c):
        if not c:
            return None
        return {"id": c.id, "url": self.server.cover_url(c.id), "w": c.width, "h": c.height,
                "ow": c.orig_width, "oh": c.orig_height, "source": c.source}

    def track_view(self, t: Track) -> dict:
        pl = t.proposed_lyrics
        return {
            "id": t.id, "path": t.path, "fileName": t.file_name, "format": t.format, "bitrate": t.bitrate,
            "sampleRate": t.sample_rate, "bitDepth": t.bit_depth, "duration": t.duration, "size": t.file_size,
            "current": t.current, "proposed": t.proposed, "accepted": t.accepted, "edited": t.edited,
            "confidence": t.confidence, "source": t.source, "hasCover": t.has_cover, "coverNote": t.cover_note,
            "coverW": t.cover_width, "coverH": t.cover_height,
            "embeddedCover": self.server.embedded_url(t.path, t.saved_at) if t.has_cover else None,
            "proposedCover": self.cover_view(t.proposed_cover), "useCover": t.use_cover,
            "lyrics": {"hasLrc": t.has_lrc, "lrcSynced": t.lrc_synced, "embedded": bool(t.embedded_lyrics),
                       "embeddedSynced": t.embedded_lyrics_synced,
                       "proposed": None if not pl else {"note": pl.note, "synced": pl.synced,
                                                        "instrumental": pl.instrumental, "source": pl.source,
                                                        "hasText": bool(pl.text)},
                       "use": t.use_lyrics},
            "target": t.target_path, "pending": t.pending_parts(), "releaseIndex": t.release_index,
            "include": t.include, "error": t.error, "lastResult": t.last_result, "origin": t.origin,
            "savedAt": t.saved_at, "remasterMismatch": t.remaster_mismatch,
            "identity": planner.identity_problem(t),
            "audio": self.server.audio_url(t.path),
        }

    def folder_view(self, fp: Folder) -> dict:
        rel = fp.release
        return {
            "id": fp.id, "name": fp.name, "folder": fp.folder, "artist": fp.artist, "album": fp.album,
            "year": fp.year, "mixed": fp.mixed, "status": fp.status, "note": fp.note, "origin": fp.origin,
            "busy": fp.id in self.writer.busy_folders() or fp.id == self.lookup_busy,
            "queued": fp.id in self.lookup_pending,
            "localCover": self.server.image_url(fp.local_cover_path) if fp.local_cover_path else None,
            "release": None if not rel else {
                "id": rel.id, "source": rel.source, "title": rel.title, "artist": rel.artist, "year": rel.year,
                "trackCount": rel.track_count, "label": rel.label, "genres": rel.genres,
                "tracks": [{"title": r.title, "artist": r.artist, "number": r.number, "disc": r.disc,
                            "discs": r.discs, "duration": r.duration} for r in rel.tracks or []]},
            "releaseConfidence": fp.release_confidence,
            "tracks": [self.track_view(t) for t in fp.tracks],
        }

    def push(self, fp: Folder):
        if self.server:
            self.emit("folder", self.folder_view(fp))

    def find_track(self, tid: str) -> tuple[Folder, Track] | tuple[None, None]:
        with self.lock:
            for fp in self.folders.values():
                for t in fp.tracks:
                    if t.id == tid:
                        return fp, t
        return None, None

    # ------------------------------------------------------------ adding
    def add_paths(self, paths: list[str], origin: str = "", hints: dict[str, tuple[str, str]] | None = None,
                  auto: bool = False, album: bool = False) -> list[str]:
        groups = discover(paths)
        # Drops and completed transfers can target the same folder concurrently.
        # Serialize the check/read/merge without holding the UI lock during I/O.
        with self.scan_lock:
            return self._merge_scan(groups, origin, hints, auto, album)

    @property
    def untagged_dir(self) -> str:
        return self.settings.soulseek.download_dir or default_download_dir()

    def load_untagged(self) -> None:
        """List whatever is waiting in the Untagged folder. Files there always move
        into the library on Save, even after the tagger was closed and reopened."""
        root = Path(self.untagged_dir)
        old = old_download_dir()
        if not self.settings.soulseek.download_dir and old.is_dir() and not _inside(str(old), str(root)):
            # Downloads from before the Untagged folder existed.
            root.mkdir(parents=True, exist_ok=True)
            for item in list(old.iterdir()):
                if not (root / item.name).exists():
                    try:
                        shutil.move(str(item), str(root / item.name))
                    except OSError:
                        pass
            try:
                old.rmdir()
            except OSError:
                pass
        if root.is_dir():
            ids = self.add_paths([str(root)])
            if ids:
                self.toast(f"Loaded {len(ids)} folder(s) from Untagged")

    def watch_reviews(self):
        """Refresh completed player imports when the worker signals a failure."""
        def stamp():
            try:
                return self.review_signal.stat().st_mtime_ns
            except OSError:
                return 0

        seen = stamp()
        self.load_untagged()
        while True:
            time.sleep(2)
            current = stamp()
            if current != seen:
                root = Path(self.untagged_dir)
                try:
                    # Loose files in the root may still be transferring.
                    ids = self.add_paths([str(p) for p in root.iterdir() if p.is_dir()])
                    if ids:
                        self.toast("Player download needs review in Files", "warn")
                    seen = current
                except OSError:
                    continue

    def _merge_scan(self, groups, origin, hints, auto, album):
        added_ids, new_tracks = [], {}
        untagged = self.untagged_dir
        for folder, files in groups.items():
            src, is_album = origin, album
            if not src and _inside(folder, untagged):
                # Loose songs sit in the Untagged root; albums get their own folder.
                src = "soulseek"
                is_album = os.path.normcase(os.path.abspath(folder)) != os.path.normcase(os.path.abspath(untagged))
            with self.lock:
                existing = self.folders.get(folder)
                known = {os.path.normcase(t.path) for t in existing.tracks if not t.error} if existing else set()
            files = [f for f in files if os.path.normcase(f) not in known]
            if not files:
                continue
            if existing:
                fresh = [read_track(Path(f)) for f in files]
                for t in fresh:
                    t.origin = src
                with self.lock:
                    retry = {os.path.normcase(t.path) for t in fresh}
                    existing.tracks[:] = [t for t in existing.tracks if os.path.normcase(t.path) not in retry]
                    existing.tracks.extend(fresh)
                    planner.summarise(existing, self.settings)
                fp = existing
            else:
                fp = planner.scan_folder(folder, files, self.settings, self.lookup, src)
                if src == "soulseek" and not is_album:
                    fp.mixed = True
                with self.lock:
                    self.folders[folder] = fp
                fresh = fp.tracks
            # Only persist automatically when the stream reader actually lacked
            # a rate. Normal files get the calculated tag with their next Save.
            repairs = {t.id for t in fresh if t.recovered_bitrate and t.accepted == ["bitrate"]}
            if repairs:
                job = build_job(fp, {"tags"}, self.settings, repairs)
                if job:
                    job.label = "Recovered bitrate: " + fp.name
                    job.folder_cover_action = "keep"
                    try:
                        run_job(job, self.journal)
                    except OSError as exc:
                        self.toast(f"Could not journal bitrate repair: {exc}", "warn")
                    saved = {r["path"] for r in job.results if r["ok"]}
                    for t in fresh:
                        if t.path in saved:
                            t.current["bitrate"] = t.proposed["bitrate"]
                            if "bitrate" in t.accepted:
                                t.accepted.remove("bitrate")
                            t.last_result = "Saved recovered bitrate"
                    if job.failed:
                        error = next(r["error"] for r in job.results if not r["ok"])
                        self.toast("Could not save recovered bitrate: " + error, "warn")
                    self.emit("history", self.journal.list()[:80])
            for t in fresh:
                if hints and os.path.normcase(t.path) in hints and not t.current["title"]:
                    t.hint_artist, t.hint_title = hints[os.path.normcase(t.path)]
            new_tracks[fp.id] = {t.id for t in fresh}
            added_ids.append(fp.id)
            self.push(fp)
        if auto:
            for fid, tids in new_tracks.items():
                self.queue_lookup(fid, only=tids, auto_save=self.settings.soulseek.auto_save)
        return added_ids

    def remove(self, folder_ids: list[str], track_ids: list[str]) -> None:
        with self.lock:
            for fid in folder_ids:
                self.folders.pop(fid, None)
            if track_ids:
                tids = set(track_ids)
                for fid, fp in list(self.folders.items()):
                    before = len(fp.tracks)
                    fp.tracks = [t for t in fp.tracks if t.id not in tids]
                    if not fp.tracks:
                        self.folders.pop(fid)
                        folder_ids.append(fid)
                    elif len(fp.tracks) != before:
                        planner.summarise(fp, self.settings)
                        self.push(fp)
        self.emit("removed", {"ids": folder_ids})

    # ------------------------------------------------------------ lookup
    def queue_lookup(self, fid: str, only: set[str] | None = None, auto_save: bool = False, release: str = ""):
        """release: a known release id ("mb:…") to apply instead of searching."""
        self.lookup_pending.add(fid)
        self.lookup_q.put((fid, only, auto_save, release))
        fp = self.folders.get(fid)
        if fp:
            self.push(fp)

    def _lookup_loop(self):
        while True:
            fid, only, auto_save, release = self.lookup_q.get()
            self.lookup_pending.discard(fid)
            fp = self.folders.get(fid)
            if not fp or self.cancel.is_set():
                if self.lookup_q.empty():
                    self.cancel.clear()
                    self.emit("status", {"text": ""})
                continue
            self.lookup_busy = fid
            self.push(fp)
            try:
                full = None
                if release:
                    self.emit("status", {"text": f"Loading the release for {fp.name}…"})
                    full = self.lookup.resolve_album(release, self.settings, self.cancel)
                if full:
                    for t in fp.tracks:
                        t.confidence = 0
                    planner.apply_album(self.lookup, fp, full, self.settings, False)
                    planner.check_identities(self.lookup, fp.tracks, lambda s: self.emit("status", {"text": s}),
                                             self.cancel)
                    fp.status = "matched"
                else:
                    planner.match_folder(self.lookup, fp, self.settings,
                                         lambda s: self.emit("status", {"text": s}), self.cancel, only)
                if auto_save and fp.status == "matched":
                    sure = all(t.confidence >= 0.8 and not planner.identity_problem(t)
                               for t in fp.tracks if only is None or t.id in only)
                    if sure:
                        self.save([fid], ["tags", "cover", "lyrics", "rename"], list(only) if only else None)
            except Aborted:
                fp.status = "new"
                fp.note = "Lookup cancelled"
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                fp.status = "error"
                fp.note = str(e)
            self.lookup_busy = ""
            self.push(fp)
            if self.lookup_q.empty():
                self.cancel.clear()
                self.emit("status", {"text": ""})

    # ------------------------------------------------------------ saving
    def save(self, folder_ids: list[str], parts: list[str], track_ids: list[str] | None = None) -> int:
        n = 0
        only = set(track_ids) if track_ids else None
        for fid in folder_ids:
            fp = self.folders.get(fid)
            if not fp:
                continue
            job = build_job(fp, set(parts), self.settings, only)
            if job:
                fp.status = "saving"
                self.writer.add(job)
                self.push(fp)
                n += 1
        return n

    def _job_done(self, job):
        download = self.auto_writes.pop(job.id, None)
        if download:
            if job.status == "done" and not job.failed and len(job.results) == len(job.tracks):
                download.local_dir = str(Path(job.results[0]["final"]).parent)
                download.moved = {r["path"]: r["final"] for r in job.results
                                  if r["path"] in download.existing.values() and r["path"] != r["final"]}
                self.local.remember(download.auto_release, (r["final"] for r in job.results))
                download.import_status = "In library"
                self.toast(f"Added {download.title} to your library")
            else:
                download.error = job.error or next((r["error"] for r in job.results if not r["ok"]), "Save cancelled.")
                download.import_status = "Review in Tagger"
            self.slsk._emit_downloads()
        fp = self.folders.get(job.folder_id)
        if not fp:
            return
        if job.status == "cancelled":
            fp.status = "matched"
            self.push(fp)
            return
        by_path = {r["path"]: r for r in job.results}
        with self.lock:
            for i, t in enumerate(fp.tracks):
                r = by_path.get(t.path)
                if not r:
                    continue
                if not r["ok"]:
                    t.last_result = f"Failed: {r.get('error')}"
                    continue
                fresh = read_track(Path(r["final"]))
                fresh.origin = t.origin
                fresh.release_index = t.release_index
                fresh.confidence = t.confidence
                fresh.source = t.source
                fresh.saved_at = time.time()
                fresh.last_result = "Saved " + ", ".join(r["parts"])
                fp.tracks[i] = fresh
            dirs = {str(Path(t.path).parent) for t in fp.tracks}
            if len(dirs) == 1:
                fp.folder = next(iter(dirs))
                fp.name = Path(fp.folder).name
            planner.summarise(fp, self.settings)
            fp.status = "error" if job.status == "error" else "saved"
            fp.note = job.error or (f"{job.failed} failed" if job.failed else "")
        self.push(fp)
        if job.failed:
            self.toast(f"{job.label}: {job.failed} file(s) failed to save", "error")
        self.emit("history", self.journal.list()[:80])

    # ------------------------------------------------------------ soulseek
    def slsk_connect(self, username: str | None = None, password: str | None = None) -> dict:
        s = self.settings
        if username is not None:
            self.settings = settings_mod.update_settings(s, {"soulseek": {"username": username}})
            if password:
                settings_mod.set_soulseek_password(username, password)
        s = self.settings
        pw = password or settings_mod.get_soulseek_password(s.soulseek.username)
        shares = [s.library_dir] if s.soulseek.share_library and s.library_dir else []
        return self.slsk.connect(s.soulseek.username, pw, self.untagged_dir,
                                 s.soulseek.listen_port, s.soulseek.upload_slots, shares)

    def find_album(self, query: str) -> dict | None:
        """Look the album up online so Soulseek folders can be checked against its tracklist."""
        artist, title = split_query(query)
        try:
            cands = self.lookup.search_albums(artist, title, 0, self.settings)
        except Exception:  # noqa: BLE001
            return None
        cands = [c for c in cands if c.score >= 0.7][:3]
        for cand in cands:
            try:
                full = self.lookup.resolve_album(cand.id, self.settings)
            except Exception:  # noqa: BLE001
                full = None
            if full and full.tracks:
                self.album_cands[full.id] = full
                return self.album_info(full)
        return None

    @staticmethod
    def album_info(full):
        return {"id": full.id, "title": full.title, "artist": full.artist, "year": full.year,
                "source": full.source, "cover": full.cover_url, "trackCount": len(full.tracks),
                "tracks": [{"title": t.title, "duration": t.duration, "number": t.number, "disc": t.disc}
                           for t in full.tracks]}

    def slsk_search(self, query: str, want: str, mode: str = "song") -> int:
        mode, query = parse_entry(query, mode)
        ticket = self.slsk.search(query, want, mode=mode)
        if mode == "album":
            threading.Thread(target=lambda: self.slsk.set_album(ticket, self.find_album(query)), daemon=True).start()
        return ticket

    def get_best(self, query: str, want: str, mode: str = "song") -> dict:
        mode, query = parse_entry(query, mode)
        if mode == "album":
            return self.get_best_album(query, want)
        return self.get_best_song(query, want)

    def get_best_album(self, query: str, want: str, selected: AlbumCandidate | None = None) -> dict:
        album = self.album_info(selected) if selected else None
        existing = {}
        if selected:
            existing = {i: t.path for i, t in self.local.matches(selected, self.settings).items()}
            album["tracks"] = [t for i, t in enumerate(album["tracks"]) if i not in existing]
            album["trackCount"] = len(album["tracks"])
            if not album["tracks"]:
                return {"ok": True, "owned": True}
        ticket = self.slsk.search(query, want, mode="album")
        if not selected:
            self.emit("slsk-best", {"query": query, "ticket": ticket, "state": "searching", "mode": "album"})
            album = self.find_album(query)
        self.slsk.set_album(ticket, album)
        deadline = time.time() + 20
        best = []
        while time.time() < deadline:
            time.sleep(1.0)
            if time.time() > deadline - 12:      # give results ~8 s to arrive first
                best = self.slsk.best_albums(ticket)
                if len(best) >= 2 and best[0].free_slot:
                    break
        if not best:
            if not selected:
                self.emit("slsk-best", {"query": query, "ticket": ticket, "state": "none", "mode": "album"})
            why = "with the whole tracklist " if album else ""
            self.toast(f"No {self._want_label(want)} folder {why}found for “{query}”", "warn")
            return {"ok": False, "ticket": ticket}
        title = f"{album['artist']} - {album['title']}" if album else query
        job = self.slsk.download_album(best[0], query, title, album["id"] if album else "", best[1:],
                                       album["tracks"] if album else None, auto_release=selected, existing=existing)
        if not selected:
            self.emit("slsk-best", {"query": query, "ticket": ticket, "state": "downloading", "download": job.id,
                                    "mode": "album"})
        return {"ok": True, "ticket": ticket, "download": job.id}

    def download_folder(self, ticket: int, folder_id: str) -> bool:
        st = self.slsk.searches.get(ticket)
        folder = self.slsk.folder(ticket, folder_id)
        if not st or not folder:
            self.toast("That folder isn't in the results any more", "warn")
            return False
        album = st.album
        title = f"{album['artist']} - {album['title']}" if album else f"{folder.user} › {folder.name}"
        if st.mode == "song":
            title = folder.name
        self.slsk.download_album(folder, st.query, title, album["id"] if album else "", [],
                                 album["tracks"] if album else None)
        return True

    def _album_done(self, job, files) -> None:
        try:
            self._collect_album(job, files)
        except Exception as exc:
            job.error = str(exc)
            job.import_status = "Import failed"
            self.slsk._emit_downloads()
            self.toast(f"Could not import {job.title}: {exc}", "error")

    def _collect_album(self, job, files):
        """Gather the album's files (aioslsk saves them flat) into one folder, then tag it."""
        base = self.untagged_dir
        name = sanitize_component(job.title) or "Album"
        dest = Path(base) / name
        n = 2
        while str(dest) in self.folders or (dest.exists() and any(dest.iterdir())):
            dest = Path(base) / f"{name} ({n})"
            n += 1
        dest.mkdir(parents=True, exist_ok=True)
        for src, target in album_moves(files, dest):
            try:
                shutil.move(src, target)
            except OSError:
                continue
        job.local_dir = str(dest)
        self.slsk._emit_downloads()
        self.toast(f"Downloaded {job.title}")
        ids = self.add_paths([str(dest)], origin="soulseek", album=True)
        if job.auto_release:
            fp = self.folders.get(ids[0]) if len(ids) == 1 else None
            if fp:
                if job.existing:
                    # Only join verified local files after the missing audio arrived.
                    # Keep the staging directory as the writer's sidecar source.
                    local = self.local.matches(job.auto_release, self.settings)
                    if any(i not in local or local[i].path != path for i, path in job.existing.items()):
                        raise ValueError("Library files changed during download. Review in Tagger.")
                    for i in job.existing:
                        local[i].origin = "soulseek"
                        fp.tracks.append(local[i])
                planner.apply_album(self.lookup, fp, job.auto_release, self.settings, force=True)
                planner.plan_targets(fp, self.settings, album_folder(job.auto_release, self.settings))
                planner.check_identities(self.lookup, fp.tracks)
                fp.status = "matched"
                self.push(fp)
                if (len(fp.tracks) == len(job.auto_release.tracks) and self.settings.library_dir
                        and all(t.release_index >= 0 and t.confidence >= 0.8
                                and _inside(t.target_path or t.path, self.settings.library_dir)
                                and (t.path not in job.existing.values() or job.existing.get(t.release_index) == t.path)
                                and not planner.identity_problem(t)
                                for t in fp.tracks)):
                    planner.fetch_missing_lyrics(self.lookup, fp.tracks, self.settings,
                                                 lambda text: self.emit("status", {"text": text}))
                    write = build_job(fp, {"tags", "cover", "lyrics", "rename"}, self.settings)
                    if write:
                        job.import_status = "Saving"
                        self.auto_writes[write.id] = job
                        fp.status = "saving"
                        self.writer.add(write)
                        self.push(fp)
                        self.slsk._emit_downloads()
                        return
            job.error = "Track count or tags did not match the selected release."
            if fp:
                for t in fp.tracks:
                    if t.error or t.release_index < 0 or t.confidence < 0.8 or planner.identity_problem(t):
                        job.error = (t.error or planner.identity_problem(t)
                                     or f"Couldn't match {t.file_name} to the selected release.")
                        break
            job.import_status = "Review in Tagger"
            self.slsk._emit_downloads()
            self.toast(f"Could not verify every track in {job.title}. Check Untagged before saving.", "warn")
        elif self.settings.soulseek.auto_lookup:
            for fid in ids:
                self.queue_lookup(fid, auto_save=self.settings.soulseek.auto_save, release=job.release_id)

    def get_best_song(self, query: str, want: str) -> dict:
        """Search, wait for results, download the best match (with fallbacks)."""
        artist, title = split_query(query)
        hint = {"duration": 0.0}

        def resolve():
            try:
                c = self.lookup.search_songs(title, artist, "", 0, self.settings, True)
                if c and c[0].score >= 0.7:
                    hint["duration"] = c[0].duration
            except Exception:
                pass

        resolver = threading.Thread(target=resolve, daemon=True)
        resolver.start()
        ticket = self.slsk.search(query, want)
        self.emit("slsk-best", {"query": query, "ticket": ticket, "state": "searching"})
        deadline = time.time() + 15
        best = []
        while time.time() < deadline:
            time.sleep(1.0)
            if time.time() > deadline - 9:      # give results ~6 s to arrive first
                st = self.slsk.searches.get(ticket)
                if st and hint["duration"]:
                    st.duration_hint = hint["duration"]
                best = self.slsk.best(ticket)
                if len(best) >= 3 and best[0].free_slot:
                    break
        if not best:
            self.emit("slsk-best", {"query": query, "ticket": ticket, "state": "none"})
            self.toast(f"No {self._want_label(want)} match found for “{query}”", "warn")
            return {"ok": False, "ticket": ticket}
        dl = self.slsk.download(best[0], query, best[1:])
        self.emit("slsk-best", {"query": query, "ticket": ticket, "state": "downloading", "download": dl.id})
        return {"ok": True, "ticket": ticket, "download": dl.id}

    @staticmethod
    def _want_label(want):
        return {"flac": "FLAC", "mp3": "MP3 320"}.get(want, "FLAC or MP3 320")

    def _download_done(self, dl):
        if not dl.local_path or not os.path.exists(dl.local_path):
            return
        artist, title = split_query(dl.query)
        hints = {os.path.normcase(dl.local_path): (artist, title)} if artist else None
        self.toast(f"Downloaded {dl.name}")
        self.add_paths([dl.local_path], origin="soulseek", hints=hints, auto=self.settings.soulseek.auto_lookup)


class Api:
    """Every public method is callable from JS as window.pywebview.api.<name>()."""

    def __init__(self, c: Controller):
        self._c = c

    # app
    def init(self):
        c = self._c
        return {
            "version": __version__, "settings": c.settings.to_dict(), "fields": list(FIELDS),
            "fieldLabels": FIELD_LABELS, "folders": [c.folder_view(f) for f in c.folders.values()],
            "queue": c.writer.state(), "slsk": c.slsk.state(), "downloads": c.slsk.downloads_state(),
            "hasPassword": bool(settings_mod.get_soulseek_password(c.settings.soulseek.username)),
            "defaultDownloadDir": default_download_dir(),
        }

    def files_ready(self):
        # The initial scan used to race the browser opening its event stream.
        c = self._c
        with c.lock:
            if not c.untagged_loaded:
                c.untagged_loaded = True
                threading.Thread(target=c.watch_reviews, name="untagged", daemon=True).start()
            else:
                for fp in c.folders.values():
                    c.push(fp)
        return True

    def get_settings(self):
        return self._c.settings.to_dict()

    def save_settings(self, patch):
        c = self._c
        c.settings = settings_mod.update_settings(c.settings, patch)
        with c.lock:
            for fp in c.folders.values():
                planner.summarise(fp, c.settings)
                c.push(fp)
        return c.settings.to_dict()

    def pick_folders(self):
        import webview
        res = self._c.window.create_file_dialog(webview.FileDialog.FOLDER, allow_multiple=True)
        return list(res or [])

    def pick_files(self):
        import webview
        res = self._c.window.create_file_dialog(
            webview.FileDialog.OPEN, allow_multiple=True,
            file_types=("Audio files (*.mp3;*.flac;*.m4a;*.ogg;*.opus;*.wav;*.aiff;*.aif;*.wv;*.ape)", "All files (*.*)"))
        return list(res or [])

    def pick_dir(self):
        import webview
        res = self._c.window.create_file_dialog(webview.FileDialog.FOLDER)
        return res[0] if res else ""

    def add_paths(self, paths):
        threading.Thread(target=self._c.add_paths, args=(paths,), daemon=True).start()
        return True

    def remove(self, folder_ids, track_ids):
        self._c.remove(list(folder_ids or []), list(track_ids or []))
        return True

    # lookup
    def lookup(self, folder_ids, track_ids=None):
        c = self._c
        only = set(track_ids) if track_ids else None
        for fid in folder_ids:
            c.queue_lookup(fid, only)
        return True

    def cancel_lookup(self):
        c = self._c
        c.cancel.set()
        while not c.lookup_q.empty():
            try:
                fid = c.lookup_q.get_nowait()[0]
                c.lookup_pending.discard(fid)
                fp = c.folders.get(fid)
                if fp:
                    c.push(fp)
            except queue.Empty:
                break
        return True

    def search_albums(self, folder_id, artist, album):
        c = self._c
        fp = c.folders.get(folder_id)
        n = len([t for t in fp.tracks if not t.error]) if fp else 0
        cands = c.lookup.search_albums(artist, album, n, c.settings)
        return to_jsonable(cands)

    def preview_release(self, cand_id):
        c = self._c
        full = c.lookup.resolve_album(cand_id, c.settings)
        if not full or not full.tracks or full.id != cand_id:
            raise ValueError("Could not load this tracklist. Try another release.")
        full.title = c.release_titles.get(cand_id, full.title)
        c.album_cands[cand_id] = full
        info = c.album_info(full)
        for i in c.local.matches(full, c.settings):
            info["tracks"][i]["owned"] = True
        return info

    def web_releases(self, query):
        from .releases import search_albums
        c = self._c
        albums = search_albums(c.lookup, *split_query(query), 0, c.settings, distinct=True)
        c.local.refresh()
        c.release_titles.update({a.id: a.title for a in albums})
        return [dict(to_jsonable(a), owned=sum(p.is_file() for p in c.local.paths(a))) for a in albums]

    def selected_album(self, cand_id, want, browse=False):
        c = self._c
        full = c.album_cands.get(cand_id)
        if not full or not full.tracks:
            raise ValueError("Select a release again to load its tracks.")
        query = " - ".join(filter(None, (full.artist, full.title)))
        if browse:
            ticket = c.slsk.search(query, want, mode="album")
            c.slsk.set_album(ticket, c.album_info(full))
            return {"ticket": ticket, "query": query}
        if not c.settings.library_dir:
            raise ValueError("Choose a music library folder in Settings first.")
        return c.get_best_album(query, want, full)

    def use_album(self, folder_id, cand_id, force=False):
        c = self._c
        fp = c.folders.get(folder_id)
        if not fp:
            return False
        full = c.lookup.resolve_album(cand_id, c.settings)
        if not full:
            c.toast("Couldn't load that release", "error")
            return False
        for t in fp.tracks:
            t.confidence = 0
        planner.apply_album(c.lookup, fp, full, c.settings, force)
        fp.status = "matched"
        c.push(fp)
        return True

    def unmatch(self, folder_id):
        c = self._c
        fp = c.folders.get(folder_id)
        if not fp:
            return False
        fp.release = None
        fp.release_confidence = 0
        for t in fp.tracks:
            rate = t.proposed.get("bitrate") if "bitrate" in t.accepted else None
            t.proposed, t.accepted, t.edited = dict(t.current), [], []
            if rate:
                t.proposed["bitrate"] = rate
                t.accepted.append("bitrate")
            t.confidence, t.source, t.release_index = 0.0, "", -1
            t.proposed_cover, t.use_cover, t.proposed_lyrics, t.use_lyrics = None, False, None, False
        fp.status = "new"
        planner.summarise(fp, c.settings)
        c.push(fp)
        return True

    def search_songs(self, track_id, title, artist, album=""):
        c = self._c
        _, t = c.find_track(track_id)
        dur = t.duration if t else 0
        cands = c.lookup.search_songs(title, artist, album, dur, c.settings, True)
        for x in cands:
            c.song_cands[x.id] = x
        return to_jsonable(cands)

    def use_song(self, track_id, cand_id):
        c = self._c
        fp, t = c.find_track(track_id)
        cand = c.song_cands.get(cand_id)
        if not t or not cand:
            return False
        planner.apply_song(c.lookup, fp, t, cand, c.settings, True)
        if fp.status in ("new", "unmatched"):
            fp.status = "matched"
        c.push(fp)
        return True

    # editing
    def set_field(self, track_ids, key, value):
        c = self._c
        touched = set()
        for tid in track_ids:
            fp, t = c.find_track(tid)
            if not t or key not in FIELDS or key == "bitrate":
                continue
            t.proposed[key] = value
            if key not in t.edited:
                t.edited.append(key)
            if value != t.current.get(key, ""):
                if key not in t.accepted:
                    t.accepted.append(key)
            elif key in t.accepted:
                t.accepted.remove(key)
            touched.add(fp.id)
        for fid in touched:
            planner.summarise(c.folders[fid], c.settings)
            c.push(c.folders[fid])
        return True

    def set_accepted(self, track_ids, key, on):
        c = self._c
        touched = set()
        for tid in track_ids:
            fp, t = c.find_track(tid)
            if not t:
                continue
            if key == "__cover__":
                t.use_cover = bool(on) and t.proposed_cover is not None
            elif key == "__lyrics__":
                t.use_lyrics = bool(on) and bool(t.proposed_lyrics and t.proposed_lyrics.text)
            elif key == "__include__":
                t.include = bool(on)
            elif on and key not in t.accepted and t.proposed.get(key, "") != t.current.get(key, ""):
                t.accepted.append(key)
            elif not on and key in t.accepted:
                t.accepted.remove(key)
            touched.add(fp.id)
        for fid in touched:
            planner.summarise(c.folders[fid], c.settings)
            c.push(c.folders[fid])
        return True

    def accept_all(self, folder_ids, track_ids, on=True):
        c = self._c
        tids = set(track_ids or [])
        for fid in folder_ids:
            fp = c.folders.get(fid)
            if not fp:
                continue
            for t in fp.tracks:
                if tids and t.id not in tids:
                    continue
                if on:
                    t.accepted = [k for k in FIELDS if t.proposed.get(k, "") != t.current.get(k, "")]
                else:
                    t.accepted = []
            planner.summarise(fp, c.settings)
            c.push(fp)
        return True

    # covers & lyrics
    def cover_candidates(self, track_id):
        c = self._c
        fp, t = c.find_track(track_id)
        if not t:
            return []
        e = t.effective()
        rel = fp.release
        res = c.lookup.search_covers(e["albumArtist"] or e["artist"], e["album"],
                                     e["mbAlbumId"] or (rel.release_id if rel else ""),
                                     e["mbReleaseGroupId"] or (rel.release_group_id if rel else ""),
                                     None if fp.mixed else fp.local_cover_path, e["title"])
        return [{"source": r["source"], **c.cover_view(r["cover"])} for r in res]

    def use_cover(self, track_ids, cover_id):
        c = self._c
        info = c.covers.get(cover_id)
        if not info:
            return False
        touched = set()
        for tid in track_ids:
            fp, t = c.find_track(tid)
            if t:
                planner.stage_cover(t, info, c.settings, force=True)
                touched.add(fp.id)
        for fid in touched:
            c.push(c.folders[fid])
        return True

    def pick_cover_file(self, track_ids):
        import webview
        c = self._c
        res = c.window.create_file_dialog(webview.FileDialog.OPEN,
                                          file_types=("Images (*.jpg;*.jpeg;*.png;*.webp)",))
        if not res:
            return False
        info = c.covers.put(Path(res[0]).read_bytes(), "Image file", True, existing_full_res=res[0])
        return self.use_cover(track_ids, info.id) if info else False

    def lyrics_candidates(self, track_id, title, artist):
        return self._c.lookup.search_lyrics(title, artist)

    def use_lyrics(self, track_id, text, synced):
        from .models import LyricsState
        c = self._c
        fp, t = c.find_track(track_id)
        if not t:
            return False
        t.proposed_lyrics = LyricsState(text or None, bool(synced), False, "LRCLIB", "Synced" if synced else "Plain")
        t.use_lyrics = bool(text)
        c.push(fp)
        return True

    def get_lyrics_text(self, track_id):
        c = self._c
        _, t = c.find_track(track_id)
        if not t:
            return {}
        current = t.embedded_lyrics
        if t.has_lrc and t.lrc_path:
            try:
                current = Path(t.lrc_path).read_text("utf-8", errors="ignore")
            except OSError:
                pass
        return {"current": current, "proposed": t.proposed_lyrics.text if t.proposed_lyrics else ""}

    # save / queue / history
    def save(self, folder_ids, parts, track_ids=None):
        return self._c.save(folder_ids, parts, track_ids)

    def cancel_queue(self):
        return self._c.writer.cancel_pending()

    def clear_queue(self):
        self._c.writer.clear_finished()
        return True

    def history(self):
        return self._c.journal.list()[:80]

    def rollback(self, sid):
        c = self._c
        try:
            entries = c.journal.read(c.journal.root / sid)["entries"]
        except Exception:
            entries = []
        ok, errors = c.journal.rollback(sid)
        moved = {os.path.normcase(e["final"]): e["orig"] for e in entries}
        moved.update({os.path.normcase(e["orig"]): e["orig"] for e in entries})
        with c.lock:
            for fp in c.folders.values():
                hit = False
                for i, t in enumerate(fp.tracks):
                    orig = moved.get(os.path.normcase(t.path))
                    if orig and os.path.exists(orig):
                        fresh = read_track(Path(orig))
                        fresh.origin = t.origin
                        fresh.last_result = "Undone"
                        fp.tracks[i] = fresh
                        hit = True
                if hit:
                    dirs = {str(Path(t.path).parent) for t in fp.tracks}
                    if len(dirs) == 1:
                        fp.folder = next(iter(dirs))
                        fp.name = Path(fp.folder).name
                    fp.release, fp.release_confidence, fp.status = None, 0.0, "new"
                    planner.summarise(fp, c.settings)
                    c.push(fp)
        if errors:
            self._c.toast(f"Undo: {len(errors)} problem(s). {errors[0]}", "error")
        else:
            self._c.toast(f"Undid {ok} file(s)")
        return {"ok": ok, "errors": errors, "history": self._c.journal.list()[:80]}

    def delete_backup(self, sid):
        self._c.journal.delete(sid)
        return self._c.journal.list()[:80]

    def open_folder(self, path):
        p = Path(path)
        target = p if p.is_dir() else p.parent
        if os.name == "nt":
            os.startfile(str(target))  # noqa: S606
        return True

    # soulseek
    def slsk_connect(self, username=None, password=None):
        return self._c.slsk_connect(username, password)

    def slsk_disconnect(self):
        return self._c.slsk.disconnect()

    def slsk_search(self, query, want, mode="song"):
        try:
            return {"ticket": self._c.slsk_search(query, want, mode)}
        except Exception as e:  # noqa: BLE001
            return {"error": str(e)}

    def slsk_parse(self, line, mode="song"):
        m, q = parse_entry(line, mode)
        return {"mode": m, "query": q}

    def slsk_download_folder(self, ticket, folder_id):
        try:
            return self._c.download_folder(int(ticket), folder_id)
        except Exception as e:  # noqa: BLE001
            self._c.toast(f"Soulseek: {e}", "error")
            return False

    def slsk_results(self, ticket):
        return self._c.slsk.results(int(ticket))

    def slsk_get_best(self, query, want, mode="song"):
        def run():
            try:
                self._c.get_best(query, want, mode)
            except Exception as e:  # noqa: BLE001
                self._c.toast(f"Soulseek: {e}", "error")
                self._c.emit("slsk-best", {"query": query, "state": "error"})
        threading.Thread(target=run, daemon=True).start()
        return True

    def slsk_download(self, hit, query):
        try:
            self._c.slsk.download(hit, query)
            return True
        except Exception as e:  # noqa: BLE001
            self._c.toast(f"Soulseek: {e}", "error")
            return False

    def slsk_abort(self, dl_id):
        self._c.slsk.abort(dl_id)
        return True

    def slsk_cancel(self, dl_id):
        """Stop a download and delete what it already wrote to the Untagged folder."""
        res = self._c.slsk.cancel(dl_id, self._c.untagged_dir)
        if res is None:
            self._c.toast("That download already finished, so nothing was deleted", "warn")
            return False
        n = res["deleted"]
        msg = f"Cancelled {res['name']}" + (f" and deleted {n} file{'s' if n != 1 else ''}" if n else "")
        if res["failed"]:
            self._c.toast(msg + f". {len(res['failed'])} file(s) were in use and could not be deleted", "warn")
        else:
            self._c.toast(msg)
        return True

    def slsk_retry(self, dl_id):
        self._c.slsk.retry(dl_id)
        return True

    def slsk_clear(self):
        self._c.slsk.clear_finished()
        return True


def main(smoke_test=False):
    import sys
    c = Controller()
    api = Api(c)
    c.server.api = api
    url = f"{c.server.base}/?t={c.server.token}"
    if "--browser" in sys.argv:
        # Development: serve the UI and print its address instead of opening a window.
        print(url, flush=True)
        threading.Event().wait()
        return
    import webview
    c.window = webview.create_window(
        "MPlay3r Tagger", url, width=1480, height=940, min_size=(1100, 680),
        background_color="#0b0d12", text_select=True, hidden=smoke_test)
    def on_drop(e):
        files = (e.get("dataTransfer") or {}).get("files") or []
        paths = [f.get("pywebviewFullPath") for f in files if f.get("pywebviewFullPath")]
        if paths:
            threading.Thread(target=c.add_paths, args=(paths,), daemon=True).start()

    drop_ready = threading.Event()

    def on_loaded():
        try:
            from webview.dom import DOMEventHandler
            c.window.dom.document.events.drop += DOMEventHandler(on_drop, True, True)
            drop_ready.set()
        except Exception:
            traceback.print_exc()

    c.window.events.loaded += on_loaded
    if smoke_test:
        import importlib

        importlib.import_module("aioslsk.client")
        importlib.import_module("keyring.backends.Windows")
        for sample in sys.argv[sys.argv.index("--smoke-test") + 1:]:
            track = read_track(Path(sample))
            if track.error or not track.bitrate or not track.duration:
                sys.exit(2)

        ready = threading.Event()

        def verify_ui():
            try:
                for _ in range(60):
                    if drop_ready.is_set() and c.window.evaluate_js(
                        "!!document.querySelector('#slsk-on') && document.querySelector('.logo').naturalWidth > 0"
                    ):
                        ready.set()
                        break
                    time.sleep(0.25)
            finally:
                c.window.destroy()

        webview.start(verify_ui, storage_path=str(c.data / "webview"))
        sys.exit(0 if ready.is_set() else 1)
    debug = bool(os.environ.get("MPLAY3R_TAGGER_DEBUG"))
    webview.start(debug=debug, private_mode=False, storage_path=str(c.data / "webview"))
    try:
        c.slsk.disconnect()
    except Exception:
        pass

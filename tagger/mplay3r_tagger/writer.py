"""Save queue and undo journal. Each save is a session in <data>/backups/<id>/
holding what the files looked like before (tags, cover, lyrics, paths), so any
session can be rolled back. Audio is never copied: only metadata."""

from __future__ import annotations

import hashlib
import json
import os
import queue
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .models import FIELDS, Folder
from .tags import read_snapshot, write_changes

SIDE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".lrc", ".cue", ".log", ".txt", ".nfo", ".m3u", ".m3u8", ".pdf"}


@dataclass
class TrackJob:
    path: str
    parts: list[str]
    values: dict[str, str]
    keys: list[str]
    cover_path: str | None
    cover_mime: str
    lyrics: str | None
    lyrics_synced: bool
    target: str


@dataclass
class Job:
    id: str
    folder_id: str
    label: str
    tracks: list[TrackJob]
    folder: str
    folder_cover_action: str
    folder_cover_source: str | None
    local_cover_path: str | None
    embed_lyrics: bool
    write_lrc: bool
    status: str = "pending"
    done: int = 0
    failed: int = 0
    error: str = ""
    results: list[dict] = field(default_factory=list)
    created: float = field(default_factory=time.time)


def build_job(fp: Folder, parts: set[str], settings, only: set[str] | None = None) -> Job | None:
    tjobs = []
    for t in fp.tracks:
        if only is not None and t.id not in only:
            continue
        pend = set(t.pending_parts()) & parts
        if not pend:
            continue
        lyr = t.proposed_lyrics.text if ("lyrics" in pend and t.proposed_lyrics) else None
        tjobs.append(TrackJob(
            path=t.path, parts=sorted(pend), values=t.effective(), keys=list(t.accepted) if "tags" in pend else [],
            cover_path=t.proposed_cover.file_path if "cover" in pend and t.proposed_cover else None,
            cover_mime=t.proposed_cover.mime if t.proposed_cover else "image/jpeg",
            lyrics=lyr, lyrics_synced=bool(t.proposed_lyrics and t.proposed_lyrics.synced),
            target=t.target_path if "rename" in pend else ""))
    if not tjobs:
        return None
    cover_src = None
    if not fp.mixed:
        covs = [t.proposed_cover for t in fp.tracks if t.use_cover and t.proposed_cover]
        if covs:
            cover_src = covs[0].full_res_path or covs[0].file_path
    label = f"{fp.artist} – {fp.album}" if fp.artist and not fp.mixed else fp.name
    return Job(uuid.uuid4().hex[:12], fp.id, label, tjobs, fp.folder, settings.folder_cover_action, cover_src,
               fp.local_cover_path, settings.embed_lyrics, settings.write_lrc_file)


class Journal:
    def __init__(self, root: Path):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

    def new_session(self, label: str, folder: str) -> Path:
        sid = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
        d = self.root / sid
        (d / "covers").mkdir(parents=True)
        (d / "files").mkdir()
        self._write(d, {"id": sid, "created": time.time(), "label": label, "folder": folder, "entries": [],
                        "side": [], "rolled_back": False})
        return d

    @staticmethod
    def _write(d: Path, manifest: dict) -> None:
        tmp = d / "manifest.json.tmp"
        tmp.write_text(json.dumps(manifest, indent=1), "utf-8")
        os.replace(tmp, d / "manifest.json")

    @staticmethod
    def read(d: Path) -> dict:
        return json.loads((d / "manifest.json").read_text("utf-8"))

    def list(self) -> list[dict]:
        out = []
        for d in sorted(self.root.iterdir(), reverse=True):
            try:
                m = self.read(d)
            except Exception:
                continue
            out.append({"id": m["id"], "created": m["created"], "label": m["label"], "folder": m["folder"],
                        "tracks": len(m["entries"]), "rolledBack": m.get("rolled_back", False),
                        "parts": sorted({p for e in m["entries"] for p in e.get("parts", [])})})
        return out

    def delete(self, sid: str) -> None:
        shutil.rmtree(self.root / sid, ignore_errors=True)

    def rollback(self, sid: str) -> tuple[int, list[str]]:
        d = self.root / sid
        m = self.read(d)
        errors, ok = [], 0
        for e in reversed(m["entries"]):
            try:
                cur = e["final"]
                if os.path.normcase(cur) != os.path.normcase(e["orig"]) and Path(cur).exists():
                    Path(e["orig"]).parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(cur, e["orig"])
                    lrc_new, lrc_old = Path(cur).with_suffix(".lrc"), Path(e["orig"]).with_suffix(".lrc")
                    if lrc_new.exists() and not lrc_old.exists():
                        shutil.move(str(lrc_new), str(lrc_old))
                cover = _KEEP_SENTINEL
                if e.get("cover_changed"):
                    cover = (d / "covers" / e["cover_blob"]).read_bytes() if e.get("cover_blob") else None
                lyr = _KEEP_SENTINEL
                if e.get("lyrics_changed"):
                    lyr = e.get("lyrics_before") or None
                kwargs = {}
                if cover is not _KEEP_SENTINEL:
                    kwargs["cover"] = cover
                    kwargs["cover_mime"] = e.get("cover_mime") or "image/jpeg"
                if lyr is not _KEEP_SENTINEL:
                    kwargs["lyrics"] = lyr
                keys = set(e.get("keys", FIELDS)) & e["tags_before"].keys()
                if keys or kwargs:
                    write_changes(e["orig"], e["tags_before"], keys, **kwargs)
                lrc = Path(e["orig"]).with_suffix(".lrc")
                if e.get("lrc_backup"):
                    shutil.copy2(d / "files" / e["lrc_backup"], lrc)
                elif e.get("lrc_created") and lrc.exists():
                    lrc.unlink()
                ok += 1
            except Exception as ex:  # noqa: BLE001
                errors.append(f"{Path(e['orig']).name}: {ex}")
        for s in reversed(m.get("side", [])):
            try:
                if s["kind"] == "moved" and Path(s["to"]).exists():
                    Path(s["from"]).parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(s["to"], s["from"])
                elif s["kind"] == "replaced":
                    shutil.copy2(d / "files" / s["backup"], s["path"])
                elif s["kind"] == "created" and Path(s["path"]).exists():
                    Path(s["path"]).unlink()
            except Exception as ex:  # noqa: BLE001
                errors.append(f"{Path(s.get('path') or s.get('from')).name}: {ex}")
        for e in m["entries"]:
            if os.path.normcase(e["final"]) != os.path.normcase(e["orig"]):
                _prune_empty(Path(e["final"]).parent, 2)   # Artist/Album folders a move created
        m["rolled_back"] = True
        self._write(d, m)
        return ok, errors


_KEEP_SENTINEL = object()


def _prune_empty(folder: Path, stop_at: int = 1) -> None:
    """Remove `folder` if empty, then up to stop_at-1 empty parents."""
    for _ in range(stop_at):
        try:
            if folder.is_dir() and not any(folder.iterdir()):
                folder.rmdir()
                folder = folder.parent
            else:
                return
        except OSError:
            return


def run_job(job: Job, journal: Journal) -> None:
    d = journal.new_session(job.label, job.folder)
    m = journal.read(d)
    finals: dict[str, str] = {}
    for tj in job.tracks:
        entry = {"orig": tj.path, "final": tj.path, "parts": tj.parts, "keys": tj.keys}
        try:
            before, cover_before, cover_mime, lyrics_before = read_snapshot(tj.path)
            entry["tags_before"] = before
            kwargs = {}
            if tj.cover_path:
                if cover_before:
                    h = hashlib.sha1(cover_before).hexdigest()[:16]
                    blob = d / "covers" / h
                    if not blob.exists():
                        blob.write_bytes(cover_before)
                    entry["cover_blob"] = h
                entry["cover_changed"] = True
                entry["cover_mime"] = cover_mime
                kwargs["cover"] = Path(tj.cover_path).read_bytes()
                kwargs["cover_mime"] = tj.cover_mime
            if tj.lyrics and job.embed_lyrics:
                entry["lyrics_changed"] = True
                entry["lyrics_before"] = lyrics_before
                kwargs["lyrics"] = tj.lyrics
            if tj.keys or kwargs:
                write_changes(tj.path, tj.values, set(tj.keys), **kwargs)
            if tj.lyrics and job.write_lrc and tj.lyrics_synced:
                lrc = Path(tj.path).with_suffix(".lrc")
                if lrc.exists():
                    name = hashlib.sha1(str(lrc).encode()).hexdigest()[:12] + ".lrc"
                    shutil.copy2(lrc, d / "files" / name)
                    entry["lrc_backup"] = name
                else:
                    entry["lrc_created"] = True
                lrc.write_text(tj.lyrics, "utf-8")
            if tj.target:
                dest = Path(tj.target)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(tj.path, dest)
                lrc = Path(tj.path).with_suffix(".lrc")
                if lrc.exists():
                    shutil.move(str(lrc), str(dest.with_suffix(".lrc")))
                entry["final"] = str(dest)
            finals[tj.path] = entry["final"]
            job.done += 1
            job.results.append({"path": tj.path, "final": entry["final"], "ok": True, "parts": tj.parts})
        except Exception as ex:  # noqa: BLE001
            job.failed += 1
            entry["error"] = str(ex)
            job.results.append({"path": tj.path, "final": tj.path, "ok": False, "error": str(ex)})
        if "tags_before" in entry:
            m["entries"].append(entry)
        Journal._write(d, m)

    # Folder-level side effects: cover.jpg handling and bringing extras along on a move.
    src = Path(job.folder)
    dest_dirs = {str(Path(f).parent) for f in finals.values()}
    if job.folder_cover_source and job.folder_cover_action != "keep" and len(dest_dirs) == 1:
        dest_dir = Path(next(iter(dest_dirs)))
        existing = job.local_cover_path
        try:
            if job.folder_cover_action == "sync":
                target = dest_dir / "cover.jpg"
                if target.exists():
                    name = "folder-cover-" + uuid.uuid4().hex[:6]
                    shutil.copy2(target, d / "files" / name)
                    m["side"].append({"kind": "replaced", "path": str(target), "backup": name})
                else:
                    m["side"].append({"kind": "created", "path": str(target)})
                srcb = Path(job.folder_cover_source).read_bytes()
                if not srcb.startswith(b"\xff\xd8"):
                    from PIL import Image
                    import io
                    im = Image.open(io.BytesIO(srcb)).convert("RGB")
                    buf = io.BytesIO()
                    im.save(buf, "JPEG", quality=94)
                    srcb = buf.getvalue()
                target.write_bytes(srcb)
            elif job.folder_cover_action == "remove" and existing and Path(existing).exists():
                name = "folder-cover-" + uuid.uuid4().hex[:6]
                shutil.copy2(existing, d / "files" / name)
                m["side"].append({"kind": "replaced", "path": existing, "backup": name})
                Path(existing).unlink()
        except OSError:
            pass
    moved_away = any(os.path.normcase(str(Path(f).parent)) != os.path.normcase(str(src)) for f in finals.values())
    if moved_away and src.is_dir() and len(dest_dirs) == 1:
        leftovers = list(src.iterdir())
        if leftovers and all(p.is_file() and p.suffix.lower() in SIDE_EXTS for p in leftovers):
            dest_dir = Path(next(iter(dest_dirs)))
            for p in leftovers:
                to = dest_dir / p.name
                if to.exists():
                    continue
                try:
                    shutil.move(str(p), str(to))
                    m["side"].append({"kind": "moved", "from": str(p), "to": str(to)})
                except OSError:
                    pass
    if moved_away:
        _prune_empty(src)
    Journal._write(d, m)
    job.status = "error" if job.failed and not job.done else "done"


class WriteQueue:
    def __init__(self, journal: Journal, on_change: Callable[[], None], on_done: Callable[[Job], None]):
        self.journal = journal
        self.on_change = on_change
        self.on_done = on_done
        self.q: queue.Queue[Job] = queue.Queue()
        self.jobs: list[Job] = []
        self.lock = threading.Lock()
        threading.Thread(target=self._loop, name="writer", daemon=True).start()

    def add(self, job: Job) -> None:
        with self.lock:
            self.jobs.insert(0, job)
            del self.jobs[60:]
        self.q.put(job)
        self.on_change()

    def cancel_pending(self) -> int:
        n = 0
        with self.lock:
            for j in self.jobs:
                if j.status == "pending":
                    j.status = "cancelled"
                    n += 1
        self.on_change()
        return n

    def clear_finished(self) -> None:
        with self.lock:
            self.jobs = [j for j in self.jobs if j.status in ("pending", "running")]
        self.on_change()

    def state(self) -> dict:
        with self.lock:
            jobs = list(self.jobs)
        return {
            "pending": sum(1 for j in jobs if j.status == "pending"),
            "running": sum(1 for j in jobs if j.status == "running"),
            "items": [{"id": j.id, "folderId": j.folder_id, "label": j.label, "status": j.status,
                       "tracks": len(j.tracks), "done": j.done, "failed": j.failed, "error": j.error}
                      for j in jobs[:40]],
        }

    def busy_folders(self) -> set[str]:
        with self.lock:
            return {j.folder_id for j in self.jobs if j.status in ("pending", "running")}

    def _loop(self) -> None:
        while True:
            job = self.q.get()
            if job.status == "cancelled":
                self.on_done(job)
                continue
            job.status = "running"
            self.on_change()
            try:
                run_job(job, self.journal)
            except Exception as ex:  # noqa: BLE001
                job.status = "error"
                job.error = str(ex)
            self.on_done(job)
            self.on_change()

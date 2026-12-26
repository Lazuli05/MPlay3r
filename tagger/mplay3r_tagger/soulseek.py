from __future__ import annotations

import asyncio
import logging
import os
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import PureWindowsPath
from typing import Callable

from .models import AlbumCandidate
from .textmatch import norm, sim

log = logging.getLogger("mplay3r.soulseek")

AUDIO = {"flac", "mp3"}
EXTRA = {"jpg", "jpeg", "png", "webp", "lrc"}
VERSION_WORDS = {"remix", "live", "instrumental", "karaoke", "cover", "acapella", "acoustic", "demo", "edit",
                 "slowed", "sped", "reverb", "nightcore", "8d", "mashup", "bootleg", "rmx", "vip", "flip", "extended",
                 "clean", "radio", "version", "tribute"}
STALL_SECONDS = 90
DEFER_RETRY = 30
PENDING = ("queued", "connecting", "downloading", "switching", "waiting")


def _refused(reason) -> bool:
    r = str(reason or "").lower()
    return "too many files" in r or "too many megabytes" in r


@dataclass
class Hit:
    id: str
    user: str
    path: str
    name: str
    folder: str
    ext: str
    size: int
    bitrate: int
    duration: int
    sample_rate: int
    bit_depth: int
    vbr: bool
    free_slot: bool
    speed: int
    queue: int
    score: float = 0.0
    format_ok: bool = False
    quality: str = ""
    other_version: bool = False


@dataclass
class SearchState:
    ticket: int
    query: str
    want: str
    started: float
    duration_hint: float = 0.0
    hits: list[Hit] = field(default_factory=list)
    users: int = 0
    mode: str = "song"
    album: dict | None = None
    album_state: str = ""


@dataclass
class FolderHit:
    id: str
    user: str
    folder: str
    name: str
    files: list[Hit]
    ext: str
    quality: str
    size: int
    free_slot: bool
    speed: int
    queue: int
    format_ok: bool
    matched: int = 0
    expected: int = 0
    complete: bool = False
    missing: list[str] = field(default_factory=list)
    track_of: dict[str, int] = field(default_factory=dict)
    text: float = 0.0
    score: float = 0.0
    extras: list[Hit] = field(default_factory=list)

    def to_dict(self) -> dict:
        d = {k: v for k, v in self.__dict__.items() if k not in ("files", "extras")}
        d["files"] = [h.__dict__ for h in sorted(self.files, key=lambda h: (self.track_of.get(h.id, 999), h.name.lower()))]
        return d


@dataclass
class AlbumJob:
    id: str
    query: str
    title: str
    folder: FolderHit
    release_id: str = ""
    alternatives: list[FolderHit] = field(default_factory=list)
    dl_ids: list[str] = field(default_factory=list)
    state: str = "downloading"
    error: str = ""
    attempts: int = 1
    local_dir: str = ""
    tracks: list[dict] = field(default_factory=list)
    started: float = field(default_factory=time.time)
    auto_release: AlbumCandidate | None = None
    import_status: str = ""
    existing: dict[int, str] = field(default_factory=dict)
    moved: dict[str, str] = field(default_factory=dict)


@dataclass
class Download:
    id: str
    query: str
    user: str
    path: str
    name: str
    size: int
    quality: str
    state: str = "queued"
    progress: float = 0.0
    speed: float = 0.0
    local_path: str = ""
    error: str = ""
    place: int | None = None
    started: float = field(default_factory=time.time)
    last_progress: float = field(default_factory=time.time)
    alternatives: list[Hit] = field(default_factory=list)
    attempts: int = 1
    handed_off: bool = False
    group: str = ""
    files: set[str] = field(default_factory=set)
    extra: bool = False
    deferred_since: float = 0.0
    retry_at: float = 0.0
    defer_reason: str = ""
    _transfer: object = None


def _note_file(dl: Download, transfer) -> None:
    if transfer is None:
        return
    is_download = getattr(transfer, "is_download", None)
    if callable(is_download) and not is_download():
        return
    path = getattr(transfer, "local_path", None)
    if isinstance(path, str) and path:
        dl.files.add(os.path.abspath(path))


def _inside(path: str, root: str) -> bool:
    try:
        a, r = os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(root))
        return a != r and os.path.commonpath([a, r]) == r
    except ValueError:
        return False


def delete_download_files(paths, root: str, attempts: int = 10, wait: float = 0.3) -> tuple[list[str], list[str]]:
    deleted, failed, parents = [], [], set()
    for path in sorted({os.path.abspath(p) for p in paths if p}):
        if not _inside(path, root) or os.path.islink(path) or not os.path.isfile(path):
            continue
        for i in range(attempts):
            try:
                os.remove(path)
                deleted.append(path)
                parents.add(os.path.dirname(path))
                break
            except FileNotFoundError:
                break
            except OSError:
                if i == attempts - 1:
                    failed.append(path)
                else:
                    time.sleep(wait)
    for folder in sorted(parents, key=len, reverse=True):
        while _inside(folder, root):
            try:
                os.rmdir(folder)
            except OSError:
                break
            folder = os.path.dirname(folder)
    return deleted, failed


def _attr_map(fd) -> dict[int, int]:
    return {int(a.key): int(a.value) for a in getattr(fd, "attributes", None) or []}


def _quality(h: Hit) -> str:
    if h.ext == "flac":
        if h.bit_depth and h.sample_rate:
            return f"FLAC {h.bit_depth}/{h.sample_rate / 1000:g}"
        return "FLAC"
    return f"MP3 {h.bitrate}{' VBR' if h.vbr else ''}" if h.bitrate else "MP3"


def _tokens(s: str) -> list[str]:
    return [t for t in norm(s).split() if t]


def _delivery_score(source: Hit | FolderHit) -> float:
    return ((0.12 if source.free_slot else -0.05) - min(0.15, source.queue * 0.01)
            + min(0.08, source.speed / 5_000_000 * 0.08))


def _one_per_user(sources: list) -> list:
    first: dict = {}
    for s in sources:
        first.setdefault(s.user, s)
    return list(first.values())


def rank(hits: list[Hit], query: str, want: str, duration_hint: float = 0.0) -> list[Hit]:
    q_tokens = _tokens(query)
    q_set = set(q_tokens)
    title_tokens = _tokens(split_query(query)[1]) or q_tokens
    for h in hits:
        if h.ext == "mp3":
            br = h.bitrate
            if not br and h.duration:
                br = int(h.size * 8 / h.duration / 1000)
            h.format_ok = br >= 315 and not h.vbr
        else:
            h.format_ok = h.ext == "flac"
        if want == "flac" and h.ext != "flac":
            h.format_ok = False
        if want == "mp3" and h.ext != "mp3":
            h.format_ok = False
        h.quality = _quality(h)
        stem = h.name.rsplit(".", 1)[0]
        name_toks = set(_tokens(stem))
        ctx_toks = set(_tokens(h.folder.replace("\\", " ")))
        if q_tokens:
            in_name = sum(1 for t in q_tokens if t in name_toks)
            in_any = sum(1 for t in q_tokens if t in name_toks or t in ctx_toks)
            text = 0.65 * in_name / len(q_tokens) + 0.35 * in_any / len(q_tokens)
        else:
            text = 0.0
        extra = (name_toks - q_set) & VERSION_WORDS
        text -= 0.25 * len(extra)
        h.other_version = bool(extra)
        if title_tokens and sum(1 for t in title_tokens if t in name_toks) / len(title_tokens) < 0.75:
            text -= 0.4
        score = text
        if duration_hint and h.duration:
            d = abs(h.duration - duration_hint)
            score += 0.15 if d <= 3 else 0.05 if d <= 10 else -0.3
        if want == "either":
            score += 0.08 if h.ext == "flac" else 0.0
        if h.ext == "flac" and h.bit_depth and h.bit_depth > 16:
            score += 0.01
        score += _delivery_score(h)
        h.score = round(score, 4)
    hits.sort(key=lambda h: (not h.format_ok, -h.score))
    return hits


_TRACKNUM = re.compile(r"^\s*(?:(?:cd|disc|disk)\s*\d+\s*[-._ ]\s*)?[a-d]?\d{1,3}(?:\s*[-.]\s*\d{1,3})?(?:\s*[-._)]\s*|\s+)", re.I)
_DISC_DIR = re.compile(r"^(?:cd|disc|disk)\s*\d+\b", re.I)


def clean_stem(name: str, artist: str = "") -> str:
    stem = name.rsplit(".", 1)[0].replace("_", " ")
    stem = _TRACKNUM.sub("", stem, count=1)
    if artist:
        for sep in (" - ", " – ", "-"):
            head, _, tail = stem.partition(sep)
            if tail and sim(head, artist) >= 0.85:
                stem = _TRACKNUM.sub("", tail, count=1)
                break
    return stem.strip(" -.")


def album_folder_key(folder: str) -> str:
    p = PureWindowsPath(folder)
    return str(p.parent) if _DISC_DIR.match(p.name) else folder


def match_tracklist(files: list[Hit], tracks: list[dict], artist: str) -> tuple[dict[str, int], list[str]]:
    pairs = []
    for fi, h in enumerate(files):
        stem = clean_stem(h.name, artist)
        for ti, t in enumerate(tracks):
            s = sim(stem, t["title"])
            if s < 0.6:
                base = re.sub(r"\s*[\(\[].*?[\)\]]", "", t["title"]).strip()
                if base and base != t["title"]:
                    s = max(s, sim(stem, base) - 0.05)
            if s < 0.6:
                continue
            if t.get("duration") and h.duration:
                d = abs(h.duration - t["duration"])
                s += 0.1 if d <= 4 else -0.05 if d <= 15 else -0.4
            pairs.append((s, fi, ti))
    pairs.sort(reverse=True)
    used_f, used_t, out = set(), set(), {}
    for s, fi, ti in pairs:
        if fi in used_f or ti in used_t or s < 0.65:
            continue
        used_f.add(fi)
        used_t.add(ti)
        out[files[fi].id] = ti
    missing = [t["title"] for ti, t in enumerate(tracks) if ti not in used_t]
    return out, missing


def group_folders(hits: list[Hit], query: str, want: str, album: dict | None) -> list[FolderHit]:
    rank(hits, query, want)
    groups: dict[tuple[str, str], list[Hit]] = {}
    for h in hits:
        groups.setdefault((h.user, album_folder_key(h.folder)), []).append(h)
    artist = (album or {}).get("artist") or split_query(query)[0]
    tracks = (album or {}).get("tracks") or []
    q_tokens = _tokens(query)
    out = []
    for (user, folder), files in groups.items():
        ok = [h for h in files if h.format_ok]
        if ok:
            exts = {h.ext for h in ok}
            if len(exts) > 1:
                n_flac = sum(1 for h in ok if h.ext == "flac")
                keep = "flac" if n_flac >= len(ok) - n_flac else "mp3"
                ok = [h for h in ok if h.ext == keep]
            files_used, format_ok = ok, True
        else:
            files_used, format_ok = files, False
        by_name: dict[str, Hit] = {}
        for h in files_used:
            by_name.setdefault(h.name.lower(), h)
        uniq = list(by_name.values())
        first = uniq[0]
        fh = FolderHit(
            id=f"{user}|{folder}"[-120:] + "|" + uuid.uuid5(uuid.NAMESPACE_URL, user + folder).hex[:6],
            user=user, folder=folder, name=PureWindowsPath(folder).name or folder, files=uniq,
            ext=first.ext, quality=_quality_folder(uniq), size=sum(h.size for h in uniq),
            free_slot=first.free_slot, speed=first.speed, queue=first.queue, format_ok=format_ok)
        path_toks = set(_tokens(folder.replace("\\", " ")))
        fh.text = (sum(1 for t in q_tokens if t in path_toks) / len(q_tokens)) if q_tokens else 0.0
        score = fh.text * 0.5
        if tracks:
            fh.track_of, fh.missing = match_tracklist(uniq, tracks, artist)
            fh.expected = len(tracks)
            fh.matched = len(fh.track_of)
            fh.complete = fh.matched == fh.expected
            score += 0.9 * fh.matched / fh.expected
            score -= min(0.25, max(0, len(uniq) - fh.expected) * 0.06)
        else:
            score += min(0.3, len(uniq) * 0.03)
        score += _delivery_score(fh)
        if fh.ext == "flac" and want == "either":
            score += 0.05
        fh.score = round(score, 4)
        out.append(fh)
    out.sort(key=lambda f: (not f.format_ok, not f.complete, -f.score))
    return out


def _quality_folder(files: list[Hit]) -> str:
    q = {h.quality for h in files}
    if len(q) == 1:
        return next(iter(q))
    if all(h.ext == "flac" for h in files):
        return "FLAC"
    return "MP3 320" if all(h.format_ok for h in files) else "Mixed"


class Soulseek:
    def __init__(self, on_event: Callable[[str, dict], None], on_complete: Callable[[Download], None]):
        self.on_event = on_event
        self.on_complete = on_complete
        self.loop: asyncio.AbstractEventLoop | None = None
        self.thread: threading.Thread | None = None
        self.client = None
        self.status = "offline"
        self.status_text = ""
        self.username = ""
        self.searches: dict[int, SearchState] = {}
        self.downloads: dict[str, Download] = {}
        self.by_transfer: dict[int, Download] = {}
        self.albums: dict[str, AlbumJob] = {}
        self.on_album_complete: Callable[[AlbumJob, list[Download]], None] | None = None
        self.peer_seen: dict[str, float] = {}
        self.kicked = False
        self.scan: asyncio.Task | None = None
        self.lock = threading.Lock()

    def _ensure_loop(self):
        if self.loop:
            return
        ready = threading.Event()

        def run():
            self.loop = asyncio.new_event_loop()
            asyncio.set_event_loop(self.loop)
            ready.set()
            self.loop.run_forever()

        self.thread = threading.Thread(target=run, name="soulseek", daemon=True)
        self.thread.start()
        ready.wait()

    def _call(self, coro, timeout: float | None = 30):
        self._ensure_loop()
        fut = asyncio.run_coroutine_threadsafe(coro, self.loop)
        try:
            return fut.result(timeout)
        except TimeoutError:
            fut.cancel()
            raise

    def _set_status(self, status: str, text: str = ""):
        self.status, self.status_text = status, text
        self.on_event("slsk-status", self.state())

    def state(self) -> dict:
        return {"status": self.status, "text": self.status_text, "username": self.username}

    def connect(self, username: str, password: str, download_dir: str, listen_port: int, upload_slots: int,
                share_dirs: list[str]) -> dict:
        if not username or not password:
            self._set_status("error", "Enter your Soulseek username and password in Settings")
            return self.state()
        self.kicked = False
        self._set_status("connecting", "Connecting…")
        try:
            self._call(self._connect(username, password, download_dir, listen_port, upload_slots, share_dirs), 60)
            self.username = username
            self._set_status("online", f"Signed in as {username}")
        except Exception as e:
            msg = str(e) or type(e).__name__
            if "INVALIDPASS" in msg.upper() or "authentication" in msg.lower():
                msg = "Wrong username or password"
            self._set_status("error", msg)
        return self.state()

    async def _connect(self, username, password, download_dir, listen_port, upload_slots, share_dirs):
        from aioslsk.client import SoulSeekClient
        from aioslsk.events import KickedEvent, SearchResultEvent, SessionDestroyedEvent, TransferProgressEvent
        from aioslsk.settings import (CredentialsSettings, ListeningSettings, NetworkSettings, Settings,
                                      SharedDirectorySettingEntry, SharesSettings)

        await self._stop()
        os.makedirs(download_dir, exist_ok=True)
        settings = Settings(
            credentials=CredentialsSettings(username=username, password=password),
            network=NetworkSettings(listening=ListeningSettings(port=listen_port, obfuscated_port=listen_port + 1)),
            shares=SharesSettings(download=download_dir, scan_on_start=True,
                                  directories=[SharedDirectorySettingEntry(path=d) for d in share_dirs if d]),
        )
        settings.transfers.limits.upload_slots = max(1, upload_slots)
        settings.rooms.auto_join = False
        client = SoulSeekClient(settings)
        client.events.register(SearchResultEvent, self._on_result)
        client.events.register(TransferProgressEvent, self._on_progress)
        client.events.register(SessionDestroyedEvent, self._on_session_end)
        client.events.register(KickedEvent, self._on_kicked)
        try:
            await client.start()
            await client.login()
        except (Exception, asyncio.CancelledError):
            await client.stop()
            raise
        self.client = client
        self.loop.create_task(self._watchdog(client))

    async def _stop(self):
        client, self.client = self.client, None
        if client:
            try:
                await client.stop()
            except Exception:
                log.exception("could not stop the Soulseek client")

    def share(self, dirs: list[str]):
        if self.client:
            self._call(self._share(dirs))

    async def _share(self, dirs):
        shares, transfers = self.client.shares, self.client.transfers
        if self.scan:
            self.scan.cancel()
        for shared in list(shares.shared_directories):
            if shared.directory not in dirs:
                shares.remove_shared_directory(shared)
        for path in dirs:
            if not shares.is_directory_shared(path):
                shares.add_shared_directory(path)
        self.scan = self.loop.create_task(shares.scan())
        if not dirs:
            for upload in transfers.get_uploads():
                if not upload.is_finalized():
                    await transfers.abort(upload)

    def disconnect(self) -> dict:
        if self.client:
            try:
                self._call(self._stop(), 20)
            except TimeoutError:
                pass
        self._set_status("offline", "")
        return self.state()

    async def _on_kicked(self, event):
        self.kicked = True

    async def _on_session_end(self, event):
        if not self.client:
            return
        self.loop.create_task(self._stop())
        self._set_status("error", "Disconnected from Soulseek")

    def search(self, query: str, want: str, duration_hint: float = 0.0, mode: str = "song") -> int:
        if not self.client:
            raise RuntimeError("Not connected to Soulseek")
        wire = re.sub(r"[\"“”]|\s[-–—]\s", " ", query)
        wire = re.sub(r"\s+", " ", wire).strip()
        req = self._call(self.client.searches.search(wire))
        st = SearchState(req.ticket, query, want, time.time(), duration_hint, mode=mode,
                         album_state="looking" if mode == "album" else "")
        with self.lock:
            self.searches[req.ticket] = st
            for t in sorted(self.searches)[:-10]:
                self.searches.pop(t, None)
        return req.ticket

    async def _on_result(self, event):
        st = self.searches.get(event.query.ticket)
        if not st:
            return
        r = event.result
        new = []
        for fd in r.shared_items:
            name = PureWindowsPath(fd.filename).name
            ext = (fd.extension or name.rsplit(".", 1)[-1]).lower().lstrip(".")
            if ext not in AUDIO:
                ext = name.rsplit(".", 1)[-1].lower() if "." in name else ext
            if ext not in AUDIO:
                continue
            attrs = _attr_map(fd)
            new.append(Hit(
                id=uuid.uuid4().hex[:10], user=r.username, path=fd.filename, name=name,
                folder=str(PureWindowsPath(fd.filename).parent), ext=ext, size=int(fd.filesize),
                bitrate=attrs.get(0, 0), duration=attrs.get(1, 0), vbr=bool(attrs.get(2, 0)),
                sample_rate=attrs.get(4, 0), bit_depth=attrs.get(5, 0), free_slot=bool(r.has_free_slots),
                speed=int(r.avg_speed or 0), queue=int(r.queue_size or 0)))
        if not new:
            return
        with self.lock:
            st.hits.extend(new)
            st.users += 1
            del st.hits[6000 if st.mode == "album" else 3000:]
        self.on_event("slsk-results", {"ticket": st.ticket})

    def results(self, ticket: int, limit: int = 3000) -> dict:
        with self.lock:
            st = self.searches.get(ticket)
            if not st:
                return {"ticket": ticket, "hits": [], "users": 0, "elapsed": 0, "mode": "song"}
            if st.mode == "album":
                folders = group_folders(list(st.hits), st.query, st.want, st.album)
                return {"ticket": ticket, "query": st.query, "want": st.want, "users": st.users, "mode": "album",
                        "elapsed": time.time() - st.started, "total": len(st.hits),
                        "album": st.album, "albumState": st.album_state,
                        "folders": [f.to_dict() for f in folders[:120]], "folderCount": len(folders)}
            hits = rank(list(st.hits), st.query, st.want, st.duration_hint)
        return {"ticket": ticket, "query": st.query, "want": st.want, "users": st.users, "mode": "song",
                "elapsed": time.time() - st.started, "total": len(hits),
                "hits": [h.__dict__ for h in hits[:limit]]}

    def set_album(self, ticket: int, album: dict | None) -> None:
        with self.lock:
            st = self.searches.get(ticket)
            if st:
                st.album, st.album_state = album, "found" if album else "none"
        self.on_event("slsk-results", {"ticket": ticket})

    def folder(self, ticket: int, folder_id: str) -> FolderHit | None:
        with self.lock:
            st = self.searches.get(ticket)
            if not st:
                return None
            if st.mode == "song":
                hit = next((h for h in st.hits if h.id == folder_id), None)
                if not hit:
                    return None
                files = {h.path: h for h in st.hits
                         if (h.user, h.folder, h.ext) == (hit.user, hit.folder, hit.ext)}
                return FolderHit(hit.id, hit.user, hit.folder, PureWindowsPath(hit.folder).name or hit.folder,
                                 list(files.values()), hit.ext, hit.ext.upper(), sum(h.size for h in files.values()),
                                 hit.free_slot, hit.speed, hit.queue, True)
            for f in group_folders(list(st.hits), st.query, st.want, st.album):
                if f.id == folder_id:
                    return f
        return None

    def best_albums(self, ticket: int) -> list[FolderHit]:
        with self.lock:
            st = self.searches.get(ticket)
            if not st:
                return []
            folders = group_folders(list(st.hits), st.query, st.want, st.album)
            has_tracks = bool(st.album and st.album.get("tracks"))
        if has_tracks:
            good = [f for f in folders if f.format_ok and f.complete]
        else:
            good = [f for f in folders if f.format_ok and f.text >= 0.75 and len(f.files) >= 3]
        return _one_per_user(good)[:5]

    def best(self, ticket: int) -> list[Hit]:
        with self.lock:
            st = self.searches.get(ticket)
            hits = rank(list(st.hits), st.query, st.want, st.duration_hint) if st else []
        good = [h for h in hits if h.format_ok and not h.other_version and h.score > 0.45]
        return _one_per_user(good)[:6]

    def download(self, hit: dict | Hit, query: str = "", alternatives: list[Hit] | None = None) -> Download:
        h = hit if isinstance(hit, Hit) else Hit(**{k: v for k, v in hit.items() if k in Hit.__dataclass_fields__})
        if not self.client:
            raise RuntimeError("Not connected to Soulseek")
        dl = Download(uuid.uuid4().hex[:10], query or h.name, h.user, h.path, h.name, h.size,
                      h.quality or _quality(h), alternatives=list(alternatives or []))
        self._start(dl)
        with self.lock:
            self.downloads[dl.id] = dl
        self._emit_downloads()
        return dl

    def _start(self, dl: Download):
        transfer = self._call(self.client.transfers.download(dl.user, dl.path))
        dl._transfer = transfer
        dl.state = "queued"
        dl.last_progress = time.time()
        self.by_transfer[id(transfer)] = dl

    def _transfer_call(self, action: str, dl: Download, wait: bool = False) -> None:
        if not self.client or not self.loop and not wait or dl._transfer is None:
            return
        try:
            coro = getattr(self.client.transfers, action)(dl._transfer)
            if wait:
                self._call(coro)
            else:
                asyncio.run_coroutine_threadsafe(coro, self.loop)
        except Exception:
            pass

    def _fail(self, dl: Download, reason: str):
        if _refused(reason):
            self._defer(dl, reason)
        else:
            self._fallback(dl, reason)
            self._wake(dl.user)

    def _fallback(self, dl: Download, reason: str):
        _note_file(dl, dl._transfer)
        self.by_transfer.pop(id(dl._transfer), None)
        dl.speed, dl.place = 0.0, None
        if dl.alternatives:
            dl._transfer = None
            dl.state = "switching"
            nxt = dl.alternatives.pop(0)
            dl.user, dl.path, dl.name, dl.size, dl.quality = nxt.user, nxt.path, nxt.name, nxt.size, nxt.quality
            dl.attempts += 1
            dl.error = f"{reason}; trying another source"
            dl.progress = 0.0
            try:
                asyncio.run_coroutine_threadsafe(self._start_async(dl), self.loop)
                return
            except Exception as e:
                reason = str(e)
        dl.state = "failed"
        dl.error = reason
        if dl.group and dl.group in self.albums:
            self._check_album(self.albums[dl.group])

    async def _start_async(self, dl: Download):
        if dl.state == "aborted":
            return
        try:
            transfer = await self.client.transfers.download(dl.user, dl.path)
        except Exception as exc:
            if dl.state != "aborted":
                if _refused(exc):
                    self._defer(dl, str(exc))
                else:
                    self._fallback(dl, str(exc) or "Could not start download")
                self._emit_downloads()
            return
        if dl.state == "aborted":
            await self.client.transfers.abort(transfer)
            return
        dl._transfer = transfer
        dl.state = "queued"
        dl.last_progress = time.time()
        self.by_transfer[id(transfer)] = dl
        self._emit_downloads()

    async def _on_progress(self, event):
        from aioslsk.transfer.state import TransferState
        changed = False
        for transfer, _prev, snap in event.updates:
            dl = self.by_transfer.get(id(transfer))
            if dl and dl._transfer is transfer:
                _note_file(dl, transfer)
            if not dl or dl._transfer is not transfer or dl.state in ("aborted", "switching", "waiting"):
                continue
            changed = True
            st = snap.state
            size = transfer.filesize or dl.size or 0
            dl.progress = (snap.bytes_transfered / size) if size else 0.0
            dl.speed = snap.speed or 0.0
            dl.last_progress = time.time()
            if st in (TransferState.DOWNLOADING, TransferState.COMPLETE):
                self.peer_seen[dl.user] = time.time()
            if st == TransferState.DOWNLOADING:
                dl.state = "downloading"
                dl.deferred_since = 0.0
            elif st == TransferState.INITIALIZING:
                dl.state = "connecting"
            elif st == TransferState.QUEUED:
                dl.state = "queued"
            elif st == TransferState.COMPLETE:
                dl.state = "complete"
                dl.progress = 1.0
                dl.local_path = transfer.local_path or ""
                if dl.group:
                    job = self.albums.get(dl.group)
                    if job:
                        self._check_album(job)
                elif not dl.handed_off:
                    dl.handed_off = True
                    threading.Thread(target=self.on_complete, args=(dl,), daemon=True).start()
                self._wake(dl.user)
            elif st == TransferState.FAILED:
                self._fail(dl, str(snap.fail_reason or transfer.fail_reason or "Download failed"))
            elif st == TransferState.ABORTED:
                self._fail(dl, str(snap.abort_reason or "Aborted by peer"))
            elif st == TransferState.INCOMPLETE:
                dl.state = "queued"
        if changed:
            self._emit_downloads()

    def _defer(self, dl: Download, reason: str):
        now = time.time()
        _note_file(dl, dl._transfer)
        dl.speed, dl.place = 0.0, None
        if not dl.deferred_since:
            dl.deferred_since = now
        dl.defer_reason = reason
        if self._peer_stalled(dl, now):
            self._give_up(dl)
            return
        dl.state = "waiting"
        dl.error = ""
        dl.last_progress = now
        dl.retry_at = now + DEFER_RETRY

    def _give_up(self, dl: Download):
        reason = dl.defer_reason or "Too many files"
        dl.deferred_since = 0.0
        dl.state = "queued"
        self._fallback(dl, f"{reason} (they kept refusing)")

    def _peer_stalled(self, dl: Download, now: float) -> bool:
        if self._peer_busy(dl.user, dl):
            return False
        return now - max(dl.deferred_since, self.peer_seen.get(dl.user, 0.0)) > STALL_SECONDS

    def _peer_busy(self, user: str, skip: Download | None = None) -> bool:
        return any(o is not skip and o.user == user and not o.deferred_since
                   and o.state in ("queued", "connecting", "downloading") for o in list(self.downloads.values()))

    def _wake(self, user: str, n: int = 1):
        waiting = sorted((d for d in list(self.downloads.values()) if d.user == user and d.state == "waiting"),
                         key=lambda d: (d.extra, d.retry_at))
        for d in waiting[:n]:
            d.state = "queued"
            d.last_progress = time.time()
            d.retry_at = time.time() + DEFER_RETRY
            try:
                asyncio.run_coroutine_threadsafe(self._start_async(d), self.loop)
            except Exception:
                d.state = "waiting"

    def _check_deferred(self, now: float) -> bool:
        changed, due = False, {}
        for dl in list(self.downloads.values()):
            if dl.state != "waiting" or now < dl.retry_at:
                continue
            if self._peer_stalled(dl, now):
                self._give_up(dl)
                changed = True
            else:
                due.setdefault(dl.user, []).append(dl)
        for user, items in due.items():
            self._wake(user, 1 if self._peer_busy(user) else len(items))
            changed = True
        return changed

    async def _watchdog(self, client):
        while self.client is client:
            await asyncio.sleep(10)
            if self.client is not client:
                return
            now = time.time()
            for dl in list(self.downloads.values()):
                if dl.state in ("queued", "connecting") and now - dl.last_progress > STALL_SECONDS \
                        and dl.alternatives:
                    dl.state = "switching"
                    try:
                        await self.client.transfers.abort(dl._transfer)
                    except Exception:
                        pass
                    if dl.state != "switching":
                        continue
                    self._fallback(dl, "Source didn't start")
                    self._emit_downloads()
                if dl.state == "queued" and dl._transfer is not None:
                    dl.place = getattr(dl._transfer, "place_in_queue", None)
            if self._check_deferred(now):
                self._emit_downloads()
            for job in list(self.albums.values()):
                if job.state != "downloading":
                    continue
                every = self._album_files(job)
                files = [d for d in every if not d.extra]
                extras = [d for d in every if d.extra and d.state in PENDING]
                if files and extras and all(d.state == "complete" for d in files) \
                        and now - max(d.last_progress for d in every) > STALL_SECONDS:
                    for d in extras:
                        was, d.state = d.state, "aborted"
                        if was != "waiting" and d._transfer is not None:
                            try:
                                await self.client.transfers.abort(d._transfer)
                            except Exception:
                                pass
                    self._check_album(job)
                    continue
                if files and job.alternatives and all(d.state in ("queued", "connecting", "waiting", "complete") for d in files) \
                        and not any(d.state == "complete" for d in files) \
                        and min(now - d.last_progress for d in files) > STALL_SECONDS:
                    self._album_fallback(job, "Folder didn't start")

    def download_album(self, folder: FolderHit, query: str, title: str, release_id: str = "",
                       alternatives: list[FolderHit] | None = None, tracks: list[dict] | None = None,
                       auto_release: AlbumCandidate | None = None, existing=None) -> AlbumJob:
        if not self.client:
            raise RuntimeError("Not connected to Soulseek")
        job = AlbumJob(uuid.uuid4().hex[:10], query, title or folder.name, folder, release_id,
                       list(alternatives or []), tracks=list(tracks or []), auto_release=auto_release,
                       existing=existing or {})
        with self.lock:
            for current in self.albums.values():
                other = current.folder
                if (current.state in ("listing", "downloading")
                        and (other.user, other.folder, other.ext) == (folder.user, folder.folder, folder.ext)):
                    raise RuntimeError("This folder is already queued")
            self.albums[job.id] = job
        self._start_album(job)
        return job

    def _start_album(self, job: AlbumJob):
        if job.state == "aborted":
            return
        job.state = "listing"
        attempt = job.attempts
        self._emit_downloads()
        try:
            files = None if job.auto_release and len(job.tracks) == 1 else self._call(self._full_listing(job.folder), 25)
        except Exception:
            files = None
        if job.state != "listing" or job.attempts != attempt:
            return
        if job.auto_release:
            job.folder.files = [h for h in job.folder.files if h.id in job.folder.track_of]
            if job.existing:
                stems = {h.path.rsplit(".", 1)[0].casefold() for h in job.folder.files}
                job.folder.extras = [h for h in job.folder.extras
                                     if h.ext != "lrc" or h.path.rsplit(".", 1)[0].casefold() in stems]
        elif files:
            job.folder.files = files
        else:
            job.error = "Folder listing unavailable. Using the files returned by search."
        job.dl_ids = []
        queue = [(h, False) for h in job.folder.files] + [(h, True) for h in getattr(job.folder, "extras", [])]
        for h, extra in queue:
            if job.state != "listing" or job.attempts != attempt:
                return
            dl = Download(uuid.uuid4().hex[:10], h.name, h.user, h.path, h.name, h.size,
                          h.quality or _quality(h), group=job.id, extra=extra)
            try:
                self._start(dl)
            except Exception as e:
                if _refused(e):
                    self._defer(dl, str(e))
                else:
                    dl.state, dl.error = "failed", str(e)
            with self.lock:
                self.downloads[dl.id] = dl
                if job.state == "listing" and job.attempts == attempt:
                    job.dl_ids.append(dl.id)
                    continue
            self.abort(dl.id)
            return
        if job.state != "listing" or job.attempts != attempt:
            return
        job.state = "downloading"
        self._emit_downloads()
        self._check_album(job)

    async def _full_listing(self, folder: FolderHit) -> list[Hit] | None:
        from aioslsk.commands import PeerGetDirectoryContentCommand
        dirs = {folder.folder} | {h.folder for h in folder.files}
        keep_ext = folder.ext if folder.format_ok else None
        tmpl = folder.files[0]
        out, extras, seen = [], [], set()
        for d in sorted(dirs):
            res = await self.client.execute(PeerGetDirectoryContentCommand(folder.user, d), response=True, timeout=12)
            for dd in res or []:
                base = dd.name or d
                if PureWindowsPath(base) != PureWindowsPath(d):
                    continue
                for fd in dd.files:
                    name = PureWindowsPath(fd.filename).name
                    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                    if ext not in EXTRA and (ext not in AUDIO or (keep_ext and ext != keep_ext)):
                        continue
                    path = fd.filename if "\\" in fd.filename else base + "\\" + fd.filename
                    if PureWindowsPath(path).parent != PureWindowsPath(d):
                        continue
                    if path.lower() in seen:
                        continue
                    seen.add(path.lower())
                    attrs = _attr_map(fd)
                    h = Hit(uuid.uuid4().hex[:10], folder.user, path, name, str(PureWindowsPath(path).parent), ext,
                            int(fd.filesize), attrs.get(0, 0), attrs.get(1, 0), attrs.get(4, 0), attrs.get(5, 0),
                            bool(attrs.get(2, 0)), tmpl.free_slot, tmpl.speed, tmpl.queue)
                    h.quality = _quality(h)
                    (extras if ext in EXTRA else out).append(h)
        folder.extras = extras
        if not out:
            return None
        out.extend(h for h in folder.files if h.path.lower() not in seen)
        return out

    def _album_files(self, job: AlbumJob) -> list[Download]:
        return [self.downloads[i] for i in job.dl_ids if i in self.downloads]

    def _check_album(self, job: AlbumJob):
        if job.state != "downloading":
            return
        every = self._album_files(job)
        files = [d for d in every if not d.extra]
        if any(d.state == "failed" for d in files):
            bad = next(d for d in files if d.state == "failed")
            self._album_fallback(job, f"{bad.name}: {bad.error or 'failed'}")
            return
        if files and all(d.state == "complete" for d in files) and not any(d.state in PENDING for d in every):
            files = every
            job.state = "complete"
            if job.auto_release:
                job.import_status = "Tagging"
            self._emit_downloads()
            if self.on_album_complete:
                threading.Thread(target=self.on_album_complete, args=(job, files), daemon=True).start()

    def _album_fallback(self, job: AlbumJob, reason: str):
        for d in self._album_files(job):
            if d.state == "waiting":
                d.state = "aborted"
            elif d.state not in ("complete", "failed", "aborted") and d._transfer is not None:
                d.state = "aborted"
                self._transfer_call("abort", d)
        if job.alternatives and self.client:
            job.state = "listing"
            job.folder = job.alternatives.pop(0)
            job.attempts += 1
            job.error = f"{reason}; trying {job.folder.user}"
            threading.Thread(target=self._start_album, args=(job,), daemon=True).start()
        else:
            job.state, job.error = "failed", reason
        self._emit_downloads()

    def abort(self, dl_id: str) -> None:
        job = self.albums.get(dl_id)
        if job:
            job.alternatives = []
            job.state = "aborted"
            for d in self._album_files(job):
                if d.state == "waiting":
                    d.state = "aborted"
                elif d.state != "complete" and d._transfer is not None and self.client:
                    d.state = "aborted"
                    self._transfer_call("abort", d, wait=True)
            self._emit_downloads()
            return
        dl = self.downloads.get(dl_id)
        if not dl or not self.client:
            return
        dl.alternatives = []
        dl.state = "aborted"
        self._transfer_call("abort", dl, wait=True)
        self._emit_downloads()

    def cancel(self, dl_id: str, root: str) -> dict | None:
        job = self.albums.get(dl_id)
        if job:
            if job.state == "complete":
                return None
            name = job.title
            job.alternatives = []
            job.state = "aborted"
            with self.lock:
                files = [d for d in self.downloads.values() if d.group == job.id]
        else:
            dl = self.downloads.get(dl_id)
            if not dl or dl.handed_off or dl.group:
                return None
            name = dl.query
            files = [dl]
        for d in files:
            d.alternatives = []
            _note_file(d, d._transfer)
            if d.local_path:
                d.files.add(os.path.abspath(d.local_path))
            was = d.state
            d.state = "aborted"
            if was not in ("complete", "failed", "aborted"):
                self._transfer_call("abort", d, wait=True)
        with self.lock:
            self.albums.pop(dl_id, None)
            for d in files:
                self.downloads.pop(d.id, None)
                self.by_transfer.pop(id(d._transfer), None)
                self._transfer_call("remove", d)
        self._emit_downloads()
        deleted, failed = delete_download_files(set().union(*(d.files for d in files)) if files else set(), root)
        return {"name": name, "deleted": len(deleted), "failed": failed}

    def retry(self, dl_id: str) -> None:
        job = self.albums.get(dl_id)
        if job:
            if job.state not in ("failed", "aborted"):
                return
            job.error = ""
            job.attempts += 1
            if sum(1 for d in self._album_files(job) if not d.extra) != len(job.folder.files):
                job.state = "listing"
                self._start_album(job)
                return
            job.state = "listing"
            for d in self._album_files(job):
                if job.state != "listing":
                    return
                if d.state in ("failed", "aborted"):
                    d.error = ""
                    try:
                        self._start(d)
                    except Exception as e:
                        d.state, d.error = "failed", str(e)
            if job.state == "listing":
                job.state = "downloading"
                self._check_album(job)
            self._emit_downloads()
            return
        dl = self.downloads.get(dl_id)
        if not dl or not self.client:
            return
        dl.error = ""
        dl.handed_off = False
        try:
            self._start(dl)
        except Exception as e:
            dl.error = str(e)
        self._emit_downloads()

    def clear_finished(self) -> None:
        with self.lock:
            for k in [k for k, j in self.albums.items() if j.state in ("complete", "failed", "aborted")
                      and j.import_status not in ("Tagging", "Saving")]:
                job = self.albums.pop(k)
                for i in job.dl_ids:
                    d = self.downloads.get(i)
                    if d and d.state not in ("complete", "failed", "aborted"):
                        d.state = "aborted"
            for k in [k for k, d in self.downloads.items() if d.state in ("complete", "failed", "aborted")
                      and not (d.group and d.group in self.albums)]:
                d = self.downloads.pop(k)
                self.by_transfer.pop(id(d._transfer), None)
                self._transfer_call("remove", d)
        self._emit_downloads()

    def downloads_state(self) -> list[dict]:
        with self.lock:
            items = sorted((d for d in self.downloads.values() if not d.group), key=lambda d: -d.started)
            jobs = sorted(self.albums.values(), key=lambda j: -j.started)
        albums = []
        for j in jobs:
            files = [d for d in self._album_files(j) if not d.extra]
            size = sum(d.size for d in files) or j.folder.size
            got = sum(d.size * d.progress for d in files)
            done = sum(1 for d in files if d.state == "complete")
            active = [d for d in files if d.state == "downloading"]
            state = j.state
            if state == "downloading" and not active:
                state = "queued" if any(d.state in ("queued", "waiting") for d in files) else "connecting"
            waiting = sum(1 for d in files if d.state == "waiting")
            albums.append({"id": j.id, "album": True, "query": j.query, "name": j.title, "user": j.folder.user,
                           "quality": j.folder.quality, "state": state, "progress": (got / size) if size else 0.0,
                           "speed": sum(d.speed for d in active), "size": size, "error": j.error,
                           "done": done, "total": len(files) or len(j.folder.files), "attempts": j.attempts,
                           "fallbacks": len(j.alternatives), "localPath": j.local_dir, "place": None,
                           "started": j.started, "importStatus": j.import_status,
                           "note": f"{waiting} waiting for room in {j.folder.user}'s queue" if waiting
                           and state not in ("complete", "failed", "aborted") else ""})
        singles = [{"id": d.id, "query": d.query, "user": d.user, "name": d.name, "size": d.size,
                 "quality": d.quality, "state": "queued" if d.state == "waiting" else d.state,
                 "note": f"Waiting for room in {d.user}'s queue" if d.state == "waiting" else "", "progress": d.progress, "speed": d.speed,
                 "error": d.error, "place": d.place, "attempts": d.attempts, "localPath": d.local_path,
                 "fallbacks": len(d.alternatives), "started": d.started} for d in items]
        return sorted(albums + singles, key=lambda x: -x["started"])

    def _emit_downloads(self):
        self.on_event("slsk-downloads", {"items": self.downloads_state()})


_QUERY_SPLIT = re.compile(r"\s+[-–—]\s+")


def split_query(q: str) -> tuple[str, str]:
    parts = _QUERY_SPLIT.split(q.strip(), maxsplit=1)
    return (parts[0], parts[1]) if len(parts) == 2 else ("", q.strip())


_ALBUM_PREFIX = re.compile(r"^\s*(?:album|alb|a)\s*(?::|\s[-–—])\s*", re.I)
_ALBUM_SUFFIX = re.compile(r"\s*[\(\[](?:album|lp|full album)[\)\]]\s*$", re.I)
_QUOTED = re.compile(r"^(.*?)\s[-–—]\s*[\"“](.+?)[\"”]\s*$")


def parse_entry(line: str, default_mode: str = "song") -> tuple[str, str]:
    s = line.strip()
    mode = default_mode
    m = _ALBUM_PREFIX.match(s)
    if m:
        s, mode = s[m.end():], "album"
    m = _ALBUM_SUFFIX.search(s)
    if m:
        s, mode = s[:m.start()], "album"
    m = _QUOTED.match(s)
    if m:
        s, mode = f"{m.group(1).strip()} - {m.group(2).strip()}", "album"
    s = s.strip().strip('"“”').strip()
    if s.lower().startswith("song:") or s.lower().startswith("s:"):
        s, mode = s.split(":", 1)[1].strip(), "song"
    return mode, s

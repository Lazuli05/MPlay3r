import json
import os
import sys
from pathlib import Path

from .planner import strip_artist_prefix
from .releases import album_key
from .tags import read_track
from .textmatch import render_template


def index_path():
    root = os.environ.get("MUQ_DATA_DIR")
    if not root:
        if os.name == "nt":
            base = Path(os.environ.get("APPDATA", Path.home()))
        elif sys.platform == "darwin":
            base = Path.home() / "Library" / "Application Support"
        else:
            base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        root = base / "MPlay3r"
    return Path(root) / "library/index.json"


def album_folder(release, settings):
    tags = {"albumArtist": release.artist, "artist": release.artist,
            "album": strip_artist_prefix(release.title, release.artist), "year": release.year,
            "genre": next(iter(release.genres), "")}
    sub = render_template(settings.folder_template, tags)
    return Path(settings.library_dir, *[part for part in sub.split("/") if part])


def song_key(title):
    return " ".join("".join(ch if ch.isalnum() else " " for ch in title.casefold()).split())


class LocalLibrary:
    def __init__(self):
        self.stamp = None
        self.albums = {}
        self.recent = {}

    def refresh(self):
        path = index_path()
        try:
            stamp = path.stat().st_mtime_ns
            if self.stamp == stamp:
                return
            data = json.loads(path.read_text("utf-8"))
        except (OSError, ValueError):
            return
        albums = {}
        roots = [Path(f) for f in data.get("folders", [])]
        for t in data.get("tracks", []):
            artist = t.get("albumArtist") or t.get("artist")
            if not artist or not t.get("album") or t.get("scanIssue"):
                continue
            file = Path(t["path"])
            if file.is_absolute() and any(file.is_relative_to(root) for root in roots):
                key = album_key(artist, strip_artist_prefix(t["album"], artist))
                albums.setdefault(key, set()).add(file)
        self.albums, self.stamp = albums, stamp

    def paths(self, release):
        key = album_key(release.artist, release.title)
        return self.albums.get(key, set()) | self.recent.get(key, set())

    def remember(self, release, paths):
        self.recent.setdefault(album_key(release.artist, release.title), set()).update(map(Path, paths))

    def matches(self, release, settings):
        self.refresh()
        candidates = self.paths(release)
        folder = album_folder(release, settings)
        if settings.library_dir and folder.is_dir() and folder != Path(settings.library_dir):
            candidates.update(p for p in folder.iterdir() if p.suffix.lower() in (".mp3", ".flac", ".m4a", ".ogg", ".opus"))
        matches = {}
        for path in sorted(candidates):
            if not path.is_file() or path.is_symlink():
                continue
            local = read_track(path)
            tags = local.current
            artist = tags["albumArtist"] or tags["artist"]
            album = strip_artist_prefix(tags["album"], artist)
            if local.error or album_key(artist, album) != album_key(release.artist, release.title):
                continue
            pairs = [i for i, track in enumerate(release.tracks)
                     if song_key(track.title) == song_key(tags["title"] or local.hint_title)
                     and (not track.duration or not local.duration or abs(track.duration - local.duration) <= 6)]
            if len(pairs) > 1:
                pairs = [i for i in pairs if str(release.tracks[i].number) == tags["track"].lstrip("0")
                         and str(release.tracks[i].disc) == (tags["disc"].lstrip("0") or "1")]
            if len(pairs) == 1:
                matches.setdefault(pairs[0], local)
        return matches

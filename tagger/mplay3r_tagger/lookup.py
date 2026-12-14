"""Online metadata: MusicBrainz, Deezer, iTunes, Cover Art Archive, LRCLIB and
optional Last.fm, each paced to its rate limit. Thread-safe; calls block."""

from __future__ import annotations

import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

from . import __version__
from .covers import CoverStore
from .models import AlbumCandidate, CoverInfo, LyricsState, ReleaseTrack, SongCandidate
from .textmatch import score_song, sim

UA = f"MPlay3r-Tagger/{__version__} (https://github.com/Lazuli05/MPlay3r)"
MB = "https://musicbrainz.org/ws/2/"
DEEZER = "https://api.deezer.com/"
ITUNES = "https://itunes.apple.com/"
LRCLIB = "https://lrclib.net/api/"
LASTFM = "https://ws.audioscrobbler.com/2.0/"

GENRE_SPECIAL = {
    "r&b": "R&B", "rnb": "R&B", "r&b/soul": "R&B/Soul", "edm": "EDM", "idm": "IDM", "dnb": "DnB", "d&b": "D&B",
    "ebm": "EBM", "ost": "OST", "uk": "UK", "us": "US", "dj": "DJ", "k-pop": "K-Pop", "j-pop": "J-Pop",
    "j-rock": "J-Rock", "hip-hop": "Hip-Hop", "hip hop": "Hip-Hop", "lo-fi": "Lo-Fi", "nu-disco": "Nu-Disco",
    "post-punk": "Post-Punk", "post-rock": "Post-Rock", "post-metal": "Post-Metal", "synth-pop": "Synth-Pop",
    "synthpop": "Synth-Pop", "alt-rock": "Alt-Rock", "art-rock": "Art-Rock", "prog-rock": "Prog-Rock",
    "trip-hop": "Trip-Hop", "dance-pop": "Dance-Pop", "dream pop": "Dream Pop", "edm trap": "EDM Trap",
    "and": "and", "of": "of", "the": "the",
}
# Match whole fields only. "French House" and "UK Garage" are valid styles.
NON_GENRES = {
    "special purpose artist", "special purpose", "various artists", "compilation",
    "alliteration", "spotify boycott", "rap musicians", "canadian", "dutch", "european",
    "french", "german", "italian", "liverpool", "russian", "uk", "us", "united kingdom",
    "american", "british", "english", "swedish", "japanese", "queer",
}


def non_genre(value: str) -> bool:
    return re.sub(r"[\s_-]+", " ", value.casefold().strip()) in NON_GENRES


def remove_non_genres(value: str) -> str:
    """Conservative cleanup for existing metadata. Preserve spelling and unknown styles."""
    pieces = re.split(r"[;,|]", value)
    if not any(non_genre(x) for x in pieces):
        return value
    return "; ".join(x.strip() for x in pieces if x.strip() and not non_genre(x))


JUNK_TAGS = {
    "seen live", "favorites", "favourite", "favorite", "my music", "albums i own", "under 2000 listeners",
    "awesome", "amazing", "love", "cool", "music", "other", "misc", "various", "unknown", "american", "british",
    "english", "swedish", "japanese", "female vocalists", "male vocalists", "spotify", "all", "00s", "90s", "80s",
    "70s", "2010s", "2020s", "1990s", "2000s",
}


def format_genre(raw: str) -> str:
    s = (raw or "").strip()
    low = s.lower()
    if not s or non_genre(s) or low in JUNK_TAGS or len(low) < 2 or len(low) > 36:
        return ""
    if low in GENRE_SPECIAL:
        return GENRE_SPECIAL[low]
    words = []
    for idx, w in enumerate(s.split()):
        wl = w.lower()
        if wl in GENRE_SPECIAL:
            val = GENRE_SPECIAL[wl]
            words.append(val[0].upper() + val[1:] if idx == 0 and wl in ("and", "of", "the") else val)
        elif "/" in w:
            words.append("/".join(x for x in (format_genre(p) for p in w.split("/")) if x))
        elif "-" in w:
            words.append("-".join(GENRE_SPECIAL.get(p.lower(), p[:1].upper() + p[1:].lower()) for p in w.split("-")))
        else:
            words.append(w[:1].upper() + w[1:].lower())
    return " ".join(x for x in words if x)


def clean_genres(items, max_count: int = 4) -> list[str]:
    seen, out = set(), []
    for raw in items:
        for piece in re.split(r"[;,/|]", raw or ""):
            g = format_genre(piece)
            if g and g.lower() not in seen:
                seen.add(g.lower())
                out.append(g)
                if len(out) >= max_count:
                    return out
    return out


def _lucene(s: str) -> str:
    return re.sub(r'([+\-!(){}\[\]^"~*?:\\/]|&&|\|\|)', r"\\\1", s)


def _mb_credit(credits) -> str:
    if not isinstance(credits, list):
        return ""
    return "".join((c.get("name") or (c.get("artist") or {}).get("name") or "") + (c.get("joinphrase") or "")
                   for c in credits).strip()


def _mb_genres(data: dict, max_count: int) -> list[str]:
    rg = data.get("release-group") or {}
    scored = []
    buckets = [data.get("genres"), rg.get("genres")]
    for c in data.get("artist-credit") or []:
        art = c.get("artist") or {}
        buckets.append(art.get("genres"))
    for b in buckets:
        for item in b or []:
            if item.get("name"):
                scored.append((item.get("count") or 0, item["name"]))
    scored.sort(key=lambda x: -x[0])
    return clean_genres([n for _, n in scored], max_count)


class Aborted(Exception):
    pass


class Pacer:
    def __init__(self, interval: float):
        self.interval = interval
        self.next_slot = 0.0
        self.lock = threading.Lock()

    def wait(self, cancel: threading.Event | None):
        with self.lock:
            now = time.monotonic()
            slot = max(now, self.next_slot)
            self.next_slot = slot + self.interval
        delay = slot - now
        if delay > 0:
            if cancel is not None:
                if cancel.wait(delay):
                    raise Aborted()
            else:
                time.sleep(delay)


class LyricsMissCache:
    MAX_AGE = 14 * 86400

    def __init__(self, path: Path):
        self.path = path
        self.seen: dict[str, float] = {}
        self.lock = threading.Lock()
        try:
            cutoff = time.time() - self.MAX_AGE
            self.seen = {k: v for k, v in json.loads(path.read_text("utf-8")).items() if v > cutoff}
        except Exception:
            pass

    @staticmethod
    def key(artist, title):
        return f"{artist.strip().lower()}|{title.strip().lower()}"

    def has(self, artist, title):
        return self.key(artist, title) in self.seen

    def add(self, artist, title):
        with self.lock:
            self.seen[self.key(artist, title)] = time.time()

    def save(self):
        with self.lock:
            try:
                self.path.write_text(json.dumps(self.seen), "utf-8")
            except OSError:
                pass


class Lookup:
    def __init__(self, covers: CoverStore, cache_dir: Path):
        self.covers = covers
        self.session = requests.Session()
        self.session.headers["User-Agent"] = UA
        self.pacers = {"musicbrainz.org": Pacer(1.12), "itunes.apple.com": Pacer(1.8),
                       "deezer.com": Pacer(0.25), "audioscrobbler.com": Pacer(0.35)}
        self.cover_cache: dict[str, CoverInfo | None] = {}
        self._genre_lock = threading.Lock()
        self._genre_cache = cache_dir / "mb-genre-names.txt"
        self._genre_names: set[str] | None = None
        self.artist_tags: dict[str, list[str]] = {}
        self.lyrics_misses = LyricsMissCache(cache_dir / "lyrics-misses.json")
        self.pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="lookup")

    # -------------------------------------------------------------- http
    def _pacer(self, url: str) -> Pacer | None:
        for host, p in self.pacers.items():
            if host in url:
                return p
        return None

    def fetch_bytes(self, url: str, cancel=None, params=None, accept=None) -> bytes | None:
        pacer = self._pacer(url)
        for attempt in range(3):
            if cancel is not None and cancel.is_set():
                raise Aborted()
            if pacer:
                pacer.wait(cancel)
            try:
                r = self.session.get(url, params=params, timeout=12,
                                     headers={"Accept": accept} if accept else None)
                if r.status_code == 404:
                    return None
                if r.status_code in (429, 500, 502, 503, 504) and attempt < 2:
                    time.sleep(1.2 * (attempt + 1))
                    continue
                if not r.ok or len(r.content) > 25 * 1024 * 1024:
                    return None
                return r.content
            except requests.RequestException:
                if attempt < 2:
                    time.sleep(0.9 * (attempt + 1))
                    continue
                return None
        return None

    def fetch_json(self, url, params=None, cancel=None):
        raw = self.fetch_bytes(url, cancel, params, "application/json")
        if not raw:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            return None

    def _parallel(self, *fns):
        futs = [self.pool.submit(f) for f in fns]
        out = []
        for f in futs:
            try:
                out.append(f.result())
            except Aborted:
                raise
            except Exception:
                out.append([])
        return out

    # ---------------------------------------------------------- genres
    def _verified_tags(self, names, cancel=None) -> list[str]:
        """Validate free-form artist/recording tags against the MusicBrainz genre index."""
        names = [n.strip() for n in names if n and not non_genre(n)]
        if not names:
            return []
        with self._genre_lock:
            if self._genre_names is None:
                cached, stale = "", True
                try:
                    cached = self._genre_cache.read_text("utf-8")
                    stale = time.time() - self._genre_cache.stat().st_mtime > 30 * 86400
                except OSError:
                    pass
                if stale:
                    raw = self.fetch_bytes(MB + "genre/all", cancel, {"fmt": "txt"}, "text/plain")
                    if raw and b"<" not in raw and raw.count(b"\n") > 100:
                        cached = raw.decode("utf-8", errors="replace")
                        try:
                            self._genre_cache.write_text(cached, "utf-8")
                        except OSError:
                            pass
                self._genre_names = {x.strip().casefold() for x in cached.splitlines() if x.strip()}
        return [n for n in names if n.casefold() in self._genre_names]

    def artist_microgenres(self, artist: str, settings, cancel=None) -> list[str]:
        key = artist.strip().lower()
        if not key or non_genre(key):
            return []
        if key in self.artist_tags:
            return self.artist_tags[key]
        gathered = []
        if settings.lastfm_api_key.strip():
            data = self.fetch_json(LASTFM, {"method": "artist.gettoptags", "artist": artist.strip(),
                                            "api_key": settings.lastfm_api_key.strip(), "format": "json"}, cancel)
            for t in ((data or {}).get("toptags") or {}).get("tag", [])[:10]:
                if int(t.get("count") or 100) >= 15:
                    gathered.append(t["name"])
        gathered = self._verified_tags(gathered, cancel)
        if len(gathered) < 2:
            data = self.fetch_json(MB + "artist", {"query": f'artist:"{_lucene(artist.strip())}"', "limit": 1,
                                                   "fmt": "json"}, cancel)
            arts = (data or {}).get("artists") or []
            if arts and arts[0].get("tags"):
                ranked = sorted(arts[0]["tags"], key=lambda x: -(x.get("count") or 0))
                gathered.extend(self._verified_tags([t.get("name") for t in ranked[:16]], cancel))
        cleaned = clean_genres(gathered, settings.max_genres)
        self.artist_tags[key] = cleaned
        return cleaned

    def _enrich(self, genres, artist, settings, cancel):
        if settings.multi_genre and len(genres) < 2 and artist:
            genres = clean_genres(genres + self.artist_microgenres(artist, settings, cancel), settings.max_genres)
        return genres

    # ---------------------------------------------------------- albums
    def mb_release(self, release_id: str, settings, cancel=None) -> AlbumCandidate | None:
        data = self.fetch_json(f"{MB}release/{release_id}", {
            "inc": "recordings+artist-credits+release-groups+genres+labels+isrcs", "fmt": "json"}, cancel)
        if not data:
            return None
        album_artist = _mb_credit(data.get("artist-credit"))
        rg = data.get("release-group") or {}
        rel = (data.get("date") or "")[:4]
        orig = (rg.get("first-release-date") or rel)[:4]
        li = data.get("label-info") or []
        label = ((li[0].get("label") or {}).get("name") or "") if li else ""
        genres = self._enrich(_mb_genres(data, settings.max_genres), album_artist, settings, cancel)
        media = data.get("media") or []
        tracks = []
        for d_idx, m in enumerate(media):
            mt = m.get("tracks") or []
            disc = int(m.get("position") or d_idx + 1)
            for t_idx, tr in enumerate(mt):
                rec = tr.get("recording") or {}
                isrcs = rec.get("isrcs") or []
                tracks.append(ReleaseTrack(
                    title=tr.get("title") or rec.get("title") or "",
                    artist=_mb_credit(tr.get("artist-credit")) or _mb_credit(rec.get("artist-credit")) or album_artist,
                    number=int(tr.get("position") or t_idx + 1), total=len(mt), disc=disc, discs=len(media),
                    duration=(tr.get("length") or rec.get("length") or 0) / 1000.0, recording_id=rec.get("id") or "",
                    isrc=isrcs[0] if isrcs else ""))
        if not tracks:
            return None
        return AlbumCandidate(
            id=f"mb:{release_id}", source="MusicBrainz", title=data.get("title") or "", artist=album_artist,
            year=(orig or rel) if settings.prefer_original_year else (rel or orig), original_year=orig or rel,
            genres=genres, label=label, track_count=len(tracks), release_id=release_id,
            release_group_id=rg.get("id") or "",
            cover_url=f"https://coverartarchive.org/release/{release_id}/front-500", score=1.0, tracks=tracks)

    def deezer_album(self, album_id: str, settings, cancel=None) -> AlbumCandidate | None:
        data = self.fetch_json(f"{DEEZER}album/{album_id}", cancel=cancel)
        if not data or data.get("error"):
            return None
        artist = (data.get("artist") or {}).get("name") or ""
        year = (data.get("release_date") or "")[:4]
        genres = clean_genres([g.get("name", "") for g in (data.get("genres") or {}).get("data", [])],
                              settings.max_genres)
        genres = self._enrich(genres, artist, settings, cancel)
        raw = (data.get("tracks") or {}).get("data") or []
        tracks = [ReleaseTrack(
            title=t.get("title") or "", artist=(t.get("artist") or {}).get("name") or artist,
            number=int(t.get("track_position") or i + 1), total=len(raw), disc=int(t.get("disk_number") or 1),
            discs=1, duration=float(t.get("duration") or 0),
            bpm=str(round(float(t["bpm"]))) if float(t.get("bpm") or 0) > 0 else "", isrc=t.get("isrc") or "")
            for i, t in enumerate(raw)]
        if not tracks:
            return None
        discs = max(t.disc for t in tracks)
        for t in tracks:
            t.discs = discs
        cover = (data.get("cover_xl") or data.get("cover_big") or "").replace("500x500", "1000x1000")
        return AlbumCandidate(f"dz:{album_id}", "Deezer", data.get("title") or "", artist, year, year, genres,
                              data.get("label") or "", len(tracks), "", "", cover, 1.0, tracks)

    def itunes_album(self, collection_id: str, settings, cancel=None) -> AlbumCandidate | None:
        data = self.fetch_json(f"{ITUNES}lookup", {"id": collection_id, "entity": "song"}, cancel)
        results = (data or {}).get("results") or []
        col = next((r for r in results if r.get("wrapperType") == "collection"), results[0] if results else None)
        songs = [r for r in results if r.get("wrapperType") == "track"]
        if not col or not songs:
            return None
        artist = col.get("artistName") or ""
        year = (col.get("releaseDate") or "")[:4]
        genres = self._enrich(clean_genres([col.get("primaryGenreName") or ""], settings.max_genres), artist,
                              settings, cancel)
        tracks = [ReleaseTrack(
            title=s.get("trackName") or "", artist=s.get("artistName") or artist,
            number=int(s.get("trackNumber") or i + 1), total=int(s.get("trackCount") or len(songs)),
            disc=int(s.get("discNumber") or 1), discs=int(s.get("discCount") or 1),
            duration=(s.get("trackTimeMillis") or 0) / 1000.0) for i, s in enumerate(songs)]
        cover = (col.get("artworkUrl100") or "").replace("100x100bb", "3000x3000bb")
        return AlbumCandidate(f"it:{collection_id}", "iTunes", col.get("collectionName") or "", artist, year, year,
                              genres, (col.get("copyright") or "")[:60], len(tracks), "", "", cover, 1.0, tracks)

    def search_albums(self, artist: str, album: str, track_count: int, settings, cancel=None) -> list[AlbumCandidate]:
        artist, album = artist.strip(), album.strip()
        if not artist and not album:
            return []

        def score(title, r_artist, tc, extra=0.0, w=(0.58, 0.30)):
            a = sim(album, title) if album else 0.7
            b = sim(artist, r_artist) if artist else 0.8
            bonus = 0.12 if track_count > 0 and tc == track_count else 0.0
            return min(1.0, a * w[0] + b * w[1] + bonus + extra)

        def mb():
            q = (f'release:"{_lucene(album)}"' + (f' AND artist:"{_lucene(artist)}"' if artist else "")) if album \
                else f'artist:"{_lucene(artist)}"'
            data = self.fetch_json(f"{MB}release", {"query": q, "limit": 10, "fmt": "json"}, cancel)
            out, seen = [], set()
            for r in (data or {}).get("releases") or []:
                rid = r.get("id")
                if not rid or rid in seen:
                    continue
                seen.add(rid)
                rg = r.get("release-group") or {}
                tc = int(r.get("track-count") or 0)
                rel = (r.get("date") or "")[:4]
                orig = (rg.get("first-release-date") or rel)[:4]
                tcb = 0.0
                if track_count > 0 and tc != track_count:
                    tcb = max(0.0, 0.08 - abs(tc - track_count) * 0.015)  # partial credit for near counts
                official = 0.05 if (r.get("status") or "").lower() == "official" else 0.0
                s = score(r.get("title") or "", _mb_credit(r.get("artist-credit")), tc, tcb + official, (0.55, 0.30))
                out.append(AlbumCandidate(
                    f"mb:{rid}", "MusicBrainz", r.get("title") or "", _mb_credit(r.get("artist-credit")),
                    (orig or rel) if settings.prefer_original_year else (rel or orig), orig or rel, [], "", tc, rid,
                    rg.get("id") or "", f"https://coverartarchive.org/release/{rid}/front-250", s))
            return out

        def dz():
            data = self.fetch_json(f"{DEEZER}search/album", {"q": f"{artist} {album}".strip(), "limit": 8}, cancel)
            out = []
            for a in (data or {}).get("data") or []:
                tc = int(a.get("nb_tracks") or 0)
                out.append(AlbumCandidate(
                    f"dz:{a.get('id')}", "Deezer", a.get("title") or "", (a.get("artist") or {}).get("name") or "",
                    "", "", [], "", tc, "", "", a.get("cover_medium") or a.get("cover_big") or "",
                    score(a.get("title") or "", (a.get("artist") or {}).get("name") or "", tc)))
            return out

        def it():
            data = self.fetch_json(f"{ITUNES}search", {"term": f"{artist} {album}".strip(), "entity": "album",
                                                       "limit": 8}, cancel)
            out = []
            for a in (data or {}).get("results") or []:
                if not a.get("collectionId"):
                    continue
                tc = int(a.get("trackCount") or 0)
                y = (a.get("releaseDate") or "")[:4]
                out.append(AlbumCandidate(
                    f"it:{a['collectionId']}", "iTunes", a.get("collectionName") or "", a.get("artistName") or "",
                    y, y, clean_genres([a.get("primaryGenreName") or ""], settings.max_genres), "", tc, "", "",
                    (a.get("artworkUrl100") or "").replace("100x100bb", "300x300bb"),
                    score(a.get("collectionName") or "", a.get("artistName") or "", tc)))
            return out

        allc = [c for group in self._parallel(mb, dz, it) for c in group]
        allc.sort(key=lambda c: -c.score)
        return allc[:18]

    def resolve_album(self, cand_id: str, settings, cancel=None) -> AlbumCandidate | None:
        prefix, _, raw = cand_id.partition(":")
        if prefix == "mb":
            return self.mb_release(raw, settings, cancel)
        if prefix == "dz":
            return self.deezer_album(raw, settings, cancel)
        if prefix == "it":
            return self.itunes_album(raw, settings, cancel)
        return None

    # ----------------------------------------------------------- songs
    def search_songs(self, title: str, artist: str, album: str, duration: float, settings,
                     allow_swap: bool = True, cancel=None) -> list[SongCandidate]:
        title, artist, album = title.strip(), artist.strip(), album.strip()
        if not title and not artist:
            return []
        term = f"{artist} {title}".strip()

        def boost(sc, c_album):
            if sc >= 0.55 and album and sim(album, c_album) >= 0.72:
                return min(1.0, sc + 0.05)
            return sc

        def dz():
            data = self.fetch_json(f"{DEEZER}search/track", {"q": term, "limit": 8}, cancel)
            out = []
            for t in (data or {}).get("data") or []:
                alb = t.get("album") or {}
                c_artist = (t.get("artist") or {}).get("name") or ""
                c_dur = float(t.get("duration") or 0)
                sc = boost(score_song(title, artist, duration, t.get("title") or "", c_artist, c_dur, allow_swap),
                           alb.get("title") or "")
                if sc < 0.45:
                    continue
                out.append(SongCandidate(
                    f"dz:{t.get('id')}", "Deezer", t.get("title") or "", c_artist, alb.get("title") or "", c_artist,
                    "", "", "", "", "", "", [], str(round(float(t["bpm"]))) if float(t.get("bpm") or 0) > 0 else "",
                    t.get("isrc") or "", "", c_dur,
                    (alb.get("cover_xl") or alb.get("cover_big") or "").replace("500x500", "1000x1000"),
                    "", "", "", sc))
            return out

        def it():
            data = self.fetch_json(f"{ITUNES}search", {"term": f"{term} {album}" if album else term,
                                                       "entity": "song", "limit": 8}, cancel)
            out = []
            for s in (data or {}).get("results") or []:
                c_dur = (s.get("trackTimeMillis") or 0) / 1000.0
                sc = boost(score_song(title, artist, duration, s.get("trackName") or "", s.get("artistName") or "",
                                      c_dur, allow_swap), s.get("collectionName") or "")
                if sc < 0.45:
                    continue
                y = (s.get("releaseDate") or "")[:4]
                out.append(SongCandidate(
                    f"it:{s.get('trackId')}", "iTunes", s.get("trackName") or "", s.get("artistName") or "",
                    s.get("collectionName") or "", s.get("collectionArtistName") or s.get("artistName") or "",
                    str(s.get("trackNumber") or ""), str(s.get("trackCount") or ""), str(s.get("discNumber") or ""),
                    str(s.get("discCount") or ""), y, y, clean_genres([s.get("primaryGenreName") or ""],
                                                                       settings.max_genres),
                    "", "", "", c_dur, (s.get("artworkUrl100") or "").replace("100x100bb", "3000x3000bb"),
                    "", "", "", sc))
            return out

        def mb():
            q = f'recording:"{_lucene(title)}"' + (f' AND artist:"{_lucene(artist)}"' if artist else "")
            data = self.fetch_json(f"{MB}recording", {"query": q, "limit": 6, "fmt": "json"}, cancel)
            out = []
            for rec in (data or {}).get("recordings") or []:
                c_artist = _mb_credit(rec.get("artist-credit"))
                c_dur = (rec.get("length") or 0) / 1000.0
                sc = score_song(title, artist, duration, rec.get("title") or "", c_artist, c_dur, allow_swap)
                if sc < 0.45:
                    continue
                rels = rec.get("releases") or []
                best = next((r for r in rels if (r.get("status") or "").lower() == "official"), rels[0] if rels else {})
                rg = best.get("release-group") or {}
                rel = (best.get("date") or "")[:4]
                orig = (rg.get("first-release-date") or rel)[:4]
                rid = best.get("id") or ""
                out.append(SongCandidate(
                    f"mb:{rec.get('id')}", "MusicBrainz", rec.get("title") or "", c_artist, best.get("title") or "",
                    _mb_credit(best.get("artist-credit")) or c_artist, "", "", "", "",
                    (orig or rel) if settings.prefer_original_year else (rel or orig), orig or rel,
                    clean_genres(_mb_genres(rec, settings.max_genres) + self._verified_tags(
                        [x.get("name") for x in rec.get("tags") or []], cancel), settings.max_genres),
                    "", "", "", c_dur, f"https://coverartarchive.org/release/{rid}/front-500" if rid else "",
                    rec.get("id") or "", rid, rg.get("id") or "", sc))
            return out

        allc = [c for g in self._parallel(dz, it, mb) for c in g]
        allc.sort(key=lambda c: -c.score)
        return allc[:15]

    # ---------------------------------------------------------- covers
    def cover_from_url(self, url: str, source: str, cancel=None, allow_small=False) -> CoverInfo | None:
        if not url:
            return None
        if url in self.cover_cache:
            return self.cover_cache[url]
        raw = self.fetch_bytes(url, cancel, accept="image/*")
        info = self.covers.put(raw, source, allow_small) if raw else None
        self.cover_cache[url] = info
        return info

    def local_cover(self, path: str | None) -> CoverInfo | None:
        if not path:
            return None
        key = f"local:{path}"
        if key in self.cover_cache:
            return self.cover_cache[key]
        try:
            info = self.covers.put(Path(path).read_bytes(), "Folder image", True, existing_full_res=path)
        except OSError:
            info = None
        self.cover_cache[key] = info
        return info

    def best_cover(self, local_path=None, release_id="", release_group_id="", direct_url="", artist="", album="",
                   cancel=None) -> CoverInfo | None:
        c = self.local_cover(local_path)
        if c:
            return c
        if release_id:
            for suffix in ("front", "front-1200", "front-500"):
                c = self.cover_from_url(f"https://coverartarchive.org/release/{release_id}/{suffix}",
                                        "Cover Art Archive", cancel)
                if c:
                    return c
        if release_group_id:
            for suffix in ("front", "front-1200"):
                c = self.cover_from_url(f"https://coverartarchive.org/release-group/{release_group_id}/{suffix}",
                                        "Cover Art Archive", cancel)
                if c:
                    return c
        if direct_url:
            c = self.cover_from_url(direct_url, "Deezer" if "deezer" in direct_url else "iTunes", cancel)
            if c:
                return c
        if album:
            data = self.fetch_json(f"{DEEZER}search/album", {"q": f"{artist} {album}".strip(), "limit": 3}, cancel)
            for a in (data or {}).get("data") or []:
                if sim(album, a.get("title") or "") >= 0.7:
                    url = (a.get("cover_xl") or a.get("cover_big") or "").replace("500x500", "1000x1000")
                    c = self.cover_from_url(url, "Deezer", cancel)
                    if c:
                        return c
        return None

    def search_covers(self, artist, album, release_id, release_group_id, local_path, track_title="",
                      cancel=None) -> list[dict]:
        urls: list[tuple[str, str]] = []
        if release_id:
            urls.append(("Cover Art Archive (release)", f"https://coverartarchive.org/release/{release_id}/front-1200"))
        if release_group_id:
            urls.append(("Cover Art Archive (group)",
                         f"https://coverartarchive.org/release-group/{release_group_id}/front-1200"))
        album_term = f"{artist} {album}".strip()
        track_term = f"{artist} {track_title}".strip()

        def tracks():
            out = []
            if not track_title.strip():
                return out
            d = self.fetch_json(f"{DEEZER}search/track", {"q": track_term, "limit": 4}, cancel)
            for t in (d or {}).get("data") or []:
                alb = t.get("album") or {}
                u = (alb.get("cover_xl") or alb.get("cover_big") or "").replace("500x500", "1000x1000")
                if u:
                    out.append((f"Deezer · {alb.get('title') or t.get('title') or ''}"[:40], u))
            i = self.fetch_json(f"{ITUNES}search", {"term": track_term, "entity": "song", "limit": 4}, cancel)
            for s in (i or {}).get("results") or []:
                u = (s.get("artworkUrl100") or "").replace("100x100bb", "1000x1000bb")
                if u:
                    out.append((f"iTunes · {s.get('collectionName') or s.get('trackName') or ''}"[:40], u))
            return out

        def albums():
            out = []
            if not album.strip():
                return out
            d = self.fetch_json(f"{DEEZER}search/album", {"q": album_term, "limit": 4}, cancel)
            for a in (d or {}).get("data") or []:
                u = (a.get("cover_xl") or a.get("cover_big") or "").replace("500x500", "1000x1000")
                if u:
                    out.append((f"Deezer · {a.get('title') or ''}"[:40], u))
            i = self.fetch_json(f"{ITUNES}search", {"term": album_term, "entity": "album", "limit": 4}, cancel)
            for a in (i or {}).get("results") or []:
                u = (a.get("artworkUrl100") or "").replace("100x100bb", "1000x1000bb")
                if u:
                    out.append((f"iTunes · {a.get('collectionName') or ''}"[:40], u))
            return out

        for group in self._parallel(tracks, albums):
            urls.extend(group)
        out = []
        local = self.local_cover(local_path)
        if local:
            out.append({"source": "Folder image", "cover": local})
        seen = set()
        uniq = [(s, u) for s, u in urls[:12] if not (u in seen or seen.add(u))]
        futs = [(s, self.pool.submit(self.cover_from_url, u, s, cancel)) for s, u in uniq]
        for s, f in futs:
            try:
                c = f.result()
            except Exception:
                c = None
            if c:
                out.append({"source": s, "cover": c})
        return out

    # ---------------------------------------------------------- lyrics
    def lyrics(self, title, artist, album, duration, allow_plain, skip_miss_cache=False, cancel=None) -> LyricsState:
        if not title.strip() or not artist.strip():
            return LyricsState(None, False, False, "", "Skipped")
        if not skip_miss_cache and not allow_plain and self.lyrics_misses.has(artist, title):
            return LyricsState(None, False, False, "", "Not found (cached)")
        params = {"track_name": title.strip(), "artist_name": artist.strip()}
        if album.strip():
            params["album_name"] = album.strip()
        if duration > 0:
            params["duration"] = round(duration)

        def pick(h):
            if h.get("instrumental"):
                return LyricsState(None, False, True, "LRCLIB", "Instrumental")
            if (h.get("syncedLyrics") or "").strip():
                return LyricsState(h["syncedLyrics"].strip(), True, False, "LRCLIB", "Synced")
            if allow_plain and (h.get("plainLyrics") or "").strip():
                return LyricsState(h["plainLyrics"].strip(), False, False, "LRCLIB", "Plain")
            return None

        exact = self.fetch_json(f"{LRCLIB}get", params, cancel)
        if isinstance(exact, dict):
            r = pick(exact)
            if r:
                return r
        hits = self.fetch_json(f"{LRCLIB}search", {"track_name": title.strip(), "artist_name": artist.strip()},
                               cancel)
        if isinstance(hits, list):
            for h in hits:
                if score_song(title, artist, duration, h.get("trackName") or "", h.get("artistName") or "",
                              float(h.get("duration") or 0), False) < 0.72:
                    continue
                r = pick(h)
                if r:
                    return r
        if not allow_plain:
            self.lyrics_misses.add(artist, title)
        return LyricsState(None, False, False, "", "Not found")

    def search_lyrics(self, title, artist, cancel=None) -> list[dict]:
        q = f"{artist} {title}".strip()
        if not q:
            return []
        params = {"track_name": title.strip(), "artist_name": artist.strip()} if artist.strip() and title.strip() \
            else {"q": q}
        hits = self.fetch_json(f"{LRCLIB}search", params, cancel)
        if not isinstance(hits, list):
            return []
        out = []
        for h in hits[:10]:
            synced = (h.get("syncedLyrics") or "").strip()
            plain = (h.get("plainLyrics") or "").strip()
            out.append({"id": f"lrc_{h.get('id')}", "title": h.get("trackName") or "",
                        "artist": h.get("artistName") or "", "album": h.get("albumName") or "",
                        "duration": float(h.get("duration") or 0), "synced": bool(synced),
                        "instrumental": bool(h.get("instrumental")), "text": synced or plain})
        return out

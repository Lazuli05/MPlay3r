"""Album discovery shared by Tagger and the desktop player's background worker."""
import re
from dataclasses import replace

from .lookup import MB, DEEZER, ITUNES, _lucene, _mb_credit, clean_genres
from .models import AlbumCandidate
from .textmatch import sim

# Normalize presentation, not the music. The ordinary fuzzy matcher strips
# edition names, so it cannot distinguish a deluxe album from the original.
_EDITION = re.compile(r"\b(super deluxe|deluxe|expanded|anniversary|remastered|acoustic|live|instrumental)\b")
_FORMAT = re.compile(r"\s*[\[(](?:japanese|japan|us|uk|gb|eu|jp|digital|vinyl|cassette|cd|standard)(?: edition| version)?[\])]\s*$")


def _key(text):
    return " ".join(re.findall(r"\w+", text.casefold())) or text.casefold()


def album_key(artist, title):
    title = _FORMAT.sub("", title.casefold())
    return _key(artist), re.sub(r"\b(deluxe|expanded|remastered) (?:edition|version)\b", r"\1", _key(title))


def distinct_releases(ranked):
    groups = {}
    for c in ranked:
        title = _FORMAT.sub("", c.title.casefold())
        edition = _EDITION.search(c.edition.casefold())
        if edition and edition[1] not in title and edition[1] not in ("live", "acoustic"):
            title += " " + edition[1]
            c = replace(c, title=f"{c.title} ({edition[1].title()})")
        key = album_key(c.artist, title)
        # Keep the best-ranked representative, borrowing artwork when missing.
        if key not in groups:
            groups[key] = replace(c, edition="")
        elif not groups[key].cover_url or (groups[key].source == "MusicBrainz" and c.source != "MusicBrainz" and c.cover_url):
            groups[key].cover_url = c.cover_url
    return list(groups.values())


def search_albums(lookup, artist: str, album: str, track_count: int, settings, cancel=None, distinct=False) -> list[AlbumCandidate]:
    artist, album = artist.strip(), album.strip()
    if not artist and not album:
        return []

    # A bare query ("chief keef", "thriller") may name the artist, the album or
    # both, so rank by whichever reading fits best, favour full albums over
    # singles, and trust Deezer/iTunes ordering as a popularity hint (MusicBrainz
    # has none, so its many same-named obscurities would otherwise tie).
    free = distinct and not artist

    def free_score(title, r_artist, tc, rank=None, extra=0.0):
        match = max(sim(album, title) * 0.85, sim(album, r_artist) * 0.9,
                    sim(album, f"{r_artist} {title}"), sim(album, f"{title} {r_artist}"))
        shape = 0.10 if tc >= 7 else 0.05 if tc >= 4 else -0.10 if tc == 1 else 0.0
        pop = 0.12 * max(0.0, 1 - rank / 16) if rank is not None else 0.0
        return max(0.0, min(1.0, match * 0.7 + shape + pop + extra))

    def score(title, r_artist, tc, extra=0.0, w=(0.58, 0.30), rank=None):
        if free:
            return free_score(title, r_artist, tc, rank, extra * 0.5)
        a = sim(album, title) if album else 0.7
        b = sim(artist, r_artist) if artist else 0.8
        bonus = 0.12 if track_count > 0 and tc == track_count else 0.0
        return min(1.0, a * w[0] + b * w[1] + bonus + extra)

    responses = []

    def fetch(*args):
        data = lookup.fetch_json(*args)
        if isinstance(data, dict) and not data.get("error"):
            responses.append(True)
        return data

    def mb():
        q = (f'release:"{_lucene(album)}"' + (f' AND artist:"{_lucene(artist)}"' if artist else "")) if album \
            else f'artist:"{_lucene(artist)}"'
        if free:
            q = f'release:"{_lucene(album)}" OR (artist:"{_lucene(album)}" AND primarytype:album)'
        data = fetch(f"{MB}release", {"query": q, "limit": 30 if distinct else 10, "fmt": "json"}, cancel)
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
                rg.get("id") or "", f"https://coverartarchive.org/release/{rid}/front-250", s,
                edition=" · ".join(filter(None, (r.get("date"), r.get("country"), r.get("disambiguation"))))))
        return out

    def dz():
        data = fetch(f"{DEEZER}search/album", {"q": f"{artist} {album}".strip(), "limit": 16 if distinct else 8}, cancel)
        out = []
        for i, a in enumerate((data or {}).get("data") or []):
            tc = int(a.get("nb_tracks") or 0)
            out.append(AlbumCandidate(
                f"dz:{a.get('id')}", "Deezer", a.get("title") or "", (a.get("artist") or {}).get("name") or "",
                "", "", [], "", tc, "", "", a.get("cover_medium") or a.get("cover_big") or "",
                score(a.get("title") or "", (a.get("artist") or {}).get("name") or "", tc, rank=i)))
        return out

    def it():
        data = fetch(f"{ITUNES}search", {"term": f"{artist} {album}".strip(), "entity": "album",
                                                   "limit": 16 if distinct else 8}, cancel)
        out = []
        for i, a in enumerate((data or {}).get("results") or []):
            if not a.get("collectionId"):
                continue
            tc = int(a.get("trackCount") or 0)
            y = (a.get("releaseDate") or "")[:4]
            out.append(AlbumCandidate(
                f"it:{a['collectionId']}", "iTunes", a.get("collectionName") or "", a.get("artistName") or "",
                y, y, clean_genres([a.get("primaryGenreName") or ""], settings.max_genres), "", tc, "", "",
                (a.get("artworkUrl100") or "").replace("100x100bb", "300x300bb"),
                score(a.get("collectionName") or "", a.get("artistName") or "", tc, rank=i)))
        return out

    allc = [c for group in lookup._parallel(mb, dz, it) for c in group]
    allc.sort(key=lambda c: -c.score)
    if distinct and not responses:
        raise ConnectionError("Online results unavailable. Check your connection and try again.")
    return (distinct_releases(allc) if distinct else allc)[:18]

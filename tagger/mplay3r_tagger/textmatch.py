"""Text normalisation, similarity scoring, track assignment, filename hints and
rename templates. Ported from the old Rust engine so matches score the same."""

from __future__ import annotations

import os
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

_TRACK_PREFIX = re.compile(
    r"^\s*(?:(?P<disc>\d{1,2})[-.](?P<track>\d{1,3})|(?P<track2>\d{1,3}))\s*(?:[-._)\]]\s*|\s+)(?P<rest>.+?)\s*$"
)
_NOISE = re.compile(
    r"(?i)\s*[\(\[](?:feat\.?|ft\.?|featuring |with |remaster(?:ed)?|\d{4}\s*remaster(?:ed)?|explicit|clean|"
    r"bonus track|radio edit|deluxe(?: edition)?|album version|single version|anniversary[^\)\]]*)[^\)\]]*[\)\]]"
)
_UNBRACKETED_NOISE = re.compile(
    r"(?i)(?:\s+(?:feat\.?|ft\.?|featuring)\s+.+$|\s+-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?(?:\s+\d{4})?|radio edit|"
    r"bonus track|deluxe(?: edition)?|single version|explicit|clean).*$)"
)
_RELEASE_TAGS = re.compile(
    r"(?i)\s*[\(\[](?:flac|mp3|aac|opus|ogg|wav|alac|320\s*kbps|v0|web|cd|vinyl|deluxe|remastered|\d+[-\s]?bit)[^\)\]]*[\)\]]"
)
_REMASTER_HINT = re.compile(
    r"(?i)(?:remaster(?:ed)?|anniversary|reissue|expanded|super\s*deluxe|deluxe\s*edition|\b\d{2}th\b)"
)
_DISC_FOLDER = re.compile(r"(?i)^(?:cd|disc|disk)\s*(\d{1,2})$")
_YEAR_BRACKET = re.compile(r"[\(\[]((?:19|20)\d{2})[\)\]]")
_YEAR_PREFIX = re.compile(r"^(?P<year>(?:19|20)\d{2})\s*[-–—]\s*(?P<rest>.+)$")
_ARTIST_YEAR_ALBUM = re.compile(r"^(?P<artist>.+?)\s*[-–—]\s*(?P<year>(?:19|20)\d{2})\s*[-–—]\s*(?P<album>.+)$")
_NON_WORD = re.compile(r"[^\w]+|_+")
_GENERIC_NAME = re.compile(r"^(?:track|audio|song|untitled|disc \d+ track)\s*\d*$")

GENERIC_PARENTS = {
    "", "music", "downloads", "desktop", "albums", "flac", "mp3", "audio", "songs", "library",
    "users", "documents", "my music", "itunes", "media", "soulseek", "complete", "incomplete",
}
MIXED_NAMES = {
    "downloads", "desktop", "music", "songs", "favorites", "favourites", "playlist", "playlists",
    "random", "misc", "unsorted", "mix", "mp3", "flac", "new folder", "singles", "club", "soulseek",
}


def is_mixed_folder_name(name: str) -> bool:
    return name.strip().lower() in MIXED_NAMES


def has_remaster_hint(text: str) -> bool:
    return bool(_REMASTER_HINT.search(text or ""))


def fold_diacritics(s: str) -> str:
    nfkc = unicodedata.normalize("NFKC", s)
    stripped = "".join(c for c in unicodedata.normalize("NFD", nfkc) if not (0x300 <= ord(c) <= 0x36F))
    return unicodedata.normalize("NFC", stripped)


def norm(s: str) -> str:
    if not s or not s.strip():
        return ""
    lowered = fold_diacritics(s).lower()
    c1 = _NOISE.sub("", lowered)
    c2 = _UNBRACKETED_NOISE.sub("", c1)
    return _NON_WORD.sub(" ", c2).strip()


def is_generic(name: str) -> bool:
    n = norm(name)
    return not n or n.isdigit() or bool(_GENERIC_NAME.match(n))


def _lcs_ratio(a: str, b: str) -> float:
    total = len(a) + len(b)
    if total == 0:
        return 0.0
    prev = [0] * (len(b) + 1)
    for ch_a in a:
        curr = [0] * (len(b) + 1)
        for j, ch_b in enumerate(b):
            curr[j + 1] = prev[j] + 1 if ch_a == ch_b else max(prev[j + 1], curr[j])
        prev = curr
    return 2.0 * prev[-1] / total


def sim(a: str, b: str) -> float:
    na, nb = norm(a), norm(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ratio = _lcs_ratio(na, nb)
    ta, tb = set(na.split()), set(nb.split())
    min_toks = min(len(ta), len(tb))
    if min_toks and min(len(na), len(nb)) >= 4:
        if len(ta & tb) / min_toks >= 0.85:
            ratio = max(ratio, 0.86)
    return ratio


def duration_score(a: float, b: float) -> float | None:
    if a <= 0 or b <= 0:
        return None
    d = abs(a - b)
    if d <= 3:
        return 1.0
    if d <= 8:
        return 0.85
    if d <= 15:
        return 0.5
    if d <= 30:
        return 0.2
    return 0.0


def score_song(title: str, artist: str, dur: float, c_title: str, c_artist: str, c_dur: float,
               allow_swap: bool = True) -> float:
    def evaluate(t: str, a: str) -> float:
        ts = sim(t, c_title)
        if ts < 0.62:
            return 0.0
        if a.strip():
            na, nct = norm(a), norm(c_title)
            a_in_title = bool(na) and (na in nct or sim(a, c_title) >= 0.7)
            asim = sim(a, c_artist)
            if asim < 0.55 and not a_in_title:
                return 0.0
            eff_a = max(asim, 0.72 if a_in_title else 0.0)
        else:
            if ts < 0.80:
                return 0.0
            eff_a = 0.60
        ds = duration_score(dur, c_dur)
        if ds == 0.0 and (ts < 0.92 or eff_a < 0.85):
            return 0.0
        return ts * 0.52 + eff_a * 0.33 + (0.6 if ds is None else ds) * 0.15

    best = evaluate(title, artist)
    if allow_swap and title.strip() and artist.strip():
        best = max(best, evaluate(artist, title))
    return best


def score_album_track(title: str, artist: str, number: int | None, dur: float, generic: bool,
                      r_title: str, r_artist: str, r_number: int, r_dur: float,
                      disc: int | None, r_disc: int) -> float:
    ts = sim(title, r_title)
    if not generic and ts < 0.55:
        return 0.0
    if artist.strip() and r_artist.strip():
        na, nra, nrt = norm(artist), norm(r_artist), norm(r_title)
        if sim(artist, r_artist) < 0.45 and na not in nrt and nra not in na:
            return 0.0
    ds = duration_score(dur, r_dur)
    ds = 0.5 if ds is None else ds
    if number is None:
        ns = 0.5
    elif number == r_number:
        ns = 1.0 if disc is None or disc == r_disc else 0.2
    else:
        ns = 0.1
    if disc is not None and disc != r_disc:
        ns *= 0.25
    if generic:
        if ds < 0.5:
            return 0.0
        return ds * 0.55 + ns * 0.45
    return ts * 0.65 + ds * 0.20 + ns * 0.15


def hungarian_assign(scores: list[list[float]], floor: float) -> dict[int, tuple[int, float]]:
    """Optimal one-to-one maximum-weight assignment over edges >= floor.
    Returns {row: (col, score)}."""
    rows = len(scores)
    cols = max((len(r) for r in scores), default=0)
    if not rows or not cols:
        return {}
    k = max(rows, cols)
    max_w = 1.01
    cost = [[max_w] * (k + 1) for _ in range(k + 1)]
    for i, row in enumerate(scores):
        for j, s in enumerate(row):
            if s >= floor:
                cost[i + 1][j + 1] = max_w - (s + 1e-4)
    inf = float("inf")
    u = [0.0] * (k + 1)
    v = [0.0] * (k + 1)
    p = [0] * (k + 1)
    way = [0] * (k + 1)
    for i in range(1, k + 1):
        p[0] = i
        j0 = 0
        minv = [inf] * (k + 1)
        used = [False] * (k + 1)
        while True:
            used[j0] = True
            i0 = p[j0]
            delta = inf
            j1 = 0
            for j in range(1, k + 1):
                if not used[j]:
                    cur = cost[i0][j] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j] = cur
                        way[j] = j0
                    if minv[j] < delta:
                        delta = minv[j]
                        j1 = j
            for j in range(k + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    out: dict[int, tuple[int, float]] = {}
    for j in range(1, k + 1):
        i = p[j]
        if 1 <= i <= rows and 1 <= j <= cols and j - 1 < len(scores[i - 1]):
            s = scores[i - 1][j - 1]
            if s >= floor:
                out[i - 1] = (j - 1, s)
    return out


@dataclass
class FileHints:
    disc: int | None
    track: int | None
    artist: str
    title: str


@dataclass
class FolderHints:
    artist: str
    album: str
    year: str
    looks_remaster: bool


def extract_file_hints(path: Path) -> FileHints:
    stem = path.stem.strip()
    disc = track = None
    rest = stem
    m = _TRACK_PREFIX.match(stem)
    if m:
        if m.group("disc") and m.group("track"):
            disc, track = int(m.group("disc")), int(m.group("track"))
        elif m.group("track2"):
            track = int(m.group("track2"))
        if m.group("rest"):
            rest = m.group("rest").strip()
    if disc is None:
        dm = _DISC_FOLDER.match(path.parent.name.strip())
        if dm:
            disc = int(dm.group(1))
    if " - " in rest:
        left, right = rest.split(" - ", 1)
        if left.strip() and right.strip():
            return FileHints(disc, track, left.strip(), right.strip())
    return FileHints(disc, track, "", rest or stem)


def _parent_artist(cur: Path) -> str:
    parent = cur.parent.name.strip()
    return "" if parent.lower() in GENERIC_PARENTS else parent


def extract_folder_hints(folder: Path) -> FolderHints:
    cur = folder
    if _DISC_FOLDER.match(cur.name.strip()):
        cur = cur.parent
    raw = cur.name.strip()
    looks_remaster = has_remaster_hint(raw)
    year = ""
    name = raw
    m = _YEAR_BRACKET.search(name)
    if m:
        year = m.group(1)
        name = _YEAR_BRACKET.sub(" ", name).strip()
    name = _RELEASE_TAGS.sub("", name).strip(" -_\t")
    m = _ARTIST_YEAR_ALBUM.match(name)
    if m:
        return FolderHints(m.group("artist").strip(), m.group("album").strip(), year or m.group("year"), looks_remaster)
    m = _YEAR_PREFIX.match(name)
    if m:
        rest = m.group("rest").strip()
        y = year or m.group("year")
        if " - " in rest:
            a, alb = rest.split(" - ", 1)
            return FolderHints(a.strip(), alb.strip(), y, looks_remaster)
        return FolderHints(_parent_artist(cur), rest, y, looks_remaster)
    if " - " in name:
        a, alb = name.split(" - ", 1)
        return FolderHints(a.strip(), alb.strip(), year, looks_remaster)
    return FolderHints(_parent_artist(cur), name, year, looks_remaster)


_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def sanitize_component(raw: str) -> str:
    s = "".join("_" if c in '<>:"/\\|?*' else c for c in raw if ord(c) >= 0x20)
    s = " ".join(s.split()).strip(". ")
    return f"{s}_" if s.upper() in _RESERVED else s


def cap_name(parent: Path, name: str, is_dir: bool) -> str:
    budget = max(24, min(160, 240 - (len(str(parent)) + 1)))
    if len(name) <= budget:
        return name
    if is_dir:
        return name[:budget].rstrip(". ")
    stem, ext = os.path.splitext(name)
    return stem[: max(8, budget - len(ext))].rstrip(". ") + ext


def _num(s: str) -> int | None:
    head = (s or "").split("/")[0].strip()
    digits = ""
    for c in head:
        if not c.isdigit():
            break
        digits += c
    return int(digits) if digits else None


def render_template(template: str, tags: dict[str, str]) -> str:
    """Render a rename template. Tokens: {track:02} {track} {disc} {title} {artist}
    {album} {albumartist} {year} {genre}. Returns an unsanitised string; callers
    split on '/' for folders and sanitise each component."""
    track_num = _num(tags.get("track", ""))
    disc_num = _num(tags.get("disc", ""))
    disc_tot = _num(tags.get("discTotal", "")) or 1
    if track_num is not None and disc_tot > 1 and disc_num is not None:
        pad2 = f"{disc_num}-{track_num:02d}"
    elif track_num is not None:
        pad2 = f"{track_num:02d}"
    else:
        pad2 = ""
    artist = (tags.get("artist") or "").strip()
    album_artist = (tags.get("albumArtist") or "").strip()
    values = {
        "{track:02}": pad2,
        "{track}": str(track_num) if track_num is not None else "",
        "{disc}": str(disc_num) if disc_num is not None else "",
        "{title}": (tags.get("title") or "").strip(),
        "{artist}": artist or album_artist,
        "{album}": (tags.get("album") or "").strip(),
        "{albumartist}": album_artist or artist,
        "{year}": (tags.get("year") or "")[:4],
        "{genre}": (tags.get("genre") or "").split(";")[0].strip(),
    }
    out = template
    for k, v in values.items():
        out = out.replace(k, v)
    parts = []
    for part in out.replace("\\", "/").split("/"):
        p = part.strip().lstrip("-–. ").replace("()", "").replace("[]", "").replace(" -  - ", " - ").strip()
        p = re.sub(r"\s+-\s*$", "", p)
        parts.append(sanitize_component(p))
    return "/".join(x for x in parts if x)

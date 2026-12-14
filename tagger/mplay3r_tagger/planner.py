"""Turns scanned files into clusters, matches them to releases or single songs,
and works out what Save will change (tags, cover, lyrics, target path)."""

from __future__ import annotations

import os
import re
from collections import Counter
from pathlib import Path
from typing import Callable

from . import covers as cover_mod
from .lookup import Aborted, Lookup, clean_genres
from .models import FIELDS, NUMERIC_FIELDS, AlbumCandidate, CoverInfo, Folder, SongCandidate, Track
from .tags import find_local_cover, read_track
from .textmatch import (extract_folder_hints, hungarian_assign, is_generic, is_mixed_folder_name, norm,
                        render_template, score_album_track, score_song)

CONFIDENT = 0.65
_ISRC = re.compile(r"[A-Z]{2}[A-Z0-9]{3}[0-9]{7}")


def file_isrc(t: Track) -> str:
    code = re.sub(r"[^A-Za-z0-9]", "", (t.current.get("isrc") or "").split(";")[0]).upper()
    return code if _ISRC.fullmatch(code) else ""


def same_song(title: str, artist: str, identity: dict) -> bool:
    """Do these names describe the recording MusicBrainz files under the ISRC?"""
    return any(score_song(title, artist, 0, r["title"], r["artist"], 0) > 0 for r in identity["recordings"])


def tags_contradict_isrc(t: Track) -> bool:
    """The file's own title and artist are another song than its recording ID."""
    cur = t.current
    return bool(t.identity and (cur["title"] or cur["artist"])
                and not same_song(cur["title"], cur["artist"], t.identity))


def identity_problem(t: Track) -> str:
    """Why saving this file would leave a song's names on another recording, or ""."""
    if not t.identity:
        return ""
    eff = t.effective()
    if same_song(eff["title"], eff["artist"], t.identity):
        return ""
    r = t.identity["recordings"][0]
    now = f"“{eff['title'] or t.file_name}”" + (f" by {eff['artist']}" if eff["artist"] else "")
    return (f"Its recording ID ({t.identity['isrc']}) is “{r['title']}” by {r['artist']}, not {now}. "
            "Check the match before saving.")


def check_identities(lookup: Lookup, tracks: list[Track], status: Callable[[str], None] = lambda s: None,
                     cancel=None) -> None:
    """Look each file's ISRC up on MusicBrainz, unless a MusicBrainz match already
    confirmed it. Other catalogues can list a re-upload under the original's ISRC."""
    todo = []
    for t in tracks:
        isrc = file_isrc(t)
        if t.error or not isrc or (t.identity and t.identity["isrc"] == isrc):
            continue
        if t.source == "MusicBrainz" and t.confidence >= CONFIDENT and (t.proposed.get("isrc") or "").upper() == isrc:
            continue
        todo.append((t, isrc))
    for n, (t, isrc) in enumerate(todo, 1):
        if len(todo) > 1:
            status(f"Checking recording IDs… {n}/{len(todo)}")
        recordings = lookup.isrc_recordings(isrc, cancel)
        t.identity = {"isrc": isrc, "recordings": recordings} if recordings else None
DOWNLOAD_NAME_FIELDS = ("album", "albumArtist", "artist")


def majority(values) -> str:
    c = Counter(v.strip() for v in values if v and v.strip())
    return c.most_common(1)[0][0] if c else ""


def strip_artist_prefix(album: str, artist: str) -> str:
    """'GHOST MOUNTAIN - OCTOBER COUNTRY' by Ghost Mountain -> 'OCTOBER COUNTRY'.
    Downloads often repeat the artist in the album tag, which would double it
    in an 'Artist - Album' folder."""
    artist = (artist or "").strip()
    if not artist:
        return album
    m = re.match(rf"\s*{re.escape(artist)}\s*[-\u2013\u2014:]\s*(.+)$", album or "", re.I)
    return m.group(1).strip() if m and m.group(1).strip() else album


def _clean_album(t: Track) -> None:
    """Offer the album name without a repeated artist in front, unless the
    album is already being changed."""
    if t.error or "album" in t.accepted:
        return
    cur = t.current.get("album", "")
    fixed = strip_artist_prefix(cur, t.current.get("albumArtist") or t.current.get("artist"))
    if fixed != cur:
        t.proposed["album"] = fixed
        t.accepted.append("album")


def scan_folder(folder: str, files: list[str], settings, lookup: Lookup | None, origin: str = "") -> Folder:
    tracks = [read_track(Path(f)) for f in files]
    for t in tracks:
        t.origin = origin
        _clean_album(t)

    def sort_key(t: Track):
        d = int(t.current["disc"]) if t.current["disc"].isdigit() else 1
        n = int(t.current["track"]) if t.current["track"].isdigit() else (t.hint_track or 999)
        return d, n, t.file_name.lower()

    tracks.sort(key=sort_key)
    p = Path(folder)
    hints = extract_folder_hints(p)
    fp = Folder(id=folder, folder=folder, name=p.name, hint_artist=hints.artist, hint_album=hints.album,
                hint_year=hints.year, local_cover_path=find_local_cover(p), tracks=tracks, origin=origin)
    summarise(fp, settings)
    if lookup and not fp.mixed and fp.local_cover_path:
        if any(not t.error and (not t.has_cover or settings.replace_cover) for t in tracks):
            local = lookup.local_cover(fp.local_cover_path)
            if local:
                for t in tracks:
                    if not t.error and (not t.has_cover or settings.replace_cover):
                        stage_cover(t, local, settings)
    return fp


def merge_proposed(t: Track, found: dict[str, str], settings, force: bool = False) -> None:
    cur = t.current
    proposed = dict(cur)
    accepted: list[str] = []
    cur_year = int(cur["year"][:4]) if cur["year"][:4].isdigit() else 0
    fo = (found.get("originalYear") or found.get("year") or "")[:4]
    found_orig = int(fo) if fo.isdigit() else 0
    remaster = cur_year >= 1950 and found_orig >= 1950 and cur_year - found_orig >= 2
    for key in FIELDS:
        if key == "bitrate":
            proposed[key] = t.proposed.get(key, "")
            if key in t.accepted:
                accepted.append(key)
            continue
        if key in t.edited:
            proposed[key] = t.proposed.get(key, "")
            if proposed[key] != cur[key]:
                accepted.append(key)
            continue
        new = (found.get(key) or "").strip()
        old = (cur.get(key) or "").strip()
        if not new or new == old:
            continue
        if key in ("year", "originalYear") and old[:4] == new[:4]:
            continue
        if key in NUMERIC_FIELDS and old.lstrip("0") == new.lstrip("0"):
            continue
        proposed[key] = new
        remaster_fix = key == "year" and settings.prefer_original_year and remaster
        genre_upgrade = key == "genre" and settings.multi_genre and old and ";" not in old and ";" in new
        # Downloads carry the uploader's own spelling ("GHOST MOUNTAIN - OCTOBER COUNTRY");
        # the release's names replace it.
        download_name = t.origin == "soulseek" and key in DOWNLOAD_NAME_FIELDS
        if (not old or not settings.fill_only or force or remaster_fix or genre_upgrade or download_name
                or tags_contradict_isrc(t)):
            accepted.append(key)
    t.proposed = proposed
    t.accepted = accepted
    t.remaster_mismatch = remaster
    _clean_album(t)


def stage_cover(t: Track, cover: CoverInfo, settings, force: bool = False) -> None:
    t.proposed_cover = cover
    force = force or tags_contradict_isrc(t)    # the art came with the wrong names
    if not t.has_cover:
        t.use_cover = True
        t.cover_note = f"New · {cover.source} ({cover.width}×{cover.height})"
        return
    cmp = cover_mod.compare_track_cover(t.path, cover)
    if cmp:
        s, same, no_gain, ew, eh = cmp
        pct = round(s * 100)
        if same and no_gain:
            t.use_cover = False
            t.cover_note = f"Same art ({pct}%) · keeping {ew}×{eh}"
            return
        t.use_cover = settings.replace_cover or force
        t.cover_note = (f"Same art ({pct}%) · {ew}×{eh} → {cover.width}×{cover.height}" if same
                        else f"Different art ({pct}%) · {cover.source} {cover.width}×{cover.height}")
        return
    t.use_cover = settings.replace_cover or force
    t.cover_note = f"New · {cover.source} ({cover.width}×{cover.height})"


def summarise(fp: Folder, settings) -> None:
    good = [t for t in fp.tracks if not t.error]
    finals = [t.effective() for t in good]
    albums = {norm(f["album"]) for f in finals if norm(f["album"])}
    artists = {norm(f["albumArtist"] or f["artist"]) for f in finals if norm(f["albumArtist"] or f["artist"])}
    fp.mixed = len(good) > 1 and (len(albums) >= 2 or is_mixed_folder_name(fp.name) or
                                  (not albums and len(artists) >= max(2, len(good) // 2)))
    fp.album = majority(f["album"] for f in finals) or fp.hint_album or fp.name
    fp.artist = majority(f["albumArtist"] or f["artist"] for f in finals) or fp.hint_artist
    fp.year = majority(f["year"][:4] for f in finals) or fp.hint_year
    plan_targets(fp, settings)


def _names(t: Track) -> dict[str, str]:
    """Tags for building paths. After a lookup the folder takes the release's
    artist and album names, even where the file's own tags are kept."""
    eff = t.effective()
    if t.source:
        for k in DOWNLOAD_NAME_FIELDS:
            if (t.proposed.get(k) or "").strip():
                eff[k] = t.proposed[k]
    return eff


def _target_for(t: Track, fp: Folder, settings) -> str:
    eff = _names(t)
    ext = Path(t.path).suffix
    move = settings.move_files or (t.origin == "soulseek")
    name = t.file_name
    if settings.rename_files and eff["title"].strip():
        rendered = render_template(settings.file_template, eff).replace("/", " ")
        if rendered:
            name = rendered + ext
    if move and eff["title"].strip() and (eff["albumArtist"] or eff["artist"]).strip() and settings.library_dir:
        album = strip_artist_prefix(eff["album"], eff["albumArtist"] or eff["artist"]) or "Singles"
        sub = render_template(settings.folder_template, {**eff, "album": album})
        return str(Path(settings.library_dir, *[x for x in sub.split("/") if x], name))
    folder = Path(t.folder)
    if settings.rename_folders and not fp.mixed and not is_mixed_folder_name(fp.name) and not move:
        names = [_names(x) for x in fp.tracks if not x.error]
        artist = majority(n["albumArtist"] or n["artist"] for n in names) or fp.artist
        album = majority(n["album"] for n in names) or fp.album
        rendered = render_template(settings.folder_rename_template,
                                   {**eff, "artist": artist, "album": strip_artist_prefix(album, artist),
                                    "year": fp.year}).replace("/", " ")
        if rendered:
            folder = folder.parent / rendered
    return str(folder / name)


def plan_targets(fp: Folder, settings, album_dir: Path | None = None) -> None:
    taken: set[str] = set()
    for t in fp.tracks:
        if t.error or not t.include:
            t.target_path = ""
            taken.add(os.path.normcase(t.path))
            continue
        target = _target_for(t, fp, settings)
        if album_dir is not None:
            target = str(album_dir / Path(target).name)
        if os.path.normcase(target) == os.path.normcase(t.path):
            t.target_path = ""
            taken.add(os.path.normcase(t.path))
            continue
        stem, ext = os.path.splitext(target)
        n = 2
        while os.path.normcase(target) in taken or (Path(target).exists() and
                                                    os.path.normcase(target) != os.path.normcase(t.path)):
            target = f"{stem} ({n}){ext}"
            n += 1
        taken.add(os.path.normcase(target))
        t.target_path = target


def _remix_single(t, title, release):
    """Some singles credit the remixer on the release and the original artist on the file."""
    if len(release.tracks) != 1:
        return False
    r = release.tracks[0]
    mix = re.fullmatch(r"(.+?)\s*[\[(](.+?) remix[\])]", title, re.I)
    return bool(mix and norm(mix[1]) == norm(r.title) and norm(mix[2]) == norm(release.artist)
                and norm(r.artist or release.artist) == norm(release.artist)
                and norm(title) == norm(release.title) == norm(t.current["album"])
                and t.duration and r.duration and abs(t.duration - r.duration) <= 2)


def _release_mapping(tracks: list[Track], release: AlbumCandidate):
    rt = release.tracks or []
    if not rt:
        return 0.0, {}
    matrix = []
    for t in tracks:
        if t.error:
            matrix.append([0.0] * len(rt))
            continue
        title = t.current["title"] or t.hint_title
        artist = t.current["artist"] or t.hint_artist
        if _remix_single(t, title, release):
            title, artist = release.tracks[0].title, release.artist
        tn = int(t.current["track"]) if t.current["track"].isdigit() else t.hint_track
        dn = int(t.current["disc"]) if t.current["disc"].isdigit() else t.hint_disc
        gen = is_generic(title)
        matrix.append([score_album_track(title, artist, tn, t.duration, gen, r.title, r.artist, r.number,
                                         r.duration, dn, r.disc) for r in rt])
    pairs = hungarian_assign(matrix, CONFIDENT)
    if not pairs:
        return 0.0, pairs
    avg = sum(s for _, s in pairs.values()) / len(tracks)
    if len(pairs) == len(tracks) == len(rt):
        avg = min(1.0, avg + 0.04)
    return avg, pairs


def apply_album(lookup: Lookup, fp: Folder, release: AlbumCandidate, settings, force=False, cancel=None) -> None:
    avg, pairs = _release_mapping(fp.tracks, release)
    genre = "; ".join(clean_genres(release.genres, settings.max_genres if settings.multi_genre else 1))
    cover = lookup.best_cover(fp.local_cover_path, release.release_id, release.release_group_id, release.cover_url,
                              release.artist, release.title, cancel)
    fp.release = release
    fp.release_confidence = avg
    for i, t in enumerate(fp.tracks):
        if t.error:
            continue
        if i not in pairs:
            t.release_index = -1
            continue
        r_idx, score = pairs[i]
        r = release.tracks[r_idx]
        t.release_index = r_idx
        merge_proposed(t, {
            "title": r.title, "artist": r.artist or release.artist, "album": release.title,
            "albumArtist": release.artist, "track": str(r.number), "trackTotal": str(r.total), "disc": str(r.disc),
            "discTotal": str(r.discs), "year": release.year or release.original_year,
            "originalYear": release.original_year or release.year, "genre": genre, "bpm": r.bpm,
            "label": release.label, "isrc": r.isrc, "mbTrackId": r.recording_id, "mbAlbumId": release.release_id,
            "mbReleaseGroupId": release.release_group_id}, settings, force)
        t.confidence = score
        t.source = release.source
        if cover:
            stage_cover(t, cover, settings, force)
    summarise(fp, settings)


def apply_song(lookup: Lookup, fp: Folder, t: Track, song: SongCandidate, settings, force=True, cancel=None) -> None:
    genres = list(song.genres)
    if settings.multi_genre and len(genres) < 2 and song.artist:
        genres = clean_genres(genres + lookup.artist_microgenres(song.artist, settings, cancel), settings.max_genres)
    merge_proposed(t, {
        "title": song.title, "artist": song.artist, "album": song.album,
        "albumArtist": song.album_artist or song.artist, "track": song.track, "trackTotal": song.track_total,
        "disc": song.disc, "discTotal": song.disc_total, "year": song.year or song.original_year,
        "originalYear": song.original_year or song.year,
        "genre": "; ".join(clean_genres(genres, settings.max_genres if settings.multi_genre else 1)),
        "bpm": song.bpm, "label": song.label, "isrc": song.isrc, "mbTrackId": song.mb_track_id,
        "mbAlbumId": song.mb_album_id, "mbReleaseGroupId": song.mb_release_group_id}, settings, force)
    t.confidence = song.score
    t.source = song.source
    t.release_index = -1
    cov = lookup.best_cover(None if fp.mixed else fp.local_cover_path, song.mb_album_id, song.mb_release_group_id,
                            song.cover_url, song.artist, song.album, cancel)
    if cov:
        stage_cover(t, cov, settings, force)
    if settings.fetch_lyrics:
        eff = t.effective()
        t.proposed_lyrics = lookup.lyrics(eff["title"], eff["artist"], eff["album"], t.duration,
                                          settings.allow_plain_lyrics, True, cancel)
        t.use_lyrics = bool(t.proposed_lyrics.text)
    summarise(fp, settings)


def match_folder(lookup: Lookup, fp: Folder, settings, status: Callable[[str], None], cancel=None,
                 only: set[str] | None = None) -> None:
    """Auto-match: album first (unless the folder is a loose mix), then songs one by one
    for anything left, then covers and lyrics."""
    fp.status = "matching"
    good = [t for t in fp.tracks if not t.error and (only is None or t.id in only)]
    if not good:
        fp.status = "error"
        fp.note = "No readable audio files"
        return
    best, best_score = None, 0.0
    if not fp.mixed and len(good) > 1 and only is None:
        artist = fp.artist or fp.hint_artist
        album = fp.album or fp.hint_album
        status(f"Looking up album {album or fp.name}…")
        known = majority(t.current["mbAlbumId"] for t in good)
        if known:
            rel = lookup.mb_release(known, settings, cancel)
            if rel:
                s, _ = _release_mapping(fp.tracks, rel)
                if s > best_score:
                    best, best_score = rel, s
        if best_score < 0.85 and (album or artist):
            for c in lookup.search_albums(artist, album, len(good), settings, cancel)[:4]:
                full = lookup.resolve_album(c.id, settings, cancel)
                if not full:
                    continue
                s, _ = _release_mapping(fp.tracks, full)
                if s > best_score:
                    best, best_score = full, s
                if best_score >= 0.88:
                    break
        if best and best_score >= CONFIDENT:
            apply_album(lookup, fp, best, settings, False, cancel)
    check_identities(lookup, good, status, cancel)
    for t in good:
        # A match made from names that belong to another song isn't a match.
        if t.confidence >= CONFIDENT and identity_problem(t):
            t.confidence = 0.0
            t.release_index = -1
    for t in good:
        if t.confidence >= CONFIDENT:
            continue
        title = t.current["title"] or t.hint_title
        artist = t.current["artist"] or t.hint_artist or ("" if fp.mixed else fp.artist)
        album = t.current["album"] or ("" if fp.mixed else fp.album)
        if tags_contradict_isrc(t):
            r = t.identity["recordings"][0]
            title, artist, album = r["title"], r["artist"], ""
        status(f"Looking up {title or t.file_name}…")
        cands = lookup.search_songs(title, artist, album, t.duration, settings,
                                    not (t.current["title"] and t.current["artist"]), cancel)
        if cands and cands[0].score >= 0.72:
            apply_song(lookup, fp, t, cands[0], settings, False, cancel)
    for t in good:
        if t.proposed_cover or not (settings.replace_cover or not t.has_cover):
            continue
        f = t.effective()
        if f["album"] and (f["albumArtist"] or f["artist"]):
            c = lookup.best_cover(None if fp.mixed else fp.local_cover_path, f["mbAlbumId"], f["mbReleaseGroupId"],
                                  "", f["albumArtist"] or f["artist"], f["album"], cancel)
            if c:
                stage_cover(t, c, settings)
    fetch_missing_lyrics(lookup, good, settings, status, cancel)
    summarise(fp, settings)
    matched = sum(1 for t in good if t.confidence >= CONFIDENT)
    fp.status = "matched" if matched == len(good) else ("unmatched" if matched == 0 else "matched")
    fp.note = "" if matched == len(good) else f"{len(good) - matched} unmatched"
    doubtful = sum(1 for t in good if identity_problem(t))
    if doubtful:
        fp.note = ", ".join(filter(None, [fp.note, f"{doubtful} with another song’s recording ID"]))


def fetch_missing_lyrics(lookup, good, settings, status, cancel=None):
    if settings.fetch_lyrics:
        need = [t for t in good if not t.proposed_lyrics and not t.lrc_synced and not t.embedded_lyrics_synced
                and t.effective()["title"] and t.effective()["artist"]]
        if need:
            status(f"Fetching lyrics for {len(need)} track(s)…")
            futs = []
            for t in need:
                f = t.effective()
                futs.append((t, lookup.pool.submit(lookup.lyrics, f["title"], f["artist"], f["album"], t.duration,
                                                   settings.allow_plain_lyrics, False, cancel)))
            for t, fut in futs:
                try:
                    t.proposed_lyrics = fut.result()
                    t.use_lyrics = bool(t.proposed_lyrics.text)
                except Aborted:
                    raise
                except Exception:
                    pass
            lookup.lyrics_misses.save()

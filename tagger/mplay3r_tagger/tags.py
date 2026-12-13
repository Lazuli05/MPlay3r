"""Reading and writing tags with mutagen across MP3/AIFF/WAV (ID3), FLAC/Ogg/Opus
(Vorbis comments), M4A (MP4 atoms) and WavPack/APE (APEv2)."""

from __future__ import annotations

import base64
import io
import os
import shutil
import subprocess
import zlib
from pathlib import Path

import mutagen
from mutagen.apev2 import APEBinaryValue, APEv2File
from mutagen.flac import FLAC, Picture
from mutagen.mp3 import MP3
from mutagen.id3 import (APIC, COMM, ID3, TALB, TBPM, TCON, TDOR, TDRC, TIT2, TMOO, TPE1, TPE2, TPOS, TPUB,
                         TRCK, TSRC, TXXX, UFID, USLT)
from mutagen.mp4 import MP4, MP4Cover, MP4FreeForm
from PIL import Image

from .models import Track, empty_tags
from .textmatch import extract_file_hints, has_remaster_hint

AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".mp4", ".ogg", ".opus", ".wav", ".aiff", ".aif", ".wv", ".ape"}
FORMAT_NAMES = {".mp3": "MP3", ".flac": "FLAC", ".m4a": "M4A", ".mp4": "M4A", ".ogg": "OGG", ".opus": "OPUS",
                ".wav": "WAV", ".aiff": "AIFF", ".aif": "AIFF", ".wv": "WV", ".ape": "APE"}

MB_UFID = "http://musicbrainz.org"

# Vorbis comment keys (lowercase; mutagen is case-insensitive)
VORBIS = {
    "bitrate": ["bitrate"],
    "title": ["title"], "artist": ["artist"], "album": ["album"], "albumArtist": ["albumartist", "album artist"],
    "track": ["tracknumber"], "trackTotal": ["tracktotal", "totaltracks"], "disc": ["discnumber"],
    "discTotal": ["disctotal", "totaldiscs"], "year": ["date", "year"], "originalYear": ["originaldate", "originalyear"],
    "genre": ["genre"], "bpm": ["bpm"], "label": ["label", "organization", "publisher"], "isrc": ["isrc"],
    "comment": ["comment", "description"], "mood": ["mood"], "mbTrackId": ["musicbrainz_trackid"],
    "mbAlbumId": ["musicbrainz_albumid"], "mbReleaseGroupId": ["musicbrainz_releasegroupid"],
}
MP4_KEYS = {
    "title": "\xa9nam", "artist": "\xa9ART", "album": "\xa9alb", "albumArtist": "aART", "year": "\xa9day",
    "genre": "\xa9gen", "comment": "\xa9cmt",
}
MP4_FREEFORM = {
    "originalYear": "ORIGINALDATE", "label": "LABEL", "isrc": "ISRC", "mood": "MOOD",
    "mbTrackId": "MusicBrainz Track Id", "mbAlbumId": "MusicBrainz Album Id",
    "mbReleaseGroupId": "MusicBrainz Release Group Id",
}
APE_KEYS = {
    "title": "Title", "artist": "Artist", "album": "Album", "albumArtist": "Album Artist", "year": "Year",
    "originalYear": "Original Year", "genre": "Genre", "bpm": "BPM", "label": "Label", "isrc": "ISRC",
    "comment": "Comment", "mood": "Mood", "mbTrackId": "MUSICBRAINZ_TRACKID", "mbAlbumId": "MUSICBRAINZ_ALBUMID",
    "mbReleaseGroupId": "MUSICBRAINZ_RELEASEGROUPID",
}
ID3_TEXT = {
    "title": TIT2, "artist": TPE1, "album": TALB, "albumArtist": TPE2, "genre": TCON, "bpm": TBPM,
    "label": TPUB, "isrc": TSRC, "mood": TMOO,
}
ID3_TXXX = {"mbAlbumId": "MusicBrainz Album Id", "mbReleaseGroupId": "MusicBrainz Release Group Id",
            "bitrate": "BITRATE"}


def is_audio(path: Path) -> bool:
    return path.suffix.lower() in AUDIO_EXTS and not path.name.startswith((".~", "._"))


def is_synced_lyrics(text: str) -> bool:
    for line in (text or "").splitlines():
        s = line.strip()
        if len(s) >= 7 and s[0] == "[" and s[1:3].isdigit() and s[3] == ":" and s[4:6].isdigit():
            return True
    return False


def image_size(data: bytes) -> tuple[int, int]:
    try:
        with Image.open(io.BytesIO(data)) as im:
            return im.size
    except Exception:
        return 0, 0


def _year(s: str) -> str:
    s = (s or "").strip()
    return s[:4] if len(s) >= 4 and s[:4].isdigit() else s


def _split_num(s: str) -> tuple[str, str]:
    s = (s or "").strip()
    if "/" in s:
        a, b = s.split("/", 1)
        return a.strip(), b.strip()
    return s, ""


def _num_prefix(s: str) -> int | None:
    d = ""
    for c in (s or "").strip():
        if not c.isdigit():
            break
        d += c
    return int(d) if d else None


def _join_genres(values) -> str:
    seen, out = set(), []
    for v in values:
        for part in str(v).replace("\0", ";").split(";"):
            p = part.strip()
            if p and p.lower() not in seen:
                seen.add(p.lower())
                out.append(p)
    return "; ".join(out)


class _Read:
    def __init__(self):
        self.tags = empty_tags()
        self.cover: bytes | None = None
        self.cover_mime = ""
        self.lyrics = ""


def _read_id3(id3: ID3, r: _Read) -> None:
    t = r.tags
    for key, cls in ID3_TEXT.items():
        frame = id3.get(cls.__name__)
        if frame and frame.text:
            t[key] = _join_genres(frame.text) if key == "genre" else str(frame.text[0]).strip()
    trck = id3.get("TRCK")
    if trck and trck.text:
        t["track"], t["trackTotal"] = _split_num(str(trck.text[0]))
    tpos = id3.get("TPOS")
    if tpos and tpos.text:
        t["disc"], t["discTotal"] = _split_num(str(tpos.text[0]))
    for fid in ("TDRC", "TYER", "TDRL"):
        f = id3.get(fid)
        if f and f.text:
            t["year"] = _year(str(f.text[0]))
            break
    for fid in ("TDOR", "TORY"):
        f = id3.get(fid)
        if f and f.text:
            t["originalYear"] = _year(str(f.text[0]))
            break
    for frame in id3.getall("COMM"):
        if frame.text and frame.desc in ("", "Comment") and str(frame.text[0]).strip():
            t["comment"] = str(frame.text[0]).strip()
            break
    for frame in id3.getall("UFID"):
        if frame.owner == MB_UFID:
            t["mbTrackId"] = frame.data.decode("ascii", "ignore")
    for frame in id3.getall("TXXX"):
        desc = (frame.desc or "").lower()
        val = str(frame.text[0]).strip() if frame.text else ""
        if desc == "musicbrainz album id":
            t["mbAlbumId"] = val
        elif desc == "musicbrainz release group id":
            t["mbReleaseGroupId"] = val
        elif desc == "musicbrainz track id" and not t["mbTrackId"]:
            t["mbTrackId"] = val
        elif desc in ("originalyear", "original year") and not t["originalYear"]:
            t["originalYear"] = _year(val)
        elif desc == "label" and not t["label"]:
            t["label"] = val
        elif desc == "bitrate":
            t["bitrate"] = val
    for frame in id3.getall("USLT"):
        if frame.text:
            r.lyrics = frame.text
            break
    pics = id3.getall("APIC")
    pic = next((p for p in pics if p.type == 3), pics[0] if pics else None)
    if pic:
        r.cover, r.cover_mime = pic.data, pic.mime or "image/jpeg"


def _read_vorbis(tags, r: _Read, pictures=None) -> None:
    t = r.tags
    lower = {k.lower(): v for k, v in tags.items()} if tags else {}
    for key, names in VORBIS.items():
        for n in names:
            vals = lower.get(n)
            if vals:
                t[key] = _join_genres(vals) if key == "genre" else str(vals[0]).strip()
                break
    for k in ("track", "disc"):
        if "/" in t[k]:
            t[k], tot = _split_num(t[k])
            t[k + "Total"] = t[k + "Total"] or tot
    t["year"], t["originalYear"] = _year(t["year"]), _year(t["originalYear"])
    for n in ("lyrics", "unsyncedlyrics"):
        if lower.get(n):
            r.lyrics = str(lower[n][0])
            break
    pics = list(pictures or [])
    if not pics and lower.get("metadata_block_picture"):
        for b64 in lower["metadata_block_picture"]:
            try:
                pics.append(Picture(base64.b64decode(b64)))
            except Exception:
                pass
    pic = next((p for p in pics if p.type == 3), pics[0] if pics else None)
    if pic:
        r.cover, r.cover_mime = pic.data, pic.mime or "image/jpeg"


def _read_mp4(tags, r: _Read) -> None:
    t = r.tags
    if not tags:
        return
    for key, atom in MP4_KEYS.items():
        if atom in tags and tags[atom]:
            t[key] = _join_genres(tags[atom]) if key == "genre" else str(tags[atom][0]).strip()
    t["year"] = _year(t["year"])
    if "trkn" in tags and tags["trkn"]:
        n, tot = tags["trkn"][0]
        t["track"], t["trackTotal"] = (str(n) if n else ""), (str(tot) if tot else "")
    if "disk" in tags and tags["disk"]:
        n, tot = tags["disk"][0]
        t["disc"], t["discTotal"] = (str(n) if n else ""), (str(tot) if tot else "")
    if "tmpo" in tags and tags["tmpo"]:
        t["bpm"] = str(tags["tmpo"][0])
    for key, name in MP4_FREEFORM.items():
        atom = f"----:com.apple.iTunes:{name}"
        if atom in tags and tags[atom]:
            t[key] = bytes(tags[atom][0]).decode("utf-8", "ignore").strip()
    t["originalYear"] = _year(t["originalYear"])
    if "\xa9lyr" in tags and tags["\xa9lyr"]:
        r.lyrics = str(tags["\xa9lyr"][0])
    if "covr" in tags and tags["covr"]:
        c = tags["covr"][0]
        r.cover = bytes(c)
        r.cover_mime = "image/png" if c.imageformat == MP4Cover.FORMAT_PNG else "image/jpeg"


def _read_ape(tags, r: _Read) -> None:
    t = r.tags
    if not tags:
        return
    lower = {k.lower(): v for k, v in tags.items()}
    for key, name in APE_KEYS.items():
        v = lower.get(name.lower())
        if v is not None and not isinstance(v, APEBinaryValue):
            t[key] = _join_genres(list(v)) if key == "genre" else str(v).strip()
    if lower.get("track"):
        t["track"], t["trackTotal"] = _split_num(str(lower["track"]))
    if lower.get("disc"):
        t["disc"], t["discTotal"] = _split_num(str(lower["disc"]))
    t["year"] = _year(t["year"])
    if lower.get("lyrics"):
        r.lyrics = str(lower["lyrics"])
    cov = lower.get("cover art (front)")
    if isinstance(cov, APEBinaryValue):
        raw = bytes(cov.value)
        _, _, data = raw.partition(b"\0")
        r.cover = data
        r.cover_mime = "image/png" if data[:4] == b"\x89PNG" else "image/jpeg"


def _open(path: str):
    # Avoid importing every optional decoder lazily from the frozen executable.
    ext = Path(path).suffix.lower()
    if ext in (".mp3", ".flac"):
        with open(path, "rb") as stream:
            magic = stream.read(4)
        if magic == b"fLaC":
            return FLAC(path)
        if ext == ".mp3" and (magic.startswith(b"ID3") or magic.startswith(b"\xff")):
            return MP3(path)
    return mutagen.File(path)


def _flac_payload(path: Path, size: int) -> int:
    """Skip metadata blocks without copying pictures or serializing tags."""
    try:
        with path.open("rb") as stream:
            if stream.read(4) != b"fLaC":
                return 0
            for _ in range(1024):
                header = stream.read(4)
                if len(header) < 4:
                    break
                stream.seek(int.from_bytes(header[1:], "big"), 1)
                if header[0] & 128:
                    return max(0, size - stream.tell())
    except OSError:
        pass
    return 0


def _packet_info(path: Path) -> tuple[float, int]:
    """Measure audio packets when no sample count is available. Never count artwork."""
    probe = shutil.which("ffprobe", path=os.environ.get("PATH", ""))
    if not probe:
        return 0.0, 0
    try:
        result = subprocess.run(
            [probe, "-v", "error", "-select_streams", "a:0", "-show_entries",
             "packet=duration_time,size", "-of", "csv=p=0", str(path.absolute())],
            capture_output=True, timeout=30, check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        duration = 0.0
        size = 0
        for line in result.stdout.splitlines():
            if line:
                seconds, length, *_ = line.split(b",")
                duration += float(seconds)
                size += int(length)
        return duration, size
    except (OSError, subprocess.SubprocessError, ValueError):
        return 0.0, 0


def read_track(path: Path) -> Track:
    p = Path(path)
    ext = p.suffix.lower()
    hints = extract_file_hints(p)
    try:
        size = p.stat().st_size
    except OSError:
        size = 0
    lrc = p.with_suffix(".lrc")
    has_lrc = lrc.is_file()
    lrc_synced = False
    if has_lrc:
        try:
            lrc_synced = is_synced_lyrics(lrc.read_text("utf-8", errors="ignore"))
        except OSError:
            pass
    track = Track(
        id=str(p), path=str(p), file_name=p.name, folder=str(p.parent), ext=ext.lstrip("."),
        format=FORMAT_NAMES.get(ext, ext.lstrip(".").upper()), file_size=size, duration=0.0, bitrate=0,
        sample_rate=0, bit_depth=None, current=empty_tags(), proposed=empty_tags(),
        has_lrc=has_lrc, lrc_synced=lrc_synced, lrc_path=str(lrc) if has_lrc else "",
        hint_disc=hints.disc, hint_track=hints.track, hint_artist=hints.artist, hint_title=hints.title,
    )
    try:
        if p.is_file() and size == 0:
            raise ValueError("Empty file (0 bytes). Finish downloading or replace this file.")
        f = _open(str(p))
        if f is None:
            raise ValueError("Unrecognised audio format")
    except Exception as e:  # noqa: BLE001
        track.error = ("The Tagger could not load its reader. Restart Tagger and rescan."
                       if isinstance(e, zlib.error) else f"Failed to read audio: {e}")
        track.include = False
        return track
    info = getattr(f, "info", None)
    if info is not None:
        track.duration = float(getattr(info, "length", 0) or 0)
        br = int(getattr(info, "bitrate", 0) or 0)
        # Mutagen always reports bits/sec, including very low bitrate FLAC.
        track.bitrate = max(1, round(br / 1000)) if br > 0 else 0
        track.sample_rate = int(getattr(info, "sample_rate", 0) or 0)
        bps = getattr(info, "bits_per_sample", None)
        track.bit_depth = int(bps) if bps else None
        payload = size - getattr(info, "frame_offset", 0)
        if isinstance(f, FLAC):
            payload = (br + 1) * track.duration / 8 if br and track.duration else _flac_payload(p, size)
        if isinstance(f, FLAC) and info.max_blocksize and info.min_framesize:
            minimum = info.total_samples // info.max_blocksize * info.min_framesize
            if payload < minimum:
                track.error = "Incomplete FLAC. The audio is shorter than its header claims. Download it again."
                track.include = False
                track.bitrate = 0
                track.duration = 0
        if not track.error and isinstance(f, (MP3, FLAC)) and (not track.bitrate or not track.duration):
            seconds, audio_bytes = _packet_info(p)
            if seconds > 0 and audio_bytes > 0:
                track.duration = seconds
                track.bitrate = max(1, round(audio_bytes * 8 / seconds / 1000))
        if not track.bitrate and track.duration > 0:
            track.bitrate = max(0, round(payload * 8 / track.duration / 1000))
        track.recovered_bitrate = br <= 0 and track.bitrate > 0
    r = _Read()
    try:
        if isinstance(f, MP4):
            _read_mp4(f.tags, r)
        elif isinstance(f, FLAC):
            _read_vorbis(f.tags, r, f.pictures)
        elif isinstance(f, APEv2File) or ext in (".wv", ".ape"):
            _read_ape(f.tags, r)
        elif isinstance(f.tags, ID3):
            _read_id3(f.tags, r)
        elif f.tags is not None:
            _read_vorbis(f.tags, r)
    except Exception as e:  # noqa: BLE001
        track.error = f"Failed to read tags: {e}"
    track.current = r.tags
    if not track.bitrate and not track.error and track.current["bitrate"].isdigit():
        value = track.current["bitrate"]
        if len(value) <= 5:
            track.bitrate = int(value)
    track.proposed = dict(r.tags)
    if (isinstance(f, (MP3, FLAC)) and track.bitrate and not track.error
            and track.current["bitrate"] in ("", "0")):
        track.proposed["bitrate"] = str(track.bitrate)
        track.accepted.append("bitrate")
    if r.cover:
        track.has_cover = True
        track.cover_bytes = len(r.cover)
        track.cover_mime = r.cover_mime
        track.cover_width, track.cover_height = image_size(r.cover)
        track.cover_note = f"{track.cover_width or '?'}×{track.cover_height or '?'}"
    else:
        track.cover_note = "Missing"
    track.embedded_lyrics = r.lyrics or ""
    track.embedded_lyrics_synced = is_synced_lyrics(track.embedded_lyrics)
    track.looks_remaster = any(has_remaster_hint(x) for x in (r.tags["album"], r.tags["title"], p.name))
    return track


def read_snapshot(path: str) -> tuple[dict[str, str], bytes | None, str, str]:
    """Current tags, cover bytes, cover mime and embedded lyrics: what undo needs."""
    t = read_track(Path(path))
    cover, mime = extract_cover(path)
    return t.current, cover, mime, t.embedded_lyrics


def extract_cover(path: str) -> tuple[bytes | None, str]:
    r = _Read()
    try:
        f = _open(path)
        if isinstance(f, MP4):
            _read_mp4(f.tags, r)
        elif isinstance(f, FLAC):
            _read_vorbis(f.tags, r, f.pictures)
        elif isinstance(f, APEv2File):
            _read_ape(f.tags, r)
        elif f is not None and isinstance(f.tags, ID3):
            _read_id3(f.tags, r)
        elif f is not None and f.tags is not None:
            _read_vorbis(f.tags, r)
    except Exception:
        return None, ""
    return r.cover, r.cover_mime


# ---------------------------------------------------------------- writing

_KEEP = object()


def write_changes(path: str, values: dict[str, str], keys: set[str], cover: bytes | None | object = _KEEP,
                  cover_mime: str = "image/jpeg", lyrics: str | None | object = _KEEP) -> None:
    """Write the given keys of `values` (empty string removes the field), and
    optionally replace (bytes) or remove (None) the front cover and lyrics."""
    f = _open(path)
    if f is None:
        raise ValueError("Unrecognised audio format")
    if isinstance(f, MP4):
        _write_mp4(f, values, keys, cover, cover_mime, lyrics)
    elif isinstance(f, FLAC):
        _write_vorbis(f, values, keys, cover, cover_mime, lyrics, flac=True)
    elif isinstance(f, APEv2File):
        _write_ape(f, values, keys, cover, cover_mime, lyrics)
    elif Path(path).suffix.lower() in (".ogg", ".opus"):
        _write_vorbis(f, values, keys, cover, cover_mime, lyrics, flac=False)
    else:
        _write_id3(path, f, values, keys, cover, cover_mime, lyrics)


def _write_id3(path, f, values, keys, cover, cover_mime, lyrics) -> None:
    if f.tags is None:
        try:
            f.add_tags()
        except Exception:
            pass
    id3: ID3 = f.tags
    v = values
    for key in keys:
        val = (v.get(key) or "").strip()
        if key in ID3_TEXT:
            cls = ID3_TEXT[key]
            id3.delall(cls.__name__)
            if val:
                id3.add(cls(encoding=3, text=[val]))
        elif key in ("track", "trackTotal"):
            n, tot = (v.get("track") or "").strip(), (v.get("trackTotal") or "").strip()
            id3.delall("TRCK")
            if n:
                id3.add(TRCK(encoding=3, text=[f"{n}/{tot}" if tot else n]))
        elif key in ("disc", "discTotal"):
            n, tot = (v.get("disc") or "").strip(), (v.get("discTotal") or "").strip()
            id3.delall("TPOS")
            if n:
                id3.add(TPOS(encoding=3, text=[f"{n}/{tot}" if tot else n]))
        elif key == "year":
            for fid in ("TDRC", "TYER", "TDAT", "TDRL"):
                id3.delall(fid)
            if val:
                id3.add(TDRC(encoding=3, text=[_year(val)]))
        elif key == "originalYear":
            id3.delall("TDOR")
            id3.delall("TORY")
            if val:
                id3.add(TDOR(encoding=3, text=[_year(val)]))
        elif key == "comment":
            for fr in list(id3.getall("COMM")):
                if fr.desc in ("", "Comment"):
                    id3.delall(fr.HashKey)
            if val:
                id3.add(COMM(encoding=3, lang="eng", desc="", text=[val]))
        elif key == "mbTrackId":
            id3.delall(f"UFID:{MB_UFID}")
            if val:
                id3.add(UFID(owner=MB_UFID, data=val.encode("ascii", "ignore")))
        elif key in ID3_TXXX:
            desc = ID3_TXXX[key]
            id3.delall(f"TXXX:{desc}")
            if val:
                id3.add(TXXX(encoding=3, desc=desc, text=[val]))
    if cover is not _KEEP:
        for fr in list(id3.getall("APIC")):
            if fr.type == 3:
                id3.delall(fr.HashKey)
        if cover:
            id3.add(APIC(encoding=3, mime=cover_mime, type=3, desc="Cover", data=cover))
    if lyrics is not _KEEP:
        id3.delall("USLT")
        if lyrics:
            id3.add(USLT(encoding=3, lang="eng", desc="", text=lyrics))
    if path.lower().endswith((".wav", ".aiff", ".aif")):
        f.save()
    else:
        id3.save(path, v2_version=4)


def _write_vorbis(f, values, keys, cover, cover_mime, lyrics, flac: bool) -> None:
    if f.tags is None:
        f.add_tags()
    tags = f.tags
    for key in keys:
        val = (values.get(key) or "").strip()
        for name in VORBIS[key]:
            if name in tags:
                del tags[name]
        if key in ("year", "originalYear"):
            val = _year(val)
        if val:
            tags[VORBIS[key][0]] = [val]
    if cover is not _KEEP:
        pic = None
        if cover:
            pic = Picture()
            pic.type = 3
            pic.mime = cover_mime
            pic.desc = "Cover"
            pic.data = cover
            pic.width, pic.height = image_size(cover)
            pic.depth = 24
        if flac:
            keep = [p for p in f.pictures if p.type != 3]
            f.clear_pictures()
            for p in keep:
                f.add_picture(p)
            if pic:
                f.add_picture(pic)
        else:
            others = []
            for b64 in tags.get("metadata_block_picture", []) or []:
                try:
                    old = Picture(base64.b64decode(b64))
                    if old.type != 3:
                        others.append(b64)
                except Exception:
                    pass
            if pic:
                others.append(base64.b64encode(pic.write()).decode("ascii"))
            if "metadata_block_picture" in tags:
                del tags["metadata_block_picture"]
            if others:
                tags["metadata_block_picture"] = others
    if lyrics is not _KEEP:
        for n in ("lyrics", "unsyncedlyrics"):
            if n in tags:
                del tags[n]
        if lyrics:
            tags["lyrics"] = [lyrics]
    f.save()


def _write_mp4(f, values, keys, cover, cover_mime, lyrics) -> None:
    if f.tags is None:
        f.add_tags()
    tags = f.tags
    for key in keys:
        val = (values.get(key) or "").strip()
        if key in MP4_KEYS:
            atom = MP4_KEYS[key]
            tags.pop(atom, None)
            if val:
                tags[atom] = [_year(val) if key == "year" else val]
        elif key in ("track", "trackTotal", "disc", "discTotal"):
            base = "track" if key.startswith("track") else "disc"
            atom = "trkn" if base == "track" else "disk"
            n, tot = _num_prefix(values.get(base, "")), _num_prefix(values.get(base + "Total", ""))
            tags.pop(atom, None)
            if n:
                tags[atom] = [(n, tot or 0)]
        elif key == "bpm":
            tags.pop("tmpo", None)
            n = _num_prefix(val)
            if n:
                tags["tmpo"] = [n]
        elif key in MP4_FREEFORM:
            atom = f"----:com.apple.iTunes:{MP4_FREEFORM[key]}"
            tags.pop(atom, None)
            if key == "originalYear":
                val = _year(val)
            if val:
                tags[atom] = [MP4FreeForm(val.encode("utf-8"))]
    if cover is not _KEEP:
        tags.pop("covr", None)
        if cover:
            fmt = MP4Cover.FORMAT_PNG if "png" in cover_mime else MP4Cover.FORMAT_JPEG
            tags["covr"] = [MP4Cover(cover, imageformat=fmt)]
    if lyrics is not _KEEP:
        tags.pop("\xa9lyr", None)
        if lyrics:
            tags["\xa9lyr"] = [lyrics]
    f.save()


def _write_ape(f, values, keys, cover, cover_mime, lyrics) -> None:
    if f.tags is None:
        f.add_tags()
    tags = f.tags

    def drop(name):
        for k in list(tags.keys()):
            if k.lower() == name.lower():
                del tags[k]

    for key in keys:
        val = (values.get(key) or "").strip()
        if key in APE_KEYS:
            drop(APE_KEYS[key])
            if key in ("year", "originalYear"):
                val = _year(val)
            if val:
                tags[APE_KEYS[key]] = val
        elif key in ("track", "trackTotal", "disc", "discTotal"):
            base = "track" if key.startswith("track") else "disc"
            name = "Track" if base == "track" else "Disc"
            n, tot = (values.get(base) or "").strip(), (values.get(base + "Total") or "").strip()
            drop(name)
            if n:
                tags[name] = f"{n}/{tot}" if tot else n
    if cover is not _KEEP:
        drop("Cover Art (Front)")
        if cover:
            ext = "png" if "png" in cover_mime else "jpg"
            tags["Cover Art (Front)"] = APEBinaryValue(f"cover.{ext}".encode() + b"\0" + cover)
    if lyrics is not _KEEP:
        drop("Lyrics")
        if lyrics:
            tags["Lyrics"] = lyrics
    f.save()


def find_local_cover(folder: Path) -> str | None:
    names = ["cover", "folder", "front", "album", "albumart", "artwork"]
    exact, partial, images = [], [], []
    try:
        entries = list(folder.iterdir())
    except OSError:
        return None
    for p in entries:
        if not p.is_file() or p.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp"):
            continue
        stem = p.stem.lower()
        if stem.startswith("."):
            continue
        images.append(p)
        if stem in names:
            exact.append((names.index(stem), p))
        elif "cover" in stem or "front" in stem:
            partial.append(p)
    if exact:
        return str(sorted(exact)[0][1])
    if partial:
        return str(sorted(partial)[0])
    return str(images[0]) if len(images) == 1 else None


def discover(inputs: list[str]) -> dict[str, list[str]]:
    """Group the audio files under the given files/folders by directory."""
    seen: set[str] = set()
    by_folder: dict[str, list[str]] = {}

    def add(p: Path):
        key = os.path.normcase(str(p))
        if key in seen:
            return
        seen.add(key)
        by_folder.setdefault(str(p.parent), []).append(str(p))

    for raw in inputs:
        if not raw:
            continue
        p = Path(os.path.abspath(raw))
        if p.is_file() and is_audio(p):
            add(p)
        elif p.is_dir():
            for root, dirs, files in os.walk(p):
                dirs[:] = [d for d in dirs if not d.startswith(".")]
                for name in files:
                    fp = Path(root) / name
                    if is_audio(fp):
                        add(fp)
    return dict(sorted(by_folder.items()))

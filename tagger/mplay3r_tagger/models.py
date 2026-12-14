"""Data model shared by the core, the write queue and the UI bridge."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

FIELDS: tuple[str, ...] = (
    "title", "artist", "album", "albumArtist", "track", "trackTotal", "disc", "discTotal",
    "year", "originalYear", "genre", "bpm", "label", "isrc", "comment", "mood",
    "mbTrackId", "mbAlbumId", "mbReleaseGroupId", "bitrate",
)
NUMERIC_FIELDS = {"track", "trackTotal", "disc", "discTotal", "bpm"}
FIELD_LABELS = {
    "bitrate": "Bitrate (kbps)",
    "title": "Title", "artist": "Artist", "album": "Album", "albumArtist": "Album artist",
    "track": "Track", "trackTotal": "Total tracks", "disc": "Disc", "discTotal": "Total discs",
    "year": "Year", "originalYear": "Original year", "genre": "Genre", "bpm": "BPM",
    "label": "Label", "isrc": "ISRC", "comment": "Comment", "mood": "Mood",
    "mbTrackId": "MB recording ID", "mbAlbumId": "MB release ID", "mbReleaseGroupId": "MB release group ID",
}


def empty_tags() -> dict[str, str]:
    return {k: "" for k in FIELDS}


@dataclass
class CoverInfo:
    id: str
    file_path: str          # normalised, embed-ready (<= 1200 px)
    full_res_path: str      # original bytes, used for folder cover.jpg
    mime: str
    width: int
    height: int
    orig_width: int
    orig_height: int
    source: str


@dataclass
class LyricsState:
    text: str | None
    synced: bool
    instrumental: bool
    source: str
    note: str


@dataclass
class Track:
    id: str
    path: str
    file_name: str
    folder: str
    ext: str
    format: str
    file_size: int
    duration: float
    bitrate: int
    sample_rate: int
    bit_depth: int | None
    current: dict[str, str]
    proposed: dict[str, str]
    accepted: list[str] = field(default_factory=list)
    edited: list[str] = field(default_factory=list)
    confidence: float = 0.0
    source: str = ""
    has_cover: bool = False
    cover_width: int = 0
    cover_height: int = 0
    cover_mime: str = ""
    cover_bytes: int = 0
    proposed_cover: CoverInfo | None = None
    use_cover: bool = False
    cover_note: str = ""
    has_lrc: bool = False
    lrc_synced: bool = False
    lrc_path: str = ""
    embedded_lyrics: str = ""
    embedded_lyrics_synced: bool = False
    proposed_lyrics: LyricsState | None = None
    use_lyrics: bool = False
    target_path: str = ""       # where Save will put the file ("" = unchanged)
    include: bool = True
    looks_remaster: bool = False
    remaster_mismatch: bool = False
    hint_disc: int | None = None
    hint_track: int | None = None
    hint_artist: str = ""
    hint_title: str = ""
    release_index: int = -1     # index into the folder's release tracklist
    error: str = ""
    last_result: str = ""
    origin: str = ""            # "soulseek" for downloads
    saved_at: float = 0.0
    recovered_bitrate: bool = False
    # What MusicBrainz says the file's own ISRC is: {"isrc", "title", "artist"}.
    # Downloads sometimes carry another song's names over the right recording ID.
    identity: dict | None = None

    def effective(self) -> dict[str, str]:
        out = dict(self.current)
        for k in self.accepted:
            out[k] = self.proposed.get(k, "")
        return out

    def pending_parts(self) -> list[str]:
        parts = []
        if self.error or not self.include:
            return parts
        if self.accepted:
            parts.append("tags")
        if self.use_cover and self.proposed_cover:
            parts.append("cover")
        if self.use_lyrics and self.proposed_lyrics and self.proposed_lyrics.text:
            parts.append("lyrics")
        if self.target_path and self.target_path != self.path:
            parts.append("rename")
        return parts


@dataclass
class ReleaseTrack:
    title: str
    artist: str
    number: int
    total: int
    disc: int
    discs: int
    duration: float
    recording_id: str = ""
    bpm: str = ""
    isrc: str = ""


@dataclass
class AlbumCandidate:
    id: str
    source: str
    title: str
    artist: str
    year: str
    original_year: str
    genres: list[str]
    label: str
    track_count: int
    release_id: str
    release_group_id: str
    cover_url: str
    score: float
    tracks: list[ReleaseTrack] | None = None
    edition: str = ""


@dataclass
class SongCandidate:
    id: str
    source: str
    title: str
    artist: str
    album: str
    album_artist: str
    track: str
    track_total: str
    disc: str
    disc_total: str
    year: str
    original_year: str
    genres: list[str]
    bpm: str
    isrc: str
    label: str
    duration: float
    cover_url: str
    mb_track_id: str
    mb_album_id: str
    mb_release_group_id: str
    score: float


@dataclass
class Folder:
    """A cluster of files from one directory (Picard's 'cluster')."""
    id: str
    folder: str
    name: str
    hint_artist: str
    hint_album: str
    hint_year: str
    local_cover_path: str | None
    tracks: list[Track]
    mixed: bool = False
    artist: str = ""
    album: str = ""
    year: str = ""
    release: AlbumCandidate | None = None
    release_confidence: float = 0.0
    status: str = "new"         # new | matching | matched | unmatched | saving | saved | error
    note: str = ""
    origin: str = ""


def to_jsonable(obj: Any) -> Any:
    if hasattr(obj, "__dataclass_fields__"):
        return {k: to_jsonable(v) for k, v in asdict(obj).items()}
    if isinstance(obj, (list, tuple)):
        return [to_jsonable(v) for v in obj]
    if isinstance(obj, dict):
        return {k: to_jsonable(v) for k, v in obj.items()}
    return obj

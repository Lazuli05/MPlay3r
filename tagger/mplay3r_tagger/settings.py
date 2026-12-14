"""Persistent settings in %APPDATA%/MPlay3r Tagger/settings.json. The Soulseek
password is kept in the OS credential store (keyring), never in the JSON."""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

try:
    import keyring
except Exception:  # pragma: no cover
    keyring = None

KEYRING_SERVICE = "MPlay3r Tagger Soulseek"


def data_dir() -> Path:
    override = os.environ.get("MPLAY3R_TAGGER_DATA_DIR")
    if override:
        base = Path(override)
    elif os.name == "nt":
        base = Path(os.environ.get("APPDATA", Path.home())) / "MPlay3r Tagger"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "mplay3r-tagger"
    base.mkdir(parents=True, exist_ok=True)
    return base


def default_music_dir() -> str:
    return str(Path.home() / "Music")


@dataclass
class SoulseekSettings:
    username: str = ""
    listen_port: int = 60000
    download_dir: str = ""          # the Untagged folder: downloads wait here until Save moves them into the library; default ~/Downloads/Untagged
    share_library: bool = False     # share the library folder with other Soulseek users
    upload_slots: int = 2
    preferred_format: str = "flac"  # flac | mp3 | either
    auto_lookup: bool = True        # look a finished download up straight away
    auto_save: bool = False         # save (tag + move into library) when the match is confident


@dataclass
class Settings:
    fill_only: bool = True
    prefer_original_year: bool = True
    multi_genre: bool = True
    max_genres: int = 4
    replace_cover: bool = False
    folder_cover_action: str = "sync"   # sync | remove | keep
    fetch_lyrics: bool = True
    allow_plain_lyrics: bool = False
    write_lrc_file: bool = True
    embed_lyrics: bool = True
    rename_files: bool = True
    file_template: str = "{track:02} - {title}"
    move_files: bool = False
    library_dir: str = field(default_factory=default_music_dir)
    folder_template: str = "{albumartist} - {album}"   # one folder per album: "Artist - Album"
    rename_folders: bool = False        # in-place folder rename when not moving
    folder_rename_template: str = "{artist} - {album}"
    lastfm_api_key: str = ""
    soulseek: SoulseekSettings = field(default_factory=SoulseekSettings)
    version: int = 2

    def to_dict(self) -> dict:
        return asdict(self)


# Version 1 defaults, swapped for the new ones once when an old settings file loads.
OLD_DEFAULTS = {
    "folder_template": "{albumartist}/{album} ({year})",
    "folder_rename_template": "{artist} - {album} ({year})",
}


def _from_dict(cls, data: dict):
    names = {f.name for f in fields(cls)}
    kwargs = {}
    for k, v in data.items():
        if k not in names:
            continue
        if k == "soulseek" and isinstance(v, dict):
            v = _from_dict(SoulseekSettings, v)
        kwargs[k] = v
    return cls(**kwargs)


def _import_old_tagger() -> dict:
    """First run: carry over the old Electron tagger's choices."""
    if os.name != "nt":
        return {}
    old = Path(os.environ.get("APPDATA", "")) / "MuQ Tagger" / "tagger-settings.json"
    try:
        o = json.loads(old.read_text("utf-8"))
    except Exception:
        return {}
    m = {
        "fillOnly": "fill_only", "preferOriginalYear": "prefer_original_year", "multiGenre": "multi_genre",
        "maxGenres": "max_genres", "replaceCover": "replace_cover", "folderCoverAction": "folder_cover_action",
        "fetchLyrics": "fetch_lyrics", "allowPlainLyrics": "allow_plain_lyrics", "writeLrcFile": "write_lrc_file",
        "embedLyrics": "embed_lyrics", "renameFiles": "rename_files", "fileTemplate": "file_template",
        "renameFolders": "rename_folders", "folderTemplate": "folder_rename_template", "lastfmApiKey": "lastfm_api_key",
    }
    return {new: o[old_k] for old_k, new in m.items() if old_k in o}


def settings_path() -> Path:
    return data_dir() / "settings.json"


def load_settings() -> Settings:
    p = settings_path()
    if p.exists():
        try:
            raw = json.loads(p.read_text("utf-8"))
            old = [k for k, v in OLD_DEFAULTS.items() if raw.get("version", 1) < 2 and raw.get(k) == v]
            s = _from_dict(Settings, {k: v for k, v in raw.items() if k not in old})
            if raw.get("version", 1) < 2:
                save_settings(s)
            return s
        except Exception:
            pass
    s = _from_dict(Settings, _import_old_tagger())
    save_settings(s)
    return s


def save_settings(s: Settings) -> None:
    settings_path().write_text(json.dumps(s.to_dict(), indent=2), "utf-8")


def update_settings(s: Settings, patch: dict) -> Settings:
    merged = s.to_dict()
    for k, v in patch.items():
        if k == "soulseek" and isinstance(v, dict):
            merged["soulseek"].update(v)
        else:
            merged[k] = v
    new = _from_dict(Settings, merged)
    save_settings(new)
    return new


def get_soulseek_password(username: str) -> str:
    if not keyring or not username:
        return ""
    try:
        return keyring.get_password(KEYRING_SERVICE, username) or ""
    except Exception:
        return ""


def set_soulseek_password(username: str, password: str) -> None:
    if keyring and username:
        keyring.set_password(KEYRING_SERVICE, username, password)

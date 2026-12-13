"""Cover art: normalising images for embedding, a disk-backed store the UI can
load from, and a perceptual comparison so a lower-resolution copy of the same
art never replaces a better embedded one."""

from __future__ import annotations

import hashlib
import io
import shutil
import threading
from pathlib import Path

from PIL import Image, ImageOps

from .models import CoverInfo
from .tags import extract_cover

MAX_EMBED = 1200
MAX_BYTES = 4 * 1024 * 1024


def normalize(raw: bytes, allow_small: bool = False) -> tuple[bytes, str, int, int] | None:
    """Return (bytes, mime, w, h) ready to embed, or None for unusable images."""
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
    except Exception:
        return None
    im = ImageOps.exif_transpose(im)
    w, h = im.size
    if not allow_small and min(w, h) < 200:
        return None
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (0, 0, 0))
        bg.paste(im, mask=im.split()[-1])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    if max(im.size) > MAX_EMBED:
        im.thumbnail((MAX_EMBED, MAX_EMBED), Image.LANCZOS)
    for q in (92, 88, 82, 75):
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=q, optimize=True)
        data = buf.getvalue()
        if len(data) <= MAX_BYTES:
            return data, "image/jpeg", im.size[0], im.size[1]
    return None


def dhash(raw: bytes) -> int | None:
    try:
        im = Image.open(io.BytesIO(raw)).convert("L").resize((17, 16), Image.LANCZOS)
    except Exception:
        return None
    px = list(im.getdata())
    bits = 0
    for y in range(16):
        for x in range(16):
            bits = (bits << 1) | (1 if px[y * 17 + x] > px[y * 17 + x + 1] else 0)
    return bits


def similarity(a: bytes, b: bytes) -> float | None:
    ha, hb = dhash(a), dhash(b)
    if ha is None or hb is None:
        return None
    return 1.0 - bin(ha ^ hb).count("1") / 256.0


class CoverStore:
    """Normalised images live in <data>/covers/<sha>.jpg; originals in <sha>.orig."""

    def __init__(self, root: Path):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._by_id: dict[str, CoverInfo] = {}

    def put(self, raw: bytes, source: str, allow_small: bool = False,
            existing_full_res: str | None = None) -> CoverInfo | None:
        norm = normalize(raw, allow_small)
        if not norm:
            return None
        data, mime, w, h = norm
        cid = hashlib.sha1(raw).hexdigest()[:20]
        with self._lock:
            if cid in self._by_id:
                return self._by_id[cid]
            path = self.root / f"{cid}.jpg"
            if not path.exists():
                path.write_bytes(data)
            if existing_full_res:
                full = existing_full_res
            else:
                full_p = self.root / f"{cid}.orig"
                if not full_p.exists():
                    full_p.write_bytes(raw)
                full = str(full_p)
            try:
                with Image.open(io.BytesIO(raw)) as im:
                    ow, oh = im.size
            except Exception:
                ow, oh = w, h
            info = CoverInfo(cid, str(path), full, mime, w, h, ow, oh, source)
            self._by_id[cid] = info
            return info

    def get(self, cid: str) -> CoverInfo | None:
        return self._by_id.get(cid)

    def clear(self) -> None:
        with self._lock:
            self._by_id.clear()
            shutil.rmtree(self.root, ignore_errors=True)
            self.root.mkdir(parents=True, exist_ok=True)


def compare_track_cover(track_path: str, cover: CoverInfo) -> tuple[float, bool, bool, int, int] | None:
    """(similarity, same_image, would_not_improve_resolution, existing_w, existing_h)."""
    existing, _ = extract_cover(track_path)
    if not existing:
        return None
    try:
        new_raw = Path(cover.file_path).read_bytes()
    except OSError:
        return None
    s = similarity(existing, new_raw)
    if s is None:
        return None
    try:
        with Image.open(io.BytesIO(existing)) as im:
            ew, eh = im.size
    except Exception:
        ew = eh = 0
    same = s >= 0.90
    no_gain = ew * eh >= cover.width * cover.height
    return s, same, no_gain, ew, eh

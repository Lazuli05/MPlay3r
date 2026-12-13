"""Local HTTP server for the UI's own files, cached cover images, embedded covers
and audio previews. Bound to 127.0.0.1; media URLs need the session token."""

from __future__ import annotations

import json
import mimetypes
import os
import queue
import secrets
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from .tags import extract_cover

UI_DIR = Path(__file__).parent / "ui"
AUDIO_MIME = {".mp3": "audio/mpeg", ".flac": "audio/flac", ".m4a": "audio/mp4", ".mp4": "audio/mp4",
              ".ogg": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav", ".aiff": "audio/aiff",
              ".aif": "audio/aiff"}


class MediaServer:
    """Also carries the UI's API: POST /m/api/<method> with a JSON list of
    arguments, and Server-Sent Events on /m/events for pushes."""

    def __init__(self, covers, token: str | None = None):
        self.covers = covers
        self.token = token or os.environ.get("MPLAY3R_TAGGER_TOKEN") or secrets.token_urlsafe(16)
        self.api = None
        self.subscribers: list[queue.Queue] = []
        self.sub_lock = threading.Lock()
        server = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def do_POST(self):
                u = urlparse(self.path)
                q = parse_qs(u.query)
                if not u.path.startswith("/m/api/") or q.get("t", [""])[0] != server.token:
                    return self._send(403)
                name = u.path[len("/m/api/"):]
                length = int(self.headers.get("Content-Length") or 0)
                try:
                    args = json.loads(self.rfile.read(length) or b"[]")
                except ValueError:
                    return self._send(400)
                fn = getattr(server.api, name, None)
                if name.startswith("_") or not callable(fn):
                    return self._send(404)
                try:
                    result = {"ok": True, "result": fn(*args)}
                except Exception as e:  # noqa: BLE001
                    traceback.print_exc()
                    result = {"ok": False, "error": str(e) or type(e).__name__}
                body = json.dumps(result, default=lambda o: getattr(o, "__dict__", str(o))).encode()
                self._send(200, body, "application/json")

            def events(self):
                qq: queue.Queue = queue.Queue()
                with server.sub_lock:
                    server.subscribers.append(qq)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                try:
                    self.wfile.write(b": hi\n\n")
                    self.wfile.flush()
                    while True:
                        try:
                            msg = qq.get(timeout=15)
                            self.wfile.write(b"data: " + msg.encode() + b"\n\n")
                        except queue.Empty:
                            self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
                except (ConnectionError, OSError):
                    pass
                finally:
                    with server.sub_lock:
                        if qq in server.subscribers:
                            server.subscribers.remove(qq)
                    self.close_connection = True

            def _send(self, code, body=b"", ctype="text/plain", extra=None):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "max-age=3600" if self.path.startswith("/m/") else "no-store")
                for k, v in (extra or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)

            def do_HEAD(self):
                self.do_GET()

            def do_GET(self):
                u = urlparse(self.path)
                q = parse_qs(u.query)
                path = unquote(u.path)
                if path.startswith("/m/"):
                    if q.get("t", [""])[0] != server.token:
                        return self._send(403)
                    if path == "/m/events":
                        return self.events()
                    return server.media(self, path[3:], q)
                if path in ("/", "", "/index.html") and q.get("t", [""])[0] != server.token:
                    return self._send(403, b"Open the tagger from its own window.")
                rel = "index.html" if path in ("/", "") else path.lstrip("/")
                f = (UI_DIR / rel).resolve()
                if UI_DIR.resolve() not in f.parents and f != UI_DIR.resolve() or not f.is_file():
                    return self._send(404)
                ctype = mimetypes.guess_type(str(f))[0] or "application/octet-stream"
                if f.suffix == ".js":
                    ctype = "text/javascript"
                self._send(200, f.read_bytes(), ctype + ("; charset=utf-8" if ctype.startswith("text") else ""))

        self.httpd = ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("MPLAY3R_TAGGER_PORT") or 0)), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, name="http", daemon=True).start()

    def broadcast(self, text: str) -> None:
        with self.sub_lock:
            subs = list(self.subscribers)
        for qq in subs:
            qq.put(text)

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def cover_url(self, cid: str) -> str:
        return f"/m/cover?id={cid}&t={self.token}"

    def embedded_url(self, path: str, stamp: float = 0) -> str:
        from urllib.parse import quote
        return f"/m/embedded?p={quote(path)}&s={stamp}&t={self.token}"

    def image_url(self, path: str) -> str:
        from urllib.parse import quote
        return f"/m/image?p={quote(path)}&t={self.token}"

    def audio_url(self, path: str) -> str:
        from urllib.parse import quote
        return f"/m/audio?p={quote(path)}&t={self.token}"

    def media(self, h, kind: str, q):
        if kind == "cover":
            info = self.covers.get(q.get("id", [""])[0])
            if not info or not os.path.exists(info.file_path):
                return h._send(404)
            return h._send(200, Path(info.file_path).read_bytes(), info.mime)
        p = q.get("p", [""])[0]
        if not p or not os.path.isfile(p):
            return h._send(404)
        if kind == "embedded":
            data, mime = extract_cover(p)
            if not data:
                return h._send(404)
            return h._send(200, data, mime or "image/jpeg")
        if kind == "image":
            return h._send(200, Path(p).read_bytes(), mimetypes.guess_type(p)[0] or "image/jpeg")
        if kind == "audio":
            size = os.path.getsize(p)
            ctype = AUDIO_MIME.get(Path(p).suffix.lower(), "application/octet-stream")
            rng = h.headers.get("Range")
            start, end = 0, size - 1
            if rng and rng.startswith("bytes="):
                a, _, b = rng[6:].partition("-")
                start = int(a) if a else 0
                end = min(int(b), size - 1) if b else size - 1
            length = end - start + 1
            h.send_response(206 if rng else 200)
            h.send_header("Content-Type", ctype)
            h.send_header("Accept-Ranges", "bytes")
            h.send_header("Content-Length", str(length))
            if rng:
                h.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            h.end_headers()
            if h.command == "HEAD":
                return
            with open(p, "rb") as f:
                f.seek(start)
                left = length
                try:
                    while left > 0:
                        chunk = f.read(min(65536, left))
                        if not chunk:
                            break
                        h.wfile.write(chunk)
                        left -= len(chunk)
                except (ConnectionError, OSError):
                    pass
            return
        return h._send(404)

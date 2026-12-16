//! The HTTP API. Everything is GET except /api/rescan, and every answer
//! allows any origin, since the phone app's pages come from its own origin.
//!
//!   GET  /api/info              name, id, counts, scan and analysis progress
//!   GET  /api/tracks            every track's tags ("?since=<revision>" answers 304 if unchanged)
//!   GET  /api/features          DJ features of analysed tracks
//!   GET  /api/lyrics?p=<path>   { lrc, lyrics } from a sidecar .lrc and the tags
//!   GET  /api/cover?p=<path>&s=<px>   album cover JPEG
//!   GET  /api/stream?p=<path>   the audio file, with Range support
//!   POST /api/rescan            scan the folders again now
//!
//! With a key set, each request needs it as "?k=<key>" or an "X-MPlay3r-Key" header.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;

use serde::Serialize;
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

use crate::library::Library;
use crate::Config;

const WORKERS: usize = 8;

pub fn serve(config: Arc<Config>, lib: Arc<Library>) -> Result<(), String> {
    let addr = format!("{}:{}", config.bind, config.port);
    let server = Arc::new(Server::http(&addr).map_err(|e| format!("cannot listen on {addr}: {e}"))?);
    println!("listening on http://{addr}  (add http://<this machine's IP>:{} in MPlay3r)", config.port);
    if config.key.is_none() {
        println!("no --key set: anyone on this network can browse and play the library");
    }

    let mut workers = Vec::new();
    for _ in 0..WORKERS {
        let server = server.clone();
        let lib = lib.clone();
        let config = config.clone();
        workers.push(std::thread::spawn(move || {
            for request in server.incoming_requests() {
                handle(&config, &lib, request);
            }
        }));
    }
    for w in workers {
        let _ = w.join();
    }
    Ok(())
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("valid header")
}

fn cors(mut r: Response<impl Read>) -> Response<impl Read> {
    r.add_header(header("Access-Control-Allow-Origin", "*"));
    r.add_header(header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS"));
    r.add_header(header("Access-Control-Allow-Headers", "X-MPlay3r-Key, Range"));
    r.add_header(header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges"));
    r
}

fn respond<R: Read>(request: Request, response: Response<R>) {
    let _ = request.respond(cors(response));
}

fn text(request: Request, status: u16, body: &str) {
    respond(request, Response::from_string(body).with_status_code(StatusCode(status)));
}

fn json(request: Request, body: Vec<u8>) {
    let r = Response::from_data(body)
        .with_header(header("Content-Type", "application/json"))
        .with_header(header("Cache-Control", "no-cache"));
    respond(request, r);
}

/// Splits "/api/x?a=1&b=2" into the path and decoded query pairs.
fn parse_url(url: &str) -> (String, Vec<(String, String)>) {
    let (path, query) = url.split_once('?').unwrap_or((url, ""));
    let pairs = query
        .split('&')
        .filter(|s| !s.is_empty())
        .map(|kv| {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            (decode(k), decode(v))
        })
        .collect();
    (path.to_string(), pairs)
}

fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let escaped = (bytes[i] == b'%' && i + 2 < bytes.len())
            .then(|| std::str::from_utf8(&bytes[i + 1..i + 3]).ok())
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], escaped) {
            (b'%', Some(b)) => {
                out.push(b);
                i += 2;
            }
            (b'+', _) => out.push(b' '),
            (b, _) => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn handle(config: &Config, lib: &Library, request: Request) {
    let (path, query) = parse_url(request.url());
    let q = |name: &str| query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str());

    if *request.method() == Method::Options {
        return respond(request, Response::empty(204));
    }

    if let Some(key) = &config.key {
        let given = request
            .headers()
            .iter()
            .find(|h| h.field.equiv("X-MPlay3r-Key"))
            .map(|h| h.value.as_str().to_string())
            .or_else(|| q("k").map(str::to_string));
        if given.as_deref() != Some(key.as_str()) {
            return text(request, 401, "wrong or missing key");
        }
    }

    match (request.method(), path.as_str()) {
        (Method::Get, "/") => {
            let scan = lib.progress();
            let status = if scan.running {
                format!("scanning ({}/{})", scan.done, scan.total)
            } else {
                "ready".to_string()
            };
            let body = format!(
                "MPlay3r server \"{}\" (v{})\nTracks: {}\nDJ analysed: {}\nStatus: {}\n\nAdd this address in MPlay3r: Settings -> Library servers -> Add a server\n",
                config.name,
                env!("CARGO_PKG_VERSION"),
                lib.track_count(),
                lib.analysed_count(),
                status,
            );
            let r = Response::from_string(body)
                .with_header(header("Content-Type", "text/plain; charset=utf-8"))
                .with_header(header("Cache-Control", "no-cache"));
            respond(request, r);
        }
        (Method::Get, "/api/info") => {
            #[derive(Serialize)]
            #[serde(rename_all = "camelCase")]
            struct Info {
                app: &'static str,
                version: &'static str,
                id: String,
                name: String,
                revision: u64,
                tracks: usize,
                analysed: usize,
                scan: crate::library::Progress,
            }
            let info = Info {
                app: "mplay3r-server",
                version: env!("CARGO_PKG_VERSION"),
                id: lib.id.clone(),
                name: config.name.clone(),
                revision: lib.revision(),
                tracks: lib.track_count(),
                analysed: lib.analysed_count(),
                scan: lib.progress(),
            };
            json(request, serde_json::to_vec(&info).unwrap_or_default())
        }
        (Method::Get, "/api/tracks") => {
            if q("since").and_then(|s| s.parse::<u64>().ok()) == Some(lib.revision()) {
                return respond(request, Response::empty(304));
            }
            json(request, lib.tracks_json())
        }
        (Method::Get, "/api/features") => json(request, lib.features_json()),
        (Method::Get, "/api/lyrics") => {
            let Some((lrc, lyrics)) = q("p").and_then(|p| lib.lyrics(p)) else {
                return text(request, 404, "no such track");
            };
            json(request, serde_json::to_vec(&serde_json::json!({ "lrc": lrc, "lyrics": lyrics })).unwrap_or_default())
        }
        (Method::Get, "/api/cover") => {
            let size = q("s").and_then(|s| s.parse().ok()).unwrap_or(320);
            match q("p").and_then(|p| lib.cover(p, size)) {
                Some(bytes) => respond(
                    request,
                    Response::from_data(bytes)
                        .with_header(header("Content-Type", "image/jpeg"))
                        .with_header(header("Cache-Control", "max-age=604800")),
                ),
                None => text(request, 404, "no cover"),
            }
        }
        (Method::Get, "/api/stream") => {
            let Some(file) = q("p").and_then(|p| lib.file_for(p)) else {
                return text(request, 404, "no such track");
            };
            stream(request, &file, false)
        }
        (Method::Head, "/api/stream") => {
            let Some(file) = q("p").and_then(|p| lib.file_for(p)) else {
                return text(request, 404, "no such track");
            };
            stream(request, &file, true)
        }
        (Method::Post, "/api/rescan") => {
            lib.request_rescan();
            text(request, 202, "scanning")
        }
        _ => text(request, 404, "not found"),
    }
}

fn mime(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "flac" => "audio/flac",
        "mp3" => "audio/mpeg",
        "m4a" | "alac" | "aac" => "audio/mp4",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "aif" | "aiff" => "audio/aiff",
        "mka" => "audio/x-matroska",
        _ => "application/octet-stream",
    }
}

/// Sends the file, or the part asked for with a Range header.
fn stream(request: Request, path: &std::path::Path, head_only: bool) {
    let Ok(mut file) = File::open(path) else {
        return text(request, 404, "cannot open file");
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let range = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Range"))
        .and_then(|h| parse_range(h.value.as_str(), len));

    let (status, start, end) = match range {
        Some((s, e)) => (206, s, e),
        None => (200, 0, len.saturating_sub(1)),
    };
    if len > 0 && (start >= len || end < start) {
        let r = Response::empty(416).with_header(header("Content-Range", &format!("bytes */{len}")));
        return respond(request, r);
    }
    let count = if len == 0 { 0 } else { end - start + 1 };
    let mut headers = vec![
        header("Content-Type", mime(path)),
        header("Accept-Ranges", "bytes"),
        header("Cache-Control", "max-age=3600"),
    ];
    if status == 206 {
        headers.push(header("Content-Range", &format!("bytes {start}-{end}/{len}")));
    }
    if head_only {
        headers.push(header("Content-Length", &count.to_string()));
        let r = Response::new(StatusCode(status), headers, std::io::empty(), Some(0), None);
        return respond(request, r);
    }
    if file.seek(SeekFrom::Start(start)).is_err() {
        return text(request, 500, "seek failed");
    }
    let r = Response::new(StatusCode(status), headers, file.take(count), Some(count as usize), None);
    respond(request, r);
}

/// "bytes=a-b", "bytes=a-" or "bytes=-n" as inclusive (start, end).
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    let last = len.checked_sub(1)?;
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        return Some((len.saturating_sub(n), last));
    }
    let start: u64 = a.parse().ok()?;
    let end = if b.is_empty() { last } else { b.parse::<u64>().ok()?.min(last) };
    Some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=0-5000", 1000), Some((0, 999)));
        assert_eq!(parse_range("items=0-1", 1000), None);
    }

    #[test]
    fn query_decoding() {
        let (p, q) = parse_url("/api/stream?p=Music%2FA%20B%2Fc+d.flac&k=x%");
        assert_eq!(p, "/api/stream");
        assert_eq!(q[0], ("p".to_string(), "Music/A B/c d.flac".to_string()));
        assert_eq!(q[1], ("k".to_string(), "x%".to_string()));
        let (_, q) = parse_url("/a?p=%C3%A9t%C3%A9");
        assert_eq!(q[0].1, "été");
    }

    #[test]
    fn head_stream_returns_single_content_length() {
        use std::io::Write;
        use std::net::TcpStream;
        let base = std::env::temp_dir().join(format!("mplay3r-http-test-{}", crate::library::now_ms()));
        let music = base.join("music");
        let data = base.join("data");
        std::fs::create_dir_all(&music).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(music.join("a.mp3"), b"1234567890").unwrap();

        let cfg = Arc::new(Config {
            roots: vec![music],
            port: 0,
            bind: "127.0.0.1".into(),
            data,
            key: None,
            name: "Test".into(),
            analysis: false,
            rescan_minutes: 30,
        });
        let lib = Arc::new(Library::open(cfg.clone()));
        lib.scan();

        let server = Server::http("127.0.0.1:0").unwrap();
        let addr = server.server_addr().to_ip().unwrap();
        let handle_thread = std::thread::spawn(move || {
            if let Some(req) = server.incoming_requests().next() {
                handle(&cfg, &lib, req);
            }
        });

        let mut sock = TcpStream::connect(addr).unwrap();
        write!(sock, "HEAD /api/stream?p=music%2Fa.mp3 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").unwrap();
        let mut raw = String::new();
        sock.read_to_string(&mut raw).unwrap();
        handle_thread.join().unwrap();

        let cl_lines: Vec<&str> = raw.lines().filter(|l| l.to_ascii_lowercase().starts_with("content-length:")).collect();
        assert_eq!(cl_lines.len(), 1, "expected 1 Content-Length header, got: {raw}");
        assert!(cl_lines[0].trim().ends_with("10"), "expected Content-Length: 10, got: {raw}");

        let _ = std::fs::remove_dir_all(&base);
    }
}

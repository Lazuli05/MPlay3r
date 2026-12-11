//! Plays a track from an MPlay3r library server: a seekable byte source over
//! HTTP range requests. Reading streams one long response; a seek drops it and
//! asks again from the new position.

use std::io::{self, Read, Seek, SeekFrom};
use std::time::Duration;

use symphonia::core::io::MediaSource;

pub struct HttpSource {
    url: String,
    agent: ureq::Agent,
    len: Option<u64>,
    pos: u64,
    body: Option<Box<dyn Read + Send + Sync>>,
    ranges: bool,
}

fn io_err(e: impl std::fmt::Display) -> io::Error {
    io::Error::other(e.to_string())
}

impl HttpSource {
    pub fn open(url: &str) -> Result<Self, String> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(8)))
            .timeout_recv_body(Some(Duration::from_secs(30)))
            .build()
            .into();
        let mut s = HttpSource { url: url.to_string(), agent, len: None, pos: 0, body: None, ranges: false };
        s.request(0).map_err(|e| format!("Could not reach the library server: {e}"))?;
        Ok(s)
    }

    /// Starts reading the body from `from`.
    fn request(&mut self, from: u64) -> io::Result<()> {
        let resp = self
            .agent
            .get(&self.url)
            .header("Range", &format!("bytes={from}-"))
            .call()
            .map_err(io_err)?;
        let status = resp.status().as_u16();
        let header = |name: &str| resp.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
        if status == 206 {
            self.ranges = true;
            // "bytes a-b/len"
            if let Some(total) = header("content-range").and_then(|v| v.rsplit('/').next().and_then(|n| n.parse().ok())) {
                self.len = Some(total);
            }
        } else if from == 0 {
            self.len = header("content-length").and_then(|v| v.parse().ok());
        } else {
            return Err(io_err("the server can't seek in this file"));
        }
        self.body = Some(Box::new(resp.into_body().into_reader()));
        self.pos = from;
        Ok(())
    }
}

impl Read for HttpSource {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.len.is_some_and(|l| self.pos >= l) {
            return Ok(0);
        }
        if self.body.is_none() {
            self.request(self.pos)?;
        }
        let n = match self.body.as_mut().unwrap().read(buf) {
            Ok(n) => n,
            // A dropped connection: try once more from where it stopped.
            Err(_) => {
                self.request(self.pos)?;
                self.body.as_mut().unwrap().read(buf)?
            }
        };
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for HttpSource {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let target = match to {
            SeekFrom::Start(p) => p as i64,
            SeekFrom::Current(d) => self.pos as i64 + d,
            SeekFrom::End(d) => self.len.ok_or_else(|| io_err("length unknown"))? as i64 + d,
        };
        if target < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "seek before start"));
        }
        let target = target as u64;
        if target == self.pos {
            return Ok(target);
        }
        // A short hop forward: read through it rather than make a new request.
        if target > self.pos && target - self.pos < 64 * 1024 && self.body.is_some() {
            let mut skip = target - self.pos;
            let mut scratch = [0u8; 8192];
            while skip > 0 {
                let n = self.read(&mut scratch[..skip.min(8192) as usize])?;
                if n == 0 {
                    break;
                }
                skip -= n as u64;
            }
            return Ok(self.pos);
        }
        self.body = None;
        self.pos = target;
        Ok(target)
    }
}

impl MediaSource for HttpSource {
    fn is_seekable(&self) -> bool {
        self.ranges
    }

    fn byte_len(&self) -> Option<u64> {
        self.len
    }
}

#[cfg(test)]
mod tests {
    /// Needs a running server: MPLAY3R_TEST_URL=http://127.0.0.1:8723/api/stream?p=...&k=... cargo test -- --ignored
    #[test]
    #[ignore]
    fn plays_and_seeks_over_http() {
        let url = std::env::var("MPLAY3R_TEST_URL").expect("MPLAY3R_TEST_URL");
        let mut src = crate::source::Track::open(&url, 48_000, 2).expect("open");
        // The first chunks can be empty while the resampler fills up.
        let decode_some = |src: &mut crate::source::Track| {
            let mut out = Vec::new();
            for _ in 0..20 {
                assert!(src.next_chunk(&mut out).expect("decode"));
                if !out.is_empty() {
                    return;
                }
            }
            panic!("no samples decoded");
        };
        decode_some(&mut src);
        let at = src.seek(60.0).expect("seek");
        assert!((at - 60.0).abs() < 2.0, "seeked to {at}");
        decode_some(&mut src);
    }
}

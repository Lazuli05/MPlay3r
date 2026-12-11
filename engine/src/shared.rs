//! State shared between the engine thread, the audio callback and the
//! JavaScript-facing `Engine` object.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

use parking_lot::Mutex;

/// Format of a decoded source file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SourceFormat {
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub bits_per_sample: Option<u32>,
}

/// The device stream the engine writes to.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DeviceFormat {
    pub device: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub sample_format: String,
    pub exclusive: bool,
}

/// Marks the output frame at which a track (or a seek inside it) becomes
/// audible. Position and "current track" are derived from these, so they
/// change exactly when the sound does, even though the decoder runs ahead.
#[derive(Clone, Debug)]
pub struct Mark {
    /// Output frame (counted from engine start) where this track's audio begins.
    pub at: u64,
    pub index: usize,
    pub path: String,
    /// Track time, in seconds, of the first frame after `at` (non-zero after a seek).
    pub base_secs: f64,
    pub duration_secs: f64,
    pub format: SourceFormat,
}

#[derive(Default)]
pub struct Timeline {
    pub marks: VecDeque<Mark>,
    /// Output frame where the queue's audio ends; set once the last track is fully decoded.
    pub end_at: Option<u64>,
}

impl Timeline {
    pub fn clear(&mut self) {
        self.marks.clear();
        self.end_at = None;
    }

    /// The mark that is audible at `played`, or the first queued one if
    /// nothing has reached the speakers yet.
    pub fn current(&self, played: u64) -> Option<&Mark> {
        self.marks
            .iter()
            .rev()
            .find(|m| m.at <= played)
            .or_else(|| self.marks.front())
    }

    /// Drop marks that are fully in the past.
    pub fn prune(&mut self, played: u64) {
        while self.marks.len() >= 2 && self.marks[1].at <= played {
            self.marks.pop_front();
        }
    }
}

/// Recent output samples (mono mix) for the spectrum analyzer.
pub struct Scope {
    buf: Vec<f32>,
    pos: usize,
}

impl Scope {
    pub fn new(len: usize) -> Self {
        Self { buf: vec![0.0; len], pos: 0 }
    }

    #[inline]
    pub fn push(&mut self, sample: f32) {
        self.buf[self.pos] = sample;
        self.pos = (self.pos + 1) % self.buf.len();
    }

    /// Copies the newest `n` samples, oldest first.
    pub fn latest(&self, n: usize, out: &mut Vec<f32>) {
        let len = self.buf.len();
        let n = n.min(len);
        out.clear();
        let start = (self.pos + len - n) % len;
        let first = n.min(len - start);
        out.extend_from_slice(&self.buf[start..start + first]);
        out.extend_from_slice(&self.buf[..n - first]);
    }

    pub fn clear(&mut self) {
        self.buf.iter_mut().for_each(|s| *s = 0.0);
    }
}

pub struct Shared {
    /// Output frames taken from the ring buffer by the audio callback
    /// (including frames discarded by a flush), since the engine started.
    pub played_frames: AtomicU64,
    pub paused: AtomicBool,
    /// Linear gain applied in the callback, as f32 bits.
    pub gain: AtomicU32,
    /// Volume slider value 0..1 as the UI set it, as f32 bits.
    pub volume: AtomicU32,
    /// Set by the engine thread; the callback empties the ring buffer and clears it.
    pub flush_req: AtomicBool,
    pub scope: Mutex<Scope>,
    pub timeline: Mutex<Timeline>,
    pub device: Mutex<Option<DeviceFormat>>,
    pub last_error: Mutex<Option<String>>,
}

pub const SCOPE_LEN: usize = 4096;

impl Shared {
    pub fn new() -> Self {
        Self {
            played_frames: AtomicU64::new(0),
            paused: AtomicBool::new(false),
            gain: AtomicU32::new(1.0f32.to_bits()),
            volume: AtomicU32::new(1.0f32.to_bits()),
            flush_req: AtomicBool::new(false),
            scope: Mutex::new(Scope::new(SCOPE_LEN)),
            timeline: Mutex::new(Timeline::default()),
            device: Mutex::new(None),
            last_error: Mutex::new(None),
        }
    }

    pub fn set_volume(&self, volume: f32) {
        let v = volume.clamp(0.0, 1.0);
        self.volume.store(v.to_bits(), Ordering::Relaxed);
        self.gain.store(slider_to_gain(v).to_bits(), Ordering::Relaxed);
    }

    pub fn volume(&self) -> f32 {
        f32::from_bits(self.volume.load(Ordering::Relaxed))
    }

    pub fn played(&self) -> u64 {
        self.played_frames.load(Ordering::Acquire)
    }

    pub fn set_error(&self, message: impl Into<String>) {
        *self.last_error.lock() = Some(message.into());
    }
}

impl Default for Shared {
    fn default() -> Self {
        Self::new()
    }
}

/// Maps a 0..1 slider to gain over a 60 dB range, so the slider feels even.
pub fn slider_to_gain(v: f32) -> f32 {
    if v <= 0.0 {
        0.0
    } else {
        10f32.powf((v - 1.0) * 60.0 / 20.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_returns_newest_in_order() {
        let mut s = Scope::new(4);
        for v in 1..=6 {
            s.push(v as f32);
        }
        let mut out = Vec::new();
        s.latest(3, &mut out);
        assert_eq!(out, vec![4.0, 5.0, 6.0]);
    }

    #[test]
    fn gain_endpoints() {
        assert_eq!(slider_to_gain(0.0), 0.0);
        assert!((slider_to_gain(1.0) - 1.0).abs() < 1e-6);
        assert!((slider_to_gain(0.5) - 0.031_622_8).abs() < 1e-4);
    }

    fn mark(at: u64, index: usize) -> Mark {
        Mark { at, index, path: String::new(), base_secs: 0.0, duration_secs: 10.0, format: SourceFormat::default() }
    }

    #[test]
    fn timeline_picks_audible_track() {
        let mut t = Timeline::default();
        t.marks.push_back(mark(0, 0));
        t.marks.push_back(mark(1000, 1));
        assert_eq!(t.current(999).unwrap().index, 0);
        assert_eq!(t.current(1000).unwrap().index, 1);
        t.prune(1500);
        assert_eq!(t.marks.len(), 1);
        assert_eq!(t.marks[0].index, 1);
    }
}

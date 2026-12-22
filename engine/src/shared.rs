use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

use parking_lot::Mutex;

use crate::{OutputInfo, TrackFormat};

#[derive(Clone, Debug)]
pub struct Mark {
    pub at: u64,
    pub index: usize,
    pub path: String,
    pub base_secs: f64,
    pub duration_secs: f64,
    pub format: TrackFormat,
}

impl Mark {
    pub fn position(&self, played: u64, rate: u32) -> f64 {
        self.base_secs + if rate > 0 { played.saturating_sub(self.at) as f64 / rate as f64 } else { 0.0 }
    }
}

#[derive(Default)]
pub struct Timeline {
    pub marks: VecDeque<Mark>,
    pub end_at: Option<u64>,
}

impl Timeline {
    pub fn clear(&mut self) {
        self.marks.clear();
        self.end_at = None;
    }

    pub fn replace(&mut self, mark: Option<Mark>) {
        self.clear();
        self.marks.extend(mark);
    }

    pub fn audible(&self, played: u64) -> Option<&Mark> {
        if self.end_at.is_some_and(|end| played >= end) { None } else { self.current(played) }
    }

    pub fn current(&self, played: u64) -> Option<&Mark> {
        self.marks
            .iter()
            .rev()
            .find(|m| m.at <= played)
            .or_else(|| self.marks.front())
    }

    pub fn prune(&mut self, played: u64) {
        while self.marks.len() >= 2 && self.marks[1].at <= played {
            self.marks.pop_front();
        }
    }
}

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
        self.buf.fill(0.0);
    }
}

pub struct Shared {
    pub played_frames: AtomicU64,
    pub paused: AtomicBool,
    pub gain: AtomicU32,
    pub volume: AtomicU32,
    pub flush_req: AtomicBool,
    pub scope: Mutex<Scope>,
    pub timeline: Mutex<Timeline>,
    pub device: Mutex<Option<OutputInfo>>,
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
        Mark { at, index, path: String::new(), base_secs: 0.0, duration_secs: 10.0, format: TrackFormat::default() }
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

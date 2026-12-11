//! MuQ Player audio engine, loaded by Electron's main process.
//!
//! Decoding, gapless queueing and output run on a dedicated Rust thread and
//! the device callback; JavaScript only sends commands and reads status.

#![deny(clippy::all)]

mod http;
mod output;
mod player;
mod shared;
mod source;
mod spectrum;

use std::sync::atomic::Ordering;

use napi_derive::napi;
use parking_lot::Mutex;

use crate::player::{Cmd, Handle};
use crate::spectrum::{Analyzer, FFT_SIZE};

#[napi(object)]
pub struct TrackFormat {
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub bits_per_sample: Option<u32>,
}

#[napi(object)]
pub struct OutputInfo {
    pub device: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub sample_format: String,
    pub resampling: bool,
    pub exclusive: bool,
}

#[napi(object)]
pub struct EngineStatus {
    /// "stopped" | "playing" | "paused"
    pub state: String,
    pub index: i32,
    pub path: Option<String>,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub volume: f64,
    pub format: Option<TrackFormat>,
    pub output: Option<OutputInfo>,
    pub error: Option<String>,
}

#[napi]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[napi]
pub struct Engine {
    handle: Option<Handle>,
    analyzer: Mutex<Analyzer>,
}

#[napi]
impl Engine {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self { handle: Some(Handle::spawn()), analyzer: Mutex::new(Analyzer::new()) }
    }

    fn send(&self, cmd: Cmd) {
        if let Some(h) = &self.handle {
            h.send(cmd);
        }
    }

    #[napi]
    pub fn set_queue(&self, paths: Vec<String>, start_index: u32) {
        self.send(Cmd::SetQueue(paths, start_index as usize));
    }

    /// Replaces the tracks after the one playing, without interrupting it.
    #[napi]
    pub fn set_upcoming(&self, paths: Vec<String>) {
        self.send(Cmd::SetUpcoming(paths));
    }

    #[napi]
    pub fn play(&self) {
        self.send(Cmd::Play);
    }

    #[napi]
    pub fn pause(&self) {
        self.send(Cmd::Pause);
    }

    #[napi]
    pub fn toggle(&self) {
        self.send(Cmd::Toggle);
    }

    #[napi]
    pub fn stop(&self) {
        self.send(Cmd::Stop);
    }

    #[napi]
    pub fn next(&self) {
        self.send(Cmd::Next);
    }

    #[napi]
    pub fn previous(&self) {
        self.send(Cmd::Previous);
    }

    #[napi]
    pub fn jump(&self, index: u32) {
        self.send(Cmd::Jump(index as usize));
    }

    #[napi]
    pub fn seek(&self, seconds: f64) {
        if seconds.is_finite() {
            self.send(Cmd::Seek(seconds.max(0.0)));
        }
    }

    #[napi]
    pub fn set_volume(&self, volume: f64) {
        if let Some(h) = &self.handle {
            if volume.is_finite() {
                h.shared.set_volume(volume as f32);
            }
        }
    }

    #[napi]
    pub fn status(&self) -> EngineStatus {
        let Some(h) = &self.handle else {
            return EngineStatus {
                state: "stopped".into(),
                index: -1,
                path: None,
                position_secs: 0.0,
                duration_secs: 0.0,
                volume: 0.0,
                format: None,
                output: None,
                error: Some("Engine shut down".into()),
            };
        };
        let shared = &h.shared;
        let device = shared.device.lock().clone();
        let error = shared.last_error.lock().clone();
        let played = shared.played();
        let rate = device.as_ref().map_or(0, |d| d.sample_rate);
        let tl = shared.timeline.lock();
        let ended = tl.end_at.is_some_and(|end| played >= end);
        let mark = if ended { None } else { tl.current(played) };

        let state = match mark {
            None => "stopped",
            Some(_) if shared.paused.load(Ordering::Relaxed) => "paused",
            Some(_) => "playing",
        };
        let (index, path, position, duration, format) = match mark {
            Some(m) => {
                let elapsed = if rate > 0 { played.saturating_sub(m.at) as f64 / rate as f64 } else { 0.0 };
                let mut pos = m.base_secs + elapsed;
                if m.duration_secs > 0.0 {
                    pos = pos.min(m.duration_secs);
                }
                (m.index as i32, Some(m.path.clone()), pos, m.duration_secs, Some(m.format.clone()))
            }
            None => (-1, None, 0.0, 0.0, None),
        };
        drop(tl);

        let output = device.map(|d| OutputInfo {
            resampling: format.as_ref().is_some_and(|f| f.sample_rate != d.sample_rate),
            device: d.device,
            sample_rate: d.sample_rate,
            channels: d.channels,
            sample_format: d.sample_format,
            exclusive: d.exclusive,
        });

        EngineStatus {
            state: state.into(),
            index,
            path,
            position_secs: position,
            duration_secs: duration,
            volume: shared.volume() as f64,
            format: format.map(|f| TrackFormat {
                codec: f.codec,
                sample_rate: f.sample_rate,
                channels: f.channels,
                bits_per_sample: f.bits_per_sample,
            }),
            output,
            error,
        }
    }

    /// Band levels 0..1, low to high frequency, of what is playing now.
    #[napi]
    pub fn spectrum(&self, bands: u32) -> Vec<f64> {
        let Some(h) = &self.handle else { return vec![0.0; bands as usize] };
        let rate = h.shared.device.lock().as_ref().map_or(0, |d| d.sample_rate);
        let mut analyzer = self.analyzer.lock();
        h.shared.scope.lock().latest(FFT_SIZE, analyzer.samples_mut());
        analyzer.bands(rate, bands as usize)
    }

    /// Stops playback and closes the device. The object is unusable afterwards.
    #[napi]
    pub fn shutdown(&mut self) {
        if let Some(mut h) = self.handle.take() {
            h.shutdown();
        }
    }
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

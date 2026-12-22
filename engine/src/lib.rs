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
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TrackFormat {
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub bits_per_sample: Option<u32>,
}

#[napi(object)]
#[derive(Clone)]
pub struct OutputInfo {
    pub device: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub sample_format: String,
    pub resampling: bool,
    pub exclusive: bool,
}

#[napi(object)]
#[derive(Default)]
pub struct EngineStatus {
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
        let stopped = EngineStatus { state: "stopped".into(), index: -1, ..Default::default() };
        let Some(h) = &self.handle else {
            return EngineStatus { error: Some("Engine shut down".into()), ..stopped };
        };
        let shared = &h.shared;
        let mut output = shared.device.lock().clone();
        let base = EngineStatus { volume: shared.volume() as f64, error: shared.last_error.lock().clone(), ..stopped };
        let played = shared.played();
        let tl = shared.timeline.lock();
        let Some(mark) = tl.audible(played) else {
            return EngineStatus { output, ..base };
        };
        if let Some(o) = &mut output {
            o.resampling = mark.format.sample_rate != o.sample_rate;
        }
        let position = mark.position(played, output.as_ref().map_or(0, |o| o.sample_rate));
        let paused = shared.paused.load(Ordering::Relaxed);
        EngineStatus {
            state: if paused { "paused" } else { "playing" }.into(),
            index: mark.index as i32,
            path: Some(mark.path.clone()),
            position_secs: if mark.duration_secs > 0.0 { position.min(mark.duration_secs) } else { position },
            duration_secs: mark.duration_secs,
            format: Some(mark.format.clone()),
            output,
            ..base
        }
    }

    #[napi]
    pub fn spectrum(&self, bands: u32) -> Vec<f64> {
        let Some(h) = &self.handle else { return vec![0.0; bands as usize] };
        let rate = h.shared.device.lock().as_ref().map_or(0, |d| d.sample_rate);
        let mut analyzer = self.analyzer.lock();
        h.shared.scope.lock().latest(FFT_SIZE, analyzer.samples_mut());
        analyzer.bands(rate, bands as usize)
    }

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

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, RecvTimeoutError, Sender};

use crate::output;
use crate::shared::{Mark, Shared};
use crate::source::Track;

pub enum Cmd {
    SetQueue(Vec<String>, usize),
    SetUpcoming(Vec<String>),
    Play,
    Pause,
    Toggle,
    Stop,
    Next,
    Previous,
    Jump(usize),
    Seek(f64),
    Shutdown,
}

pub struct Handle {
    tx: Sender<Cmd>,
    pub shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl Handle {
    pub fn spawn() -> Self {
        let shared = Arc::new(Shared::new());
        let (tx, rx) = crossbeam_channel::unbounded();
        let thread_shared = shared.clone();
        let thread = std::thread::Builder::new()
            .name("muq-engine".into())
            .spawn(move || run(rx, thread_shared))
            .expect("could not start the engine thread");
        Self { tx, shared, thread: Some(thread) }
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }

    pub fn shutdown(&mut self) {
        let _ = self.tx.send(Cmd::Shutdown);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

const RESTART_THRESHOLD_SECS: f64 = 3.0;
const DEVICE_POLL_INTERVAL: Duration = Duration::from_millis(800);
const DEVICE_POLL_INTERVAL_IDLE: Duration = Duration::from_millis(2000);
const IDLE_WAIT: Duration = Duration::from_millis(500);
const END_MARGIN_SECS: f64 = 0.1;
const REOPEN_COOLDOWN: Duration = Duration::from_millis(250);

struct Engine {
    shared: Arc<Shared>,
    output: Option<output::Output>,
    out_rate: u32,
    out_channels: usize,
    queue: Vec<String>,
    track: Option<(usize, Track)>,
    pending_mark: Option<(usize, f64)>,
    pending: Vec<f32>,
    pending_pos: usize,
    pushed: u64,
    open_next: Option<usize>,
    resume_index: usize,
    saved_pos: Option<(usize, f64)>,
    last_device_check: Instant,
    last_reopen: Instant,
}

fn run(rx: Receiver<Cmd>, shared: Arc<Shared>) {
    let mut e = Engine::new(shared);
    e.open_output();
    let mut wait = IDLE_WAIT;
    let mut tick: u32 = 0;
    loop {
        match rx.recv_timeout(wait) {
            Ok(first) => {
                for cmd in std::iter::once(first).chain(rx.try_iter()) {
                    if matches!(cmd, Cmd::Shutdown) {
                        e.flush(None);
                        return;
                    }
                    e.handle(cmd);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }

        e.poll_device();

        let progressed = e.produce();
        tick = tick.wrapping_add(1);
        if !progressed || tick.is_multiple_of(32) {
            let played = e.shared.played();
            e.shared.timeline.lock().prune(played);
        }
        wait = if progressed {
            Duration::ZERO
        } else if e.output.as_ref().is_some_and(|o| o.is_failed()) {
            REOPEN_COOLDOWN
        } else if e.has_work() {
            e.refill_wait()
        } else {
            IDLE_WAIT
        };
    }
}

impl Engine {
    fn new(shared: Arc<Shared>) -> Self {
        let now = Instant::now();
        Self {
            shared,
            output: None,
            out_rate: 0,
            out_channels: 0,
            queue: Vec::new(),
            track: None,
            pending_mark: None,
            pending: Vec::with_capacity(16_384),
            pending_pos: 0,
            pushed: 0,
            open_next: None,
            resume_index: 0,
            saved_pos: None,
            last_device_check: now,
            last_reopen: now - REOPEN_COOLDOWN,
        }
    }

    fn open_output(&mut self) -> bool {
        self.output = output::open(self.shared.clone()).map_err(|e| self.shared.set_error(e)).ok();
        let format = self.output.as_ref().map(|o| o.format.clone());
        self.out_rate = format.as_ref().map_or(0, |f| f.sample_rate);
        self.out_channels = format.as_ref().map_or(0, |f| f.channels as usize);
        *self.shared.device.lock() = format;
        self.output.is_some()
    }

    fn set_paused(&self, paused: bool) {
        self.shared.paused.store(paused, Ordering::Relaxed);
    }

    fn is_paused(&self) -> bool {
        self.shared.paused.load(Ordering::Relaxed)
    }

    fn has_live_output(&self) -> bool {
        self.output.as_ref().is_some_and(|o| !o.is_failed())
    }

    fn has_work(&self) -> bool {
        self.has_live_output()
            && (self.pending_pos < self.pending.len()
                || self.track.is_some()
                || self.open_next.is_some())
    }

    fn refill_wait(&self) -> Duration {
        let min = Duration::from_millis(5);
        let max = Duration::from_millis(100);
        let Some(out) = self.output.as_ref() else { return max };
        if self.is_paused() {
            return IDLE_WAIT;
        }
        if self.out_rate == 0 || self.out_channels == 0 {
            return max;
        }
        let cap = out.producer.buffer().capacity();
        let buffered = cap - out.producer.slots().min(cap);
        let excess = buffered.saturating_sub(cap / 2) / self.out_channels;
        Duration::from_secs_f64(excess as f64 / self.out_rate as f64).clamp(min, max)
    }

    fn poll_device(&mut self) {
        if self.output.as_ref().is_some_and(|o| o.is_failed()) {
            if self.last_reopen.elapsed() >= REOPEN_COOLDOWN {
                self.switch_output(true);
            }
            return;
        }
        let interval = if self.has_work() && !self.is_paused() {
            DEVICE_POLL_INTERVAL
        } else {
            DEVICE_POLL_INTERVAL_IDLE
        };
        if self.last_device_check.elapsed() < interval {
            return;
        }
        self.last_device_check = Instant::now();
        let current = output::default_device_name();
        match &self.output {
            None if current.is_some() => self.switch_output(false),
            Some(out) if current.as_deref() != Some(out.format.device.as_str()) => self.switch_output(true),
            _ => {}
        }
    }

    fn ensure_output(&mut self) {
        let current = self.output.as_ref().is_some_and(|out| {
            !out.is_failed() && output::default_device_name().as_deref() == Some(out.format.device.as_str())
        });
        if !current {
            self.switch_output(false);
        }
    }

    fn switch_output(&mut self, pause_on_switch: bool) {
        let saved = self.position();
        let prev_mark = self.shared.timeline.lock().audible(self.shared.played()).cloned();
        if pause_on_switch && saved.is_some() {
            self.set_paused(true);
        }

        self.output = None;
        self.reset();
        self.last_device_check = Instant::now();
        self.last_reopen = self.last_device_check;

        if self.open_output() {
            self.shared.last_error.lock().take();
            self.saved_pos = None;
            let mark = saved.and_then(|(index, pos)| self.restore_at(index, pos));
            self.shared.timeline.lock().replace(mark);
        } else {
            self.saved_pos = saved;
            let mark = saved.zip(prev_mark).map(|((index, base_secs), m)| Mark { at: self.pushed, index, base_secs, ..m });
            self.shared.timeline.lock().replace(mark);
        }
    }

    fn restore_at(&mut self, index: usize, pos: f64) -> Option<Mark> {
        self.resume_index = index;
        if index >= self.queue.len() {
            return None;
        }
        let (track, base) = self.open_at(index, pos).map_err(|e| self.shared.set_error(e)).ok()?;
        let mark = self.mark(index, base, &track);
        self.track = Some((index, track));
        Some(mark)
    }

    fn mark(&self, index: usize, base_secs: f64, track: &Track) -> Mark {
        Mark {
            at: self.pushed,
            index,
            path: self.queue[index].clone(),
            base_secs,
            duration_secs: track.duration_secs,
            format: track.info.clone(),
        }
    }

    fn go_to(&mut self, index: usize, seek: Option<f64>) -> bool {
        self.ensure_output();
        let live = self.has_live_output();
        if live {
            self.start(index, seek);
        } else {
            self.resume_index = index;
            self.saved_pos = Some((index, seek.unwrap_or(0.0)));
        }
        live
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::SetQueue(paths, start) => {
                self.queue = paths;
                if self.queue.is_empty() {
                    self.stop();
                } else if !self.go_to(start.min(self.queue.len() - 1), None) {
                    self.flush(None);
                    self.set_paused(true);
                }
            }
            Cmd::SetUpcoming(paths) => self.set_upcoming(paths),
            Cmd::Play => {
                self.ensure_output();
                let live = self.has_live_output();
                self.set_paused(!live);
                if live && self.is_stopped() && !self.queue.is_empty() {
                    self.start(self.resume_index.min(self.queue.len() - 1), None);
                }
            }
            Cmd::Pause => self.set_paused(true),
            Cmd::Toggle => {
                self.handle(if self.is_stopped() || self.is_paused() { Cmd::Play } else { Cmd::Pause });
            }
            Cmd::Stop => self.stop(),
            Cmd::Next => {
                if let Some((index, _)) = self.position() {
                    if index + 1 < self.queue.len() {
                        self.go_to(index + 1, None);
                    } else {
                        self.stop();
                    }
                }
            }
            Cmd::Previous => {
                if let Some((index, pos)) = self.position() {
                    if pos > RESTART_THRESHOLD_SECS || index == 0 {
                        self.go_to(index, Some(0.0));
                    } else {
                        self.go_to(index - 1, None);
                    }
                }
            }
            Cmd::Jump(i) => {
                if i < self.queue.len() {
                    let live = self.go_to(i, None);
                    self.set_paused(!live);
                }
            }
            Cmd::Seek(secs) => {
                if let Some((index, _)) = self.position() {
                    if !self.go_to(index, Some(secs)) {
                        if let Some(m) = self.shared.timeline.lock().marks.back_mut() {
                            m.base_secs = secs;
                        }
                    }
                }
            }
            Cmd::Shutdown => {}
        }
    }

    fn set_upcoming(&mut self, mut paths: Vec<String>) {
        let heard = self.position().map(|(i, _)| i);
        let last_mark = heard.and_then(|_| self.shared.timeline.lock().marks.back().map(|m| m.index));
        let decoding = self
            .track
            .as_ref()
            .map(|(i, _)| *i)
            .or(self.open_next.map(|n| n.saturating_sub(1)));
        let Some(keep) = heard.into_iter().chain(last_mark).chain(decoding).max() else {
            self.queue = paths;
            self.resume_index = 0;
            return;
        };
        let keep = keep.min(self.queue.len().saturating_sub(1));
        if let Some(h) = heard {
            for kept in self.queue.iter().take(keep + 1).skip(h + 1) {
                if let Some(pos) = paths.iter().position(|p| p == kept) {
                    paths.remove(pos);
                }
            }
        }
        self.queue.truncate(keep + 1);
        self.queue.extend(paths);
        if decoding.is_none() && keep + 1 < self.queue.len() && self.shared.timeline.lock().end_at.take().is_some() {
            self.open_next = Some(keep + 1);
        }
    }

    fn audible(&self) -> Option<(usize, f64)> {
        let played = self.shared.played();
        let tl = self.shared.timeline.lock();
        tl.audible(played).map(|m| (m.index, m.position(played, self.out_rate)))
    }

    fn position(&self) -> Option<(usize, f64)> {
        self.audible().or(self.saved_pos)
    }

    fn is_stopped(&self) -> bool {
        !self.has_work() && self.position().is_none()
    }

    fn stop(&mut self) {
        if let Some((index, _)) = self.position() {
            self.resume_index = index;
        }
        self.saved_pos = None;
        self.flush(None);
        self.set_paused(false);
    }

    fn reset(&mut self) {
        self.shared.flush_req.store(false, Ordering::Release);
        self.shared.scope.lock().clear();
        self.pushed = self.shared.played();
        self.pending.clear();
        self.pending_pos = 0;
        self.track = None;
        self.pending_mark = None;
        self.open_next = None;
    }

    fn flush(&mut self, keep: Option<Mark>) {
        let keep = keep.map(|m| Mark { at: u64::MAX, ..m });
        if keep.is_some() {
            self.shared.timeline.lock().replace(keep.clone());
        }
        if self.has_live_output() {
            self.shared.flush_req.store(true, Ordering::Release);
            let deadline = Instant::now() + Duration::from_millis(300);
            while self.shared.flush_req.load(Ordering::Acquire)
                && self.has_live_output()
                && Instant::now() < deadline
            {
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        self.reset();
        self.shared.timeline.lock().replace(keep.map(|m| Mark { at: self.pushed, ..m }));
    }

    fn start(&mut self, index: usize, seek: Option<f64>) {
        self.saved_pos = None;
        let keep = seek.and_then(|base_secs| {
            let tl = self.shared.timeline.lock();
            let mark = tl.audible(self.shared.played()).filter(|m| m.index == index)?;
            Some(Mark { base_secs, ..mark.clone() })
        });
        self.flush(keep);
        self.resume_index = index;
        if !self.open_from(index, seek.unwrap_or(0.0)) {
            self.shared.timeline.lock().clear();
        }
    }

    fn open_from(&mut self, first: usize, secs: f64) -> bool {
        for i in first..self.queue.len() {
            match self.open_at(i, if i == first { secs } else { 0.0 }) {
                Ok((track, base)) => {
                    self.pending_mark = Some((i, base));
                    self.track = Some((i, track));
                    return true;
                }
                Err(err) => self.shared.set_error(err),
            }
        }
        false
    }

    fn open_at(&self, index: usize, secs: f64) -> Result<(Track, f64), String> {
        let mut track = Track::open(&self.queue[index], self.out_rate, self.out_channels)?;
        let mut base = 0.0;
        let end = if track.duration_secs > 0.0 { (track.duration_secs - END_MARGIN_SECS).max(0.0) } else { secs };
        let secs = secs.min(end);
        if secs > 0.0 {
            match track.seek(secs) {
                Ok(actual) => base = actual,
                Err(err) => self.shared.set_error(err),
            }
        }
        Ok((track, base))
    }

    fn produce(&mut self) -> bool {
        if !self.has_live_output() {
            return false;
        }
        if self.pending_pos < self.pending.len() {
            return self.write_pending() > 0;
        }

        if let Some((index, mut track)) = self.track.take() {
            self.pending.clear();
            self.pending_pos = 0;
            match track.next_chunk(&mut self.pending) {
                Ok(more) => {
                    if !self.pending.is_empty() || !more {
                        if let Some((mark_index, base)) = self.pending_mark.take() {
                            let mark = self.mark(mark_index, base, &track);
                            self.shared.timeline.lock().marks.push_back(mark);
                            self.shared.last_error.lock().take();
                        }
                    }
                    if more {
                        self.track = Some((index, track));
                    } else {
                        self.open_next = Some(index + 1);
                    }
                }
                Err(err) => {
                    self.shared.set_error(format!("{}: {err}", self.queue[index]));
                    self.pending_mark = None;
                    self.open_next = Some(index + 1);
                }
            }
            return true;
        }

        let Some(next) = self.open_next.take() else { return false };
        if !self.open_from(next, 0.0) {
            self.shared.timeline.lock().end_at = Some(self.pushed);
            self.resume_index = 0;
        }
        true
    }

    fn write_pending(&mut self) -> usize {
        let ch = self.out_channels;
        if ch == 0 {
            return 0;
        }
        let Some(out) = self.output.as_mut() else {
            return 0;
        };
        let remaining = self.pending.len() - self.pending_pos;
        let n = (out.producer.slots().min(remaining) / ch) * ch;
        if n == 0 {
            return 0;
        }
        let Ok(chunk) = out.producer.write_chunk_uninit(n) else { return 0 };
        let start = self.pending_pos;
        let written = chunk.fill_from_iter(self.pending[start..start + n].iter().copied());
        self.pending_pos += written;
        self.pushed += (written / ch) as u64;
        written
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TrackFormat;

    fn playing(queue: &[&str]) -> Engine {
        let mut e = Engine::new(Arc::new(Shared::new()));
        e.out_rate = 48_000;
        e.out_channels = 2;
        e.queue = queue.iter().map(|s| s.to_string()).collect();
        e.shared.timeline.lock().replace(Some(Mark {
            at: 0,
            index: 0,
            path: queue[0].into(),
            base_secs: 0.0,
            duration_secs: 1.0,
            format: TrackFormat::default(),
        }));
        e.shared.played_frames.store(100, Ordering::Release);
        e
    }

    #[test]
    fn tracks_added_while_the_last_one_fades_out_still_play() {
        let mut e = playing(&["a"]);
        e.shared.timeline.lock().end_at = Some(200);
        e.set_upcoming(vec!["b".into()]);
        assert_eq!(e.queue, ["a", "b"]);
        assert_eq!(e.open_next, Some(1));
        assert_eq!(e.shared.timeline.lock().end_at, None);
    }

    #[test]
    fn seeking_never_reports_a_stop() {
        let path = std::env::temp_dir().join(format!("mplay3r-seek-{}.wav", std::process::id()));
        let mut wav = b"RIFF\x24\x77\x01\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0\x77\x01\0\x02\0\x10\0data\0\x77\x01\0".to_vec();
        wav.resize(44 + 96_000, 0);
        std::fs::write(&path, wav).unwrap();
        let mut e = playing(&[path.to_str().unwrap()]);
        e.start(0, Some(0.5));
        let (index, pos) = e.audible().unwrap();
        assert_eq!(index, 0);
        assert!((pos - 0.5).abs() < 1e-6);
        assert!(e.track.is_some());
        e.start(0, Some(5.0));
        let (_, base) = e.pending_mark.unwrap();
        assert!((0.85..=0.9).contains(&base), "seeking past the end landed at {base}");
        std::fs::remove_file(path).unwrap();
        e.start(0, Some(0.5));
        assert!(e.audible().is_none());
    }
}

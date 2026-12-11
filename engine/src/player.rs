//! The engine thread: owns the queue, the current decoder and the output
//! stream, and keeps the ring buffer full.
//!
//! Gapless works because the output stream never stops between tracks: when
//! one file ends, the next is opened at once and its first sample follows the
//! previous track's last sample in the same buffer.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, RecvTimeoutError, Sender, TryRecvError};

use crate::output;
use crate::shared::{Mark, Shared};
use crate::source::Track;

pub enum Cmd {
    SetQueue(Vec<String>, usize),
    /// Replaces everything after the track being heard; playback carries on.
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

/// Tracks before this point restart on "previous" instead of going back.
const RESTART_THRESHOLD_SECS: f64 = 3.0;
/// How often to check if the OS default audio output device changed.
const DEVICE_POLL_INTERVAL: Duration = Duration::from_millis(800);
/// Same, while paused or idle (nothing audible to protect).
const DEVICE_POLL_INTERVAL_IDLE: Duration = Duration::from_millis(2000);
/// Command-channel wait when there is nothing to decode.
const IDLE_WAIT: Duration = Duration::from_millis(100);
/// Minimum wait between automatic stream reopens if a device keeps failing.
const REOPEN_COOLDOWN: Duration = Duration::from_millis(250);

struct Engine {
    shared: Arc<Shared>,
    output: Option<output::Output>,
    out_rate: u32,
    out_channels: usize,
    queue: Vec<String>,
    /// Track being decoded (may be ahead of the one being heard).
    track: Option<(usize, Track)>,
    /// Mark to record when the current track's first samples are queued.
    pending_mark: Option<(usize, f64)>,
    /// Decoded samples not yet in the ring buffer.
    pending: Vec<f32>,
    pending_pos: usize,
    /// Output frames written to the ring buffer since start.
    pushed: u64,
    /// Next queue index to open once `pending` drains (gapless hand-over).
    open_next: Option<usize>,
    /// Index to restart from when Play is pressed while stopped.
    resume_index: usize,
    /// Track and position to restore once an output device becomes available.
    saved_pos: Option<(usize, f64)>,
    /// Last time we polled the OS default output device.
    last_device_check: Instant,
    /// Last time we attempted to reopen the output stream.
    last_reopen: Instant,
}

fn run(rx: Receiver<Cmd>, shared: Arc<Shared>) {
    let (output, out_rate, out_channels) = match output::open(shared.clone()) {
        Ok(o) => {
            let rate = o.format.sample_rate;
            let ch = o.format.channels as usize;
            *shared.device.lock() = Some(o.format.clone());
            (Some(o), rate, ch)
        }
        Err(e) => {
            shared.set_error(e);
            (None, 0, 0)
        }
    };

    let now = Instant::now();
    let mut e = Engine {
        shared,
        output,
        out_rate,
        out_channels,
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
    };

    // A command received while waiting for the buffer to drain is handled on
    // the next pass.
    let mut carry: Option<Cmd> = None;
    let mut tick: u32 = 0;
    loop {
        let busy = e.has_work();
        let first = if carry.is_some() {
            carry.take()
        } else if busy {
            match rx.try_recv() {
                Ok(c) => Some(c),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => return,
            }
        } else {
            match rx.recv_timeout(IDLE_WAIT) {
                Ok(c) => Some(c),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        };
        let mut cmd = first;
        while let Some(c) = cmd.take() {
            if matches!(c, Cmd::Shutdown) {
                e.flush();
                return;
            }
            e.handle(c);
            cmd = rx.try_recv().ok();
        }

        e.poll_device();

        let progressed = e.produce();
        tick = tick.wrapping_add(1);
        if !progressed || tick % 32 == 0 {
            let played = e.shared.played();
            e.shared.timeline.lock().prune(played);
        }
        if !progressed && busy {
            // Buffer is full: sleep until it is about half drained, but wake
            // at once for a command.
            match rx.recv_timeout(e.refill_wait()) {
                Ok(c) => carry = Some(c),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }
}

impl Engine {
    fn has_live_output(&self) -> bool {
        self.output.as_ref().is_some_and(|o| !o.is_failed())
    }

    fn has_work(&self) -> bool {
        self.has_live_output()
            && (self.pending_pos < self.pending.len()
                || self.track.is_some()
                || self.open_next.is_some())
    }

    /// How long to wait before the output buffer needs topping up: until it
    /// is about half drained (never less than 5 ms, never more than 100 ms).
    fn refill_wait(&self) -> Duration {
        let min = Duration::from_millis(5);
        let max = Duration::from_millis(100);
        let Some(out) = self.output.as_ref() else { return max };
        if self.shared.paused.load(Ordering::Relaxed) || self.out_rate == 0 || self.out_channels == 0 {
            return max;
        }
        let cap = out.producer.buffer().capacity();
        let buffered = cap - out.producer.slots().min(cap);
        let excess = buffered.saturating_sub(cap / 2) / self.out_channels;
        Duration::from_secs_f64(excess as f64 / self.out_rate as f64).clamp(min, max)
    }

    /// Detects a disconnected/failed stream or a change in the OS default
    /// output device, pauses playback, and reopens the new default device.
    fn poll_device(&mut self) {
        if self.output.as_ref().is_some_and(|o| o.is_failed()) {
            if self.last_reopen.elapsed() >= REOPEN_COOLDOWN {
                self.switch_output(true);
            }
            return;
        }
        let interval = if self.has_work() && !self.shared.paused.load(Ordering::Relaxed) {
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
            None => {
                if current.is_some() {
                    self.switch_output(false);
                }
            }
            Some(out) => {
                if current.as_deref() != Some(out.format.device.as_str()) {
                    self.switch_output(true);
                }
            }
        }
    }

    /// Ensures we have a live stream on the current default output device
    /// before acting on a user-initiated play/seek/jump command.
    fn ensure_output(&mut self) {
        let needs_switch = match &self.output {
            None => true,
            Some(out) if out.is_failed() => true,
            Some(out) => {
                let current = output::default_device_name();
                current.as_deref() != Some(out.format.device.as_str())
            }
        };
        if needs_switch {
            self.switch_output(false);
        }
    }

    /// Tears down the current output stream (if any) and opens the OS's
    /// current default output device, keeping the current track and position.
    fn switch_output(&mut self, pause_on_switch: bool) {
        let saved = self.audible().or(self.saved_pos);
        let prev_mark = {
            let played = self.shared.played();
            let tl = self.shared.timeline.lock();
            if tl.end_at.is_some_and(|end| played >= end) {
                None
            } else {
                tl.current(played).cloned()
            }
        };

        if pause_on_switch && saved.is_some() {
            self.shared.paused.store(true, Ordering::Relaxed);
        }

        // Drop the old stream first so its audio callback thread terminates
        // completely before we reset shared state or open the new stream.
        self.output = None;
        self.shared.flush_req.store(false, Ordering::Release);
        self.shared.scope.lock().clear();
        self.pending.clear();
        self.pending_pos = 0;
        self.track = None;
        self.pending_mark = None;
        self.open_next = None;
        self.pushed = self.shared.played();
        let now = Instant::now();
        self.last_device_check = now;
        self.last_reopen = now;

        match output::open(self.shared.clone()) {
            Ok(out) => {
                self.out_rate = out.format.sample_rate;
                self.out_channels = out.format.channels as usize;
                *self.shared.device.lock() = Some(out.format.clone());
                self.shared.last_error.lock().take();
                self.output = Some(out);
                self.saved_pos = None;

                if let Some((index, pos)) = saved {
                    self.restore_at(index, pos);
                } else {
                    self.shared.timeline.lock().clear();
                }
            }
            Err(e) => {
                self.out_rate = 0;
                self.out_channels = 0;
                *self.shared.device.lock() = None;
                self.shared.set_error(e);
                self.saved_pos = saved;

                // Keep the current track visible at its paused position until
                // an audio device comes back.
                let mut tl = self.shared.timeline.lock();
                tl.clear();
                if let (Some((index, pos)), Some(mut m)) = (saved, prev_mark) {
                    m.at = self.pushed;
                    m.index = index;
                    m.base_secs = pos;
                    tl.marks.push_back(m);
                }
            }
        }
    }

    /// Re-opens `queue[index]` at `pos` seconds on the newly opened stream,
    /// replacing the timeline atomically so the UI never flickers to "stopped".
    fn restore_at(&mut self, index: usize, pos: f64) {
        self.resume_index = index;
        if index >= self.queue.len() {
            self.shared.timeline.lock().clear();
            return;
        }
        match self.open(index) {
            Ok(mut track) => {
                let mut base = 0.0;
                if pos > 0.0 {
                    match track.seek(pos) {
                        Ok(actual) => base = actual,
                        Err(err) => self.shared.set_error(err),
                    }
                }
                let mark = Mark {
                    at: self.pushed,
                    index,
                    path: self.queue[index].clone(),
                    base_secs: base,
                    duration_secs: track.duration_secs,
                    format: track.info.clone(),
                };
                {
                    let mut tl = self.shared.timeline.lock();
                    tl.clear();
                    tl.marks.push_back(mark);
                }
                self.pending_mark = None;
                self.track = Some((index, track));
            }
            Err(err) => {
                self.shared.set_error(err);
                self.shared.timeline.lock().clear();
            }
        }
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::SetQueue(paths, start) => {
                self.queue = paths;
                if self.queue.is_empty() {
                    self.stop();
                } else {
                    let idx = start.min(self.queue.len() - 1);
                    self.ensure_output();
                    if self.has_live_output() {
                        self.start(idx, None);
                    } else {
                        self.flush();
                        self.resume_index = idx;
                        self.saved_pos = Some((idx, 0.0));
                        self.shared.paused.store(true, Ordering::Relaxed);
                    }
                }
            }
            Cmd::SetUpcoming(paths) => self.set_upcoming(paths),
            Cmd::Play => {
                self.ensure_output();
                if !self.has_live_output() {
                    self.shared.paused.store(true, Ordering::Relaxed);
                    return;
                }
                self.shared.paused.store(false, Ordering::Relaxed);
                if self.is_stopped() && !self.queue.is_empty() {
                    self.start(self.resume_index.min(self.queue.len() - 1), None);
                }
            }
            Cmd::Pause => self.shared.paused.store(true, Ordering::Relaxed),
            Cmd::Toggle => {
                if self.is_stopped() || self.shared.paused.load(Ordering::Relaxed) {
                    self.handle(Cmd::Play);
                } else {
                    self.shared.paused.store(true, Ordering::Relaxed);
                }
            }
            Cmd::Stop => self.stop(),
            Cmd::Next => {
                if let Some((index, _)) = self.audible().or(self.saved_pos) {
                    if index + 1 < self.queue.len() {
                        self.ensure_output();
                        if self.has_live_output() {
                            self.start(index + 1, None);
                        } else {
                            self.resume_index = index + 1;
                            self.saved_pos = Some((index + 1, 0.0));
                        }
                    } else {
                        self.stop();
                    }
                }
            }
            Cmd::Previous => {
                if let Some((index, pos)) = self.audible().or(self.saved_pos) {
                    let (target, seek) = if pos > RESTART_THRESHOLD_SECS || index == 0 {
                        (index, Some(0.0))
                    } else {
                        (index - 1, None)
                    };
                    self.ensure_output();
                    if self.has_live_output() {
                        self.start(target, seek);
                    } else {
                        self.resume_index = target;
                        self.saved_pos = Some((target, 0.0));
                    }
                }
            }
            Cmd::Jump(i) => {
                if i < self.queue.len() {
                    self.ensure_output();
                    if self.has_live_output() {
                        self.shared.paused.store(false, Ordering::Relaxed);
                        self.start(i, None);
                    } else {
                        self.resume_index = i;
                        self.saved_pos = Some((i, 0.0));
                        self.shared.paused.store(true, Ordering::Relaxed);
                    }
                }
            }
            Cmd::Seek(secs) => {
                if let Some((index, _)) = self.audible().or(self.saved_pos) {
                    self.ensure_output();
                    if self.has_live_output() {
                        self.start(index, Some(secs));
                    } else {
                        self.saved_pos = Some((index, secs));
                        if let Some(m) = self.shared.timeline.lock().marks.back_mut() {
                            m.base_secs = secs;
                        }
                    }
                }
            }
            Cmd::Shutdown => {}
        }
    }

    /// Keeps the queue up to the track being heard (or, in the last moments of
    /// a track, the next one already being decoded) and puts `paths` after it.
    /// Paths that were kept are dropped from `paths` so nothing plays twice.
    fn set_upcoming(&mut self, mut paths: Vec<String>) {
        let heard = self.audible().or(self.saved_pos).map(|(i, _)| i);
        let decoding = self
            .track
            .as_ref()
            .map(|(i, _)| *i)
            .or(self.open_next.map(|n| n.saturating_sub(1)));
        let Some(keep) = heard.into_iter().chain(decoding).max() else {
            // Nothing playing: the new list is the whole queue.
            self.queue = paths;
            self.resume_index = 0;
            return;
        };
        let keep = keep.min(self.queue.len().saturating_sub(1));
        if let Some(h) = heard {
            for kept in &self.queue[h + 1..=keep] {
                if let Some(pos) = paths.iter().position(|p| p == kept) {
                    paths.remove(pos);
                }
            }
        }
        self.queue.truncate(keep + 1);
        self.queue.extend(paths);
    }

    /// Index and position of the track being heard right now.
    fn audible(&self) -> Option<(usize, f64)> {
        let played = self.shared.played();
        let tl = self.shared.timeline.lock();
        if tl.end_at.is_some_and(|end| played >= end) {
            return None;
        }
        tl.current(played).map(|m| {
            let elapsed = if self.out_rate > 0 {
                played.saturating_sub(m.at) as f64 / self.out_rate as f64
            } else {
                0.0
            };
            (m.index, m.base_secs + elapsed)
        })
    }

    fn is_stopped(&self) -> bool {
        !self.has_work() && self.audible().is_none() && self.saved_pos.is_none()
    }

    fn stop(&mut self) {
        if let Some((index, _)) = self.audible().or(self.saved_pos) {
            self.resume_index = index;
        }
        self.saved_pos = None;
        self.flush();
        self.shared.paused.store(false, Ordering::Relaxed);
    }

    /// Throws away everything buffered so the next sample written is heard next.
    fn flush(&mut self) {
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
        // If the device stalled, the callback never ran: clear the request so
        // it cannot discard audio written later.
        self.shared.flush_req.store(false, Ordering::Release);
        self.pushed = self.shared.played();
        self.pending.clear();
        self.pending_pos = 0;
        self.track = None;
        self.pending_mark = None;
        self.open_next = None;
        self.shared.timeline.lock().clear();
        self.shared.scope.lock().clear();
    }

    /// Flushes and starts decoding queue[index], optionally from `seek` seconds.
    /// Unreadable files are skipped, and reported through `last_error`.
    fn start(&mut self, index: usize, seek: Option<f64>) {
        self.saved_pos = None;
        self.flush();
        self.resume_index = index;
        let mut i = index;
        while i < self.queue.len() {
            match self.open(i) {
                Ok(mut track) => {
                    let mut base = 0.0;
                    if let Some(secs) = seek.filter(|_| i == index) {
                        match track.seek(secs) {
                            Ok(actual) => base = actual,
                            Err(err) => self.shared.set_error(err),
                        }
                    }
                    self.pending_mark = Some((i, base));
                    self.track = Some((i, track));
                    return;
                }
                Err(err) => {
                    self.shared.set_error(err);
                    i += 1;
                }
            }
        }
    }

    fn open(&self, index: usize) -> Result<Track, String> {
        Track::open(&self.queue[index], self.out_rate, self.out_channels)
    }

    /// Moves audio along one step. Returns false when there was nothing to do
    /// (buffer full or idle), so the loop can sleep.
    fn produce(&mut self) -> bool {
        if !self.has_live_output() {
            return false;
        }
        if self.pending_pos < self.pending.len() {
            return self.write_pending() > 0;
        }

        if let Some((index, track)) = self.track.as_mut() {
            let index = *index;
            self.pending.clear();
            self.pending_pos = 0;
            match track.next_chunk(&mut self.pending) {
                Ok(more) => {
                    if let Some((mark_index, base)) = self.pending_mark.take() {
                        if !self.pending.is_empty() || !more {
                            let (path, duration, format) = (self.queue[mark_index].clone(), track.duration_secs, track.info.clone());
                            self.shared.timeline.lock().marks.push_back(Mark {
                                at: self.pushed,
                                index: mark_index,
                                path,
                                base_secs: base,
                                duration_secs: duration,
                                format,
                            });
                            self.shared.last_error.lock().take();
                        } else {
                            self.pending_mark = Some((mark_index, base));
                        }
                    }
                    if !more {
                        self.track = None;
                        self.open_next = Some(index + 1);
                    }
                }
                Err(err) => {
                    self.shared.set_error(format!("{}: {err}", self.queue[index]));
                    self.track = None;
                    self.pending_mark = None;
                    self.open_next = Some(index + 1);
                }
            }
            return true;
        }

        if let Some(next) = self.open_next.take() {
            // Gapless hand-over: the previous track's last samples are all
            // written, so the next track's first sample lands right after them.
            let mut i = next;
            while i < self.queue.len() {
                match self.open(i) {
                    Ok(track) => {
                        self.pending_mark = Some((i, 0.0));
                        self.track = Some((i, track));
                        return true;
                    }
                    Err(err) => {
                        self.shared.set_error(err);
                        i += 1;
                    }
                }
            }
            // End of the queue.
            self.shared.timeline.lock().end_at = Some(self.pushed);
            self.resume_index = 0;
            return true;
        }

        false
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

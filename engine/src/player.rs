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
use rtrb::Producer;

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

struct Engine {
    shared: Arc<Shared>,
    producer: Producer<f32>,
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
}

fn run(rx: Receiver<Cmd>, shared: Arc<Shared>) {
    let out = match output::open(shared.clone()) {
        Ok(o) => o,
        Err(e) => {
            shared.set_error(e);
            // No device: keep answering until shutdown so JS calls don't hang.
            while let Ok(cmd) = rx.recv() {
                if matches!(cmd, Cmd::Shutdown) {
                    return;
                }
            }
            return;
        }
    };
    let output::Output { stream: _stream, producer, format } = out;
    let out_rate = format.sample_rate;
    let out_channels = format.channels as usize;
    *shared.device.lock() = Some(format);

    let mut e = Engine {
        shared,
        producer,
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
    };

    loop {
        let busy = e.has_work();
        let first = if busy {
            match rx.try_recv() {
                Ok(c) => Some(c),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => return,
            }
        } else {
            match rx.recv_timeout(Duration::from_millis(50)) {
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

        if !e.produce() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let played = e.shared.played();
        e.shared.timeline.lock().prune(played);
    }
}

impl Engine {
    fn has_work(&self) -> bool {
        self.pending_pos < self.pending.len() || self.track.is_some() || self.open_next.is_some()
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::SetQueue(paths, start) => {
                self.queue = paths;
                if self.queue.is_empty() {
                    self.stop();
                } else {
                    self.start(start.min(self.queue.len() - 1), None);
                }
            }
            Cmd::SetUpcoming(paths) => self.set_upcoming(paths),
            Cmd::Play => {
                self.shared.paused.store(false, Ordering::Relaxed);
                if self.is_stopped() && !self.queue.is_empty() {
                    self.start(self.resume_index.min(self.queue.len() - 1), None);
                }
            }
            Cmd::Pause => self.shared.paused.store(true, Ordering::Relaxed),
            Cmd::Toggle => {
                if self.is_stopped() {
                    self.handle(Cmd::Play);
                } else {
                    let p = self.shared.paused.load(Ordering::Relaxed);
                    self.shared.paused.store(!p, Ordering::Relaxed);
                }
            }
            Cmd::Stop => self.stop(),
            Cmd::Next => {
                if let Some((index, _)) = self.audible() {
                    if index + 1 < self.queue.len() {
                        self.start(index + 1, None);
                    } else {
                        self.stop();
                    }
                }
            }
            Cmd::Previous => {
                if let Some((index, pos)) = self.audible() {
                    if pos > RESTART_THRESHOLD_SECS || index == 0 {
                        self.start(index, Some(0.0));
                    } else {
                        self.start(index - 1, None);
                    }
                }
            }
            Cmd::Jump(i) => {
                if i < self.queue.len() {
                    self.shared.paused.store(false, Ordering::Relaxed);
                    self.start(i, None);
                }
            }
            Cmd::Seek(secs) => {
                if let Some((index, _)) = self.audible() {
                    self.start(index, Some(secs));
                }
            }
            Cmd::Shutdown => {}
        }
    }

    /// Keeps the queue up to the track being heard (or, in the last moments of
    /// a track, the next one already being decoded) and puts `paths` after it.
    /// Paths that were kept are dropped from `paths` so nothing plays twice.
    fn set_upcoming(&mut self, mut paths: Vec<String>) {
        let heard = self.audible().map(|(i, _)| i);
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
            let pos = m.base_secs + played.saturating_sub(m.at) as f64 / self.out_rate as f64;
            (m.index, pos)
        })
    }

    fn is_stopped(&self) -> bool {
        !self.has_work() && self.audible().is_none()
    }

    fn stop(&mut self) {
        if let Some((index, _)) = self.audible() {
            self.resume_index = index;
        }
        self.flush();
        self.shared.paused.store(false, Ordering::Relaxed);
    }

    /// Throws away everything buffered so the next sample written is heard next.
    fn flush(&mut self) {
        self.shared.flush_req.store(true, Ordering::Release);
        let deadline = Instant::now() + Duration::from_millis(300);
        while self.shared.flush_req.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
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
        let remaining = self.pending.len() - self.pending_pos;
        let n = (self.producer.slots().min(remaining) / ch) * ch;
        if n == 0 {
            return 0;
        }
        let Ok(chunk) = self.producer.write_chunk_uninit(n) else { return 0 };
        let start = self.pending_pos;
        let written = chunk.fill_from_iter(self.pending[start..start + n].iter().copied());
        self.pending_pos += written;
        self.pushed += (written / ch) as u64;
        written
    }
}

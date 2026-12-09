//! MPlay3r DJ native module (napi-rs): lightweight 22-D DSP analysis and SQLite `music.db`.

#![deny(clippy::all)]

mod db;
mod decode;
mod dsp;

use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex as StdMutex};
use std::thread;
use std::time::{Duration, Instant};

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use parking_lot::Mutex;

use crate::db::{AnalysisOutcome, FeatureRecord, TrackInput};
use crate::dsp::{analyse_path, ANALYSIS_VERSION as DSP_VERSION, VECTOR_LEN as DSP_VECTOR_LEN};

#[napi]
pub const ANALYSIS_VERSION: i32 = DSP_VERSION;

#[napi]
pub const VECTOR_LEN: u32 = DSP_VECTOR_LEN as u32;

#[napi]
pub fn dj_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[napi]
pub fn open_db(db_path: String) -> Result<()> {
    db::open_and_migrate(&db_path).map_err(Error::from_reason)
}

#[napi(object)]
pub struct TrackRow {
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i32>,
    pub track_no: Option<i32>,
    pub disc_no: Option<i32>,
    pub duration: f64,
    pub file_size: i64,
    pub file_mtime: f64,
}

impl From<TrackRow> for TrackInput {
    fn from(r: TrackRow) -> Self {
        Self {
            path: r.path,
            title: r.title,
            artist: r.artist,
            album: r.album,
            album_artist: r.album_artist,
            genre: r.genre,
            year: r.year,
            track_no: r.track_no,
            disc_no: r.disc_no,
            duration: r.duration,
            file_size: r.file_size,
            file_mtime: r.file_mtime,
        }
    }
}

#[napi(object)]
pub struct FeatureRow {
    pub path: String,
    pub bpm: Option<f64>,
    pub bpm_confidence: Option<f64>,
    pub key: Option<i32>,
    pub mode: Option<i32>,
    pub key_confidence: Option<f64>,
    pub loudness: Option<f64>,
    pub loudness_range: Option<f64>,
    pub energy: Option<f64>,
    pub danceability: Option<f64>,
    pub vector: Option<Float32Array>,
    pub error: Option<String>,
}

impl From<FeatureRecord> for FeatureRow {
    fn from(r: FeatureRecord) -> Self {
        Self {
            path: r.path,
            bpm: r.bpm,
            bpm_confidence: r.bpm_confidence,
            key: r.key,
            mode: r.mode,
            key_confidence: r.key_confidence,
            loudness: r.loudness,
            loudness_range: r.loudness_range,
            energy: r.energy,
            danceability: r.danceability,
            vector: r.vector.map(Float32Array::new),
            error: r.error,
        }
    }
}

#[napi(object)]
#[derive(Clone)]
pub struct AnalysisProgress {
    pub done: u32,
    pub total: u32,
    pub failed: u32,
    pub current: Option<String>,
    pub finished: bool,
}

// ---- Async tasks (never block Electron main thread) ----

pub struct SyncTracksTask {
    db_path: String,
    tracks: Vec<TrackInput>,
    roots: Vec<String>,
}

impl Task for SyncTracksTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<Self::Output> {
        db::sync_tracks(&self.db_path, &self.tracks, &self.roots).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn sync_tracks(
    db_path: String,
    tracks: Vec<TrackRow>,
    roots: Vec<String>,
) -> AsyncTask<SyncTracksTask> {
    AsyncTask::new(SyncTracksTask {
        db_path,
        tracks: tracks.into_iter().map(TrackInput::from).collect(),
        roots,
    })
}

pub struct PendingTask {
    db_path: String,
}

impl Task for PendingTask {
    type Output = Vec<String>;
    type JsValue = Vec<String>;

    fn compute(&mut self) -> Result<Self::Output> {
        db::pending_analysis(&self.db_path).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn pending_analysis(db_path: String) -> AsyncTask<PendingTask> {
    AsyncTask::new(PendingTask { db_path })
}

pub struct LoadFeaturesTask {
    db_path: String,
}

impl Task for LoadFeaturesTask {
    type Output = Vec<FeatureRecord>;
    type JsValue = Vec<FeatureRow>;

    fn compute(&mut self) -> Result<Self::Output> {
        db::load_features(&self.db_path).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.into_iter().map(FeatureRow::from).collect())
    }
}

#[napi]
pub fn load_features(db_path: String) -> AsyncTask<LoadFeaturesTask> {
    AsyncTask::new(LoadFeaturesTask { db_path })
}

pub struct AnalyseFileTask {
    path: String,
}

impl Task for AnalyseFileTask {
    type Output = FeatureRecord;
    type JsValue = FeatureRow;

    fn compute(&mut self) -> Result<Self::Output> {
        let p = PathBuf::from(&self.path);
        match analyse_path(&p) {
            Ok(dsp) => Ok(FeatureRecord {
                path: self.path.clone(),
                bpm: None,
                bpm_confidence: None,
                key: None,
                mode: None,
                key_confidence: None,
                loudness: Some(dsp.loudness),
                loudness_range: Some(dsp.loudness_range),
                energy: Some(dsp.energy),
                danceability: None,
                vector: Some(dsp.vector.to_vec()),
                error: None,
            }),
            Err(err) => Ok(FeatureRecord {
                path: self.path.clone(),
                bpm: None,
                bpm_confidence: None,
                key: None,
                mode: None,
                key_confidence: None,
                loudness: None,
                loudness_range: None,
                energy: None,
                danceability: None,
                vector: None,
                error: Some(err),
            }),
        }
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(FeatureRow::from(output))
    }
}

#[napi]
pub fn analyse_file(path: String) -> AsyncTask<AnalyseFileTask> {
    AsyncTask::new(AnalyseFileTask { path })
}

pub struct ClearFeaturesTask {
    db_path: String,
}

impl Task for ClearFeaturesTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<Self::Output> {
        db::clear_features(&self.db_path).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn clear_features(db_path: String) -> AsyncTask<ClearFeaturesTask> {
    AsyncTask::new(ClearFeaturesTask { db_path })
}

#[napi]
pub fn record_play(
    db_path: String,
    path: String,
    source: String,
    skipped: bool,
    seed: Option<String>,
) -> Result<()> {
    db::record_play(&db_path, &path, &source, skipped, seed.as_deref()).map_err(Error::from_reason)
}

pub struct RecentPlaysTask {
    db_path: String,
    since_secs: f64,
}

impl Task for RecentPlaysTask {
    type Output = Vec<String>;
    type JsValue = Vec<String>;

    fn compute(&mut self) -> Result<Self::Output> {
        db::recent_plays(&self.db_path, self.since_secs).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn recent_plays(db_path: String, since_secs: f64) -> AsyncTask<RecentPlaysTask> {
    AsyncTask::new(RecentPlaysTask { db_path, since_secs })
}

// ---- Background Analyzer ----

#[cfg(windows)]
fn lower_thread_priority() {
    const THREAD_PRIORITY_BELOW_NORMAL: i32 = -1;
    extern "system" {
        fn GetCurrentThread() -> *mut std::ffi::c_void;
        fn SetThreadPriority(h_thread: *mut std::ffi::c_void, n_priority: i32) -> i32;
    }
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}

#[cfg(not(windows))]
fn lower_thread_priority() {}

type ProgressTsfn = ThreadsafeFunction<AnalysisProgress, (), AnalysisProgress, Status, false>;
type AnalysedTsfn = ThreadsafeFunction<Vec<String>, (), Vec<String>, Status, false>;

struct QueueState {
    pending: VecDeque<String>,
    queued_norm: HashSet<String>,
    running: bool,
    paused: bool,
    cancelled: bool,
    done: u32,
    total: u32,
    failed: u32,
    current: Option<String>,
}

struct SharedAnalyzer {
    db_path: String,
    threads: usize,
    state: StdMutex<QueueState>,
    wake: Condvar,
    progress_cb: Mutex<Option<ProgressTsfn>>,
    analysed_cb: Mutex<Option<AnalysedTsfn>>,
    shutting_down: AtomicBool,
}

#[napi]
pub struct Analyzer {
    shared: Arc<SharedAnalyzer>,
}

#[napi]
impl Analyzer {
    #[napi(constructor)]
    pub fn new(db_path: String, threads: u32) -> Self {
        let cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
        let worker_count = if threads == 0 {
            (cores / 2).max(1)
        } else {
            (threads as usize).max(1)
        };

        let shared = Arc::new(SharedAnalyzer {
            db_path,
            threads: worker_count,
            state: StdMutex::new(QueueState {
                pending: VecDeque::new(),
                queued_norm: HashSet::new(),
                running: false,
                paused: false,
                cancelled: false,
                done: 0,
                total: 0,
                failed: 0,
                current: None,
            }),
            wake: Condvar::new(),
            progress_cb: Mutex::new(None),
            analysed_cb: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        });

        Self { shared }
    }

    #[napi]
    pub fn add(&self, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        let should_spawn = {
            let mut st = self.shared.state.lock().unwrap();
            st.cancelled = false;
            if !st.running {
                st.done = 0;
                st.total = 0;
                st.failed = 0;
                st.current = None;
            }
            for p in paths {
                let np = db::norm_path(&p);
                if st.queued_norm.insert(np) {
                    st.pending.push_back(p);
                    st.total += 1;
                }
            }
            if !st.running && !st.pending.is_empty() {
                st.running = true;
                true
            } else {
                false
            }
        };
        self.shared.wake.notify_all();

        if should_spawn {
            let shared = Arc::clone(&self.shared);
            thread::spawn(move || run_analyzer_loop(shared));
        }
    }

    #[napi]
    pub fn prioritise(&self, paths: Vec<String>) {
        if paths.is_empty() {
            return;
        }
        let mut st = self.shared.state.lock().unwrap();
        let wanted: HashSet<String> = paths.iter().map(|p| db::norm_path(p)).collect();
        if wanted.is_empty() || st.pending.is_empty() {
            return;
        }
        let mut front = Vec::new();
        let mut rest = VecDeque::with_capacity(st.pending.len());
        while let Some(p) = st.pending.pop_front() {
            if wanted.contains(&db::norm_path(&p)) {
                front.push(p);
            } else {
                rest.push_back(p);
            }
        }
        for p in front.into_iter().rev() {
            rest.push_front(p);
        }
        st.pending = rest;
    }

    #[napi]
    pub fn pause(&self) {
        let mut st = self.shared.state.lock().unwrap();
        st.paused = true;
    }

    #[napi]
    pub fn resume(&self) {
        let mut st = self.shared.state.lock().unwrap();
        st.paused = false;
        self.shared.wake.notify_all();
    }

    #[napi]
    pub fn cancel(&self) {
        let mut st = self.shared.state.lock().unwrap();
        st.cancelled = true;
        st.paused = false;
        st.pending.clear();
        st.queued_norm.clear();
        self.shared.wake.notify_all();
    }

    #[napi(ts_args_type = "cb: (p: AnalysisProgress) => void")]
    pub fn on_progress(&self, cb: ProgressTsfn) {
        *self.shared.progress_cb.lock() = Some(cb);
    }

    #[napi(ts_args_type = "cb: (paths: string[]) => void")]
    pub fn on_analysed(&self, cb: AnalysedTsfn) {
        *self.shared.analysed_cb.lock() = Some(cb);
    }
}

impl Drop for Analyzer {
    fn drop(&mut self) {
        self.shared.shutting_down.store(true, Ordering::Relaxed);
        let mut st = self.shared.state.lock().unwrap();
        st.cancelled = true;
        st.pending.clear();
        st.queued_norm.clear();
        self.shared.wake.notify_all();
    }
}

fn emit_progress(shared: &SharedAnalyzer, p: AnalysisProgress) {
    if let Some(cb) = shared.progress_cb.lock().as_ref() {
        let _ = cb.call(p, ThreadsafeFunctionCallMode::NonBlocking);
    }
}

fn emit_analysed(shared: &SharedAnalyzer, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    if let Some(cb) = shared.analysed_cb.lock().as_ref() {
        let _ = cb.call(paths, ThreadsafeFunctionCallMode::NonBlocking);
    }
}

fn run_analyzer_loop(shared: Arc<SharedAnalyzer>) {
    lower_thread_priority();

    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(shared.threads)
        .start_handler(|_| lower_thread_priority())
        .build();

    let Ok(pool) = pool else {
        let mut st = shared.state.lock().unwrap();
        st.running = false;
        return;
    };

    let (tx, rx) = std::sync::mpsc::channel::<(String, AnalysisOutcome)>();
    let chunk_size = (shared.threads * 2).clamp(2, 16);

    let mut pending_writes: Vec<(String, AnalysisOutcome)> = Vec::new();
    let mut analysed_notify: Vec<String> = Vec::new();
    let mut last_commit = Instant::now();
    let mut last_progress = Instant::now() - Duration::from_secs(1);
    let mut last_analysed = Instant::now();

    loop {
        // Wait if paused, or pop a batch of work
        let batch: Vec<String> = {
            let mut st = shared.state.lock().unwrap();
            while st.paused && !st.cancelled && !shared.shutting_down.load(Ordering::Relaxed) {
                st = shared.wake.wait(st).unwrap();
            }
            if st.cancelled || shared.shutting_down.load(Ordering::Relaxed) || st.pending.is_empty() {
                Vec::new()
            } else {
                let mut b = Vec::with_capacity(chunk_size);
                for _ in 0..chunk_size {
                    if let Some(p) = st.pending.pop_front() {
                        b.push(p);
                    } else {
                        break;
                    }
                }
                b
            }
        };

        if batch.is_empty() {
            break;
        }

        let in_flight = batch.len();
        for path in batch {
            let tx_c = tx.clone();
            pool.spawn(move || {
                let outcome = match analyse_path(&PathBuf::from(&path)) {
                    Ok(dsp) => AnalysisOutcome::Ok(dsp),
                    Err(e) => AnalysisOutcome::Err(e),
                };
                let _ = tx_c.send((path, outcome));
            });
        }

        for _ in 0..in_flight {
            let Ok((path, outcome)) = rx.recv() else {
                break;
            };
            let is_err = matches!(outcome, AnalysisOutcome::Err(_));
            pending_writes.push((path.clone(), outcome));

            let progress_snap = {
                let mut st = shared.state.lock().unwrap();
                st.queued_norm.remove(&db::norm_path(&path));
                st.done += 1;
                if is_err {
                    st.failed += 1;
                }
                st.current = Some(path);
                AnalysisProgress {
                    done: st.done,
                    total: st.total,
                    failed: st.failed,
                    current: st.current.clone(),
                    finished: false,
                }
            };

            // Commit every 25 tracks or every 2 seconds
            if pending_writes.len() >= 25 || last_commit.elapsed() >= Duration::from_secs(2) {
                if let Ok(written) = db::write_features_batch(&shared.db_path, &pending_writes) {
                    analysed_notify.extend(written);
                }
                pending_writes.clear();
                last_commit = Instant::now();
            }

            // Notify onAnalysed at most once per second
            if !analysed_notify.is_empty() && last_analysed.elapsed() >= Duration::from_secs(1) {
                emit_analysed(&shared, std::mem::take(&mut analysed_notify));
                last_analysed = Instant::now();
            }

            // Notify onProgress at most every 250 ms
            if last_progress.elapsed() >= Duration::from_millis(250) {
                emit_progress(&shared, progress_snap);
                last_progress = Instant::now();
            }
        }
    }

    // Flush remaining writes
    if !pending_writes.is_empty() {
        if let Ok(written) = db::write_features_batch(&shared.db_path, &pending_writes) {
            analysed_notify.extend(written);
        }
        pending_writes.clear();
    }
    if !analysed_notify.is_empty() {
        emit_analysed(&shared, std::mem::take(&mut analysed_notify));
    }

    let final_progress = {
        let mut st = shared.state.lock().unwrap();
        st.running = false;
        st.current = None;
        AnalysisProgress {
            done: st.done,
            total: st.total,
            failed: st.failed,
            current: None,
            finished: true,
        }
    };
    if !shared.shutting_down.load(Ordering::Relaxed) {
        emit_progress(&shared, final_progress);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::DspResult;
    use std::f32::consts::PI;
    use std::fs;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mplay3r_dj_test_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    fn write_wav(path: &PathBuf, sr: u32, samples: &[f32]) {
        let mut f = fs::File::create(path).unwrap();
        let data_bytes = (samples.len() * 2) as u32;
        let riff_size = 36 + data_bytes;
        f.write_all(b"RIFF").unwrap();
        f.write_all(&riff_size.to_le_bytes()).unwrap();
        f.write_all(b"WAVE").unwrap();
        f.write_all(b"fmt ").unwrap();
        f.write_all(&16u32.to_le_bytes()).unwrap();
        f.write_all(&1u16.to_le_bytes()).unwrap(); // PCM
        f.write_all(&1u16.to_le_bytes()).unwrap(); // mono
        f.write_all(&sr.to_le_bytes()).unwrap();
        f.write_all(&(sr * 2).to_le_bytes()).unwrap();
        f.write_all(&2u16.to_le_bytes()).unwrap();
        f.write_all(&16u16.to_le_bytes()).unwrap();
        f.write_all(b"data").unwrap();
        f.write_all(&data_bytes.to_le_bytes()).unwrap();
        for &s in samples {
            let v = (s.clamp(-1.0, 1.0) * 32767.0).round() as i16;
            f.write_all(&v.to_le_bytes()).unwrap();
        }
    }

    #[test]
    fn deterministic_22d_dsp_and_acoustic_separation() {
        let sr = 22_050u32;
        let n = (sr * 3) as usize;
        // Low pure bass tone (100 Hz, quiet)
        let low: Vec<f32> = (0..n)
            .map(|i| 0.12 * (2.0 * PI * 100.0 * i as f32 / sr as f32).sin())
            .collect();
        // High bright harsh signal (4500 Hz + harmonic + amplitude modulation, loud)
        let high: Vec<f32> = (0..n)
            .map(|i| {
                let t = i as f32 / sr as f32;
                let env = 0.5 + 0.5 * (2.0 * PI * 4.0 * t).sin();
                0.7 * env * (0.6 * (2.0 * PI * 4500.0 * t).sin() + 0.4 * (2.0 * PI * 8000.0 * t).sin())
            })
            .collect();

        let p_low = tmp_path("low.wav");
        let p_high = tmp_path("high.wav");
        write_wav(&p_low, sr, &low);
        write_wav(&p_high, sr, &high);

        let r1 = analyse_path(&p_low).unwrap();
        let r2 = analyse_path(&p_low).unwrap();
        assert_eq!(r1.vector, r2.vector, "same file must give identical 22-D vector");
        assert!((r1.loudness - r2.loudness).abs() < 1e-9);
        assert!((r1.energy - r2.energy).abs() < 1e-9);

        let rh = analyse_path(&p_high).unwrap();
        // High signal must have much higher centroid (idx 14), ZCR (idx 19), loudness & energy
        assert!(rh.vector[14] > r1.vector[14] + 0.25);
        assert!(rh.vector[19] > r1.vector[19] + 0.15);
        assert!(rh.loudness > r1.loudness + 6.0);
        assert!(rh.energy > r1.energy + 0.15);

        let _ = fs::remove_dir_all(p_low.parent().unwrap());
        let _ = fs::remove_dir_all(p_high.parent().unwrap());
    }

    #[test]
    fn schema_migration_from_empty_and_from_tagger_db() {
        // 1. Empty DB
        let db1 = tmp_path("empty.db");
        let db1_s = db1.to_string_lossy().to_string();
        db::open_and_migrate(&db1_s).unwrap();

        let track = TrackInput {
            path: r"C:\Music\Artist\Song.flac".into(),
            title: "Song".into(),
            artist: Some("Artist".into()),
            album: Some("Album".into()),
            album_artist: Some("Artist".into()),
            genre: Some("shoegaze; alternative metal".into()),
            year: Some(1998),
            track_no: Some(1),
            disc_no: Some(1),
            duration: 210.0,
            file_size: 12345,
            file_mtime: 1700000000.0,
        };
        db::sync_tracks(&db1_s, &[track.clone()], &[r"C:\Music".into()]).unwrap();
        let pending = db::pending_analysis(&db1_s).unwrap();
        assert_eq!(pending.len(), 1);

        // Write feature, verify no longer pending, verify load_features
        let dsp = DspResult {
            vector: [0.5f32; DSP_VECTOR_LEN],
            loudness: -12.0,
            loudness_range: 6.0,
            energy: 0.75,
        };
        db::write_features_batch(&db1_s, &[(track.path.clone(), AnalysisOutcome::Ok(dsp))]).unwrap();
        assert!(db::pending_analysis(&db1_s).unwrap().is_empty());
        let feats = db::load_features(&db1_s).unwrap();
        assert_eq!(feats.len(), 1);
        assert_eq!(feats[0].vector.as_ref().unwrap().len(), DSP_VECTOR_LEN);

        // Record play & check recent_plays
        db::record_play(&db1_s, &track.path, "dj", false, Some("Album")).unwrap();
        let recent = db::recent_plays(&db1_s, 0.0).unwrap();
        assert_eq!(recent, vec![track.path.clone()]);

        // 2. Existing tagger-created DB (libraries + tracks with library_id/rel_path)
        let db2 = tmp_path("tagger.db");
        let db2_s = db2.to_string_lossy().to_string();
        {
            let conn = rusqlite::Connection::open(&db2_s).unwrap();
            conn.execute_batch(
                "CREATE TABLE libraries (id INTEGER PRIMARY KEY, root TEXT NOT NULL UNIQUE);
                 CREATE TABLE tracks (
                   id INTEGER PRIMARY KEY,
                   library_id INTEGER,
                   rel_path TEXT,
                   path TEXT NOT NULL UNIQUE,
                   title TEXT, artist TEXT, album TEXT, genre TEXT,
                   year INTEGER, track_no INTEGER, file_size INTEGER, file_mtime REAL
                 );
                 INSERT INTO libraries(root) VALUES ('C:\\Music');
                 INSERT INTO tracks(library_id, rel_path, path, title, artist, album, genre, year, track_no, file_size, file_mtime)
                 VALUES (1, 'a.mp3', 'C:\\Music\\a.mp3', 'Existing', 'Band', 'Rec', 'rock', 2001, 1, 999, 100.0);",
            )
            .unwrap();
        }
        db::open_and_migrate(&db2_s).unwrap();
        let pending2 = db::pending_analysis(&db2_s).unwrap();
        assert_eq!(pending2, vec![r"C:\Music\a.mp3".to_string()]);

        let _ = fs::remove_dir_all(db1.parent().unwrap());
        let _ = fs::remove_dir_all(db2.parent().unwrap());
    }
}

#![deny(clippy::all)]

mod db;
mod decode;
mod dsp;

use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex as StdMutex};
use std::thread;
use std::time::{Duration, Instant};

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use parking_lot::Mutex;

use crate::db::AnalysisOutcome;
use crate::dsp::analyse_path;

#[napi(object)]
#[derive(Clone)]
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

#[napi(object)]
pub struct FeatureRow {
    pub path: String,
    pub loudness: Option<f64>,
    pub loudness_range: Option<f64>,
    pub energy: Option<f64>,
    pub vector: Option<Float32Array>,
    pub error: Option<String>,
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

type Job<T> = Box<dyn FnMut() -> rusqlite::Result<T> + Send>;

pub struct DbTask<T>(Job<T>);

impl<T: Send + ToNapiValue + TypeName + 'static> Task for DbTask<T> {
    type Output = T;
    type JsValue = T;

    fn compute(&mut self) -> Result<T> {
        (self.0)().map_err(db_error)
    }

    fn resolve(&mut self, _env: Env, output: T) -> Result<T> {
        Ok(output)
    }
}

fn task<T: Send + ToNapiValue + TypeName + 'static>(
    job: impl FnMut() -> rusqlite::Result<T> + Send + 'static,
) -> AsyncTask<DbTask<T>> {
    AsyncTask::new(DbTask(Box::new(job)))
}

fn db_error(e: rusqlite::Error) -> Error {
    Error::from_reason(format!("music.db: {e}"))
}

#[napi]
pub fn open_db(db_path: String) -> Result<()> {
    db::open_and_migrate(&db_path).map_err(db_error)
}

#[napi(ts_return_type = "Promise<void>")]
pub fn sync_tracks(db_path: String, tracks: Vec<TrackRow>, roots: Vec<String>) -> AsyncTask<DbTask<()>> {
    task(move || db::sync_tracks(&db_path, &tracks, &roots))
}

#[napi(ts_return_type = "Promise<Array<string>>")]
pub fn pending_analysis(db_path: String) -> AsyncTask<DbTask<Vec<String>>> {
    task(move || db::pending_analysis(&db_path))
}

#[napi(ts_return_type = "Promise<Array<FeatureRow>>")]
pub fn load_features(db_path: String, paths_json: Option<String>) -> AsyncTask<DbTask<Vec<FeatureRow>>> {
    task(move || db::load_features(&db_path, paths_json.as_deref()))
}

#[napi(ts_return_type = "Promise<void>")]
pub fn clear_features(db_path: String) -> AsyncTask<DbTask<()>> {
    task(move || db::clear_features(&db_path))
}

#[napi]
pub fn record_play(db_path: String, path: String, source: String, skipped: bool, seed: Option<String>) -> Result<()> {
    db::record_play(&db_path, &path, &source, skipped, seed.as_deref()).map_err(db_error)
}

#[napi(ts_return_type = "Promise<Array<string>>")]
pub fn recent_plays(db_path: String, since_secs: f64) -> AsyncTask<DbTask<Vec<String>>> {
    task(move || db::recent_plays(&db_path, since_secs))
}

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

#[cfg(target_os = "linux")]
fn lower_thread_priority() {
    extern "C" {
        fn setpriority(which: i32, who: u32, priority: i32) -> i32;
    }
    unsafe {
        let _ = setpriority(0, 0, 5);
    }
}

#[cfg(target_os = "macos")]
fn lower_thread_priority() {
    const QOS_CLASS_UTILITY: u32 = 0x11;
    extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
    }
    unsafe {
        let _ = pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn lower_thread_priority() {}

type ProgressTsfn = ThreadsafeFunction<AnalysisProgress, (), AnalysisProgress, Status, false>;
type AnalysedTsfn = ThreadsafeFunction<Vec<String>, (), Vec<String>, Status, false>;

#[derive(Default)]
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
        let threads = if threads == 0 { (cores / 2).max(1) } else { threads as usize };

        let shared = Arc::new(SharedAnalyzer {
            db_path,
            threads,
            state: StdMutex::default(),
            wake: Condvar::new(),
            progress_cb: Mutex::new(None),
            analysed_cb: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        });

        Self { shared }
    }

    #[napi]
    pub fn add(&self, paths: Vec<String>) {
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
            let spawn = !st.running && !st.pending.is_empty();
            st.running |= spawn;
            spawn
        };
        self.shared.wake.notify_all();

        if should_spawn {
            let shared = Arc::clone(&self.shared);
            thread::spawn(move || run_analyzer_loop(shared));
        }
    }

    #[napi]
    pub fn prioritise(&self, paths: Vec<String>) {
        let wanted: HashSet<String> = paths.iter().map(|p| db::norm_path(p)).collect();
        let mut st = self.shared.state.lock().unwrap();
        let (mut front, rest): (VecDeque<String>, VecDeque<String>) =
            st.pending.drain(..).partition(|p| wanted.contains(&db::norm_path(p)));
        front.extend(rest);
        st.pending = front;
    }

    #[napi]
    pub fn pause(&self) {
        self.shared.state.lock().unwrap().paused = true;
    }

    #[napi]
    pub fn resume(&self) {
        self.shared.state.lock().unwrap().paused = false;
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

impl SharedAnalyzer {
    fn stopping(&self, st: &QueueState) -> bool {
        st.cancelled || self.shutting_down.load(Ordering::Relaxed)
    }

    fn next_batch(&self, size: usize) -> Vec<String> {
        let mut st = self.state.lock().unwrap();
        while st.paused && !self.stopping(&st) {
            st = self.wake.wait(st).unwrap();
        }
        if self.stopping(&st) {
            return Vec::new();
        }
        let n = size.min(st.pending.len());
        st.pending.drain(..n).collect()
    }

    fn finish(&self) -> bool {
        let mut st = self.state.lock().unwrap();
        if !st.pending.is_empty() && !self.stopping(&st) {
            return false;
        }
        st.running = false;
        st.current = None;
        self.emit_progress(&st);
        true
    }

    fn emit_progress(&self, st: &QueueState) {
        if self.shutting_down.load(Ordering::Relaxed) {
            return;
        }
        if let Some(cb) = self.progress_cb.lock().as_ref() {
            let progress = AnalysisProgress {
                done: st.done,
                total: st.total,
                failed: st.failed,
                current: st.current.clone(),
                finished: !st.running,
            };
            cb.call(progress, ThreadsafeFunctionCallMode::NonBlocking);
        }
    }

    fn write(&self, items: &mut Vec<(String, AnalysisOutcome)>, written: &mut Vec<String>) {
        if items.is_empty() {
            return;
        }
        if let Ok(paths) = db::write_features_batch(&self.db_path, items) {
            written.extend(paths);
            items.clear();
        }
    }

    fn emit_analysed(&self, paths: &mut Vec<String>) {
        if paths.is_empty() {
            return;
        }
        if let Some(cb) = self.analysed_cb.lock().as_ref() {
            cb.call(std::mem::take(paths), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }
}

fn run_analyzer_loop(shared: Arc<SharedAnalyzer>) {
    lower_thread_priority();

    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(shared.threads)
        .start_handler(|_| lower_thread_priority())
        .build();
    let Ok(pool) = pool else {
        shared.state.lock().unwrap().running = false;
        return;
    };

    let (tx, rx) = std::sync::mpsc::channel::<(String, AnalysisOutcome)>();
    let chunk_size = (shared.threads * 2).clamp(2, 16);
    let mut unsaved = Vec::new();
    let mut written = Vec::new();
    let mut last_commit = Instant::now();
    let mut last_progress = Instant::now() - Duration::from_secs(1);
    let mut last_analysed = Instant::now();

    loop {
        let batch = shared.next_batch(chunk_size);
        if batch.is_empty() {
            shared.write(&mut unsaved, &mut written);
            shared.emit_analysed(&mut written);
            if shared.finish() {
                return;
            }
            continue;
        }

        let in_flight = batch.len();
        for path in batch {
            let tx = tx.clone();
            pool.spawn(move || {
                let outcome = analyse_path(Path::new(&path));
                let _ = tx.send((path, outcome));
            });
        }

        for (path, outcome) in rx.iter().take(in_flight) {
            {
                let mut st = shared.state.lock().unwrap();
                st.queued_norm.remove(&db::norm_path(&path));
                st.done += 1;
                st.failed += outcome.is_err() as u32;
                st.current = Some(path.clone());
                if last_progress.elapsed() >= Duration::from_millis(250) {
                    shared.emit_progress(&st);
                    last_progress = Instant::now();
                }
            }
            unsaved.push((path, outcome));

            if unsaved.len() >= 25 || last_commit.elapsed() >= Duration::from_secs(2) {
                shared.write(&mut unsaved, &mut written);
                last_commit = Instant::now();
            }
            if last_analysed.elapsed() >= Duration::from_secs(1) {
                shared.emit_analysed(&mut written);
                last_analysed = Instant::now();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::{DspResult, VECTOR_LEN};
    use std::f32::consts::PI;
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;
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
        f.write_all(&1u16.to_le_bytes()).unwrap();
        f.write_all(&1u16.to_le_bytes()).unwrap();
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
    fn deterministic_40d_dsp_and_acoustic_separation() {
        let sr = 22_050u32;
        let n = (sr * 3) as usize;
        let low: Vec<f32> = (0..n)
            .map(|i| 0.12 * (2.0 * PI * 100.0 * i as f32 / sr as f32).sin())
            .collect();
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
        assert_eq!(r1.vector, r2.vector, "same file must give identical 40-D vector");
        assert!((r1.loudness - r2.loudness).abs() < 1e-9);
        assert!((r1.energy - r2.energy).abs() < 1e-9);

        let rh = analyse_path(&p_high).unwrap();
        assert!(rh.vector[14] > r1.vector[14] + 0.25);
        assert!(rh.vector[19] > r1.vector[19] + 0.15);
        assert!(rh.loudness > r1.loudness + 6.0);
        assert!(rh.energy > r1.energy + 0.15);

        let _ = fs::remove_dir_all(p_low.parent().unwrap());
        let _ = fs::remove_dir_all(p_high.parent().unwrap());
    }

    #[test]
    fn schema_migration_from_empty_and_from_tagger_db() {
        let db1 = tmp_path("empty.db");
        let db1_s = db1.to_string_lossy().to_string();
        db::open_and_migrate(&db1_s).unwrap();

        let track = TrackRow {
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
        db::sync_tracks(&db1_s, std::slice::from_ref(&track), &[r"C:\Music".into()]).unwrap();
        let pending = db::pending_analysis(&db1_s).unwrap();
        assert_eq!(pending.len(), 1);

        let dsp = DspResult {
            vector: [0.5f32; VECTOR_LEN],
            loudness: -12.0,
            loudness_range: 6.0,
            energy: 0.75,
        };
        db::write_features_batch(&db1_s, &[(track.path.clone(), Ok(dsp))]).unwrap();
        assert!(db::pending_analysis(&db1_s).unwrap().is_empty());
        let only = |paths: &str| db::load_features(&db1_s, Some(paths)).unwrap().len();
        assert_eq!(only(r#"["C:\\Music\\Artist\\Song.flac"]"#), 1);
        assert_eq!(only(r#"["other"]"#), 0);
        let feats = db::load_features(&db1_s, None).unwrap();
        assert_eq!(feats.len(), 1);
        assert_eq!(feats[0].vector.as_ref().unwrap().len(), VECTOR_LEN);

        db::record_play(&db1_s, &track.path, "dj", false, Some("Album")).unwrap();
        let recent = db::recent_plays(&db1_s, 0.0).unwrap();
        assert_eq!(recent, vec![track.path.clone()]);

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

    #[test]
    fn paths_queued_while_the_worker_winds_down_are_still_analysed() {
        let path = tmp_path("race.db");
        let analyzer = Analyzer::new(path.to_string_lossy().to_string(), 1);
        for i in 0..200 {
            analyzer.add(vec![format!("missing-{i}.wav")]);
            thread::sleep(Duration::from_micros(i * 10));
        }
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let st = analyzer.shared.state.lock().unwrap();
            if !st.running {
                assert!(st.pending.is_empty() && st.queued_norm.is_empty());
                break;
            }
            drop(st);
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}

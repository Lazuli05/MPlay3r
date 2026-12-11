//! What the server shares: every audio file under the music folders, with its
//! tags, plus DJ features once analysed. Paths given to clients are
//! "<folder name>/<path inside it>" with forward slashes, never full paths.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lofty::config::ParseOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::PictureType;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag};
use serde::{Deserialize, Serialize};

use crate::store;
use crate::Config;

pub const AUDIO_EXTENSIONS: &[&str] = &[
    "flac", "mp3", "m4a", "aac", "alac", "ogg", "oga", "wav", "aif", "aiff", "opus", "wv", "ape", "mka",
];
const COVER_NAMES: &[&str] = &["cover", "folder", "front", "album", "albumart"];
const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp"];
pub const COVER_SIZES: &[u32] = &[160, 320, 640];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_no: Option<u32>,
    pub disc_no: Option<u32>,
    pub year: Option<u32>,
    pub genre: Option<String>,
    /// Seconds, 0 when unknown.
    pub duration: f64,
    /// File modification time, ms since epoch.
    pub mtime: u64,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Feature {
    pub path: String,
    /// The file's mtime when analysed; a changed file is analysed again.
    pub mtime: u64,
    pub loudness: Option<f64>,
    pub loudness_range: Option<f64>,
    pub energy: Option<f64>,
    pub vector: Option<Vec<f32>>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub running: bool,
    pub done: usize,
    pub total: usize,
    pub current: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct Index {
    scanned_at: Option<u64>,
    tracks: Vec<Track>,
}

#[derive(Serialize, Deserialize)]
struct Identity {
    id: String,
}

struct State {
    tracks: BTreeMap<String, Track>,
    scanned_at: Option<u64>,
    /// Bumped whenever the track list changes, so clients can skip refetching.
    revision: u64,
    progress: Progress,
}

pub struct Library {
    pub config: Arc<Config>,
    pub id: String,
    /// (name shown to clients, folder on disk)
    roots: Vec<(String, PathBuf)>,
    state: RwLock<State>,
    features: RwLock<HashMap<String, Feature>>,
    rescan: (Mutex<bool>, Condvar),
    /// Albums known to have no cover, so they aren't searched again and again.
    no_cover: Mutex<HashSet<u64>>,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn ext_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

impl Library {
    pub fn open(config: Arc<Config>) -> Self {
        // Each folder is shown by its name; two folders with the same name get a number.
        let mut roots: Vec<(String, PathBuf)> = Vec::new();
        for dir in &config.roots {
            let base = dir
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| !n.is_empty())
                .unwrap_or("Music")
                .to_string();
            let mut name = base.clone();
            let mut n = 2;
            while roots.iter().any(|(r, _)| *r == name) {
                name = format!("{base} {n}");
                n += 1;
            }
            let dir = dir.canonicalize().unwrap_or_else(|_| dir.clone());
            roots.push((name, dir));
        }

        let id_file = config.data.join("server.json");
        let id = match store::read::<Identity>(&id_file) {
            Some(i) => i.id,
            None => {
                let mut h = DefaultHasher::new();
                now_ms().hash(&mut h);
                std::process::id().hash(&mut h);
                config.data.hash(&mut h);
                let id = format!("{:016x}", h.finish());
                store::write(&id_file, &Identity { id: id.clone() });
                id
            }
        };

        let index: Index = store::read(&config.data.join("index.json")).unwrap_or_default();
        let tracks = index.tracks.into_iter().map(|t| (t.path.clone(), t)).collect();
        let features: Vec<Feature> = store::read(&config.data.join("features.json")).unwrap_or_default();

        Library {
            config,
            id,
            roots,
            state: RwLock::new(State {
                tracks,
                scanned_at: index.scanned_at,
                revision: now_ms(),
                progress: Progress::default(),
            }),
            features: RwLock::new(features.into_iter().map(|f| (f.path.clone(), f)).collect()),
            rescan: (Mutex::new(false), Condvar::new()),
            no_cover: Mutex::new(HashSet::new()),
        }
    }

    pub fn root_names(&self) -> Vec<String> {
        self.roots.iter().map(|(n, _)| n.clone()).collect()
    }

    pub fn track_count(&self) -> usize {
        self.state.read().unwrap().tracks.len()
    }

    pub fn revision(&self) -> u64 {
        self.state.read().unwrap().revision
    }

    pub fn progress(&self) -> Progress {
        self.state.read().unwrap().progress.clone()
    }

    pub fn tracks_json(&self) -> Vec<u8> {
        let s = self.state.read().unwrap();
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Out<'a> {
            revision: u64,
            scanned_at: Option<u64>,
            folders: Vec<String>,
            tracks: Vec<&'a Track>,
        }
        serde_json::to_vec(&Out {
            revision: s.revision,
            scanned_at: s.scanned_at,
            folders: self.root_names(),
            tracks: s.tracks.values().collect(),
        })
        .unwrap_or_default()
    }

    /// The file on disk for a shared path, only if it is a known track.
    pub fn file_for(&self, path: &str) -> Option<PathBuf> {
        if !self.state.read().unwrap().tracks.contains_key(path) {
            return None;
        }
        self.resolve(path)
    }

    fn resolve(&self, path: &str) -> Option<PathBuf> {
        let (root, rest) = path.split_once('/')?;
        let (_, dir) = self.roots.iter().find(|(n, _)| n == root)?;
        let mut full = dir.clone();
        for part in rest.split('/') {
            if part.is_empty() || part == "." || part == ".." {
                return None;
            }
            full.push(part);
        }
        Some(full)
    }

    // ---- scanning ----

    /// Asks the scan thread to scan again now.
    pub fn request_rescan(&self) {
        let (lock, cv) = &self.rescan;
        *lock.lock().unwrap() = true;
        cv.notify_all();
    }

    pub fn wait_for_rescan(&self, timeout: Duration) {
        let (lock, cv) = &self.rescan;
        let mut wanted = lock.lock().unwrap();
        if !*wanted {
            wanted = cv.wait_timeout(wanted, timeout).unwrap().0;
        }
        *wanted = false;
    }

    fn set_progress(&self, p: Progress) {
        self.state.write().unwrap().progress = p;
    }

    pub fn scan(&self) {
        self.set_progress(Progress { running: true, ..Default::default() });
        let mut files: Vec<(String, PathBuf, u64, u64)> = Vec::new();
        for (name, dir) in &self.roots {
            walk(dir, name, &mut files);
        }

        let known: HashMap<String, (u64, u64)> = {
            let s = self.state.read().unwrap();
            s.tracks.iter().map(|(p, t)| (p.clone(), (t.size, t.mtime))).collect()
        };
        let seen: HashSet<&String> = files.iter().map(|f| &f.0).collect();
        let removed: Vec<String> = known.keys().filter(|p| !seen.contains(p)).cloned().collect();
        let todo: Vec<&(String, PathBuf, u64, u64)> = files
            .iter()
            .filter(|(p, _, size, mtime)| known.get(p) != Some(&(*size, *mtime)))
            .collect();

        let total = todo.len();
        self.set_progress(Progress { running: true, done: 0, total, current: None });
        if total > 0 {
            println!("reading tags of {total} files");
        }

        // A few files at a time on bigger machines; one at a time on a Pi Zero.
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).min(4);
        let next = Mutex::new(0usize);
        let read: Mutex<Vec<Track>> = Mutex::new(Vec::with_capacity(total));
        std::thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(|| loop {
                    let i = {
                        let mut n = next.lock().unwrap();
                        let i = *n;
                        *n += 1;
                        i
                    };
                    let Some((path, full, size, mtime)) = todo.get(i) else { break };
                    let t = read_track(path, full, *size, *mtime);
                    let mut out = read.lock().unwrap();
                    out.push(t);
                    let done = out.len();
                    drop(out);
                    if done % 25 == 0 || done == total {
                        self.set_progress(Progress { running: true, done, total, current: Some(path.clone()) });
                    }
                });
            }
        });

        let read = read.into_inner().unwrap();
        let changed = !removed.is_empty() || !read.is_empty();
        {
            let mut s = self.state.write().unwrap();
            for p in &removed {
                s.tracks.remove(p);
            }
            for t in read {
                s.tracks.insert(t.path.clone(), t);
            }
            s.scanned_at = Some(now_ms());
            if changed {
                s.revision = now_ms();
            }
            s.progress = Progress { running: false, done: total, total, current: None };
            store::write(
                &self.config.data.join("index.json"),
                &Index { scanned_at: s.scanned_at, tracks: s.tracks.values().cloned().collect() },
            );
        }
        if !removed.is_empty() {
            let mut f = self.features.write().unwrap();
            for p in &removed {
                f.remove(p);
            }
        }
        if changed {
            self.no_cover.lock().unwrap().clear();
            println!("library: {} tracks ({} new or changed, {} gone)", self.track_count(), total, removed.len());
        }
    }

    // ---- DJ features ----

    pub fn features_json(&self) -> Vec<u8> {
        let f = self.features.read().unwrap();
        let list: Vec<&Feature> = f.values().collect();
        serde_json::to_vec(&list).unwrap_or_default()
    }

    pub fn analysed_count(&self) -> usize {
        self.features.read().unwrap().values().filter(|f| f.vector.is_some()).count()
    }

    /// Tracks with no features for their current file, newest first.
    pub fn pending_analysis(&self) -> Vec<(String, u64)> {
        let s = self.state.read().unwrap();
        let f = self.features.read().unwrap();
        let mut list: Vec<(String, u64)> = s
            .tracks
            .values()
            .filter(|t| f.get(&t.path).map(|x| x.mtime != t.mtime).unwrap_or(true))
            .map(|t| (t.path.clone(), t.mtime))
            .collect();
        list.sort_by(|a, b| b.1.cmp(&a.1));
        list
    }

    pub fn put_feature(&self, feature: Feature) {
        self.features.write().unwrap().insert(feature.path.clone(), feature);
    }

    pub fn save_features(&self) {
        let f = self.features.read().unwrap();
        let list: Vec<&Feature> = f.values().collect();
        store::write(&self.config.data.join("features.json"), &list);
    }

    // ---- lyrics and covers ----

    /// Lyrics from a sidecar .lrc file and from the tags.
    pub fn lyrics(&self, path: &str) -> Option<(Option<String>, Option<String>)> {
        let file = self.file_for(path)?;
        let lrc = std::fs::read(file.with_extension("lrc")).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
        let tagged = Probe::open(&file)
            .ok()
            .and_then(|p| p.options(ParseOptions::new().read_cover_art(false)).read().ok());
        let tag_lyrics = tagged.and_then(|t| {
            let tag = t.primary_tag().or_else(|| t.first_tag())?;
            tag.get_string(&ItemKey::Lyrics).map(|s| s.to_string())
        });
        Some((lrc, tag_lyrics))
    }

    /// A JPEG of the cover for the album `path` belongs to, at most `size` px.
    pub fn cover(&self, path: &str, size: u32) -> Option<Vec<u8>> {
        let size = COVER_SIZES.iter().copied().find(|s| *s >= size).unwrap_or(*COVER_SIZES.last().unwrap());
        let file = self.file_for(path)?;
        let dir = file.parent()?.to_path_buf();
        let mut h = DefaultHasher::new();
        dir.hash(&mut h);
        let key = h.finish();
        if self.no_cover.lock().unwrap().contains(&key) {
            return None;
        }
        let cached = self.config.data.join("covers").join(format!("{key:016x}-{size}.jpg"));
        if let Ok(bytes) = std::fs::read(&cached) {
            return Some(bytes);
        }
        let Some(original) = find_cover(&file, &dir) else {
            self.no_cover.lock().unwrap().insert(key);
            return None;
        };
        let jpeg = match image::load_from_memory(&original) {
            Ok(img) => {
                let img = if img.width().max(img.height()) > size { img.thumbnail(size, size) } else { img };
                let mut out = Vec::new();
                let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 86);
                if img.to_rgb8().write_with_encoder(enc).is_err() {
                    return Some(original);
                }
                out
            }
            Err(_) => return Some(original),
        };
        let _ = std::fs::create_dir_all(cached.parent()?);
        let _ = std::fs::write(&cached, &jpeg);
        Some(jpeg)
    }
}

fn walk(dir: &Path, rel: &str, out: &mut Vec<(String, PathBuf, u64, u64)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let full = e.path();
        let Ok(meta) = std::fs::metadata(&full) else { continue };
        let child = format!("{rel}/{name}");
        if meta.is_dir() {
            walk(&full, &child, out);
        } else if meta.is_file() && AUDIO_EXTENSIONS.contains(&ext_of(&full).as_str()) {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            out.push((child, full, meta.len(), mtime));
        }
    }
}

fn clean(s: Option<std::borrow::Cow<'_, str>>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn first_number(s: &str) -> Option<u32> {
    let digits: String = s.trim().chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok().filter(|n| *n > 0)
}

fn year_of(tag: &Tag) -> Option<u32> {
    for key in [ItemKey::Year, ItemKey::RecordingDate, ItemKey::OriginalReleaseDate, ItemKey::ReleaseDate] {
        if let Some(y) = tag.get_string(&key).and_then(first_number) {
            if (1000..3000).contains(&y) {
                return Some(y);
            }
        }
    }
    None
}

fn title_from_path(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rfind('.') {
        Some(i) if i > 0 => name[..i].to_string(),
        _ => name.to_string(),
    }
}

fn read_track(path: &str, full: &Path, size: u64, mtime: u64) -> Track {
    let mut t = Track {
        path: path.to_string(),
        title: title_from_path(path),
        artist: None,
        album: None,
        album_artist: None,
        track_no: None,
        disc_no: None,
        year: None,
        genre: None,
        duration: 0.0,
        mtime,
        size,
    };
    let tagged = match Probe::open(full).and_then(|p| p.options(ParseOptions::new().read_cover_art(false)).read()) {
        Ok(f) => f,
        Err(_) => return t,
    };
    t.duration = tagged.properties().duration().as_secs_f64();
    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
        if let Some(title) = clean(tag.title()) {
            t.title = title;
        }
        let artists: Vec<String> = tag
            .get_strings(&ItemKey::TrackArtist)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        t.artist = if artists.is_empty() { clean(tag.artist()) } else { Some(artists.join(", ")) };
        t.album = clean(tag.album());
        t.album_artist = tag.get_string(&ItemKey::AlbumArtist).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        t.track_no = tag.track().filter(|n| *n > 0);
        t.disc_no = tag.disk().filter(|n| *n > 0);
        t.year = year_of(tag);
        let genres: Vec<String> = tag
            .get_strings(&ItemKey::Genre)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if !genres.is_empty() {
            t.genre = Some(genres.join("; "));
        }
    }
    t
}

/// The embedded front cover of this track or its neighbours, else an image in the folder.
fn find_cover(file: &Path, dir: &Path) -> Option<Vec<u8>> {
    let mut candidates = vec![file.to_path_buf()];
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut others: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p != file && AUDIO_EXTENSIONS.contains(&ext_of(p).as_str()))
            .collect();
        others.sort();
        candidates.extend(others.into_iter().take(3));
    }
    for c in &candidates {
        let Ok(tagged) = Probe::open(c).and_then(|p| p.read()) else { continue };
        for tag in tagged.tags() {
            let pics = tag.pictures();
            if let Some(p) = pics.iter().find(|p| p.pic_type() == PictureType::CoverFront).or(pics.first()) {
                return Some(p.data().to_vec());
            }
        }
    }
    let entries: Vec<PathBuf> = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).collect();
    let is_image = |p: &&PathBuf| IMAGE_EXTENSIONS.contains(&ext_of(p).as_str());
    let named = entries.iter().filter(is_image).find(|p| {
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        COVER_NAMES.contains(&stem.as_str())
    });
    let any = named.or_else(|| entries.iter().find(is_image))?;
    std::fs::read(any).ok()
}

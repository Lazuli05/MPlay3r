use crate::cover::{compare_images, encode_cover_high_res, normalize_cover, NormalizedCover};
use crate::db::{self, DbTrackUpdate};
use crate::matching::{cap_name, sanitize_path_component};
use crate::tags::{
    extract_embedded_cover, read_track, restore_track_snapshot, scan_paths, write_track_changes,
    ScannedFolder, TagFields,
};
use chrono::Utc;
use napi_derive::napi;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

fn write_pool() -> &'static rayon::ThreadPool {
    static POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let threads = cores.clamp(2, 8);
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("tagger-write-{i}"))
            .build()
            .expect("Failed to build rayon write pool")
    })
}

/// Fast 64-bit FNV-1a content hash for deduplicating tiny cover blobs in undo history.
fn hash_bytes_hex(data: &[u8]) -> String {
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0x84222325cbf29ce4;
    for (i, &b) in data.iter().enumerate() {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 ^= (b as u64).wrapping_add((i as u64) & 0xff);
        h2 = h2.wrapping_mul(0x100000001b3);
    }
    format!("{h1:016x}{h2:016x}")
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum JournalEntry {
    /// Lightweight metadata-only undo record (~500 bytes instead of copying 50 MB FLAC files!)
    TrackMetadataSnapshot {
        path: String,
        tags: TagFields,
        cover_changed: bool,
        cover_blob_rel: Option<String>,
        cover_mime: Option<String>,
        lyrics_changed: bool,
        embedded_lyrics: String,
    },
    /// Legacy full-file backup (still used ONLY for tiny sidecars like .lrc and folder cover.jpg,
    /// and kept for backwards-compatible rollback of older sessions).
    BackupFile {
        original: String,
        backup_rel: String,
    },
    CreatedFile {
        path: String,
    },
    RenamedFile {
        from: String,
        to: String,
    },
    RenamedFolder {
        from: String,
        to: String,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SessionManifest {
    pub id: String,
    pub created_at: String,
    pub label: String,
    pub folder: String,
    pub parts: Vec<String>,
    pub track_count: u32,
    pub rolled_back: bool,
    pub entries: Vec<JournalEntry>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct BackupSessionSummary {
    pub id: String,
    pub created_at: String,
    pub label: String,
    pub folder: String,
    pub parts: Vec<String>,
    pub track_count: u32,
    pub entry_count: u32,
    pub size_bytes: f64,
    pub rolled_back: bool,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct TrackApplySpec {
    pub path: String,
    pub fields: TagFields,
    pub changed_fields: Vec<String>,
    pub cover_path: Option<String>,
    pub cover_base64: Option<String>,
    pub cover_mime: Option<String>,
    pub lyrics_text: Option<String>,
    pub write_lrc_file: bool,
    pub embed_lyrics: bool,
    pub new_file_name: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct ApplyRequest {
    pub backup_root: String,
    pub db_path: Option<String>,
    pub label: String,
    pub folder: String,
    pub new_folder_name: Option<String>,
    pub apply_tags: bool,
    pub apply_cover: bool,
    pub apply_lyrics: bool,
    pub apply_rename_files: bool,
    pub apply_rename_folder: bool,
    /// Optional safe handling of an existing folder cover image (cover.jpg / folder.jpeg) when
    /// embedding a DIFFERENT cover onto a single-album folder: "sync" | "remove" | "keep".
    pub folder_cover_action: Option<String>,
    pub local_cover_path: Option<String>,
    /// Full-resolution source image path for syncing folder cover (keeps max resolution!).
    pub folder_cover_path: Option<String>,
    pub folder_cover_base64: Option<String>,
    pub tracks: Vec<TrackApplySpec>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct TrackApplyOutcome {
    pub original_path: String,
    pub final_path: String,
    pub ok: bool,
    pub summary: String,
    pub error: String,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct ApplyResult {
    pub session_id: String,
    pub final_folder: String,
    pub succeeded: u32,
    pub failed: u32,
    pub outcomes: Vec<TrackApplyOutcome>,
    pub folder_renamed: bool,
    pub folder_error: String,
    /// Post-write rescanned folder computed right inside the worker thread (zero main-thread stall!).
    pub refreshed_folder: Option<ScannedFolder>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct RollbackResult {
    pub ok: bool,
    pub restored: u32,
    pub errors: Vec<String>,
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    let val = |b: u8| -> Result<u8, String> {
        match b {
            b'A'..=b'Z' => Ok(b - b'A'),
            b'a'..=b'z' => Ok(b - b'a' + 26),
            b'0'..=b'9' => Ok(b - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("Invalid base64 byte: {b}")),
        }
    };
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2])?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3])?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

fn retry_fs<F, T>(mut f: F) -> std::io::Result<T>
where
    F: FnMut() -> std::io::Result<T>,
{
    let mut last_err = None;
    for attempt in 0..5 {
        match f() {
            Ok(v) => return Ok(v),
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(35 * (attempt + 1)));
            }
        }
    }
    Err(last_err.unwrap())
}

fn norm_case(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

fn find_free_path(target: &Path, current: &Path, is_dir: bool) -> PathBuf {
    if !target.exists() || norm_case(target) == norm_case(current) {
        return target.to_path_buf();
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let name = target.file_name().and_then(|s| s.to_str()).unwrap_or("item");
    let mut n = 2u32;
    loop {
        let cand_name = if is_dir {
            format!("{name} ({n})")
        } else {
            let ext = target
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{e}"))
                .unwrap_or_default();
            let stem = target.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
            format!("{stem} ({n}){ext}")
        };
        let cand = parent.join(cand_name);
        if !cand.exists() || norm_case(&cand) == norm_case(current) {
            return cand;
        }
        n += 1;
    }
}

fn write_manifest(session_dir: &Path, manifest: &SessionManifest) -> Result<(), String> {
    let manifest_path = session_dir.join("manifest.json");
    let tmp = session_dir.join(".manifest.tmp");
    let json = serde_json::to_string(manifest).map_err(|e| format!("Serialize manifest: {e}"))?;
    fs::write(&tmp, json).map_err(|e| format!("Write manifest tmp: {e}"))?;
    retry_fs(|| fs::rename(&tmp, &manifest_path)).map_err(|e| format!("Commit manifest: {e}"))?;
    Ok(())
}

/// Save a tiny sidecar file (.lrc or cover.jpg) into the session folder. NEVER used for audio files!
fn backup_small_file(
    session_dir: &Path,
    files_dir: &Path,
    src: &Path,
    counter: &mut u32,
) -> Result<(PathBuf, String), String> {
    *counter += 1;
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("bin");
    let rel = format!("files/{:04}.{}", *counter, ext);
    let dst = session_dir.join(&rel);
    fs::create_dir_all(files_dir).map_err(|e| format!("Create backup dir: {e}"))?;
    retry_fs(|| fs::copy(src, &dst)).map_err(|e| format!("Backup copy failed for {}: {e}", src.display()))?;
    Ok((dst, rel))
}

/// Content-addressed deduplicated storage for original embedded cover art inside `<session_dir>/covers/`.
/// A 15-track album with identical embedded art saves ONE ~150 KB blob instead of 15 copies!
fn save_cover_blob(session_dir: &Path, data: &[u8], mime: &str) -> Result<String, String> {
    let hash = hash_bytes_hex(data);
    let ext = if mime.contains("png") { "png" } else { "jpg" };
    let rel = format!("covers/{hash}.{ext}");
    let dst = session_dir.join(&rel);
    if !dst.exists() {
        let dir = session_dir.join("covers");
        fs::create_dir_all(&dir).map_err(|e| format!("Create cover blob dir: {e}"))?;
        let tmp = dir.join(format!(".{hash}.{}.tmp", Uuid::new_v4().simple()));
        fs::write(&tmp, data).map_err(|e| format!("Write cover blob: {e}"))?;
        let _ = fs::rename(&tmp, &dst).or_else(|_| {
            // Another parallel thread already wrote the exact same content-addressed blob
            let _ = fs::remove_file(&tmp);
            if dst.exists() { Ok(()) } else { fs::write(&dst, data) }
        });
    }
    Ok(rel)
}

struct TrackWorkResult {
    spec_idx: usize,
    orig_path: PathBuf,
    orig_path_str: String,
    ok: bool,
    parts_done: Vec<String>,
    error: String,
    wants_rename: bool,
    new_file_name: Option<String>,
    entries: Vec<JournalEntry>,
    db_update: Option<DbTrackUpdate>,
}

pub fn apply_plan(req: ApplyRequest) -> Result<ApplyResult, String> {
    let session_id = format!(
        "{}_{}",
        Utc::now().format("%Y%m%d_%H%M%S"),
        &Uuid::new_v4().to_string()[..6]
    );
    let session_dir = PathBuf::from(&req.backup_root).join(&session_id);
    let files_dir = session_dir.join("files");
    fs::create_dir_all(&session_dir).map_err(|e| format!("Cannot create backup session: {e}"))?;

    let mut parts = Vec::new();
    if req.apply_tags { parts.push("tags".to_string()); }
    if req.apply_cover { parts.push("cover".to_string()); }
    if req.apply_lyrics { parts.push("lyrics".to_string()); }
    if req.apply_rename_files || req.apply_rename_folder { parts.push("rename".to_string()); }

    let mut manifest = SessionManifest {
        id: session_id.clone(),
        created_at: Utc::now().to_rfc3339(),
        label: req.label.clone(),
        folder: req.folder.clone(),
        parts,
        track_count: 0,
        rolled_back: false,
        entries: Vec::new(),
    };

    // Pre-normalize each unique cover_path ONCE for the entire folder (embedded capped at 1200x1200)!
    let mut normalized_covers: HashMap<String, NormalizedCover> = HashMap::new();
    if req.apply_cover {
        for spec in &req.tracks {
            if let Some(ref cp) = spec.cover_path {
                if !normalized_covers.contains_key(cp) {
                    if let Ok(raw) = fs::read(cp) {
                        if let Some(norm) = normalize_cover(&raw, 1200, 50, 4 * 1024 * 1024, true) {
                            normalized_covers.insert(cp.clone(), norm);
                        }
                    }
                }
            }
        }
    }

    let small_backup_counter = Mutex::new(0u32);

    // Phase 1: MULTITHREADED parallel track writes (tags + embedded 1200px cover + lyrics)
    // Zero full-audio file copies! Lightweight metadata snapshots only!
    let mut work_results: Vec<TrackWorkResult> = write_pool().install(|| {
        req.tracks
            .par_iter()
            .enumerate()
            .filter_map(|(spec_idx, spec)| {
                let path = PathBuf::from(&spec.path);
                let changed_set: HashSet<String> = if req.apply_tags {
                    spec.changed_fields.iter().cloned().collect()
                } else {
                    HashSet::new()
                };

                let cover_owned: Option<NormalizedCover> = if req.apply_cover {
                    if let Some(ref cp) = spec.cover_path {
                        normalized_covers.get(cp).map(|c| NormalizedCover {
                            data: c.data.clone(),
                            mime: c.mime.clone(),
                            width: c.width,
                            height: c.height,
                        })
                    } else if let Some(ref b64) = spec.cover_base64 {
                        decode_base64(b64)
                            .ok()
                            .and_then(|raw| normalize_cover(&raw, 1200, 50, 4 * 1024 * 1024, true))
                    } else {
                        None
                    }
                } else {
                    None
                };

                let wants_lrc = req.apply_lyrics
                    && spec
                        .lyrics_text
                        .as_deref()
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                let embed_lyr = if wants_lrc && spec.embed_lyrics {
                    spec.lyrics_text.as_deref()
                } else {
                    None
                };
                let wants_rename = req.apply_rename_files
                    && spec
                        .new_file_name
                        .as_deref()
                        .map(|n| {
                            !n.trim().is_empty()
                                && path.file_name().and_then(|s| s.to_str()) != Some(n)
                        })
                        .unwrap_or(false);

                if changed_set.is_empty() && cover_owned.is_none() && !wants_lrc && !wants_rename {
                    return None;
                }

                let mut local_entries: Vec<JournalEntry> = Vec::new();
                let mut parts_done: Vec<String> = Vec::new();
                let mut lrc_backup_path: Option<PathBuf> = None;
                let mut lrc_created_path: Option<PathBuf> = None;

                let step_result: Result<(), String> = (|| {
                    if !changed_set.is_empty() || cover_owned.is_some() || embed_lyr.is_some() {
                        // Capture tiny metadata-only undo snapshot (NO audio file copy!)
                        let before = read_track(&path);
                        let (cover_blob_rel, cover_mime) = if cover_owned.is_some() {
                            if let Some((orig_bytes, orig_mime)) = extract_embedded_cover(&path) {
                                let rel = save_cover_blob(&session_dir, &orig_bytes, &orig_mime)?;
                                (Some(rel), Some(orig_mime))
                            } else {
                                (None, None)
                            }
                        } else {
                            (None, None)
                        };

                        let cov_ref = cover_owned.as_ref().map(|c| (c.data.as_slice(), c.mime.as_str()));
                        write_track_changes(&path, &spec.fields, &changed_set, cov_ref, embed_lyr)?;

                        local_entries.push(JournalEntry::TrackMetadataSnapshot {
                            path: spec.path.clone(),
                            tags: before.tags,
                            cover_changed: cover_owned.is_some(),
                            cover_blob_rel,
                            cover_mime,
                            lyrics_changed: embed_lyr.is_some(),
                            embedded_lyrics: if embed_lyr.is_some() {
                                before.embedded_lyrics
                            } else {
                                String::new()
                            },
                        });

                        if !changed_set.is_empty() {
                            parts_done.push(format!("{} tags", changed_set.len()));
                        }
                        if cover_owned.is_some() {
                            parts_done.push("cover".to_string());
                        }
                    }

                    if wants_lrc && spec.write_lrc_file {
                        if let Some(ref text) = spec.lyrics_text {
                            let lrc_target = path.with_extension("lrc");
                            if lrc_target.exists() {
                                let mut c = small_backup_counter.lock().unwrap();
                                let (lb, rel) = backup_small_file(&session_dir, &files_dir, &lrc_target, &mut c)?;
                                drop(c);
                                lrc_backup_path = Some(lb);
                                local_entries.push(JournalEntry::BackupFile {
                                    original: lrc_target.to_string_lossy().to_string(),
                                    backup_rel: rel,
                                });
                            } else {
                                lrc_created_path = Some(lrc_target.clone());
                                local_entries.push(JournalEntry::CreatedFile {
                                    path: lrc_target.to_string_lossy().to_string(),
                                });
                            }
                            fs::write(&lrc_target, text.as_bytes())
                                .map_err(|e| format!("Failed to write .lrc: {e}"))?;
                            parts_done.push("lyrics".to_string());
                        }
                    } else if embed_lyr.is_some() {
                        parts_done.push("embedded lyrics".to_string());
                    }

                    Ok(())
                })();

                match step_result {
                    Ok(()) => {
                        let db_update = if !changed_set.is_empty() {
                            let y = spec
                                .fields
                                .year
                                .chars()
                                .take(4)
                                .collect::<String>()
                                .parse::<i32>()
                                .ok();
                            let tn = spec
                                .fields
                                .track
                                .split('/')
                                .next()
                                .and_then(|s| s.trim().parse::<i32>().ok());
                            Some(DbTrackUpdate {
                                path: spec.path.clone(),
                                title: spec.fields.title.clone(),
                                artist: spec.fields.artist.clone(),
                                album: spec.fields.album.clone(),
                                genre: spec.fields.genre.clone(),
                                year: y,
                                track_no: tn,
                            })
                        } else {
                            None
                        };
                        Some(TrackWorkResult {
                            spec_idx,
                            orig_path: path,
                            orig_path_str: spec.path.clone(),
                            ok: true,
                            parts_done,
                            error: String::new(),
                            wants_rename,
                            new_file_name: spec.new_file_name.clone(),
                            entries: local_entries,
                            db_update,
                        })
                    }
                    Err(err) => {
                        if let Some(lb) = lrc_backup_path {
                            let _ = retry_fs(|| fs::copy(&lb, path.with_extension("lrc")));
                        } else if let Some(lc) = lrc_created_path {
                            let _ = retry_fs(|| fs::remove_file(&lc));
                        }
                        Some(TrackWorkResult {
                            spec_idx,
                            orig_path: path,
                            orig_path_str: spec.path.clone(),
                            ok: false,
                            parts_done: Vec::new(),
                            error: err,
                            wants_rename: false,
                            new_file_name: None,
                            entries: Vec::new(),
                            db_update: None,
                        })
                    }
                }
            })
            .collect()
    });

    // Preserve deterministic track order
    work_results.sort_by_key(|r| r.spec_idx);

    let db_path = req.db_path.clone().unwrap_or_default();
    let mut outcomes = Vec::new();
    let mut succeeded = 0u32;
    let mut failed = 0u32;
    let mut db_updates: Vec<DbTrackUpdate> = Vec::new();
    let mut db_renames: Vec<(String, String)> = Vec::new();

    struct PendingRename {
        outcome_idx: usize,
        orig_path: PathBuf,
        target_name: String,
        lrc_path: Option<PathBuf>,
        parts_done: Vec<String>,
    }
    let mut pending_renames: Vec<PendingRename> = Vec::new();

    for wr in work_results {
        if wr.ok {
            manifest.entries.extend(wr.entries);
            if let Some(du) = wr.db_update {
                db_updates.push(du);
            }
            let idx = outcomes.len();
            if wr.wants_rename {
                let parent = wr.orig_path.parent().unwrap_or_else(|| Path::new("."));
                let raw_name = wr.new_file_name.as_deref().unwrap_or("");
                let safe_name = cap_name(parent, raw_name, false);
                let existing_lrc = {
                    let p = wr.orig_path.with_extension("lrc");
                    if p.exists() { Some(p) } else { None }
                };
                outcomes.push(TrackApplyOutcome {
                    original_path: wr.orig_path_str.clone(),
                    final_path: wr.orig_path_str,
                    ok: true,
                    summary: wr.parts_done.join(", "),
                    error: String::new(),
                });
                pending_renames.push(PendingRename {
                    outcome_idx: idx,
                    orig_path: wr.orig_path,
                    target_name: safe_name,
                    lrc_path: existing_lrc,
                    parts_done: wr.parts_done,
                });
            } else {
                succeeded += 1;
                manifest.track_count += 1;
                outcomes.push(TrackApplyOutcome {
                    original_path: wr.orig_path_str.clone(),
                    final_path: wr.orig_path_str,
                    ok: true,
                    summary: format!("Applied {}", wr.parts_done.join(", ")),
                    error: String::new(),
                });
            }
        } else {
            failed += 1;
            outcomes.push(TrackApplyOutcome {
                original_path: wr.orig_path_str.clone(),
                final_path: wr.orig_path_str,
                ok: false,
                summary: String::new(),
                error: wr.error,
            });
        }
    }

    // Phase 2: Two-phase swap/chain-safe file renaming
    if !pending_renames.is_empty() {
        let src_keys: HashSet<String> = pending_renames.iter().map(|r| norm_case(&r.orig_path)).collect();
        let needs_staging = pending_renames.iter().any(|r| {
            let target = r.orig_path.with_file_name(&r.target_name);
            let tk = norm_case(&target);
            src_keys.contains(&tk) && tk != norm_case(&r.orig_path)
        });

        let token = &Uuid::new_v4().to_string()[..6];
        let mut staged: Vec<(PendingRename, PathBuf, Option<PathBuf>)> = Vec::new();

        for (i, item) in pending_renames.into_iter().enumerate() {
            if needs_staging {
                let ext = item.orig_path.extension().and_then(|e| e.to_str()).unwrap_or("tmp");
                let tmp = item.orig_path.with_file_name(format!(".~stage_{token}_{i}.{ext}"));
                let tmp_lrc = item.lrc_path.as_ref().map(|lp| lp.with_file_name(format!(".~stage_{token}_{i}.lrc")));
                match retry_fs(|| fs::rename(&item.orig_path, &tmp)) {
                    Ok(()) => {
                        let moved_lrc = if let (Some(lp), Some(tl)) = (&item.lrc_path, &tmp_lrc) {
                            if retry_fs(|| fs::rename(lp, tl)).is_ok() { Some(tl.clone()) } else { None }
                        } else {
                            None
                        };
                        staged.push((item, tmp, moved_lrc));
                    }
                    Err(e) => {
                        failed += 1;
                        let out = &mut outcomes[item.outcome_idx];
                        out.ok = false;
                        out.error = format!("Stage rename failed: {e}");
                    }
                }
            } else {
                let cur = item.orig_path.clone();
                let cur_lrc = item.lrc_path.clone();
                staged.push((item, cur, cur_lrc));
            }
        }

        for (mut item, cur, cur_lrc) in staged {
            let desired = item.orig_path.with_file_name(&item.target_name);
            let final_path = find_free_path(&desired, &cur, false);
            match retry_fs(|| fs::rename(&cur, &final_path)) {
                Ok(()) => {
                    let orig_str = item.orig_path.to_string_lossy().to_string();
                    let final_str = final_path.to_string_lossy().to_string();
                    manifest.entries.push(JournalEntry::RenamedFile {
                        from: orig_str.clone(),
                        to: final_str.clone(),
                    });
                    if let (Some(clrc), Some(olrc)) = (&cur_lrc, &item.lrc_path) {
                        if clrc.exists() {
                            let target_lrc = final_path.with_extension("lrc");
                            if !target_lrc.exists() || norm_case(&target_lrc) == norm_case(clrc) {
                                if retry_fs(|| fs::rename(clrc, &target_lrc)).is_ok() {
                                    manifest.entries.push(JournalEntry::RenamedFile {
                                        from: olrc.to_string_lossy().to_string(),
                                        to: target_lrc.to_string_lossy().to_string(),
                                    });
                                }
                            }
                        }
                    }
                    db_renames.push((orig_str, final_str.clone()));
                    item.parts_done.push("renamed".to_string());
                    succeeded += 1;
                    manifest.track_count += 1;
                    let out = &mut outcomes[item.outcome_idx];
                    out.final_path = final_str;
                    out.ok = true;
                    out.summary = format!("Applied {}", item.parts_done.join(", "));
                }
                Err(e) => {
                    if cur != item.orig_path && cur.exists() {
                        let _ = retry_fs(|| fs::rename(&cur, &item.orig_path));
                    }
                    if let (Some(clrc), Some(olrc)) = (&cur_lrc, &item.lrc_path) {
                        if clrc != olrc && clrc.exists() {
                            let _ = retry_fs(|| fs::rename(clrc, olrc));
                        }
                    }
                    failed += 1;
                    let out = &mut outcomes[item.outcome_idx];
                    out.ok = false;
                    out.error = format!("Rename failed: {e}");
                }
            }
        }
    }

    // Phase 2.5: Safely sync or remove an existing local folder image (cover.jpg / folder.jpeg)
    // ALWAYS keeps the HIGHEST RESOLUTION possible (NO 1200px downscale!) and NEVER downgrades if
    // the existing folder image is >=90% identical with equal or higher resolution!
    if req.apply_cover && failed == 0 && succeeded > 0 {
        if let (Some(action), Some(local_cov_str)) =
            (req.folder_cover_action.as_deref(), req.local_cover_path.as_deref())
        {
            let local_cov_path = PathBuf::from(local_cov_str);
            if local_cov_path.is_file() && (action == "sync" || action == "remove") {
                if action == "remove" {
                    let mut c = small_backup_counter.lock().unwrap();
                    if let Ok((_, rel)) = backup_small_file(&session_dir, &files_dir, &local_cov_path, &mut c) {
                        manifest.entries.push(JournalEntry::BackupFile {
                            original: local_cov_str.to_string(),
                            backup_rel: rel,
                        });
                        let _ = retry_fs(|| fs::remove_file(&local_cov_path));
                    }
                } else if action == "sync" {
                    let raw_opt = if let Some(ref cp) = req.folder_cover_path {
                        fs::read(cp).ok()
                    } else if let Some(ref b64) = req.folder_cover_base64 {
                        decode_base64(b64).ok()
                    } else {
                        None
                    };
                    if let Some(raw) = raw_opt {
                        // Never downgrade existing folder image if it's the same art at higher/equal resolution!
                        let skip_downgrade = fs::read(&local_cov_path)
                            .ok()
                            .and_then(|existing| compare_images(&existing, &raw))
                            .map(|cmp| cmp.same_image && cmp.would_not_improve_res)
                            .unwrap_or(false);

                        if !skip_downgrade {
                            let mut c = small_backup_counter.lock().unwrap();
                            if let Ok((_, rel)) = backup_small_file(&session_dir, &files_dir, &local_cov_path, &mut c) {
                                manifest.entries.push(JournalEntry::BackupFile {
                                    original: local_cov_str.to_string(),
                                    backup_rel: rel,
                                });
                                let ext = local_cov_path
                                    .extension()
                                    .and_then(|e| e.to_str())
                                    .unwrap_or("jpg")
                                    .to_lowercase();
                                if ext == "webp" {
                                    let is_png = raw.len() >= 8 && &raw[..8] == b"\x89PNG\r\n\x1a\n";
                                    let target_ext = if is_png { "png" } else { "jpg" };
                                    if let Some(out_bytes) = encode_cover_high_res(&raw, target_ext) {
                                        let target_path = local_cov_path.with_extension(target_ext);
                                        if fs::write(&target_path, &out_bytes).is_ok() {
                                            manifest.entries.push(JournalEntry::CreatedFile {
                                                path: target_path.to_string_lossy().to_string(),
                                            });
                                            let _ = retry_fs(|| fs::remove_file(&local_cov_path));
                                        }
                                    }
                                } else if let Some(out_bytes) = encode_cover_high_res(&raw, &ext) {
                                    let _ = fs::write(&local_cov_path, out_bytes);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Phase 3: Rename folder if requested and no failures occurred
    let mut final_folder = req.folder.clone();
    let mut folder_renamed = false;
    let mut folder_error = String::new();
    if req.apply_rename_folder && failed == 0 {
        if let Some(ref new_name_raw) = req.new_folder_name {
            let folder_path = PathBuf::from(&req.folder);
            let safe = sanitize_path_component(new_name_raw);
            if !safe.is_empty() && folder_path.file_name().and_then(|s| s.to_str()) != Some(safe.as_str()) {
                if let Some(parent) = folder_path.parent() {
                    let capped = cap_name(parent, &safe, true);
                    let target = find_free_path(&parent.join(capped), &folder_path, true);
                    match retry_fs(|| fs::rename(&folder_path, &target)) {
                        Ok(()) => {
                            let new_folder_str = target.to_string_lossy().to_string();
                            manifest.entries.push(JournalEntry::RenamedFolder {
                                from: req.folder.clone(),
                                to: new_folder_str.clone(),
                            });
                            for out in &mut outcomes {
                                if let Ok(rel) = Path::new(&out.final_path).strip_prefix(&folder_path) {
                                    let prev = out.final_path.clone();
                                    let updated = target.join(rel).to_string_lossy().to_string();
                                    db_renames.push((prev, updated.clone()));
                                    out.final_path = updated;
                                }
                            }
                            final_folder = new_folder_str;
                            folder_renamed = true;
                        }
                        Err(e) => {
                            folder_error = format!("Folder rename failed: {e}");
                        }
                    }
                }
            }
        }
    }

    // Phase 4: Batch-sync music.db in ONE single SQLite transaction
    if !db_path.is_empty() && (!db_updates.is_empty() || !db_renames.is_empty()) {
        let _ = db::sync_folder_batch(&db_path, &db_updates, &db_renames);
    }

    if manifest.entries.is_empty() {
        let _ = fs::remove_dir_all(&session_dir);
    } else {
        write_manifest(&session_dir, &manifest)?;
    }

    // Phase 5: Re-scan only this folder right inside the worker thread (zero main-thread stall!)
    let refreshed_folder = scan_paths(&[final_folder.clone()]).into_iter().next();

    Ok(ApplyResult {
        session_id: if manifest.entries.is_empty() { String::new() } else { session_id },
        final_folder,
        succeeded,
        failed,
        outcomes,
        folder_renamed,
        folder_error,
        refreshed_folder,
    })
}

fn dir_size(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

pub fn list_sessions(backup_root: &str) -> Vec<BackupSessionSummary> {
    let root = Path::new(backup_root);
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let dirs: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();

    let mut sessions: Vec<BackupSessionSummary> = dirs
        .par_iter()
        .filter_map(|dir| {
            let mp = dir.join("manifest.json");
            let raw = fs::read_to_string(&mp).ok()?;
            let m = serde_json::from_str::<SessionManifest>(&raw).ok()?;
            Some(BackupSessionSummary {
                id: m.id,
                created_at: m.created_at,
                label: m.label,
                folder: m.folder,
                parts: m.parts,
                track_count: m.track_count,
                entry_count: m.entries.len() as u32,
                size_bytes: dir_size(dir) as f64,
                rolled_back: m.rolled_back,
            })
        })
        .collect();

    sessions.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    sessions
}

pub fn rollback_session(
    backup_root: &str,
    session_id: &str,
    db_path: Option<String>,
) -> Result<RollbackResult, String> {
    let session_dir = PathBuf::from(backup_root).join(session_id);
    let mp = session_dir.join("manifest.json");
    let raw = fs::read_to_string(&mp).map_err(|e| format!("Cannot read session manifest: {e}"))?;
    let mut manifest: SessionManifest =
        serde_json::from_str(&raw).map_err(|e| format!("Corrupt manifest: {e}"))?;

    let dbp = db_path.unwrap_or_default();
    let mut restored = 0u32;
    let mut errors = Vec::new();

    for entry in manifest.entries.iter().rev() {
        match entry {
            JournalEntry::RenamedFolder { from, to } => {
                let p_to = Path::new(to);
                let p_from = Path::new(from);
                if p_to.exists() && !p_from.exists() {
                    match retry_fs(|| fs::rename(p_to, p_from)) {
                        Ok(()) => restored += 1,
                        Err(e) => errors.push(format!("Restore folder {to} -> {from}: {e}")),
                    }
                }
            }
            JournalEntry::RenamedFile { from, to } => {
                let p_to = Path::new(to);
                let p_from = Path::new(from);
                if p_to.exists() && !p_from.exists() {
                    match retry_fs(|| fs::rename(p_to, p_from)) {
                        Ok(()) => {
                            if !dbp.is_empty() {
                                let _ = db::sync_track_rename(&dbp, to, from);
                            }
                            restored += 1;
                        }
                        Err(e) => errors.push(format!("Restore rename {to} -> {from}: {e}")),
                    }
                }
            }
            JournalEntry::CreatedFile { path } => {
                let p = Path::new(path);
                if p.exists() {
                    match retry_fs(|| fs::remove_file(p)) {
                        Ok(()) => restored += 1,
                        Err(e) => errors.push(format!("Remove created file {path}: {e}")),
                    }
                }
            }
            JournalEntry::TrackMetadataSnapshot {
                path,
                tags,
                cover_changed,
                cover_blob_rel,
                cover_mime,
                lyrics_changed,
                embedded_lyrics,
            } => {
                let opath = Path::new(path);
                if !opath.exists() {
                    continue;
                }
                let cov_bytes = cover_blob_rel
                    .as_ref()
                    .and_then(|rel| fs::read(session_dir.join(rel)).ok());
                let cov_ref = cov_bytes
                    .as_deref()
                    .map(|b| (b, cover_mime.as_deref().unwrap_or("image/jpeg")));
                match restore_track_snapshot(
                    opath,
                    tags,
                    *cover_changed,
                    cov_ref,
                    *lyrics_changed,
                    Some(embedded_lyrics.as_str()),
                ) {
                    Ok(()) => {
                        if !dbp.is_empty() {
                            let y = tags.year.chars().take(4).collect::<String>().parse::<i32>().ok();
                            let tn = tags.track.split('/').next().and_then(|s| s.trim().parse::<i32>().ok());
                            let _ = db::sync_track_metadata(
                                &dbp, path, &tags.title, &tags.artist, &tags.album, &tags.genre, y, tn,
                            );
                        }
                        restored += 1;
                    }
                    Err(e) => errors.push(format!("Restore metadata {path}: {e}")),
                }
            }
            JournalEntry::BackupFile { original, backup_rel } => {
                let bpath = session_dir.join(backup_rel);
                let opath = Path::new(original);
                if bpath.exists() {
                    match retry_fs(|| fs::copy(&bpath, opath)) {
                        Ok(_) => {
                            if !dbp.is_empty() && crate::tags::is_supported_audio(opath) {
                                let t = crate::tags::read_track(opath);
                                let y = t.tags.year.chars().take(4).collect::<String>().parse::<i32>().ok();
                                let tn = t.tags.track.split('/').next().and_then(|s| s.trim().parse::<i32>().ok());
                                let _ = db::sync_track_metadata(
                                    &dbp, original, &t.tags.title, &t.tags.artist,
                                    &t.tags.album, &t.tags.genre, y, tn,
                                );
                            }
                            restored += 1;
                        }
                        Err(e) => errors.push(format!("Restore backup {original}: {e}")),
                    }
                }
            }
        }
    }

    if errors.is_empty() {
        manifest.rolled_back = true;
        let _ = write_manifest(&session_dir, &manifest);
    }

    Ok(RollbackResult {
        ok: errors.is_empty(),
        restored,
        errors,
    })
}

pub fn delete_session(backup_root: &str, session_id: &str) -> Result<(), String> {
    let dir = PathBuf::from(backup_root).join(session_id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("Failed to delete backup session: {e}"))?;
    }
    Ok(())
}

/// Remove ALL backup sessions (including any crashed/orphaned folders without manifest.json).
pub fn delete_all_sessions(backup_root: &str) -> Result<u32, String> {
    let root = Path::new(backup_root);
    if !root.exists() {
        return Ok(0);
    }
    let mut removed = 0u32;
    let entries = fs::read_dir(root).map_err(|e| format!("Read backups dir: {e}"))?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if fs::remove_dir_all(&p).is_ok() {
                removed += 1;
            }
        } else if fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

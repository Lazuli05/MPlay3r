mod cover;
mod db;
mod journal;
mod matching;
mod tagging_db;
mod tags;

use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Task};
use napi_derive::napi;
use std::collections::HashMap;
use std::path::Path;

#[napi]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[napi]
pub fn scan_paths(paths: Vec<String>) -> Vec<tags::ScannedFolder> {
    tags::scan_paths(&paths)
}

#[napi]
pub fn discover_folders(paths: Vec<String>) -> Vec<tags::FolderFileList> {
    tags::discover_folders(&paths)
}

#[napi]
pub fn scan_folder_entries(entries: Vec<tags::FolderFileList>) -> Vec<tags::ScannedFolder> {
    tags::scan_folder_entries(&entries)
}

#[napi]
pub fn read_track_file(path: String) -> tags::ScannedTrack {
    tags::read_track(Path::new(&path))
}

#[napi(object)]
pub struct CoverPayload {
    pub data: Buffer,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

#[napi]
pub fn extract_cover(path: String) -> Option<CoverPayload> {
    let (data, mime) = tags::extract_embedded_cover(Path::new(&path))?;
    let (w, h) = cover::probe_dimensions(&data).unwrap_or((0, 0));
    Some(CoverPayload {
        data: Buffer::from(data),
        mime,
        width: w,
        height: h,
    })
}

#[napi]
pub fn probe_image_dimensions(raw: Buffer) -> Option<cover::ImageDimensions> {
    let (width, height) = cover::probe_dimensions(&raw)?;
    Some(cover::ImageDimensions { width, height })
}

#[napi]
pub fn normalize_cover_bytes(raw: Buffer, allow_small: Option<bool>) -> Option<CoverPayload> {
    let norm = cover::normalize_cover(&raw, 1200, 200, 4 * 1024 * 1024, allow_small.unwrap_or(false))?;
    Some(CoverPayload {
        data: Buffer::from(norm.data),
        mime: norm.mime,
        width: norm.width,
        height: norm.height,
    })
}

/// Perceptually compare a track's existing embedded cover against a proposed cover file on disk.
/// Returns similarity (0..1), whether it's the same artwork (>=0.90), and true resolutions.
#[napi]
pub fn compare_track_to_cover(
    track_path: String,
    proposed_cover_path: String,
) -> Option<cover::CoverCompareResult> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let (existing_bytes, _) = tags::extract_embedded_cover(Path::new(&track_path))?;
        let proposed_bytes = std::fs::read(&proposed_cover_path).ok()?;
        cover::compare_images(&existing_bytes, &proposed_bytes)
    }))
    .ok()
    .flatten()
}

#[napi]
pub fn norm_text(s: String) -> String {
    matching::norm(&s)
}

#[napi]
pub fn text_similarity(a: String, b: String) -> f64 {
    matching::sim(&a, &b)
}

#[napi]
pub fn score_song_match(
    title: String,
    artist: String,
    duration: f64,
    cand_title: String,
    cand_artist: String,
    cand_duration: f64,
    allow_swap: bool,
) -> f64 {
    matching::score_song(
        &title,
        &artist,
        duration,
        &cand_title,
        &cand_artist,
        cand_duration,
        allow_swap,
    )
}

#[napi]
pub fn score_album_track_match(
    title: String,
    artist: String,
    number: Option<u32>,
    duration: f64,
    generic: bool,
    r_title: String,
    r_artist: String,
    r_number: u32,
    r_duration: f64,
    disc: Option<u32>,
    r_disc: u32,
) -> f64 {
    matching::score_album_track(
        &title, &artist, number, duration, generic, &r_title, &r_artist, r_number, r_duration, disc, r_disc,
    )
}

#[napi(object)]
pub struct AssignmentPair {
    pub local_idx: u32,
    pub release_idx: u32,
    pub score: f64,
}

#[napi]
pub fn assign_tracks(scores: Vec<Vec<f64>>, floor: f64) -> Vec<AssignmentPair> {
    let mut pairs: Vec<AssignmentPair> = matching::hungarian_assign(&scores, floor)
        .into_iter()
        .map(|(li, (ri, sc))| AssignmentPair {
            local_idx: li as u32,
            release_idx: ri as u32,
            score: sc,
        })
        .collect();
    pairs.sort_by_key(|p| p.local_idx);
    pairs
}

#[napi]
pub fn is_generic_name(name: String) -> bool {
    matching::is_generic(&name)
}

#[napi]
pub fn is_mixed_folder_name(name: String) -> bool {
    matching::is_mixed_folder_name(&name)
}

#[napi]
pub fn has_remaster_hint(text: String) -> bool {
    matching::has_remaster_hint(&text)
}

#[napi]
pub fn render_file_name(
    template: String,
    title: String,
    artist: String,
    album: String,
    album_artist: String,
    track: String,
    disc: String,
    disc_total: String,
    year: String,
    genre: String,
    ext: String,
    folder: String,
) -> String {
    let stem = matching::render_file_template(
        &template,
        &title,
        &artist,
        &album,
        &album_artist,
        &track,
        &disc,
        &disc_total,
        &year,
        &genre,
    );
    if stem.is_empty() {
        return String::new();
    }
    let clean_ext = ext.trim_start_matches('.').to_lowercase();
    let full = format!("{stem}.{clean_ext}");
    matching::cap_name(Path::new(&folder), &full, false)
}

#[napi]
pub fn render_folder_name(
    template: String,
    artist: String,
    album: String,
    year: String,
    parent_folder: String,
) -> String {
    let raw = matching::render_file_template(
        &template,
        "",
        &artist,
        &album,
        &artist,
        "",
        "",
        "",
        &year,
        "",
    );
    if raw.is_empty() {
        return String::new();
    }
    matching::cap_name(Path::new(&parent_folder), &raw, true)
}

#[napi]
pub fn detect_db_library_roots(db_path: String) -> napi::Result<Vec<String>> {
    db::read_library_roots(&db_path).map_err(napi::Error::from_reason)
}

#[napi]
pub fn apply_folder_plan(req: journal::ApplyRequest) -> napi::Result<journal::ApplyResult> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| journal::apply_plan(req)))
        .map_err(|_| napi::Error::from_reason("Internal Rust panic caught during apply"))?
        .map_err(napi::Error::from_reason)
}

pub struct ApplyPlanTask {
    req: journal::ApplyRequest,
}

#[napi]
impl Task for ApplyPlanTask {
    type Output = journal::ApplyResult;
    type JsValue = journal::ApplyResult;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let req = self.req.clone();
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| journal::apply_plan(req)))
            .map_err(|_| napi::Error::from_reason("Internal Rust panic caught during async apply"))?
            .map_err(napi::Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output)
    }
}

/// Non-blocking multithreaded libuv worker-pool apply (panic-safe & zero full-audio copies!).
#[napi]
pub fn apply_folder_plan_async(req: journal::ApplyRequest) -> AsyncTask<ApplyPlanTask> {
    AsyncTask::new(ApplyPlanTask { req })
}

#[napi]
pub fn load_tagging_db(root_dir: String) -> napi::Result<HashMap<String, tagging_db::TaggingRecord>> {
    tagging_db::load_all_records(&root_dir).map_err(napi::Error::from_reason)
}

#[napi]
pub fn upsert_tagging_db(root_dir: String, records: Vec<tagging_db::TaggingRecord>) -> napi::Result<u32> {
    tagging_db::upsert_records(&root_dir, &records).map_err(napi::Error::from_reason)
}

#[napi]
pub fn rename_tagging_db_entry(root_dir: String, old_rel: String, new_rel: String) -> napi::Result<()> {
    tagging_db::rename_record(&root_dir, &old_rel, &new_rel).map_err(napi::Error::from_reason)
}

#[napi]
pub fn clear_tagging_db(root_dir: String) -> napi::Result<()> {
    tagging_db::clear_root_db(&root_dir).map_err(napi::Error::from_reason)
}

#[napi]
pub fn list_backup_sessions(backup_root: String) -> Vec<journal::BackupSessionSummary> {
    journal::list_sessions(&backup_root)
}

#[napi]
pub fn rollback_backup_session(
    backup_root: String,
    session_id: String,
    db_path: Option<String>,
) -> napi::Result<journal::RollbackResult> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        journal::rollback_session(&backup_root, &session_id, db_path)
    }))
    .map_err(|_| napi::Error::from_reason("Internal Rust panic caught during rollback"))?
    .map_err(napi::Error::from_reason)
}

#[napi]
pub fn delete_backup_session(backup_root: String, session_id: String) -> napi::Result<()> {
    journal::delete_session(&backup_root, &session_id).map_err(napi::Error::from_reason)
}

#[napi]
pub fn delete_all_backup_sessions(backup_root: String) -> napi::Result<u32> {
    journal::delete_all_sessions(&backup_root).map_err(napi::Error::from_reason)
}

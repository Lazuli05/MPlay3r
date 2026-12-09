use crate::cover::probe_dimensions;
use crate::matching::{extract_file_hints, extract_folder_hints, has_remaster_hint, FileHints, FolderHints};
use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::{Accessor, ItemKey};
use lofty::probe::Probe;
use lofty::tag::{ItemValue, Tag, TagExt, TagItem};
use napi_derive::napi;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

pub const SUPPORTED_EXTS: &[&str] = &[
    "mp3", "flac", "m4a", "mp4", "ogg", "opus", "wav", "aiff", "aif", "wv", "ape",
];

pub fn is_supported_audio(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    if name.starts_with(".~") || name.starts_with("._") {
        return false;
    }
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| SUPPORTED_EXTS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn is_synced_lyrics(text: &str) -> bool {
    // Look for LRC timestamps like [00:12.34] or [01:23]
    text.lines().any(|line| {
        let s = line.trim();
        s.starts_with('[')
            && s.len() >= 7
            && s.as_bytes()[1].is_ascii_digit()
            && s.as_bytes()[2].is_ascii_digit()
            && s.as_bytes()[3] == b':'
            && s.as_bytes()[4].is_ascii_digit()
            && s.as_bytes()[5].is_ascii_digit()
    })
}

#[napi(object)]
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TagFields {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track: String,
    pub track_total: String,
    pub disc: String,
    pub disc_total: String,
    pub year: String,
    pub original_year: String,
    pub genre: String,
    pub bpm: String,
    pub label: String,
    pub isrc: String,
    pub comment: String,
    pub mood: String,
    pub mb_track_id: String,
    pub mb_album_id: String,
    pub mb_release_group_id: String,
}

#[napi(object)]
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ScannedTrack {
    pub path: String,
    pub file_name: String,
    pub folder: String,
    pub ext: String,
    pub format: String,
    pub file_size: f64,
    pub duration: f64,
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
    pub bit_depth: Option<u32>,
    pub tags: TagFields,
    pub has_cover: bool,
    pub cover_width: u32,
    pub cover_height: u32,
    pub cover_mime: String,
    pub cover_bytes: u32,
    pub has_lrc: bool,
    pub lrc_synced: bool,
    pub lrc_path: String,
    pub embedded_lyrics: String,
    pub embedded_lyrics_synced: bool,
    pub file_hints: FileHints,
    pub looks_remaster: bool,
    pub error: String,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct ScannedFolder {
    pub folder: String,
    pub folder_name: String,
    pub hints: FolderHints,
    pub local_cover_path: Option<String>,
    pub tracks: Vec<ScannedTrack>,
}

fn get_item_str(tag: &Tag, key: &ItemKey) -> String {
    tag.get_string(key).unwrap_or("").trim().to_string()
}

fn get_genres_joined(tag: &Tag) -> String {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in tag.get_items(&ItemKey::Genre) {
        if let ItemValue::Text(s) = item.value() {
            for part in s.split(|c| c == ';' || c == '\0') {
                let clean = part.trim();
                if !clean.is_empty() && seen.insert(clean.to_lowercase()) {
                    out.push(clean.to_string());
                }
            }
        }
    }
    if out.is_empty() {
        if let Some(g) = tag.genre() {
            for part in g.split(';') {
                let clean = part.trim();
                if !clean.is_empty() && seen.insert(clean.to_lowercase()) {
                    out.push(clean.to_string());
                }
            }
        }
    }
    out.join("; ")
}

fn leading_year(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.len() >= 4 && trimmed.chars().take(4).all(|c| c.is_ascii_digit()) {
        trimmed.chars().take(4).collect()
    } else {
        trimmed.to_string()
    }
}

fn format_name(ext: &str) -> String {
    match ext.to_lowercase().as_str() {
        "mp3" => "MP3",
        "flac" => "FLAC",
        "m4a" | "mp4" => "M4A",
        "ogg" => "OGG",
        "opus" => "OPUS",
        "wav" => "WAV",
        "aiff" | "aif" => "AIFF",
        "wv" => "WV",
        "ape" => "APE",
        other => return other.to_uppercase(),
    }
    .to_string()
}

pub fn read_track(path: &Path) -> ScannedTrack {
    let path_str = path.to_string_lossy().to_string();
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let folder = path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let file_size = std::fs::metadata(path).map(|m| m.len() as f64).unwrap_or(0.0);
    let file_hints = extract_file_hints(path);

    let lrc_candidate = path.with_extension("lrc");
    let (has_lrc, lrc_synced, lrc_path) = if lrc_candidate.is_file() {
        let text = std::fs::read_to_string(&lrc_candidate).unwrap_or_default();
        (
            true,
            is_synced_lyrics(&text),
            lrc_candidate.to_string_lossy().to_string(),
        )
    } else {
        (false, false, String::new())
    };

    let make_err = |msg: String| ScannedTrack {
        path: path_str.clone(),
        file_name: file_name.clone(),
        folder: folder.clone(),
        ext: ext.clone(),
        format: format_name(&ext),
        file_size,
        duration: 0.0,
        bitrate_kbps: 0,
        sample_rate: 0,
        bit_depth: None,
        tags: TagFields::default(),
        has_cover: false,
        cover_width: 0,
        cover_height: 0,
        cover_mime: String::new(),
        cover_bytes: 0,
        has_lrc,
        lrc_synced,
        lrc_path: lrc_path.clone(),
        embedded_lyrics: String::new(),
        embedded_lyrics_synced: false,
        file_hints: file_hints.clone(),
        looks_remaster: false,
        error: msg,
    };

    let tagged_file = match Probe::open(path).and_then(|p| p.read()) {
        Ok(f) => f,
        Err(e) => return make_err(format!("Failed to read audio: {e}")),
    };

    let props = tagged_file.properties();
    let duration = props.duration().as_secs_f64();
    let bitrate_kbps = props.audio_bitrate().unwrap_or(0);
    let sample_rate = props.sample_rate().unwrap_or(0);
    let bit_depth = props.bit_depth().map(|b| b as u32);

    let mut fields = TagFields::default();
    let mut has_cover = false;
    let mut cover_width = 0u32;
    let mut cover_height = 0u32;
    let mut cover_mime = String::new();
    let mut cover_bytes = 0u32;
    let mut embedded_lyrics = String::new();

    if let Some(tag) = tagged_file.primary_tag().or_else(|| tagged_file.first_tag()) {
        fields.title = tag.title().map(|s| s.trim().to_string()).unwrap_or_default();
        fields.artist = tag.artist().map(|s| s.trim().to_string()).unwrap_or_default();
        fields.album = tag.album().map(|s| s.trim().to_string()).unwrap_or_default();
        fields.album_artist = get_item_str(tag, &ItemKey::AlbumArtist);
        fields.track = tag.track().map(|n| n.to_string()).unwrap_or_default();
        fields.track_total = tag.track_total().map(|n| n.to_string()).unwrap_or_default();
        fields.disc = tag.disk().map(|n| n.to_string()).unwrap_or_default();
        fields.disc_total = tag.disk_total().map(|n| n.to_string()).unwrap_or_default();

        let rec_date = get_item_str(tag, &ItemKey::RecordingDate);
        let rel_date = get_item_str(tag, &ItemKey::ReleaseDate);
        let year_str = if let Some(y) = tag.year() {
            y.to_string()
        } else if !rec_date.is_empty() {
            leading_year(&rec_date)
        } else {
            leading_year(&rel_date)
        };
        fields.year = year_str;

        let orig = get_item_str(tag, &ItemKey::OriginalReleaseDate);
        fields.original_year = leading_year(&orig);
        fields.genre = get_genres_joined(tag);
        fields.bpm = get_item_str(tag, &ItemKey::Bpm);
        if fields.bpm.is_empty() {
            fields.bpm = get_item_str(tag, &ItemKey::IntegerBpm);
        }
        fields.label = get_item_str(tag, &ItemKey::Label);
        fields.isrc = get_item_str(tag, &ItemKey::Isrc);
        fields.comment = tag.comment().map(|s| s.trim().to_string()).unwrap_or_default();
        fields.mood = get_item_str(tag, &ItemKey::Mood);
        fields.mb_track_id = get_item_str(tag, &ItemKey::MusicBrainzRecordingId);
        fields.mb_album_id = get_item_str(tag, &ItemKey::MusicBrainzReleaseId);
        fields.mb_release_group_id = get_item_str(tag, &ItemKey::MusicBrainzReleaseGroupId);

        embedded_lyrics = get_item_str(tag, &ItemKey::Lyrics);

        let pic = tag
            .pictures()
            .iter()
            .find(|p| p.pic_type() == PictureType::CoverFront)
            .or_else(|| tag.pictures().first());
        if let Some(p) = pic {
            has_cover = true;
            cover_bytes = p.data().len() as u32;
            cover_mime = p
                .mime_type()
                .map(|m| m.as_str().to_string())
                .unwrap_or_else(|| "image/jpeg".to_string());
            if let Some((w, h)) = probe_dimensions(p.data()) {
                cover_width = w;
                cover_height = h;
            }
        }
    }

    let looks_remaster = has_remaster_hint(&fields.album)
        || has_remaster_hint(&fields.title)
        || has_remaster_hint(&file_name);
    let embedded_lyrics_synced = is_synced_lyrics(&embedded_lyrics);

    ScannedTrack {
        path: path_str,
        file_name,
        folder,
        ext: ext.clone(),
        format: format_name(&ext),
        file_size,
        duration,
        bitrate_kbps,
        sample_rate,
        bit_depth,
        tags: fields,
        has_cover,
        cover_width,
        cover_height,
        cover_mime,
        cover_bytes,
        has_lrc,
        lrc_synced,
        lrc_path,
        embedded_lyrics,
        embedded_lyrics_synced,
        file_hints,
        looks_remaster,
        error: String::new(),
    }
}

pub fn extract_embedded_cover(path: &Path) -> Option<(Vec<u8>, String)> {
    let tagged_file = Probe::open(path).ok()?.read().ok()?;
    let tag = tagged_file.primary_tag().or_else(|| tagged_file.first_tag())?;
    let pic = tag
        .pictures()
        .iter()
        .find(|p| p.pic_type() == PictureType::CoverFront)
        .or_else(|| tag.pictures().first())?;
    let mime = pic
        .mime_type()
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "image/jpeg".to_string());
    Some((pic.data().to_vec(), mime))
}

fn find_local_cover(folder: &Path) -> Option<String> {
    const NAMES: &[&str] = &["cover", "folder", "front", "album", "albumart", "artwork"];
    let entries = std::fs::read_dir(folder).ok()?;
    let mut exact: Vec<(usize, PathBuf)> = Vec::new();
    let mut partial: Vec<PathBuf> = Vec::new();
    let mut all_images: Vec<PathBuf> = Vec::new();

    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
            continue;
        }
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        if stem.starts_with('.') {
            continue;
        }
        all_images.push(p.clone());
        if let Some(pos) = NAMES.iter().position(|&n| n == stem) {
            exact.push((pos, p));
        } else if stem.contains("cover") || stem.contains("front") {
            partial.push(p);
        }
    }
    if !exact.is_empty() {
        exact.sort_by_key(|(pos, _)| *pos);
        return exact.into_iter().next().map(|(_, p)| p.to_string_lossy().to_string());
    }
    if !partial.is_empty() {
        partial.sort();
        return partial.into_iter().next().map(|p| p.to_string_lossy().to_string());
    }
    // Only fall back to an arbitrarily-named image (e.g. "AlbumName.jpeg") if it's the sole image in the folder
    if all_images.len() == 1 {
        return Some(all_images[0].to_string_lossy().to_string());
    }
    None
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct FolderFileList {
    pub folder: String,
    pub files: Vec<String>,
}

pub fn discover_folders(inputs: &[String]) -> Vec<FolderFileList> {
    let mut seen = HashSet::new();
    let mut by_folder: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for raw in inputs {
        let p = PathBuf::from(raw);
        if p.is_file() {
            if is_supported_audio(&p) {
                let key = p.to_string_lossy().to_lowercase();
                if seen.insert(key) {
                    let folder = p.parent().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
                    by_folder.entry(folder).or_default().push(p.to_string_lossy().to_string());
                }
            }
        } else if p.is_dir() {
            for entry in WalkDir::new(&p).into_iter().flatten() {
                let ep = entry.path();
                if ep.is_file() && is_supported_audio(ep) {
                    let key = ep.to_string_lossy().to_lowercase();
                    if seen.insert(key) {
                        let folder = ep.parent().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
                        by_folder.entry(folder).or_default().push(ep.to_string_lossy().to_string());
                    }
                }
            }
        }
    }

    by_folder
        .into_iter()
        .map(|(folder, files)| FolderFileList { folder, files })
        .collect()
}

pub fn scan_folder_entries(entries: &[FolderFileList]) -> Vec<ScannedFolder> {
    let all_files: Vec<PathBuf> = entries
        .iter()
        .flat_map(|e| e.files.iter().map(PathBuf::from))
        .collect();

    let tracks: Vec<ScannedTrack> = all_files.par_iter().map(|p| read_track(p)).collect();

    let mut by_folder: BTreeMap<String, Vec<ScannedTrack>> = BTreeMap::new();
    for t in tracks {
        by_folder.entry(t.folder.clone()).or_default().push(t);
    }

    by_folder
        .into_iter()
        .map(|(folder, mut trs)| {
            trs.sort_by(|a, b| {
                let da = a.tags.disc.parse::<u32>().unwrap_or(1);
                let db = b.tags.disc.parse::<u32>().unwrap_or(1);
                let ta = a.tags.track.parse::<u32>().unwrap_or(999);
                let tb = b.tags.track.parse::<u32>().unwrap_or(999);
                (da, ta, a.file_name.to_lowercase()).cmp(&(db, tb, b.file_name.to_lowercase()))
            });
            let fp = Path::new(&folder);
            let folder_name = fp
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&folder)
                .to_string();
            ScannedFolder {
                hints: extract_folder_hints(fp),
                local_cover_path: find_local_cover(fp),
                folder,
                folder_name,
                tracks: trs,
            }
        })
        .collect()
}

pub fn scan_paths(inputs: &[String]) -> Vec<ScannedFolder> {
    let entries = discover_folders(inputs);
    scan_folder_entries(&entries)
}

fn set_or_remove(tag: &mut Tag, key: ItemKey, value: &str) {
    tag.remove_key(&key);
    let v = value.trim();
    if !v.is_empty() {
        tag.insert(TagItem::new(key, ItemValue::Text(v.to_string())));
    }
}

fn parse_u32_prefix(s: &str) -> Option<u32> {
    let digits: String = s.trim().chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

pub fn write_track_changes(
    path: &Path,
    fields: &TagFields,
    changed_keys: &HashSet<String>,
    cover: Option<(&[u8], &str)>,
    embedded_lyrics: Option<&str>,
) -> Result<(), String> {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        write_track_changes_inner(path, fields, changed_keys, cover, embedded_lyrics, false)
    }));
    match res {
        Ok(r) => r,
        Err(payload) => {
            let msg = payload
                .downcast_ref::<&str>()
                .copied()
                .or_else(|| payload.downcast_ref::<String>().map(|s| s.as_str()))
                .unwrap_or("unknown internal panic");
            Err(format!("Tag writer caught internal panic: {msg}"))
        }
    }
}

/// Restore a track from a lightweight MetadataSnapshot during Undo/Rollback.
pub fn restore_track_snapshot(
    path: &Path,
    fields: &TagFields,
    cover_changed: bool,
    orig_cover: Option<(&[u8], &str)>,
    lyrics_changed: bool,
    orig_lyrics: Option<&str>,
) -> Result<(), String> {
    let all_keys: HashSet<String> = [
        "title", "artist", "album", "albumArtist", "track", "trackTotal", "disc", "discTotal",
        "year", "originalYear", "genre", "bpm", "label", "isrc", "comment", "mood",
        "mbTrackId", "mbAlbumId", "mbReleaseGroupId",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let remove_cover = cover_changed && orig_cover.is_none();
        let lyr_arg = if lyrics_changed { Some(orig_lyrics.unwrap_or("")) } else { None };
        write_track_changes_inner(path, fields, &all_keys, orig_cover, lyr_arg, remove_cover)
    }));
    match res {
        Ok(r) => r,
        Err(payload) => {
            let msg = payload
                .downcast_ref::<&str>()
                .copied()
                .or_else(|| payload.downcast_ref::<String>().map(|s| s.as_str()))
                .unwrap_or("unknown internal panic");
            Err(format!("Rollback writer caught internal panic: {msg}"))
        }
    }
}

fn write_track_changes_inner(
    path: &Path,
    fields: &TagFields,
    changed_keys: &HashSet<String>,
    cover: Option<(&[u8], &str)>,
    embedded_lyrics: Option<&str>,
    remove_cover: bool,
) -> Result<(), String> {
    let mut tagged_file = Probe::open(path)
        .and_then(|p| p.read())
        .map_err(|e| format!("Open failed: {e}"))?;

    // Always write ONLY the primary modern tag (ID3v2 / VorbisComments / MP4 Ilst / etc.).
    // Never save legacy ID3v1 — lofty 0.22 panics on UTF-8 byte-30 boundaries in ID3v1!
    let tag_type = tagged_file.primary_tag_type();
    if tagged_file.tag(tag_type).is_none() {
        let mut fresh = Tag::new(tag_type);
        if let Some(existing) = tagged_file.first_tag() {
            for item in existing.items() {
                fresh.insert(item.clone());
            }
            for pic in existing.pictures() {
                fresh.push_picture(pic.clone());
            }
        }
        tagged_file.insert_tag(fresh);
    }
    let tag = tagged_file
        .tag_mut(tag_type)
        .ok_or_else(|| "Could not initialize primary tag container".to_string())?;

    for key in changed_keys {
        match key.as_str() {
            "title" => {
                if fields.title.trim().is_empty() {
                    tag.remove_title();
                } else {
                    tag.set_title(fields.title.trim().to_string());
                }
            }
            "artist" => {
                if fields.artist.trim().is_empty() {
                    tag.remove_artist();
                } else {
                    tag.set_artist(fields.artist.trim().to_string());
                }
            }
            "album" => {
                if fields.album.trim().is_empty() {
                    tag.remove_album();
                } else {
                    tag.set_album(fields.album.trim().to_string());
                }
            }
            "albumArtist" | "album_artist" => {
                set_or_remove(tag, ItemKey::AlbumArtist, &fields.album_artist);
            }
            "track" => {
                if let Some(n) = parse_u32_prefix(&fields.track) {
                    tag.set_track(n);
                } else {
                    tag.remove_track();
                }
            }
            "trackTotal" | "track_total" => {
                if let Some(n) = parse_u32_prefix(&fields.track_total) {
                    tag.set_track_total(n);
                } else {
                    tag.remove_track_total();
                }
            }
            "disc" => {
                if let Some(n) = parse_u32_prefix(&fields.disc) {
                    tag.set_disk(n);
                } else {
                    tag.remove_disk();
                }
            }
            "discTotal" | "disc_total" => {
                if let Some(n) = parse_u32_prefix(&fields.disc_total) {
                    tag.set_disk_total(n);
                } else {
                    tag.remove_disk_total();
                }
            }
            "year" | "date" => {
                let y = leading_year(&fields.year);
                tag.remove_year();
                tag.remove_key(&ItemKey::Year);
                tag.remove_key(&ItemKey::RecordingDate);
                tag.remove_key(&ItemKey::ReleaseDate);
                if let Some(yn) = parse_u32_prefix(&y) {
                    tag.set_year(yn);
                    tag.insert(TagItem::new(ItemKey::RecordingDate, ItemValue::Text(y)));
                }
            }
            "originalYear" | "original_year" => {
                let oy = leading_year(&fields.original_year);
                set_or_remove(tag, ItemKey::OriginalReleaseDate, &oy);
            }
            "genre" => {
                tag.remove_key(&ItemKey::Genre);
                let g = fields.genre.trim();
                if !g.is_empty() {
                    // Preserve clean semicolon-separated multi-value string for universal player/muqdj compatibility
                    tag.set_genre(g.to_string());
                }
            }
            "bpm" => set_or_remove(tag, ItemKey::Bpm, &fields.bpm),
            "label" => set_or_remove(tag, ItemKey::Label, &fields.label),
            "isrc" => set_or_remove(tag, ItemKey::Isrc, &fields.isrc),
            "comment" => {
                if fields.comment.trim().is_empty() {
                    tag.remove_comment();
                } else {
                    tag.set_comment(fields.comment.trim().to_string());
                }
            }
            "mood" => set_or_remove(tag, ItemKey::Mood, &fields.mood),
            "mbTrackId" | "mb_track_id" => {
                set_or_remove(tag, ItemKey::MusicBrainzRecordingId, &fields.mb_track_id);
            }
            "mbAlbumId" | "mb_album_id" => {
                set_or_remove(tag, ItemKey::MusicBrainzReleaseId, &fields.mb_album_id);
            }
            "mbReleaseGroupId" | "mb_release_group_id" => {
                set_or_remove(tag, ItemKey::MusicBrainzReleaseGroupId, &fields.mb_release_group_id);
            }
            _ => {}
        }
    }

    if let Some((img_bytes, mime_str)) = cover {
        let mime = if mime_str.contains("png") {
            MimeType::Png
        } else {
            MimeType::Jpeg
        };
        let pic = Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, img_bytes.to_vec());
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(pic);
    } else if remove_cover {
        tag.remove_picture_type(PictureType::CoverFront);
    }

    if let Some(lyr) = embedded_lyrics {
        set_or_remove(tag, ItemKey::Lyrics, lyr);
    }

    // Save ONLY the primary tag directly to disk (avoids lofty ID3v1 UTF-8 truncation panic!).
    tag.save_to_path(path, WriteOptions::default())
        .map_err(|e| format!("Save failed: {e}"))?;

    Ok(())
}

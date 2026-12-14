//! SQLite storage (`music.db`) for MPlay3r DJ.
//!
//! Compatible with `tagger/engine/src/db.rs`: shares `libraries` and `tracks`
//! tables, uses WAL mode + 10 s busy_timeout + short transactions, and compares
//! paths case-insensitively with `\` separators on Windows.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};

use crate::dsp::{blob_to_vector, vector_to_blob, DspResult, ANALYSIS_VERSION, TEMPO_BPM, TEMPO_CONFIDENCE};

pub const SCHEMA_VERSION: i32 = 1;

pub fn norm_path(p: &str) -> String {
    let s = p.replace('/', "\\");
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

pub fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

#[derive(Debug, Clone)]
pub struct TrackInput {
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

#[derive(Debug, Clone)]
pub struct FeatureRecord {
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
    pub vector: Option<Vec<f32>>,
    pub error: Option<String>,
}

pub enum AnalysisOutcome {
    Ok(DspResult),
    Err(String),
}

pub fn open_conn(db_path: &str) -> Result<Connection, String> {
    if let Some(parent) = Path::new(db_path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create db directory: {e}"))?;
        }
    }
    let conn = Connection::open(db_path).map_err(|e| format!("failed to open music.db: {e}"))?;
    conn.busy_timeout(Duration::from_secs(10))
        .map_err(|e| format!("busy_timeout failed: {e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )
    .map_err(|e| format!("pragma setup failed: {e}"))?;
    Ok(conn)
}

/// Opens or creates `music.db` and runs incremental `PRAGMA user_version` migrations.
pub fn open_and_migrate(db_path: &str) -> Result<(), String> {
    let mut conn = open_conn(db_path)?;
    let ver: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| format!("read user_version failed: {e}"))?;

    if ver < 1 {
        migrate_to_v1(&mut conn)?;
    }
    Ok(())
}

fn existing_columns(conn: &Connection, table: &str) -> Result<HashSet<String>, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| format!("table_info({table}) failed: {e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| format!("table_info query failed: {e}"))?;
    let mut cols = HashSet::new();
    for c in rows.flatten() {
        cols.insert(c.to_lowercase());
    }
    Ok(cols)
}

fn migrate_to_v1(conn: &mut Connection) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("migration tx failed: {e}"))?;

    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS libraries (
           id    INTEGER PRIMARY KEY,
           root  TEXT NOT NULL UNIQUE
         );

         CREATE TABLE IF NOT EXISTS tracks (
           id            INTEGER PRIMARY KEY,
           path          TEXT NOT NULL UNIQUE,
           title         TEXT,
           artist        TEXT,
           album         TEXT,
           album_artist  TEXT,
           genre         TEXT,
           year          INTEGER,
           track_no      INTEGER,
           disc_no       INTEGER,
           duration      REAL,
           file_size     INTEGER,
           file_mtime    REAL
         );

         CREATE TABLE IF NOT EXISTS dj_features (
           track_id        INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
           version         INTEGER NOT NULL,
           analysed_at     REAL NOT NULL,
           file_size       INTEGER NOT NULL,
           file_mtime      REAL NOT NULL,
           error           TEXT,
           bpm             REAL,
           bpm_confidence  REAL,
           key             INTEGER,
           mode            INTEGER,
           key_confidence  REAL,
           loudness        REAL,
           loudness_range  REAL,
           energy          REAL,
           danceability    REAL,
           vector          BLOB
         );

         CREATE TABLE IF NOT EXISTS dj_history (
           id         INTEGER PRIMARY KEY,
           track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
           played_at  REAL NOT NULL,
           source     TEXT NOT NULL,
           skipped    INTEGER NOT NULL DEFAULT 0,
           seed       TEXT
         );
         CREATE INDEX IF NOT EXISTS dj_history_played ON dj_history(played_at);",
    )
    .map_err(|e| format!("create schema v1 failed: {e}"))?;

    // If `tracks` already existed (e.g. created by the tagger), ensure all expected columns exist.
    let cols = existing_columns(&tx, "tracks")?;
    let required: &[(&str, &str)] = &[
        ("title", "TEXT"),
        ("artist", "TEXT"),
        ("album", "TEXT"),
        ("album_artist", "TEXT"),
        ("genre", "TEXT"),
        ("year", "INTEGER"),
        ("track_no", "INTEGER"),
        ("disc_no", "INTEGER"),
        ("duration", "REAL"),
        ("file_size", "INTEGER"),
        ("file_mtime", "REAL"),
    ];
    for &(col, ty) in required {
        if !cols.contains(col) {
            tx.execute(&format!("ALTER TABLE tracks ADD COLUMN {col} {ty}"), [])
                .map_err(|e| format!("alter tracks add {col} failed: {e}"))?;
        }
    }

    tx.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
        .map_err(|e| format!("set user_version failed: {e}"))?;

    tx.commit()
        .map_err(|e| format!("migration commit failed: {e}"))?;
    Ok(())
}

/// Upserts tracks by path, removes deleted paths, and syncs `libraries` in one transaction.
pub fn sync_tracks(db_path: &str, tracks: &[TrackInput], roots: &[String]) -> Result<(), String> {
    let mut conn = open_conn(db_path)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("sync_tracks tx failed: {e}"))?;

    // Sync libraries table while preserving existing ids when roots match
    {
        let mut existing_roots: Vec<(i64, String)> = Vec::new();
        {
            let mut stmt = tx
                .prepare("SELECT id, root FROM libraries")
                .map_err(|e| format!("select libraries failed: {e}"))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| format!("query libraries failed: {e}"))?;
            for row in rows.flatten() {
                existing_roots.push(row);
            }
        }
        let wanted_norm: HashSet<String> = roots.iter().map(|r| norm_path(r)).collect();
        let existing_norm: HashSet<String> = existing_roots.iter().map(|(_, r)| norm_path(r)).collect();

        for (id, r) in &existing_roots {
            if !wanted_norm.contains(&norm_path(r)) {
                tx.execute("DELETE FROM libraries WHERE id = ?1", params![id])
                    .map_err(|e| format!("delete library failed: {e}"))?;
            }
        }
        for r in roots {
            if !existing_norm.contains(&norm_path(r)) {
                tx.execute("INSERT OR IGNORE INTO libraries(root) VALUES (?1)", params![r])
                    .map_err(|e| format!("insert library failed: {e}"))?;
            }
        }
    }

    // Load existing tracks keyed by normalized path
    let mut existing: HashMap<String, (i64, String)> = HashMap::new();
    {
        let mut stmt = tx
            .prepare("SELECT id, path FROM tracks")
            .map_err(|e| format!("select tracks failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| format!("query tracks failed: {e}"))?;
        for row in rows.flatten() {
            existing.insert(norm_path(&row.1), row);
        }
    }

    let mut seen_norm: HashSet<String> = HashSet::with_capacity(tracks.len());
    {
        let mut update_stmt = tx
            .prepare_cached(
                "UPDATE tracks
                 SET path=?1, title=?2, artist=?3, album=?4, album_artist=?5,
                     genre=?6, year=?7, track_no=?8, disc_no=?9, duration=?10,
                     file_size=?11, file_mtime=?12
                 WHERE id=?13",
            )
            .map_err(|e| format!("prepare update failed: {e}"))?;
        let mut insert_stmt = tx
            .prepare_cached(
                "INSERT INTO tracks
                 (path, title, artist, album, album_artist, genre, year, track_no, disc_no, duration, file_size, file_mtime)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            )
            .map_err(|e| format!("prepare insert failed: {e}"))?;

        for t in tracks {
            let np = norm_path(&t.path);
            if !seen_norm.insert(np.clone()) {
                continue;
            }
            if let Some(&(id, _)) = existing.get(&np) {
                update_stmt
                    .execute(params![
                        t.path,
                        t.title,
                        t.artist,
                        t.album,
                        t.album_artist,
                        t.genre,
                        t.year,
                        t.track_no,
                        t.disc_no,
                        t.duration,
                        t.file_size,
                        t.file_mtime,
                        id
                    ])
                    .map_err(|e| format!("update track failed: {e}"))?;
            } else {
                insert_stmt
                    .execute(params![
                        t.path,
                        t.title,
                        t.artist,
                        t.album,
                        t.album_artist,
                        t.genre,
                        t.year,
                        t.track_no,
                        t.disc_no,
                        t.duration,
                        t.file_size,
                        t.file_mtime
                    ])
                    .map_err(|e| format!("insert track failed: {e}"))?;
            }
        }
    }

    // Delete tracks no longer present in library
    {
        let mut del_stmt = tx
            .prepare_cached("DELETE FROM tracks WHERE id = ?1")
            .map_err(|e| format!("prepare delete failed: {e}"))?;
        for (np, (id, _)) in existing {
            if !seen_norm.contains(&np) {
                del_stmt
                    .execute(params![id])
                    .map_err(|e| format!("delete track failed: {e}"))?;
            }
        }
    }

    tx.commit()
        .map_err(|e| format!("sync_tracks commit failed: {e}"))?;
    Ok(())
}

/// Returns paths that need analysis (missing row, stale version, or changed size/mtime).
pub fn pending_analysis(db_path: &str) -> Result<Vec<String>, String> {
    let conn = open_conn(db_path)?;
    let mut stmt = conn
        .prepare(
            "SELECT t.path
             FROM tracks t
             LEFT JOIN dj_features f ON f.track_id = t.id
             WHERE f.track_id IS NULL
                OR f.version < ?1
                OR COALESCE(t.file_size, 0) != f.file_size
                OR ABS(COALESCE(t.file_mtime, 0.0) - f.file_mtime) > 0.5
             ORDER BY t.id",
        )
        .map_err(|e| format!("pending_analysis prepare failed: {e}"))?;

    let rows = stmt
        .query_map(params![ANALYSIS_VERSION], |r| r.get::<_, String>(0))
        .map_err(|e| format!("pending_analysis query failed: {e}"))?;

    let mut out = Vec::new();
    for p in rows.flatten() {
        out.push(p);
    }
    Ok(out)
}

/// Loads all `dj_features` rows at the current `ANALYSIS_VERSION`.
pub fn load_features(db_path: &str) -> Result<Vec<FeatureRecord>, String> {
    let conn = open_conn(db_path)?;
    let mut stmt = conn
        .prepare(
            "SELECT t.path, f.bpm, f.bpm_confidence, f.key, f.mode, f.key_confidence,
                    f.loudness, f.loudness_range, f.energy, f.danceability, f.vector, f.error
             FROM dj_features f
             JOIN tracks t ON t.id = f.track_id
             WHERE f.version = ?1",
        )
        .map_err(|e| format!("load_features prepare failed: {e}"))?;

    let rows = stmt
        .query_map(params![ANALYSIS_VERSION], |r| {
            let blob: Option<Vec<u8>> = r.get(10)?;
            Ok(FeatureRecord {
                path: r.get(0)?,
                bpm: r.get(1)?,
                bpm_confidence: r.get(2)?,
                key: r.get(3)?,
                mode: r.get(4)?,
                key_confidence: r.get(5)?,
                loudness: r.get(6)?,
                loudness_range: r.get(7)?,
                energy: r.get(8)?,
                danceability: r.get(9)?,
                vector: blob.as_deref().and_then(blob_to_vector),
                error: r.get(11)?,
            })
        })
        .map_err(|e| format!("load_features query failed: {e}"))?;

    let mut out = Vec::new();
    for row in rows.flatten() {
        out.push(row);
    }
    Ok(out)
}

/// Writes a batch of analysis results into `dj_features` in a single short transaction.
/// Returns the paths that were actually written.
pub fn write_features_batch(
    db_path: &str,
    items: &[(String, AnalysisOutcome)],
) -> Result<Vec<String>, String> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let mut conn = open_conn(db_path)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("write_features_batch tx failed: {e}"))?;

    // Resolve track ids + size/mtime
    let mut track_map: HashMap<String, (i64, i64, f64)> = HashMap::new();
    {
        let mut stmt = tx
            .prepare("SELECT id, path, COALESCE(file_size, 0), COALESCE(file_mtime, 0.0) FROM tracks")
            .map_err(|e| format!("resolve tracks failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, f64>(3)?,
                ))
            })
            .map_err(|e| format!("resolve tracks query failed: {e}"))?;
        for (id, path, sz, mt) in rows.flatten() {
            track_map.insert(norm_path(&path), (id, sz, mt));
        }
    }

    let ts = now_secs();
    let mut written = Vec::with_capacity(items.len());
    {
        let mut upsert = tx
            .prepare_cached(
                "INSERT INTO dj_features
                   (track_id, version, analysed_at, file_size, file_mtime, error,
                    bpm, bpm_confidence, key, mode, key_confidence,
                    loudness, loudness_range, energy, danceability, vector)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?11, ?12, NULL, NULL, NULL, ?7, ?8, ?9, NULL, ?10)
                 ON CONFLICT(track_id) DO UPDATE SET
                   version = excluded.version,
                   analysed_at = excluded.analysed_at,
                   file_size = excluded.file_size,
                   file_mtime = excluded.file_mtime,
                   error = excluded.error,
                   bpm = excluded.bpm,
                   bpm_confidence = excluded.bpm_confidence,
                   key = excluded.key,
                   mode = excluded.mode,
                   key_confidence = excluded.key_confidence,
                   loudness = excluded.loudness,
                   loudness_range = excluded.loudness_range,
                   energy = excluded.energy,
                   danceability = excluded.danceability,
                   vector = excluded.vector",
            )
            .map_err(|e| format!("prepare upsert dj_features failed: {e}"))?;

        for (path, outcome) in items {
            let Some(&(track_id, fsize, fmtime)) = track_map.get(&norm_path(path)) else {
                continue;
            };
            match outcome {
                AnalysisOutcome::Ok(dsp) => {
                    let blob = vector_to_blob(&dsp.vector);
                    upsert
                        .execute(params![
                            track_id,
                            ANALYSIS_VERSION,
                            ts,
                            fsize,
                            fmtime,
                            Option::<String>::None,
                            Some(dsp.loudness),
                            Some(dsp.loudness_range),
                            Some(dsp.energy),
                            Some(blob),
                            Some(dsp.vector[TEMPO_BPM] as f64).filter(|b| *b > 0.0),
                            Some(dsp.vector[TEMPO_CONFIDENCE] as f64)
                        ])
                        .map_err(|e| format!("upsert feature ok failed: {e}"))?;
                }
                AnalysisOutcome::Err(err) => {
                    upsert
                        .execute(params![
                            track_id,
                            ANALYSIS_VERSION,
                            ts,
                            fsize,
                            fmtime,
                            Some(err.as_str()),
                            Option::<f64>::None,
                            Option::<f64>::None,
                            Option::<f64>::None,
                            Option::<Vec<u8>>::None,
                            Option::<f64>::None,
                            Option::<f64>::None
                        ])
                        .map_err(|e| format!("upsert feature err failed: {e}"))?;
                }
            }
            written.push(path.clone());
        }
    }

    tx.commit()
        .map_err(|e| format!("write_features_batch commit failed: {e}"))?;
    Ok(written)
}

/// Clears `dj_features` (for forced re-analysis).
pub fn clear_features(db_path: &str) -> Result<(), String> {
    let conn = open_conn(db_path)?;
    conn.execute("DELETE FROM dj_features", [])
        .map_err(|e| format!("clear_features failed: {e}"))?;
    Ok(())
}

/// Records a play event in `dj_history`.
pub fn record_play(
    db_path: &str,
    path: &str,
    source: &str,
    skipped: bool,
    seed: Option<&str>,
) -> Result<(), String> {
    let conn = open_conn(db_path)?;
    let mut track_id: Option<i64> = conn
        .query_row("SELECT id FROM tracks WHERE path = ?1", params![path], |r| r.get(0))
        .optional()
        .map_err(|e| format!("record_play lookup failed: {e}"))?;

    if track_id.is_none() {
        let want = norm_path(path);
        let mut stmt = conn
            .prepare("SELECT id, path FROM tracks")
            .map_err(|e| format!("record_play scan failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| format!("record_play scan query failed: {e}"))?;
        for (id, p) in rows.flatten() {
            if norm_path(&p) == want {
                track_id = Some(id);
                break;
            }
        }
    }

    let Some(tid) = track_id else {
        return Ok(());
    };

    conn.execute(
        "INSERT INTO dj_history(track_id, played_at, source, skipped, seed)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![tid, now_secs(), source, if skipped { 1 } else { 0 }, seed],
    )
    .map_err(|e| format!("record_play insert failed: {e}"))?;
    Ok(())
}

/// Returns paths played since `since_secs` (epoch seconds), newest first.
pub fn recent_plays(db_path: &str, since_secs: f64) -> Result<Vec<String>, String> {
    let conn = open_conn(db_path)?;
    let mut stmt = conn
        .prepare(
            "SELECT t.path
             FROM dj_history h
             JOIN tracks t ON t.id = h.track_id
             WHERE h.played_at >= ?1
             ORDER BY h.played_at DESC, h.id DESC",
        )
        .map_err(|e| format!("recent_plays prepare failed: {e}"))?;

    let rows = stmt
        .query_map(params![since_secs], |r| r.get::<_, String>(0))
        .map_err(|e| format!("recent_plays query failed: {e}"))?;

    let mut out = Vec::new();
    for p in rows.flatten() {
        out.push(p);
    }
    Ok(out)
}

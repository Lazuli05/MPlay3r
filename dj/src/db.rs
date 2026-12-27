use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use napi::bindgen_prelude::Float32Array;
use rusqlite::{params, Connection, OptionalExtension, Params, Result, Row};

use crate::dsp::{blob_to_vector, vector_to_blob, DspResult, ANALYSIS_VERSION, TEMPO_BPM, TEMPO_CONFIDENCE};
use crate::{FeatureRow, TrackRow};

const SCHEMA_VERSION: i32 = 1;

pub fn norm_path(p: &str) -> String {
    let s = p.replace('/', "\\");
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

pub type AnalysisOutcome = Result<DspResult, String>;

fn open_conn(db_path: &str) -> Result<Connection> {
    if let Some(parent) = Path::new(db_path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )?;
    Ok(conn)
}

fn rows<T, P: Params>(conn: &Connection, sql: &str, params: P, map: fn(&Row) -> Result<T>) -> Result<Vec<T>> {
    Ok(conn.prepare_cached(sql)?.query_map(params, map)?.flatten().collect())
}

fn id_and_text(r: &Row) -> Result<(i64, String)> {
    Ok((r.get(0)?, r.get(1)?))
}

fn track_id(conn: &Connection, path: &str) -> Result<Option<i64>> {
    let exact = conn
        .prepare_cached("SELECT id FROM tracks WHERE path = ?1")?
        .query_row([path], |r| r.get(0))
        .optional()?;
    if exact.is_some() {
        return Ok(exact);
    }
    let want = norm_path(path);
    let all = rows(conn, "SELECT id, path FROM tracks", [], id_and_text)?;
    Ok(all.into_iter().find(|(_, p)| norm_path(p) == want).map(|(id, _)| id))
}

pub fn open_and_migrate(db_path: &str) -> Result<()> {
    let mut conn = open_conn(db_path)?;
    let ver: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if ver >= SCHEMA_VERSION {
        return Ok(());
    }
    let tx = conn.transaction()?;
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
    )?;

    let cols = rows(&tx, "PRAGMA table_info(tracks)", [], |r| r.get::<_, String>(1))?;
    for (col, ty) in [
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
    ] {
        if !cols.iter().any(|c| c.eq_ignore_ascii_case(col)) {
            tx.execute(&format!("ALTER TABLE tracks ADD COLUMN {col} {ty}"), [])?;
        }
    }
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    tx.commit()
}

pub fn sync_tracks(db_path: &str, tracks: &[TrackRow], roots: &[String]) -> Result<()> {
    let mut conn = open_conn(db_path)?;
    let tx = conn.transaction()?;

    let known = rows(&tx, "SELECT id, root FROM libraries", [], id_and_text)?;
    let wanted: HashSet<String> = roots.iter().map(|r| norm_path(r)).collect();
    for (id, _) in known.iter().filter(|(_, r)| !wanted.contains(&norm_path(r))) {
        tx.execute("DELETE FROM libraries WHERE id = ?1", [id])?;
    }
    for root in roots {
        if !known.iter().any(|(_, r)| norm_path(r) == norm_path(root)) {
            tx.execute("INSERT OR IGNORE INTO libraries(root) VALUES (?1)", [root])?;
        }
    }

    let mut existing: HashMap<String, i64> = rows(&tx, "SELECT id, path FROM tracks", [], id_and_text)?
        .into_iter()
        .map(|(id, path)| (norm_path(&path), id))
        .collect();
    let mut seen: HashSet<String> = HashSet::with_capacity(tracks.len());
    {
        let mut upsert = tx.prepare(
            "INSERT INTO tracks
               (path, title, artist, album, album_artist, genre, year, track_no, disc_no, duration, file_size, file_mtime, id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
               path = excluded.path, title = excluded.title, artist = excluded.artist, album = excluded.album,
               album_artist = excluded.album_artist, genre = excluded.genre, year = excluded.year,
               track_no = excluded.track_no, disc_no = excluded.disc_no, duration = excluded.duration,
               file_size = excluded.file_size, file_mtime = excluded.file_mtime",
        )?;
        for t in tracks {
            let key = norm_path(&t.path);
            let id = existing.remove(&key);
            if seen.insert(key) {
                upsert.execute(params![
                    t.path, t.title, t.artist, t.album, t.album_artist, t.genre, t.year, t.track_no, t.disc_no,
                    t.duration, t.file_size, t.file_mtime, id
                ])?;
            }
        }
        let mut delete = tx.prepare("DELETE FROM tracks WHERE id = ?1")?;
        for id in existing.values() {
            delete.execute([id])?;
        }
    }
    tx.commit()
}

pub fn pending_analysis(db_path: &str) -> Result<Vec<String>> {
    rows(
        &open_conn(db_path)?,
        "SELECT t.path
         FROM tracks t
         LEFT JOIN dj_features f ON f.track_id = t.id
         WHERE f.track_id IS NULL
            OR f.version < ?1
            OR COALESCE(t.file_size, 0) != f.file_size
            OR ABS(COALESCE(t.file_mtime, 0.0) - f.file_mtime) > 0.5
         ORDER BY t.id",
        [ANALYSIS_VERSION],
        |r| r.get(0),
    )
}

pub fn load_features(db_path: &str, paths_json: Option<&str>) -> Result<Vec<FeatureRow>> {
    rows(
        &open_conn(db_path)?,
        "SELECT t.path, f.loudness, f.loudness_range, f.energy, f.vector, f.error
         FROM dj_features f
         JOIN tracks t ON t.id = f.track_id
         WHERE f.version = ?1 AND (?2 IS NULL OR t.path IN (SELECT value FROM json_each(?2)))",
        params![ANALYSIS_VERSION, paths_json],
        |r| {
            let blob: Option<Vec<u8>> = r.get(4)?;
            Ok(FeatureRow {
                path: r.get(0)?,
                loudness: r.get(1)?,
                loudness_range: r.get(2)?,
                energy: r.get(3)?,
                vector: blob.as_deref().and_then(blob_to_vector).map(Float32Array::new),
                error: r.get(5)?,
            })
        },
    )
}

pub fn write_features_batch(db_path: &str, items: &[(String, AnalysisOutcome)]) -> Result<Vec<String>> {
    let mut conn = open_conn(db_path)?;
    let tx = conn.transaction()?;
    let now = now_secs();
    let mut written = Vec::with_capacity(items.len());
    for (path, outcome) in items {
        let Some(id) = track_id(&tx, path)? else { continue };
        let dsp = outcome.as_ref().ok();
        tx.prepare_cached(
            "INSERT OR REPLACE INTO dj_features
               (track_id, version, analysed_at, file_size, file_mtime, error,
                bpm, bpm_confidence, loudness, loudness_range, energy, vector)
             SELECT id, ?2, ?3, COALESCE(file_size, 0), COALESCE(file_mtime, 0.0), ?4, ?5, ?6, ?7, ?8, ?9, ?10
             FROM tracks WHERE id = ?1",
        )?
        .execute(params![
            id,
            ANALYSIS_VERSION,
            now,
            outcome.as_ref().err(),
            dsp.map(|d| d.vector[TEMPO_BPM] as f64).filter(|b| *b > 0.0),
            dsp.map(|d| d.vector[TEMPO_CONFIDENCE] as f64),
            dsp.map(|d| d.loudness),
            dsp.map(|d| d.loudness_range),
            dsp.map(|d| d.energy),
            dsp.map(|d| vector_to_blob(&d.vector)),
        ])?;
        written.push(path.clone());
    }
    tx.commit()?;
    Ok(written)
}

pub fn clear_features(db_path: &str) -> Result<()> {
    open_conn(db_path)?.execute("DELETE FROM dj_features", []).map(|_| ())
}

pub fn record_play(db_path: &str, path: &str, source: &str, skipped: bool, seed: Option<&str>) -> Result<()> {
    let conn = open_conn(db_path)?;
    if let Some(id) = track_id(&conn, path)? {
        conn.execute(
            "INSERT INTO dj_history(track_id, played_at, source, skipped, seed)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, now_secs(), source, skipped, seed],
        )?;
    }
    Ok(())
}

pub fn recent_plays(db_path: &str, since_secs: f64) -> Result<Vec<String>> {
    rows(
        &open_conn(db_path)?,
        "SELECT t.path
         FROM dj_history h
         JOIN tracks t ON t.id = h.track_id
         WHERE h.played_at >= ?1
         ORDER BY h.played_at DESC, h.id DESC",
        [since_secs],
        |r| r.get(0),
    )
}

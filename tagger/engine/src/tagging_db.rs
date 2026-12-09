//! Per-root `tagging.db` SQLite state store.
//!
//! Lives directly inside each scanned library root folder (e.g. `Music/tagging.db`),
//! tracking what MuQ Tagger has already fetched and applied per track so future scans
//! only query new/unapplied tracks unless the user triggers a Forced Deep Scan.

use napi_derive::napi;
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS track_state (
    rel_path          TEXT PRIMARY KEY,
    file_size         INTEGER NOT NULL DEFAULT 0,
    file_mtime        REAL NOT NULL DEFAULT 0,
    matched_at        REAL,
    match_source      TEXT NOT NULL DEFAULT '',
    match_confidence  REAL NOT NULL DEFAULT 0,
    tags_applied_at   REAL,
    cover_applied_at  REAL,
    lyrics_applied_at REAL,
    rename_applied_at REAL,
    fetched_json      TEXT NOT NULL DEFAULT ''
);
"#;

#[napi(object)]
#[derive(Clone, Debug, Default)]
pub struct TaggingRecord {
    pub rel_path: String,
    pub file_size: f64,
    pub file_mtime: f64,
    pub matched_at: Option<f64>,
    pub match_source: String,
    pub match_confidence: f64,
    pub tags_applied_at: Option<f64>,
    pub cover_applied_at: Option<f64>,
    pub lyrics_applied_at: Option<f64>,
    pub rename_applied_at: Option<f64>,
    pub fetched_json: String,
}

fn open_db(root_dir: &str) -> Result<Connection, String> {
    let db_path = PathBuf::from(root_dir).join("tagging.db");
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open {}: {e}", db_path.display()))?;
    let _ = conn.busy_timeout(std::time::Duration::from_secs(10));
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    let _ = conn.pragma_update(None, "synchronous", "NORMAL");
    conn.execute_batch(SCHEMA)
        .map_err(|e| format!("Failed to init tagging.db schema: {e}"))?;
    let _ = conn.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES('format', 'muqdj.tagging.v1')",
        [],
    );
    Ok(conn)
}

#[allow(dead_code)]
pub fn norm_rel(root: &Path, full: &Path) -> String {
    let rel = full
        .strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| full.to_string_lossy().replace('\\', "/"));
    if cfg!(windows) {
        rel.to_lowercase()
    } else {
        rel
    }
}

pub fn load_all_records(root_dir: &str) -> Result<HashMap<String, TaggingRecord>, String> {
    let db_path = PathBuf::from(root_dir).join("tagging.db");
    if !db_path.exists() {
        return Ok(HashMap::new());
    }
    let conn = open_db(root_dir)?;
    let mut stmt = conn
        .prepare(
            "SELECT rel_path, file_size, file_mtime, matched_at, match_source, match_confidence,
                    tags_applied_at, cover_applied_at, lyrics_applied_at, rename_applied_at, fetched_json
             FROM track_state",
        )
        .map_err(|e| format!("tagging.db query failed: {e}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(TaggingRecord {
                rel_path: r.get(0)?,
                file_size: r.get::<_, i64>(1)? as f64,
                file_mtime: r.get(2)?,
                matched_at: r.get(3)?,
                match_source: r.get(4)?,
                match_confidence: r.get(5)?,
                tags_applied_at: r.get(6)?,
                cover_applied_at: r.get(7)?,
                lyrics_applied_at: r.get(8)?,
                rename_applied_at: r.get(9)?,
                fetched_json: r.get(10)?,
            })
        })
        .map_err(|e| format!("tagging.db read failed: {e}"))?;
    let mut out = HashMap::new();
    for rec in rows.flatten() {
        out.insert(rec.rel_path.clone(), rec);
    }
    Ok(out)
}

pub fn upsert_records(root_dir: &str, records: &[TaggingRecord]) -> Result<u32, String> {
    if records.is_empty() {
        return Ok(0);
    }
    let mut conn = open_db(root_dir)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("tagging.db tx failed: {e}"))?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT INTO track_state(
                    rel_path, file_size, file_mtime, matched_at, match_source, match_confidence,
                    tags_applied_at, cover_applied_at, lyrics_applied_at, rename_applied_at, fetched_json
                ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
                ON CONFLICT(rel_path) DO UPDATE SET
                    file_size = excluded.file_size,
                    file_mtime = excluded.file_mtime,
                    matched_at = COALESCE(excluded.matched_at, track_state.matched_at),
                    match_source = CASE WHEN excluded.match_source != '' THEN excluded.match_source ELSE track_state.match_source END,
                    match_confidence = CASE WHEN excluded.match_confidence > 0 THEN excluded.match_confidence ELSE track_state.match_confidence END,
                    tags_applied_at = COALESCE(excluded.tags_applied_at, track_state.tags_applied_at),
                    cover_applied_at = COALESCE(excluded.cover_applied_at, track_state.cover_applied_at),
                    lyrics_applied_at = COALESCE(excluded.lyrics_applied_at, track_state.lyrics_applied_at),
                    rename_applied_at = COALESCE(excluded.rename_applied_at, track_state.rename_applied_at),
                    fetched_json = CASE WHEN excluded.fetched_json != '' THEN excluded.fetched_json ELSE track_state.fetched_json END",
            )
            .map_err(|e| format!("tagging.db prepare failed: {e}"))?;

        for rec in records {
            let key = if cfg!(windows) {
                rec.rel_path.replace('\\', "/").to_lowercase()
            } else {
                rec.rel_path.replace('\\', "/")
            };
            stmt.execute(params![
                key,
                rec.file_size as i64,
                rec.file_mtime,
                rec.matched_at,
                rec.match_source,
                rec.match_confidence,
                rec.tags_applied_at,
                rec.cover_applied_at,
                rec.lyrics_applied_at,
                rec.rename_applied_at,
                rec.fetched_json,
            ])
            .map_err(|e| format!("tagging.db upsert failed: {e}"))?;
        }
    }
    tx.commit()
        .map_err(|e| format!("tagging.db commit failed: {e}"))?;
    Ok(records.len() as u32)
}

pub fn rename_record(root_dir: &str, old_rel: &str, new_rel: &str) -> Result<(), String> {
    let db_path = PathBuf::from(root_dir).join("tagging.db");
    if !db_path.exists() {
        return Ok(());
    }
    let conn = open_db(root_dir)?;
    let k_old = if cfg!(windows) {
        old_rel.replace('\\', "/").to_lowercase()
    } else {
        old_rel.replace('\\', "/")
    };
    let k_new = if cfg!(windows) {
        new_rel.replace('\\', "/").to_lowercase()
    } else {
        new_rel.replace('\\', "/")
    };
    let _ = conn.execute("DELETE FROM track_state WHERE rel_path = ?1 AND ?1 != ?2", params![k_new, k_old]);
    let _ = conn.execute(
        "UPDATE track_state SET rel_path = ?1 WHERE rel_path = ?2",
        params![k_new, k_old],
    );
    Ok(())
}

pub fn clear_root_db(root_dir: &str) -> Result<(), String> {
    let db_path = PathBuf::from(root_dir).join("tagging.db");
    if !db_path.exists() {
        return Ok(());
    }
    let conn = open_db(root_dir)?;
    conn.execute("DELETE FROM track_state", [])
        .map_err(|e| format!("tagging.db clear failed: {e}"))?;
    Ok(())
}

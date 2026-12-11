//! JSON files in the data folder, written to a temp file then renamed so a
//! power cut (common on a Pi) never leaves a half-written file.

use std::path::Path;

use serde::de::DeserializeOwned;
use serde::Serialize;

pub fn read<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let text = std::fs::read(path).ok()?;
    match serde_json::from_slice(&text) {
        Ok(v) => Some(v),
        Err(e) => {
            eprintln!("ignoring unreadable {}: {e}", path.display());
            None
        }
    }
}

pub fn write<T: Serialize>(path: &Path, value: &T) {
    let tmp = path.with_extension("tmp");
    let result = serde_json::to_vec(value)
        .map_err(|e| e.to_string())
        .and_then(|bytes| std::fs::write(&tmp, bytes).map_err(|e| e.to_string()))
        .and_then(|_| std::fs::rename(&tmp, path).map_err(|e| e.to_string()));
    if let Err(e) = result {
        eprintln!("could not save {}: {e}", path.display());
    }
}

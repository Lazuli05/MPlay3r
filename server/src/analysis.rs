//! Background DJ analysis: works through tracks without features, newest
//! first, one at a time so streaming stays smooth on a single-core Pi.

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::dsp::{analyse_path, ANALYSIS_VERSION};
use crate::library::{Feature, Library};

pub fn run(lib: Arc<Library>) {
    // Let the first scan get going.
    std::thread::sleep(Duration::from_secs(5));
    loop {
        if lib.progress().running {
            std::thread::sleep(Duration::from_secs(5));
            continue;
        }
        let pending = lib.pending_analysis();
        if pending.is_empty() {
            std::thread::sleep(Duration::from_secs(60));
            continue;
        }
        println!("analysing {} tracks for the DJ", pending.len());
        let mut since_save = Instant::now();
        let mut done = 0usize;
        for (path, mtime) in pending {
            let Some(file) = lib.file_for(&path) else { continue };
            let feature = match analyse_path(&file) {
                Ok(r) => Feature {
                    path: path.clone(),
                    mtime,
                    version: ANALYSIS_VERSION,
                    loudness: Some(r.loudness),
                    loudness_range: Some(r.loudness_range),
                    energy: Some(r.energy),
                    vector: Some(r.vector.to_vec()),
                    error: None,
                },
                Err(e) => Feature {
                    path: path.clone(),
                    mtime,
                    version: ANALYSIS_VERSION,
                    loudness: None,
                    loudness_range: None,
                    energy: None,
                    vector: None,
                    error: Some(e),
                },
            };
            lib.put_feature(feature);
            done += 1;
            if since_save.elapsed() > Duration::from_secs(30) {
                lib.save_features();
                since_save = Instant::now();
            }
            // A rescan found changes: start over with the new list.
            if lib.progress().running {
                break;
            }
        }
        lib.save_features();
        println!("analysed {done} tracks ({} with features)", lib.analysed_count());
    }
}

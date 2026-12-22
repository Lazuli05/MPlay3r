use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::dsp::analyse_path;
use crate::library::{Feature, Library};

pub fn run(lib: Arc<Library>) {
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
            lib.put_feature(Feature::new(path, mtime, analyse_path(&file)));
            done += 1;
            if since_save.elapsed() > Duration::from_secs(30) {
                lib.save_features();
                since_save = Instant::now();
            }
            if lib.progress().running {
                break;
            }
        }
        lib.save_features();
        println!("analysed {done} tracks ({} with features)", lib.analysed_count());
    }
}

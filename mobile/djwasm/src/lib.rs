//! A tiny C-style interface, so the page needs no glue code:
//!   ptr = alloc(len); copy the file into memory at ptr;
//!   ok = analyse(ptr, len, ext_code); read 28 f64s at result_ptr().
//! analyse() takes ownership of the buffer and frees it.

#[path = "../../../dj/src/decode.rs"]
#[allow(dead_code)]
mod decode;
#[path = "../../../dj/src/dsp.rs"]
#[allow(dead_code)]
mod dsp;

use std::io::Cursor;

/// vector (VECTOR_LEN), loudness, loudness range, energy
static mut RESULT: [f64; dsp::VECTOR_LEN + 3] = [0.0; dsp::VECTOR_LEN + 3];
static mut ERROR: [u8; 256] = [0; 256];

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const f64 {
    std::ptr::addr_of!(RESULT) as *const f64
}

#[no_mangle]
pub extern "C" fn error_ptr() -> *const u8 {
    std::ptr::addr_of!(ERROR) as *const u8
}

const EXTENSIONS: &[&str] = &["", "flac", "mp3", "m4a", "ogg", "opus", "wav", "aiff", "mka", "aac"];

/// Returns 1 on success (see result_ptr), 0 on failure (see error_ptr, a NUL-terminated message).
#[no_mangle]
pub unsafe extern "C" fn analyse(ptr: *mut u8, len: usize, ext: u32) -> u32 {
    let bytes = Vec::from_raw_parts(ptr, len, len);
    let ext = EXTENSIONS.get(ext as usize).copied().filter(|e| !e.is_empty());
    let result = decode::decode_excerpts_from(Box::new(Cursor::new(bytes)), ext)
        .and_then(|ex| dsp::analyse_excerpts(&ex));
    match result {
        Ok(r) => {
            let out = &mut *std::ptr::addr_of_mut!(RESULT);
            for (i, v) in r.vector.iter().enumerate() {
                out[i] = *v as f64;
            }
            out[dsp::VECTOR_LEN] = r.loudness;
            out[dsp::VECTOR_LEN + 1] = r.loudness_range;
            out[dsp::VECTOR_LEN + 2] = r.energy;
            1
        }
        Err(e) => {
            let buf = &mut *std::ptr::addr_of_mut!(ERROR);
            let b = e.as_bytes();
            let n = b.len().min(buf.len() - 1);
            buf[..n].copy_from_slice(&b[..n]);
            buf[n] = 0;
            0
        }
    }
}

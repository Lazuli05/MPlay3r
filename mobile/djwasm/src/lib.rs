#[path = "../../../dj/src/decode.rs"]
#[allow(dead_code)]
mod decode;
#[path = "../../../dj/src/dsp.rs"]
#[allow(dead_code)]
mod dsp;

use std::io::Cursor;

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

#[no_mangle]
#[allow(clippy::missing_safety_doc)]
pub unsafe extern "C" fn analyse(ptr: *mut u8, len: usize, ext: u32) -> u32 {
    let bytes = Vec::from_raw_parts(ptr, len, len);
    let ext = EXTENSIONS.get(ext as usize).copied().filter(|e| !e.is_empty());
    let result = decode::decode_excerpts_from(Box::new(Cursor::new(bytes)), ext)
        .and_then(|ex| dsp::analyse_excerpts(&ex));
    match result {
        Ok(r) => {
            let out = &mut *std::ptr::addr_of_mut!(RESULT);
            let values = r.vector.iter().map(|v| *v as f64).chain([r.loudness, r.loudness_range, r.energy]);
            out.iter_mut().zip(values).for_each(|(o, v)| *o = v);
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

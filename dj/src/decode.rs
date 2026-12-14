//! Audio decoding via symphonia: decodes up to three 20 s excerpts (20%, 50%, 75%)
//! or the whole file if shorter than 60 s, downmixed to mono f32 at 22,050 Hz.

use std::fs::File;
use std::path::Path;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

pub const TARGET_SR: u32 = 22_050;
const EXCERPT_SECS: f64 = 20.0;
const FULL_DECODE_THRESHOLD_SECS: f64 = 60.0;
const EXCERPT_FRACTIONS: [f64; 3] = [0.20, 0.50, 0.75];

// On 60-80 second tracks move the outer windows away from the middle one.
fn window_starts(duration: f64) -> [f64; 3] {
    let mut starts = EXCERPT_FRACTIONS.map(|f| duration * f - EXCERPT_SECS / 2.0);
    starts[0] = starts[0].min(starts[1] - EXCERPT_SECS);
    starts[2] = starts[2].max(starts[1] + EXCERPT_SECS);
    starts
}

#[test]
fn separate_windows() {
    assert_eq!(window_starts(60.0), [0.0, 20.0, 40.0]);
    assert_eq!(window_starts(200.0), [30.0, 90.0, 140.0]);
    for seconds in 60..100 {
        let [a,b,c] = window_starts(seconds as f64);
        assert!(a >= 0.0 && b-a >= 20.0 && c-b >= 20.0 && c+20.0 <= seconds as f64);
    }
}

/// A single decoded mono excerpt at `TARGET_SR`.
pub struct Excerpt {
    pub samples: Vec<f32>,
}

/// Decodes deterministic mono 22,050 Hz excerpts from an audio file.
/// For tracks >= 60 s, centres near 20%, 50% and 75% and reads 20 s at each spot.
/// For shorter tracks (or unseekable streams), decodes from the start up to 60 s.
pub fn decode_excerpts(path: &Path) -> Result<Vec<Excerpt>, String> {
    let file = File::open(path).map_err(|e| format!("open failed: {e}"))?;
    decode_excerpts_from(Box::new(file), path.extension().and_then(|e| e.to_str()))
}

/// Same as `decode_excerpts`, from any source (a file, or bytes in memory).
pub fn decode_excerpts_from(
    source: Box<dyn symphonia::core::io::MediaSource>,
    extension: Option<&str>,
) -> Result<Vec<Excerpt>, String> {
    let mss = MediaSourceStream::new(source, Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = extension {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("probe failed: {e}"))?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "no audio track found".to_string())?;

    let track_id = track.id;
    let codec_params = track.codec_params.clone();
    let src_sr = codec_params.sample_rate.unwrap_or(44_100);
    let duration_secs = codec_params
        .n_frames
        .map(|n| n as f64 / src_sr.max(1) as f64);

    let mut decoder = symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
        .map_err(|e| format!("decoder init failed: {e}"))?;

    let mut excerpts = Vec::new();

    if let Some(dur) = duration_secs {
        if dur >= FULL_DECODE_THRESHOLD_SECS {
            for start in window_starts(dur) {
                let seek_ok = format
                    .seek(
                        SeekMode::Coarse,
                        SeekTo::Time {
                            time: Time::from(start),
                            track_id: Some(track_id),
                        },
                    )
                    .is_ok();
                if seek_ok {
                    decoder.reset();
                    let samples = read_mono_window(
                        format.as_mut(),
                        decoder.as_mut(),
                        track_id,
                        src_sr,
                        EXCERPT_SECS,
                    );
                    if !samples.is_empty() {
                        excerpts.push(Excerpt { samples });
                    }
                }
            }
        }
    }

    if excerpts.is_empty() {
        let samples = read_mono_window(
            format.as_mut(),
            decoder.as_mut(),
            track_id,
            src_sr,
            FULL_DECODE_THRESHOLD_SECS,
        );
        if !samples.is_empty() {
            excerpts.push(Excerpt { samples });
        }
    }

    if excerpts.is_empty() {
        return Err("decoded zero samples".into());
    }

    Ok(excerpts)
}

fn read_mono_window(
    format: &mut dyn symphonia::core::formats::FormatReader,
    decoder: &mut dyn symphonia::core::codecs::Decoder,
    track_id: u32,
    fallback_sr: u32,
    max_secs: f64,
) -> Vec<f32> {
    let mut raw_mono = Vec::new();
    let mut actual_sr = fallback_sr;
    let mut target_raw = (max_secs * fallback_sr as f64) as usize;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    while raw_mono.len() < target_raw {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };

        let spec = *decoded.spec();
        if spec.rate != actual_sr && spec.rate > 0 {
            actual_sr = spec.rate;
            target_raw = (max_secs * actual_sr as f64) as usize;
        }
        let channels = spec.channels.count().max(1);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }

        let buf = sample_buf.get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        if buf.capacity() < frames * channels {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        let interleaved = buf.samples();

        raw_mono.reserve(frames);
        if channels == 1 {
            raw_mono.extend_from_slice(&interleaved[..frames]);
        } else {
            let inv_ch = 1.0 / channels as f32;
            for frame in interleaved[..frames * channels].chunks_exact(channels) {
                let sum: f32 = frame.iter().copied().sum();
                raw_mono.push(sum * inv_ch);
            }
        }
    }

    if raw_mono.len() > target_raw {
        raw_mono.truncate(target_raw);
    }

    resample_linear(&raw_mono, actual_sr, TARGET_SR)
}

/// Deterministic linear resampler from `src_sr` to `dst_sr`.
pub fn resample_linear(samples: &[f32], src_sr: u32, dst_sr: u32) -> Vec<f32> {
    if samples.is_empty() || src_sr == 0 || src_sr == dst_sr {
        return samples.to_vec();
    }
    let ratio = src_sr as f64 / dst_sr as f64;
    let out_len = ((samples.len() as f64) / ratio).floor() as usize;
    if out_len == 0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(out_len);
    let last = samples.len() - 1;
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = (pos as usize).min(last);
        let frac = (pos - idx as f64) as f32;
        let a = samples[idx];
        let b = samples[(idx + 1).min(last)];
        out.push(a + (b - a) * frac);
    }
    out
}

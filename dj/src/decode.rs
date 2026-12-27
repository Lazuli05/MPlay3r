use std::fs::File;
use std::path::Path;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

pub const TARGET_SR: u32 = 22_050;
const EXCERPT_SECS: f64 = 20.0;
const FULL_DECODE_THRESHOLD_SECS: f64 = 60.0;
const EXCERPT_FRACTIONS: [f64; 3] = [0.20, 0.50, 0.75];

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

pub fn decode_excerpts(path: &Path) -> Result<Vec<Vec<f32>>, String> {
    let file = File::open(path).map_err(|e| format!("open failed: {e}"))?;
    decode_excerpts_from(Box::new(file), path.extension().and_then(|e| e.to_str()))
}

pub fn decode_excerpts_from(
    source: Box<dyn symphonia::core::io::MediaSource>,
    extension: Option<&str>,
) -> Result<Vec<Vec<f32>>, String> {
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

    let mut read = |start: Option<f64>, secs: f64| {
        if let Some(start) = start {
            let to = SeekTo::Time { time: Time::from(start), track_id: Some(track_id) };
            format.seek(SeekMode::Coarse, to).ok()?;
            decoder.reset();
        }
        Some(read_mono_window(format.as_mut(), decoder.as_mut(), track_id, src_sr, secs)).filter(|s| !s.is_empty())
    };

    let mut excerpts: Vec<_> = duration_secs
        .filter(|d| *d >= FULL_DECODE_THRESHOLD_SECS)
        .into_iter()
        .flat_map(window_starts)
        .filter_map(|start| read(Some(start), EXCERPT_SECS))
        .collect();
    if excerpts.is_empty() {
        excerpts.extend(read(None, FULL_DECODE_THRESHOLD_SECS));
    }
    if excerpts.is_empty() { Err("decoded zero samples".into()) } else { Ok(excerpts) }
}

fn read_mono_window(
    format: &mut dyn FormatReader,
    decoder: &mut dyn Decoder,
    track_id: u32,
    mut rate: u32,
    max_secs: f64,
) -> Vec<f32> {
    let wanted = |rate: u32| (max_secs * rate as f64) as usize;
    let mut mono = Vec::new();
    let mut buf: Option<SampleBuffer<f32>> = None;

    while mono.len() < wanted(rate) {
        let packet = match format.next_packet() {
            Ok(p) if p.track_id() == track_id => p,
            Ok(_) => continue,
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };
        let decoded = match decoder.decode(&packet) {
            Ok(d) if d.frames() > 0 => d,
            Ok(_) | Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };

        let spec = *decoded.spec();
        if spec.rate > 0 {
            rate = spec.rate;
        }
        let channels = spec.channels.count().max(1);
        if buf.as_ref().is_none_or(|b| b.capacity() < decoded.frames() * channels) {
            buf = Some(SampleBuffer::new(decoded.capacity() as u64, spec));
        }
        let buf = buf.as_mut().expect("sample buffer was just created");
        buf.copy_interleaved_ref(decoded);
        let scale = 1.0 / channels as f32;
        mono.extend(buf.samples().chunks_exact(channels).map(|frame| frame.iter().sum::<f32>() * scale));
    }

    mono.truncate(wanted(rate));
    resample_linear(&mono, rate, TARGET_SR)
}

fn resample_linear(samples: &[f32], src_sr: u32, dst_sr: u32) -> Vec<f32> {
    if samples.is_empty() || src_sr == 0 || src_sr == dst_sr {
        return samples.to_vec();
    }
    let ratio = src_sr as f64 / dst_sr as f64;
    let last = samples.len() - 1;
    (0..(samples.len() as f64 / ratio).floor() as usize)
        .map(|i| {
            let pos = i as f64 * ratio;
            let idx = (pos as usize).min(last);
            let (a, b) = (samples[idx], samples[(idx + 1).min(last)]);
            a + (b - a) * (pos - idx as f64) as f32
        })
        .collect()
}

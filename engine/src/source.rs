//! Opens and decodes one file, and converts its samples to the device's
//! channel count and sample rate. Decoding and resampling run in f64.
//!
//! Gapless: symphonia's gapless mode trims encoder delay and padding (LAME /
//! iTunes headers), and the resampler's own delay is trimmed here, so a
//! track's output is exactly its real audio, sample for sample.

use std::fs::File;
use std::io::ErrorKind;
use std::path::Path;

use rubato::{
    Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction,
};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

use crate::shared::SourceFormat;

pub struct Track {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    pub info: SourceFormat,
    pub duration_secs: f64,
    sample_buf: Option<SampleBuffer<f64>>,
    conv: Option<Converter>,
    out_rate: u32,
    out_channels: usize,
}

impl Track {
    pub fn open(path: &str, out_rate: u32, out_channels: usize) -> Result<Self, String> {
        let source: Box<dyn symphonia::core::io::MediaSource> = if path.starts_with("http://") || path.starts_with("https://") {
            Box::new(crate::http::HttpSource::open(path)?)
        } else {
            Box::new(File::open(path).map_err(|e| format!("Could not open {path}: {e}"))?)
        };
        let mss = MediaSourceStream::new(source, Default::default());
        let mut hint = Hint::new();
        // A server URL carries the file name in its "p" parameter.
        let name = path.split(['?', '&']).find_map(|kv| kv.strip_prefix("p=")).unwrap_or(path);
        if let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }
        let format_opts = FormatOptions { enable_gapless: true, ..Default::default() };
        let probed = symphonia::default::get_probe()
            .format(&hint, mss, &format_opts, &MetadataOptions::default())
            .map_err(|e| format!("Unsupported or unreadable file {path}: {e}"))?;
        let format = probed.format;

        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| format!("No audio track in {path}"))?;
        let params = track.codec_params.clone();
        let track_id = track.id;

        let decoder = symphonia::default::get_codecs()
            .make(&params, &DecoderOptions::default())
            .map_err(|e| format!("No decoder for {path}: {e}"))?;

        let codec = symphonia::default::get_codecs()
            .get_codec(params.codec)
            .map(|d| d.short_name.to_string())
            .unwrap_or_else(|| "unknown".into());
        let sample_rate = params.sample_rate.unwrap_or(0);
        let duration_secs = match (params.n_frames, sample_rate) {
            (Some(n), r) if r > 0 => n as f64 / r as f64,
            _ => 0.0,
        };

        Ok(Self {
            format,
            decoder,
            track_id,
            info: SourceFormat {
                codec,
                sample_rate,
                channels: params.channels.map(|c| c.count() as u32).unwrap_or(0),
                bits_per_sample: params.bits_per_sample,
            },
            duration_secs,
            sample_buf: None,
            conv: None,
            out_rate,
            out_channels,
        })
    }

    /// Decodes the next packet and appends device-ready interleaved samples
    /// to `out`. Returns `Ok(false)` at the end of the file, after appending
    /// whatever the resampler still held.
    pub fn next_chunk(&mut self, out: &mut Vec<f32>) -> Result<bool, String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(SymError::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => {
                    self.finish(out);
                    return Ok(false);
                }
                Err(SymError::ResetRequired) => {
                    self.finish(out);
                    return Ok(false);
                }
                Err(e) => return Err(format!("Read error: {e}")),
            };
            if packet.track_id() != self.track_id {
                continue;
            }
            let decoded = match self.decoder.decode(&packet) {
                Ok(d) => d,
                // A damaged packet: skip it, as every player does.
                Err(SymError::DecodeError(_)) => continue,
                Err(e) => return Err(format!("Decode error: {e}")),
            };
            if decoded.frames() == 0 {
                continue;
            }
            let spec = *decoded.spec();
            let ch = spec.channels.count();
            let needed = decoded.capacity() * ch;
            if self.sample_buf.as_ref().map_or(true, |b| b.capacity() < needed) {
                self.sample_buf = Some(SampleBuffer::<f64>::new(decoded.capacity() as u64, spec));
            }
            let buf = self.sample_buf.as_mut().expect("sample buffer was just created");
            buf.copy_interleaved_ref(decoded);

            if self.conv.is_none() {
                if self.info.sample_rate == 0 {
                    self.info.sample_rate = spec.rate;
                }
                if self.info.channels == 0 {
                    self.info.channels = ch as u32;
                }
                if self.duration_secs == 0.0 {
                    if let Some(n) = self.format.tracks().iter().find(|t| t.id == self.track_id).and_then(|t| t.codec_params.n_frames) {
                        self.duration_secs = n as f64 / spec.rate as f64;
                    }
                }
                self.conv = Some(Converter::new(ch, spec.rate, self.out_channels, self.out_rate)?);
            }
            self.conv
                .as_mut()
                .expect("converter was just created")
                .process(buf.samples(), out)?;
            return Ok(true);
        }
    }

    /// Seeks to `secs` and returns the time actually reached.
    pub fn seek(&mut self, secs: f64) -> Result<f64, String> {
        let secs = secs.max(0.0);
        let seeked = self
            .format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time { time: Time::from(secs), track_id: Some(self.track_id) },
            )
            .map_err(|e| format!("Seek failed: {e}"))?;
        self.decoder.reset();
        if let Some(conv) = self.conv.as_mut() {
            conv.reset();
        }
        let rate = self.info.sample_rate;
        Ok(if rate > 0 { seeked.actual_ts as f64 / rate as f64 } else { secs })
    }

    fn finish(&mut self, out: &mut Vec<f32>) {
        if let Some(conv) = self.conv.as_mut() {
            if let Err(e) = conv.finish(out) {
                eprintln!("[muq-engine] resampler flush failed: {e}");
            }
        }
    }
}

/// Channel mapping plus optional resampling to the device format.
pub struct Converter {
    in_ch: usize,
    out_ch: usize,
    rs: Option<Resampling>,
}

struct Resampling {
    inner: SincFixedIn<f64>,
    ratio: f64,
    /// Planar input waiting for a full resampler chunk.
    pending: Vec<Vec<f64>>,
    /// Reused resampler output (planar), so no allocation per chunk.
    outbuf: Vec<Vec<f64>>,
    /// Output frames still to drop (the resampler's start-up delay).
    skip: usize,
    in_total: u64,
    out_total: u64,
}

const RESAMPLE_CHUNK: usize = 1024;

impl Converter {
    pub fn new(in_ch: usize, in_rate: u32, out_ch: usize, out_rate: u32) -> Result<Self, String> {
        let rs = if in_rate != out_rate {
            let ratio = out_rate as f64 / in_rate as f64;
            let params = SincInterpolationParameters {
                sinc_len: 256,
                f_cutoff: 0.95,
                interpolation: SincInterpolationType::Cubic,
                oversampling_factor: 256,
                window: WindowFunction::BlackmanHarris2,
            };
            let inner = SincFixedIn::<f64>::new(ratio, 1.0, params, RESAMPLE_CHUNK, in_ch)
                .map_err(|e| format!("Could not create resampler: {e}"))?;
            let skip = inner.output_delay();
            let outbuf = inner.output_buffer_allocate(true);
            Some(Resampling {
                inner,
                outbuf,
                ratio,
                pending: vec![Vec::with_capacity(RESAMPLE_CHUNK * 2); in_ch],
                skip,
                in_total: 0,
                out_total: 0,
            })
        } else {
            None
        };
        Ok(Self { in_ch, out_ch, rs })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn resampling(&self) -> bool {
        self.rs.is_some()
    }

    /// Converts interleaved source samples and appends them to `out`.
    pub fn process(&mut self, interleaved: &[f64], out: &mut Vec<f32>) -> Result<(), String> {
        let (in_ch, out_ch) = (self.in_ch, self.out_ch);
        let Some(rs) = self.rs.as_mut() else {
            for frame in interleaved.chunks_exact(in_ch) {
                map_frame(|c| frame[c], in_ch, out_ch, out);
            }
            return Ok(());
        };
        for frame in interleaved.chunks_exact(in_ch) {
            for (c, &s) in frame.iter().enumerate() {
                rs.pending[c].push(s);
            }
        }
        rs.in_total += (interleaved.len() / in_ch) as u64;
        while rs.pending[0].len() >= rs.inner.input_frames_next() {
            let n = rs.inner.input_frames_next();
            let mut output = std::mem::take(&mut rs.outbuf);
            let produced = {
                let input: Vec<&[f64]> = rs.pending.iter().map(|ch| &ch[..n]).collect();
                rs.inner.process_into_buffer(&input, &mut output, None).map(|(_, o)| o)
            };
            for ch in rs.pending.iter_mut() {
                ch.drain(..n);
            }
            let produced = match produced {
                Ok(o) => o,
                Err(e) => {
                    rs.outbuf = output;
                    return Err(e.to_string());
                }
            };
            emit(rs, &output, produced, None, in_ch, out_ch, out);
            rs.outbuf = output;
        }
        Ok(())
    }

    /// End of track: push out what the resampler still holds, cut to the
    /// exact length the track should have at the output rate.
    pub fn finish(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
        let (in_ch, out_ch) = (self.in_ch, self.out_ch);
        let Some(rs) = self.rs.as_mut() else { return Ok(()) };
        let expected = (rs.in_total as f64 * rs.ratio).round() as u64;
        if !rs.pending[0].is_empty() {
            let output = rs.inner.process_partial(Some(&rs.pending), None).map_err(|e| e.to_string())?;
            rs.pending.iter_mut().for_each(Vec::clear);
            let frames = output.first().map_or(0, Vec::len);
            emit(rs, &output, frames, Some(expected), in_ch, out_ch, out);
        }
        // Run empty input through until the delayed tail is out.
        let mut guard = 0;
        while rs.out_total < expected && guard < 16 {
            let output = rs.inner.process_partial(None::<&[Vec<f64>]>, None).map_err(|e| e.to_string())?;
            let frames = output.first().map_or(0, Vec::len);
            emit(rs, &output, frames, Some(expected), in_ch, out_ch, out);
            guard += 1;
        }
        Ok(())
    }

    pub fn reset(&mut self) {
        if let Some(rs) = self.rs.as_mut() {
            rs.inner.reset();
            rs.pending.iter_mut().for_each(Vec::clear);
            rs.skip = rs.inner.output_delay();
            rs.in_total = 0;
            rs.out_total = 0;
        }
    }
}

fn emit(
    rs: &mut Resampling,
    planar: &[Vec<f64>],
    frames: usize,
    limit: Option<u64>,
    in_ch: usize,
    out_ch: usize,
    out: &mut Vec<f32>,
) {
    for i in 0..frames {
        if rs.skip > 0 {
            rs.skip -= 1;
            continue;
        }
        if limit.is_some_and(|l| rs.out_total >= l) {
            return;
        }
        map_frame(|c| planar[c][i], in_ch, out_ch, out);
        rs.out_total += 1;
    }
}

/// Writes one frame in the device's channel layout.
/// Mono is copied to left and right; extra source channels are dropped;
/// extra device channels get silence; a mono device gets the average.
#[inline]
fn map_frame(src: impl Fn(usize) -> f64, in_ch: usize, out_ch: usize, out: &mut Vec<f32>) {
    if out_ch == 1 {
        let sum: f64 = (0..in_ch).map(&src).sum();
        out.push((sum / in_ch as f64) as f32);
        return;
    }
    for c in 0..out_ch {
        let s = if in_ch == 1 {
            if c < 2 { src(0) } else { 0.0 }
        } else if c < in_ch {
            src(c)
        } else {
            0.0
        };
        out.push(s as f32);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mono_to_stereo_duplicates() {
        let mut c = Converter::new(1, 48_000, 2, 48_000).unwrap();
        let mut out = Vec::new();
        c.process(&[0.25, -0.5], &mut out).unwrap();
        assert_eq!(out, vec![0.25, 0.25, -0.5, -0.5]);
    }

    #[test]
    fn same_rate_is_bit_exact() {
        let mut c = Converter::new(2, 44_100, 2, 44_100).unwrap();
        assert!(!c.resampling());
        let input: Vec<f64> = (0..200).map(|i| (i as f64 / 200.0) - 0.5).collect();
        let mut out = Vec::new();
        c.process(&input, &mut out).unwrap();
        let expected: Vec<f32> = input.iter().map(|&s| s as f32).collect();
        assert_eq!(out, expected);
    }

    #[test]
    fn resampled_length_is_exact() {
        // 1 s at 44.1 kHz in uneven packets must become exactly 1 s at 48 kHz.
        let mut c = Converter::new(2, 44_100, 2, 48_000).unwrap();
        let mut out = Vec::new();
        let mut sent = 0usize;
        let mut packet = 0usize;
        while sent < 44_100 {
            let n = (1152 + packet * 37 % 500).min(44_100 - sent);
            let input: Vec<f64> = (0..n * 2).map(|i| (((sent * 2 + i) as f64) * 0.01).sin() * 0.5).collect();
            c.process(&input, &mut out).unwrap();
            sent += n;
            packet += 1;
        }
        c.finish(&mut out).unwrap();
        assert_eq!(out.len() / 2, 48_000);
    }
}

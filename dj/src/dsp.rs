//! Lightweight 40-D DSP feature extraction (deterministic).
//!
//! Vector layout (`VECTOR_LEN = 40`, `ANALYSIS_VERSION = 3`):
//!   0..7   7 log-spaced frequency band energy means (20-80, 80-200, 200-500, 500-1200, 1200-3000, 3000-7000, 7000-11025 Hz)
//!   7..14  7 log-spaced frequency band energy standard deviations
//!   14     spectral centroid mean (Hz / Nyquist)
//!   15     spectral centroid std (Hz / Nyquist)
//!   16     spectral bandwidth mean (Hz / Nyquist)
//!   17     spectral flatness mean (geometric / arithmetic mean)
//!   18     spectral rolloff 85% mean (Hz / Nyquist)
//!   19     zero-crossing rate mean
//!   20     spectral flux mean (half-wave rectified log-magnitude flux)
//!   21     RMS std (dynamic range / punch)

//!   22     rhythmic periodicity of spectral flux
//!   23     harmonic share (soft time/frequency mask estimate)
//!   24     onset peaks per second
//!   25..37 MFCC 1-12 means (26 mel bands, 30-8000 Hz; timbre fingerprint, level-free)
//!   37     reserved, always 0 (a vocal-presence measure from syllable-rate
//!          modulation was tried and didn't separate vocal from instrumental music)
//!   38     tempo in BPM (flux autocorrelation, octave choice weighted towards 120)
//!   39     tempo confidence 0..1 (excerpts agreeing on the tempo x periodicity)
//! The catalogue uses 0..38 for sound similarity and 38..40 for tempo matching.

use std::f32::consts::PI;
use std::path::Path;

use rustfft::num_complex::Complex;
use rustfft::FftPlanner;

use crate::decode::{decode_excerpts, Excerpt, TARGET_SR};

pub const ANALYSIS_VERSION: i32 = 3;
pub const VECTOR_LEN: usize = 40;
pub const MFCC_START: usize = 25;
pub const N_MFCC: usize = 12;
pub const TEMPO_BPM: usize = 38;
pub const TEMPO_CONFIDENCE: usize = 39;
const N_MEL: usize = 26;

const FFT_SIZE: usize = 1024;
const HOP_SIZE: usize = 512;
const BAND_EDGES_HZ: [f32; 8] = [20.0, 80.0, 200.0, 500.0, 1200.0, 3000.0, 7000.0, 11025.0];

#[derive(Debug, Clone)]
pub struct DspResult {
    pub vector: [f32; VECTOR_LEN],
    pub loudness: f64,
    pub loudness_range: f64,
    pub energy: f64,
}

/// Decodes and extracts our 40-D DSP vector + scalar loudness/energy from an audio file.
pub fn analyse_path(path: &Path) -> Result<DspResult, String> {
    let excerpts = decode_excerpts(path)?;
    analyse_excerpts(&excerpts)
}

/// Deterministic feature extraction from one or more 22,050 Hz mono excerpts.
pub fn analyse_excerpts(excerpts: &[Excerpt]) -> Result<DspResult, String> {
    let mut total_weight = 0.0f64;
    let mut vec_accum = [0.0f64; VECTOR_LEN];
    let mut all_block_db = Vec::<f64>::new();
    let mut all_flux_sum = 0.0f64;
    let mut all_flux_cnt = 0usize;

    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(FFT_SIZE);
    let hann: Vec<f32> = (0..FFT_SIZE)
        .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / FFT_SIZE as f32).cos())
        .collect();

    let nyquist = TARGET_SR as f32 * 0.5;
    let half = FFT_SIZE / 2 + 1;
    let bin_hz: Vec<f32> = (0..half)
        .map(|k| k as f32 * TARGET_SR as f32 / FFT_SIZE as f32)
        .collect();
    let band_bins: [(usize, usize); 7] = std::array::from_fn(|b| {
        let lo = ((BAND_EDGES_HZ[b] * FFT_SIZE as f32 / TARGET_SR as f32).floor() as usize).clamp(1, half - 1);
        let hi = ((BAND_EDGES_HZ[b + 1] * FFT_SIZE as f32 / TARGET_SR as f32).ceil() as usize).clamp(lo + 1, half);
        (lo, hi)
    });

    let mel = mel_filterbank(&bin_hz);
    // DCT-II rows for MFCC 1..=12 (c0 is overall level and is left out).
    let dct: Vec<[f64; N_MEL]> = (1..=N_MFCC)
        .map(|k| std::array::from_fn(|m| (std::f64::consts::PI * k as f64 * (m as f64 + 0.5) / N_MEL as f64).cos()))
        .collect();
    let mut tempos: Vec<(f64, f64, f64)> = Vec::new();

    let mut scratch = vec![Complex::new(0.0f32, 0.0f32); FFT_SIZE];
    let mut prev_log_mag = vec![0.0f32; half];

    for excerpt in excerpts {
        let samples = &excerpt.samples;
        if samples.len() < FFT_SIZE {
            continue;
        }
        let n_frames = (samples.len() - FFT_SIZE) / HOP_SIZE + 1;
        if n_frames == 0 {
            continue;
        }

        // 400 ms block loudness (approx EBU R128 gating in dBFS/LUFS scale)
        let block_len = (TARGET_SR as usize * 4) / 10;
        let block_hop = block_len / 2;
        if samples.len() >= block_len {
            let mut pos = 0;
            while pos + block_len <= samples.len() {
                let ms: f64 = samples[pos..pos + block_len]
                    .iter()
                    .map(|&s| (s as f64) * (s as f64))
                    .sum::<f64>()
                    / block_len as f64;
                if ms > 1e-12 {
                    let db = -0.691 + 10.0 * ms.log10();
                    if db > -70.0 {
                        all_block_db.push(db);
                    }
                }
                pos += block_hop;
            }
        }

        let mut band_sum = [0.0f64; 7];
        let mut band_sq = [0.0f64; 7];
        let mut cent_sum = 0.0f64;
        let mut cent_sq = 0.0f64;
        let mut bw_sum = 0.0f64;
        let mut flat_sum = 0.0f64;
        let mut roll_sum = 0.0f64;
        let mut zcr_sum = 0.0f64;
        let mut flux_sum = 0.0f64;
        let mut rms_sum = 0.0f64;
        let mut rms_sq = 0.0f64;

        let mut envelope = Vec::with_capacity(n_frames);
        let mut persistent = [0.0f32; FFT_SIZE / 2 + 1];
        let mut harmonic = 0.0;
        let mut magnitude = 0.0;
        let mut mfcc_sum = [0.0f64; N_MFCC];

        prev_log_mag.fill(0.0);

        for f in 0..n_frames {
            let start = f * HOP_SIZE;
            let frame = &samples[start..start + FFT_SIZE];

            // RMS and ZCR
            let mut energy_frame = 0.0f64;
            let mut zc = 0usize;
            for i in 0..FFT_SIZE {
                let s = frame[i];
                energy_frame += (s as f64) * (s as f64);
                if i > 0 && ((s >= 0.0) != (frame[i - 1] >= 0.0)) {
                    zc += 1;
                }
                scratch[i] = Complex::new(s * hann[i], 0.0);
            }
            let rms = (energy_frame / FFT_SIZE as f64).sqrt();
            rms_sum += rms;
            rms_sq += rms * rms;
            zcr_sum += zc as f64 / (FFT_SIZE - 1) as f64;

            fft.process(&mut scratch);

            let mut total_power = 0.0f64;
            let mut weighted_freq = 0.0f64;
            let mut log_mag_sum = 0.0f64;
            let mut mag_sum = 0.0f64;
            let mut flux = 0.0f64;

            // Compute power spectrum and log-magnitude flux
            let mut powers = [0.0f32; FFT_SIZE / 2 + 1];
            for k in 0..half {
                let p = scratch[k].norm_sqr();
                powers[k] = p;
                let mag = p.sqrt();
                let lmag = (1.0 + mag).ln();
                if f > 0 {
                    let diff = lmag - prev_log_mag[k];
                    if diff > 0.0 {
                        flux += diff as f64;
                    }
                }
                prev_log_mag[k] = lmag;

                if k > 0 {
                    let pf = p as f64;
                    total_power += pf;
                    weighted_freq += pf * bin_hz[k] as f64;
                    mag_sum += mag as f64;
                    log_mag_sum += (mag as f64 + 1e-10).ln();
                }
            }

            if f > 0 {
                let f_norm = flux / half as f64;
                envelope.push(f_norm);
                flux_sum += f_norm;
                all_flux_sum += f_norm;
                all_flux_cnt += 1;
            }

            // Sustained partials persist along time, transients spread across bins.
            // Approximate a soft harmonic mask with two cheap moving averages
            // on the existing log magnitudes. No second FFT or full spectrogram.
            let mut local: f32 = prev_log_mag[1..=5].iter().sum();
            for k in 1..half {
                let m = prev_log_mag[k];
                if k > 5 { local -= prev_log_mag[k - 5]; }
                if k > 1 && k + 4 < half { local += prev_log_mag[k + 4]; }
                let bins = (k + 5).min(half) - k.saturating_sub(4).max(1);
                let across = local / bins as f32;
                let along = persistent[k];
                persistent[k] += (m - along) * 0.2;
                if f > 0 {
                    let mask = along * along / (along * along + across * across + 1e-12);
                    harmonic += (m * mask) as f64;
                    magnitude += m as f64;
                }
            }

            // MFCC: log mel energies, then a DCT. Relative to the frame's own
            // power so they describe timbre, not level.
            let mut log_mel = [0.0f64; N_MEL];
            for (m, filt) in mel.iter().enumerate() {
                let e: f64 = filt.iter().map(|&(k, w)| powers[k] as f64 * w as f64).sum();
                log_mel[m] = (e / (total_power + 1e-12) + 1e-8).ln();
            }
            for (c, row) in dct.iter().enumerate() {
                mfcc_sum[c] += row.iter().zip(&log_mel).map(|(a, b)| a * b).sum::<f64>();
            }

            // 7 log-spaced band energies (normalized fraction of frame energy, log-compressed)
            let power_denom = total_power + 1e-12;
            for b in 0..7 {
                let (lo, hi) = band_bins[b];
                let mut b_pow = 0.0f64;
                for &p in &powers[lo..hi] {
                    b_pow += p as f64;
                }
                let val = ((b_pow / power_denom) + 1e-6).ln();
                band_sum[b] += val;
                band_sq[b] += val * val;
            }

            // Centroid, bandwidth, rolloff 85%, flatness
            let centroid_hz = if total_power > 1e-12 {
                weighted_freq / total_power
            } else {
                0.0
            };
            let cent_norm = centroid_hz / nyquist as f64;
            cent_sum += cent_norm;
            cent_sq += cent_norm * cent_norm;

            let mut var_freq = 0.0f64;
            let roll_target = total_power * 0.85;
            let mut cum = 0.0f64;
            let mut roll_hz = 0.0f64;
            let mut found_roll = false;
            for k in 1..half {
                let pf = powers[k] as f64;
                let df = bin_hz[k] as f64 - centroid_hz;
                var_freq += pf * df * df;
                if !found_roll {
                    cum += pf;
                    if cum >= roll_target {
                        roll_hz = bin_hz[k] as f64;
                        found_roll = true;
                    }
                }
            }
            let bw_norm = if total_power > 1e-12 {
                (var_freq / total_power).sqrt() / nyquist as f64
            } else {
                0.0
            };
            bw_sum += bw_norm;
            roll_sum += roll_hz / nyquist as f64;

            let arith = mag_sum / (half - 1) as f64;
            let geom = (log_mag_sum / (half - 1) as f64).exp();
            let flatness = if arith > 1e-10 { (geom / arith).clamp(0.0, 1.0) } else { 0.0 };
            flat_sum += flatness;
        }

        let nf = n_frames as f64;
        let w = samples.len() as f64;
        total_weight += w;

        let mut win = [0.0f64; VECTOR_LEN];
        for b in 0..7 {
            let mean = band_sum[b] / nf;
            let var = (band_sq[b] / nf - mean * mean).max(0.0);
            win[b] = mean;
            win[7 + b] = var.sqrt();
        }
        let cent_mean = cent_sum / nf;
        let cent_std = (cent_sq / nf - cent_mean * cent_mean).max(0.0).sqrt();
        let rms_mean = rms_sum / nf;
        let rms_std = (rms_sq / nf - rms_mean * rms_mean).max(0.0).sqrt();

        win[14] = cent_mean;
        win[15] = cent_std;
        win[16] = bw_sum / nf;
        win[17] = flat_sum / nf;
        win[18] = roll_sum / nf;
        win[19] = zcr_sum / nf;
        win[20] = if n_frames > 1 { flux_sum / (n_frames - 1) as f64 } else { 0.0 };
        win[21] = rms_std;
        let (pulse, density, bpm, bpm_conf) = rhythm(&mut envelope);
        win[22] = pulse;
        win[23] = harmonic / magnitude.max(1e-12);
        win[24] = density;
        for c in 0..N_MFCC {
            win[MFCC_START + c] = mfcc_sum[c] / nf;
        }
        if bpm > 0.0 {
            tempos.push((bpm, bpm_conf, w));
        }

        for i in 0..VECTOR_LEN {
            vec_accum[i] += win[i] * w;
        }
    }

    if total_weight <= 0.0 {
        return Err("audio too short for DSP analysis".into());
    }

    let mut vector = [0.0f32; VECTOR_LEN];
    for i in 0..VECTOR_LEN {
        let v = (vec_accum[i] / total_weight) as f32;
        vector[i] = if v.is_finite() { v } else { 0.0 };
    }
    // Tempo is not averaged across excerpts (120 and 60 would make 90): take the
    // tempo most excerpts agree on, weighted by how periodic each one is.
    let (bpm, conf) = agree_tempo(&tempos, total_weight);
    vector[TEMPO_BPM] = bpm as f32;
    vector[TEMPO_CONFIDENCE] = conf as f32;

    // Integrated loudness with relative -10 LU gate
    let (loudness, loudness_range) = compute_loudness_stats(&all_block_db);
    let flux_mean = if all_flux_cnt > 0 { all_flux_sum / all_flux_cnt as f64 } else { 0.0 };
    let loud_norm = ((loudness + 30.0) / 25.0).clamp(0.0, 1.0);
    let flux_norm = (flux_mean / 0.25).clamp(0.0, 1.0);
    let rms_dyn = (vector[21] as f64 / 0.12).clamp(0.0, 1.0);
    let energy = (loud_norm * 0.55 + flux_norm * 0.30 + rms_dyn * 0.15).clamp(0.0, 1.0);

    Ok(DspResult {
        vector,
        loudness,
        loudness_range,
        energy,
    })
}

// Peak autocorrelation over 0.25-1.5 s lags (40-240 BPM). Divide by total
// energy to penalise short overlaps and isolated hits. Returns periodicity,
// onsets per second, tempo and its confidence. The tempo lag is chosen with a
// log-normal preference around 120 BPM to settle half/double-time ambiguity.
fn rhythm(flux: &mut [f64]) -> (f64, f64, f64, f64) {
    let fps = TARGET_SR as f64 / HOP_SIZE as f64;
    let n = flux.len();
    if n < 3 || flux.iter().sum::<f64>() < 1e-8 { return (0.0, 0.0, 0.0, 0.0); }
    let mean = flux.iter().sum::<f64>() / n as f64;
    for x in flux.iter_mut() { *x = (*x - mean).max(0.0); }
    let power = flux.iter().map(|x| x*x).sum::<f64>();
    if power < 1e-12 { return (0.0, 0.0, 0.0, 0.0); }
    let threshold = (power / n as f64).sqrt();
    let peaks = flux.windows(3).filter(|x| x[1] > threshold && x[1] > x[0] && x[1] >= x[2]).count();
    let lo = (fps * 0.25).round() as usize;
    let hi = (n / 2).min((fps * 1.5).round() as usize);
    if hi <= lo + 1 { return (0.0, peaks as f64 * fps / n as f64, 0.0, 0.0); }
    let corr: Vec<f64> = (lo - 1..=hi + 1)
        .map(|lag| flux.iter().zip(&flux[lag.min(n)..]).map(|(a, b)| a * b).sum::<f64>() / power)
        .collect();
    let at = |lag: usize| corr[lag + 1 - lo];
    let mut best = 0.0f64;
    let (mut pick, mut pick_score) = (0usize, 0.0f64);
    for lag in lo..=hi {
        let c = at(lag);
        best = best.max(c);
        let is_peak = c >= at(lag - 1) && c >= at(lag + 1);
        let prefer = (-0.5 * ((60.0 * fps / lag as f64) / 120.0).log2().powi(2)).exp();
        if is_peak && c * prefer > pick_score {
            pick = lag;
            pick_score = c * prefer;
        }
    }
    let density = peaks as f64 * fps / n as f64;
    if pick == 0 || at(pick) <= 0.0 { return (best, density, 0.0, 0.0); }
    // Parabolic interpolation for a sub-frame lag.
    let (a, b, c) = (at(pick - 1), at(pick), at(pick + 1));
    let denom = a - 2.0 * b + c;
    let shift = if denom.abs() > 1e-12 { (0.5 * (a - c) / denom).clamp(-0.5, 0.5) } else { 0.0 };
    let bpm = 60.0 * fps / (pick as f64 + shift);
    (best, density, bpm, b.clamp(0.0, 1.0))
}

fn agree_tempo(tempos: &[(f64, f64, f64)], total_weight: f64) -> (f64, f64) {
    let mut best = (0.0, 0.0);
    for &(bpm, _, _) in tempos {
        let support: f64 = tempos
            .iter()
            .filter(|t| (t.0 / bpm - 1.0).abs() < 0.04)
            .map(|t| t.1 * t.2)
            .sum();
        if support > best.1 {
            best = (bpm, support);
        }
    }
    if best.0 == 0.0 { return (0.0, 0.0); }
    let agreeing: Vec<f64> = tempos.iter().filter(|t| (t.0 / best.0 - 1.0).abs() < 0.04).map(|t| t.0).collect();
    let bpm = agreeing.iter().sum::<f64>() / agreeing.len() as f64;
    (bpm, (best.1 / total_weight.max(1e-12)).clamp(0.0, 1.0))
}

// Triangular mel filters over the FFT bins, as (bin, weight) lists.
fn mel_filterbank(bin_hz: &[f32]) -> Vec<Vec<(usize, f32)>> {
    let mel = |hz: f64| 2595.0 * (1.0 + hz / 700.0).log10();
    let inv = |m: f64| 700.0 * (10f64.powf(m / 2595.0) - 1.0);
    let (lo, hi) = (mel(30.0), mel(8000.0));
    let edges: Vec<f64> = (0..N_MEL + 2).map(|i| inv(lo + (hi - lo) * i as f64 / (N_MEL + 1) as f64)).collect();
    (0..N_MEL)
        .map(|m| {
            let (a, b, c) = (edges[m], edges[m + 1], edges[m + 2]);
            bin_hz
                .iter()
                .enumerate()
                .skip(1)
                .filter_map(|(k, &hz)| {
                    let hz = hz as f64;
                    let w = if hz > a && hz <= b { (hz - a) / (b - a) } else if hz > b && hz < c { (c - hz) / (c - b) } else { 0.0 };
                    (w > 0.0).then_some((k, w as f32))
                })
                .collect()
        })
        .collect()
}

#[test]
fn rhythm_handles_silence_and_repetition() {
    assert_eq!(rhythm(&mut [0.0; 200]), (0.0, 0.0, 0.0, 0.0));
    let mut hits = [0.0; 440];
    for i in (5..440).step_by(22) { hits[i] = 1.0; }
    let (pulse, rate, bpm, conf) = rhythm(&mut hits);
    assert!(pulse > 0.9 && (1.9..2.1).contains(&rate));
    let expected = 60.0 * (TARGET_SR as f64 / HOP_SIZE as f64) / 22.0;
    assert!((bpm / expected - 1.0).abs() < 0.02, "bpm {bpm} vs {expected}");
    assert!(conf > 0.5);
    assert_eq!(rhythm(&mut [0.0, 1.0, 0.0]).0, 0.0);
}

#[test]
fn tempo_takes_the_tempo_excerpts_agree_on() {
    let (bpm, conf) = agree_tempo(&[(120.0, 0.8, 1.0), (60.0, 0.3, 1.0), (121.0, 0.7, 1.0)], 3.0);
    assert!((bpm - 120.5).abs() < 0.01 && conf > 0.4);
}


fn compute_loudness_stats(block_db: &[f64]) -> (f64, f64) {
    if block_db.is_empty() {
        return (-60.0, 0.0);
    }
    let avg_lin = block_db
        .iter()
        .map(|&db| 10.0f64.powf((db + 0.691) / 10.0))
        .sum::<f64>()
        / block_db.len() as f64;
    let ungated = -0.691 + 10.0 * avg_lin.max(1e-12).log10();
    let gate = ungated - 10.0;
    let gated: Vec<f64> = block_db.iter().copied().filter(|&db| db >= gate).collect();
    let integrated = if gated.is_empty() {
        ungated
    } else {
        let lin = gated
            .iter()
            .map(|&db| 10.0f64.powf((db + 0.691) / 10.0))
            .sum::<f64>()
            / gated.len() as f64;
        -0.691 + 10.0 * lin.max(1e-12).log10()
    };

    let mut sorted = if gated.is_empty() { block_db.to_vec() } else { gated };
    sorted.sort_by(|a, b| a.total_cmp(b));
    let p10 = sorted[((sorted.len() - 1) as f64 * 0.10).round() as usize];
    let p95 = sorted[((sorted.len() - 1) as f64 * 0.95).round() as usize];
    let lra = (p95 - p10).max(0.0);

    (integrated, lra)
}

pub fn vector_to_blob(v: &[f32; VECTOR_LEN]) -> Vec<u8> {
    let mut out = Vec::with_capacity(VECTOR_LEN * 4);
    for &f in v {
        out.extend_from_slice(&f.to_le_bytes());
    }
    out
}

pub fn blob_to_vector(blob: &[u8]) -> Option<Vec<f32>> {
    if blob.len() != VECTOR_LEN * 4 {
        return None;
    }
    let mut out = Vec::with_capacity(VECTOR_LEN);
    for chunk in blob.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Some(out)
}

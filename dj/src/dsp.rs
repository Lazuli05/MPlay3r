//! Lightweight 25-D DSP timbre/energy feature extraction (zero hardcoding, deterministic).
//!
//! Vector layout (`VECTOR_LEN = 25`, `ANALYSIS_VERSION = 2`):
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

use std::f32::consts::PI;
use std::path::Path;

use rustfft::num_complex::Complex;
use rustfft::FftPlanner;

use crate::decode::{decode_excerpts, Excerpt, TARGET_SR};

pub const ANALYSIS_VERSION: i32 = 2;
pub const VECTOR_LEN: usize = 25;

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

/// Decodes and extracts our 25-D DSP vector + scalar loudness/energy from an audio file.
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
        let (pulse, density) = rhythm(&mut envelope);
        win[22] = pulse;
        win[23] = harmonic / magnitude.max(1e-12);
        win[24] = density;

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

// Peak autocorrelation over 0.25-1.5 s lags. Divide by total energy
// to penalise short overlaps and isolated hits, avoiding BPM octave choices.
fn rhythm(flux: &mut [f64]) -> (f64, f64) {
    let fps = TARGET_SR as f64 / HOP_SIZE as f64;
    let n = flux.len();
    if n < 3 || flux.iter().sum::<f64>() < 1e-8 { return (0.0, 0.0); }
    let mean = flux.iter().sum::<f64>() / n as f64;
    for x in flux.iter_mut() { *x = (*x - mean).max(0.0); }
    let power = flux.iter().map(|x| x*x).sum::<f64>();
    if power < 1e-12 { return (0.0, 0.0); }
    let threshold = (power / n as f64).sqrt();
    let peaks = flux.windows(3).filter(|x| x[1] > threshold && x[1] > x[0] && x[1] >= x[2]).count();
    let mut best = 0.0f64;
    for lag in (fps * 0.25).round() as usize..=(n/2).min((fps * 1.5).round() as usize) {
        let corr = flux.iter().zip(&flux[lag..]).map(|(a,b)| a*b).sum::<f64>();
        best = best.max(corr / power);
    }
    (best, peaks as f64 * fps / n as f64)
}

#[test]
fn rhythm_handles_silence_and_repetition() {
    assert_eq!(rhythm(&mut [0.0; 200]), (0.0, 0.0));
    let mut hits = [0.0; 440];
    for i in (5..440).step_by(22) { hits[i] = 1.0; }
    let (pulse, rate) = rhythm(&mut hits);
    assert!(pulse > 0.9 && (1.9..2.1).contains(&rate));
    assert_eq!(rhythm(&mut [0.0, 1.0, 0.0]).0, 0.0);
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

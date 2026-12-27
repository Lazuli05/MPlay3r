use std::f32::consts::PI;
use std::path::Path;

use rustfft::num_complex::Complex;
use rustfft::FftPlanner;

use crate::decode::{decode_excerpts, TARGET_SR};

pub const ANALYSIS_VERSION: i32 = 3;
pub const VECTOR_LEN: usize = 40;
pub const MFCC_START: usize = 25;
pub const N_MFCC: usize = 12;
pub const TEMPO_BPM: usize = 38;
pub const TEMPO_CONFIDENCE: usize = 39;
const N_MEL: usize = 26;

const FFT_SIZE: usize = 1024;
const HOP_SIZE: usize = 512;
const HALF: usize = FFT_SIZE / 2 + 1;
const CENTROID: usize = 14;
const BANDWIDTH: usize = 16;
const FLATNESS: usize = 17;
const ROLLOFF: usize = 18;
const ZCR: usize = 19;
const FLUX: usize = 20;
const RMS: usize = 21;
const BAND_EDGES_HZ: [f32; 8] = [20.0, 80.0, 200.0, 500.0, 1200.0, 3000.0, 7000.0, 11025.0];

#[derive(Debug, Clone)]
pub struct DspResult {
    pub vector: [f32; VECTOR_LEN],
    pub loudness: f64,
    pub loudness_range: f64,
    pub energy: f64,
}

pub fn analyse_path(path: &Path) -> Result<DspResult, String> {
    analyse_excerpts(&decode_excerpts(path)?)
}

pub fn analyse_excerpts(excerpts: &[Vec<f32>]) -> Result<DspResult, String> {
    let fft = FftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
    let hann: Vec<f32> = (0..FFT_SIZE)
        .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / FFT_SIZE as f32).cos())
        .collect();
    let nyquist = (TARGET_SR as f32 * 0.5) as f64;
    let bin_hz: [f32; HALF] = std::array::from_fn(|k| k as f32 * TARGET_SR as f32 / FFT_SIZE as f32);
    let bin_of = |hz: f32| hz * FFT_SIZE as f32 / TARGET_SR as f32;
    let band_bins: [(usize, usize); 7] = std::array::from_fn(|b| {
        let lo = (bin_of(BAND_EDGES_HZ[b]).floor() as usize).clamp(1, HALF - 1);
        (lo, (bin_of(BAND_EDGES_HZ[b + 1]).ceil() as usize).clamp(lo + 1, HALF))
    });
    let mel = mel_filterbank(&bin_hz);
    let dct: [[f64; N_MEL]; N_MFCC] = std::array::from_fn(|c| {
        std::array::from_fn(|m| (std::f64::consts::PI * (c + 1) as f64 * (m as f64 + 0.5) / N_MEL as f64).cos())
    });

    let mut spectrum = vec![Complex::new(0.0f32, 0.0f32); FFT_SIZE];
    let mut fft_scratch = vec![Complex::new(0.0f32, 0.0f32); fft.get_inplace_scratch_len()];
    let mut total_weight = 0.0f64;
    let mut weighted = [0.0f64; VECTOR_LEN];
    let mut block_db = Vec::<f64>::new();
    let mut fluxes = Vec::<f64>::new();
    let mut tempos: Vec<(f64, f64, f64)> = Vec::new();

    for samples in excerpts.iter().filter(|s| s.len() >= FFT_SIZE) {
        let block_len = (TARGET_SR as usize * 4) / 10;
        for block in samples.windows(block_len).step_by(block_len / 2) {
            let ms = block.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>() / block_len as f64;
            let db = -0.691 + 10.0 * ms.log10();
            if ms > 1e-12 && db > -70.0 {
                block_db.push(db);
            }
        }

        let mut sum = [0.0f64; VECTOR_LEN];
        let mut squares = [0.0f64; VECTOR_LEN];
        let mut envelope = Vec::with_capacity(samples.len() / HOP_SIZE);
        let mut log_mag = [0.0f32; HALF];
        let mut persistent = [0.0f32; HALF];
        let (mut harmonic, mut magnitude) = (0.0f64, 0.0f64);

        for (f, frame) in samples.windows(FFT_SIZE).step_by(HOP_SIZE).enumerate() {
            let mut x = [0.0f64; VECTOR_LEN];
            let energy = frame.iter().map(|&s| s as f64 * s as f64).sum::<f64>();
            let crossings = frame.windows(2).filter(|w| (w[1] >= 0.0) != (w[0] >= 0.0)).count();
            x[ZCR] = crossings as f64 / (FFT_SIZE - 1) as f64;
            x[RMS] = (energy / FFT_SIZE as f64).sqrt();

            for ((bin, &s), &w) in spectrum.iter_mut().zip(frame).zip(&hann) {
                *bin = Complex::new(s * w, 0.0);
            }
            fft.process_with_scratch(&mut spectrum, &mut fft_scratch);
            let powers: [f32; HALF] = std::array::from_fn(|k| spectrum[k].norm_sqr());

            let (mut total_power, mut weighted_freq, mut log_mag_sum, mut mag_sum, mut flux) = (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
            for k in 0..HALF {
                let mag = powers[k].sqrt();
                let now = (1.0 + mag).ln();
                flux += (now - log_mag[k]).max(0.0) as f64;
                log_mag[k] = now;
                if k > 0 {
                    total_power += powers[k] as f64;
                    weighted_freq += powers[k] as f64 * bin_hz[k] as f64;
                    mag_sum += mag as f64;
                    log_mag_sum += (mag as f64 + 1e-10).ln();
                }
            }
            if f > 0 {
                x[FLUX] = flux / HALF as f64;
                envelope.push(x[FLUX]);
            }

            let mut local: f32 = log_mag[1..=5].iter().sum();
            for k in 1..HALF {
                let m = log_mag[k];
                if k > 5 { local -= log_mag[k - 5]; }
                if k > 1 && k + 4 < HALF { local += log_mag[k + 4]; }
                let bins = (k + 5).min(HALF) - k.saturating_sub(4).max(1);
                let across = local / bins as f32;
                let along = persistent[k];
                persistent[k] += (m - along) * 0.2;
                if f > 0 {
                    let mask = along * along / (along * along + across * across + 1e-12);
                    harmonic += (m * mask) as f64;
                    magnitude += m as f64;
                }
            }

            let power_denom = total_power + 1e-12;
            let log_mel: [f64; N_MEL] = std::array::from_fn(|m| {
                let e: f64 = mel[m].iter().map(|&(k, w)| powers[k] as f64 * w as f64).sum();
                (e / power_denom + 1e-8).ln()
            });
            for (c, row) in dct.iter().enumerate() {
                x[MFCC_START + c] = row.iter().zip(&log_mel).map(|(a, b)| a * b).sum::<f64>();
            }
            for (b, &(lo, hi)) in band_bins.iter().enumerate() {
                let band: f64 = powers[lo..hi].iter().map(|&p| p as f64).sum();
                x[b] = (band / power_denom + 1e-6).ln();
            }

            let loud = total_power > 1e-12;
            let centroid_hz = if loud { weighted_freq / total_power } else { 0.0 };
            let mut spread = 0.0f64;
            let mut cum = 0.0f64;
            let mut roll_hz = None;
            for k in 1..HALF {
                let (power, hz) = (powers[k] as f64, bin_hz[k] as f64);
                spread += power * (hz - centroid_hz) * (hz - centroid_hz);
                cum += power;
                if roll_hz.is_none() && cum >= total_power * 0.85 {
                    roll_hz = Some(hz);
                }
            }
            x[CENTROID] = centroid_hz / nyquist;
            x[BANDWIDTH] = if loud { (spread / total_power).sqrt() / nyquist } else { 0.0 };
            x[ROLLOFF] = roll_hz.unwrap_or(0.0) / nyquist;
            let arith = mag_sum / (HALF - 1) as f64;
            let geom = (log_mag_sum / (HALF - 1) as f64).exp();
            x[FLATNESS] = if arith > 1e-10 { (geom / arith).clamp(0.0, 1.0) } else { 0.0 };

            for i in 0..VECTOR_LEN {
                sum[i] += x[i];
                squares[i] += x[i] * x[i];
            }
        }

        let frames = (samples.len() - FFT_SIZE) / HOP_SIZE + 1;
        let mut win = sum.map(|s| s / frames as f64);
        let deviation = |i: usize| (squares[i] / frames as f64 - (sum[i] / frames as f64).powi(2)).max(0.0).sqrt();
        for b in 0..7 {
            win[7 + b] = deviation(b);
        }
        win[CENTROID + 1] = deviation(CENTROID);
        win[RMS] = deviation(RMS);
        win[FLUX] = if frames > 1 { sum[FLUX] / (frames - 1) as f64 } else { 0.0 };
        fluxes.extend(&envelope);
        let (pulse, density, bpm, confidence) = rhythm(&mut envelope);
        win[22] = pulse;
        win[23] = harmonic / magnitude.max(1e-12);
        win[24] = density;

        let weight = samples.len() as f64;
        total_weight += weight;
        if bpm > 0.0 {
            tempos.push((bpm, confidence, weight));
        }
        for i in 0..VECTOR_LEN {
            weighted[i] += win[i] * weight;
        }
    }

    if total_weight <= 0.0 {
        return Err("audio too short for DSP analysis".into());
    }

    let mut vector = weighted.map(|v| Some((v / total_weight) as f32).filter(|v| v.is_finite()).unwrap_or(0.0));
    let (bpm, confidence) = agree_tempo(&tempos, total_weight);
    vector[TEMPO_BPM] = bpm as f32;
    vector[TEMPO_CONFIDENCE] = confidence as f32;

    let (loudness, loudness_range) = compute_loudness_stats(&block_db);
    let flux_mean = fluxes.iter().sum::<f64>() / fluxes.len().max(1) as f64;
    let loud_norm = ((loudness + 30.0) / 25.0).clamp(0.0, 1.0);
    let flux_norm = (flux_mean / 0.25).clamp(0.0, 1.0);
    let rms_dyn = (vector[RMS] as f64 / 0.12).clamp(0.0, 1.0);
    let energy = (loud_norm * 0.55 + flux_norm * 0.30 + rms_dyn * 0.15).clamp(0.0, 1.0);

    Ok(DspResult { vector, loudness, loudness_range, energy })
}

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
    let level = |blocks: &[f64]| {
        let sum = blocks.iter().map(|&db| 10.0f64.powf((db + 0.691) / 10.0)).sum::<f64>();
        -0.691 + 10.0 * (sum / blocks.len() as f64).max(1e-12).log10()
    };
    let ungated = level(block_db);
    let gate = ungated - 10.0;
    let gated: Vec<f64> = block_db.iter().copied().filter(|&db| db >= gate).collect();
    let integrated = if gated.is_empty() { ungated } else { level(&gated) };

    let mut sorted = if gated.is_empty() { block_db.to_vec() } else { gated };
    sorted.sort_by(|a, b| a.total_cmp(b));
    let p10 = sorted[((sorted.len() - 1) as f64 * 0.10).round() as usize];
    let p95 = sorted[((sorted.len() - 1) as f64 * 0.95).round() as usize];
    let lra = (p95 - p10).max(0.0);

    (integrated, lra)
}

pub fn vector_to_blob(v: &[f32; VECTOR_LEN]) -> Vec<u8> {
    v.iter().flat_map(|f| f.to_le_bytes()).collect()
}

pub fn blob_to_vector(blob: &[u8]) -> Option<Vec<f32>> {
    let (floats, rest) = blob.as_chunks::<4>();
    (floats.len() == VECTOR_LEN && rest.is_empty()).then(|| floats.iter().map(|b| f32::from_le_bytes(*b)).collect())
}

//! Turns the newest output samples into log-spaced band levels (0..1) for
//! visualizers. Runs on request from JavaScript, never in the audio callback.

use std::sync::Arc;

use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};

pub const FFT_SIZE: usize = 2048;
const MIN_HZ: f64 = 30.0;
const MAX_HZ: f64 = 16_000.0;
/// Levels below this many dB under full scale draw as zero.
const FLOOR_DB: f64 = 70.0;

pub struct Analyzer {
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    window_sum: f32,
    buf: Vec<Complex<f32>>,
    samples: Vec<f32>,
    /// FFT scratch, reused between calls.
    scratch: Vec<Complex<f32>>,
    /// Bin ranges per band for the last (rate, count) asked for.
    edges: Vec<(usize, usize)>,
    edges_key: (u32, usize),
}

impl Analyzer {
    pub fn new() -> Self {
        let fft = FftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
        // Hann window.
        let window: Vec<f32> = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32).cos())
            .collect();
        let window_sum = window.iter().sum();
        Self { window, window_sum, buf: vec![Complex::default(); FFT_SIZE], samples: Vec::with_capacity(FFT_SIZE),
            scratch: vec![Complex::default(); fft_scratch_len(&fft)],
            edges: Vec::new(),
            edges_key: (0, 0),
            fft,
        }
    }

    /// Scratch space for the caller to fill with the newest `FFT_SIZE` samples.
    pub fn samples_mut(&mut self) -> &mut Vec<f32> {
        &mut self.samples
    }

    pub fn bands(&mut self, rate: u32, count: usize) -> Vec<f64> {
        let count = count.clamp(1, 512);
        if rate == 0 || self.samples.len() < FFT_SIZE {
            return vec![0.0; count];
        }
        for (i, slot) in self.buf.iter_mut().enumerate() {
            *slot = Complex::new(self.samples[i] * self.window[i], 0.0);
        }
        self.fft.process_with_scratch(&mut self.buf, &mut self.scratch);

        if self.edges_key != (rate, count) {
            let bin_hz = rate as f64 / FFT_SIZE as f64;
            let max_hz = MAX_HZ.min(rate as f64 / 2.0);
            let last_bin = FFT_SIZE / 2 - 1;
            self.edges = (0..count)
                .map(|b| {
                    let lo = MIN_HZ * (max_hz / MIN_HZ).powf(b as f64 / count as f64);
                    let hi = MIN_HZ * (max_hz / MIN_HZ).powf((b + 1) as f64 / count as f64);
                    let k_lo = ((lo / bin_hz).floor() as usize).clamp(1, last_bin);
                    let k_hi = ((hi / bin_hz).ceil() as usize).clamp(k_lo + 1, last_bin + 1);
                    (k_lo, k_hi)
                })
                .collect();
            self.edges_key = (rate, count);
        }
        let norm = 2.0 / self.window_sum as f64;
        let buf = &self.buf;
        self.edges
            .iter()
            .map(|&(k_lo, k_hi)| {
                let peak = buf[k_lo..k_hi].iter().map(|c| c.norm_sqr()).fold(0.0f32, f32::max).sqrt();
                let db = 20.0 * (peak as f64 * norm + 1e-12).log10();
                ((db + FLOOR_DB) / FLOOR_DB).clamp(0.0, 1.0)
            })
            .collect()
    }
}

fn fft_scratch_len(fft: &Arc<dyn Fft<f32>>) -> usize {
    fft.get_inplace_scratch_len()
}

impl Default for Analyzer {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sine_lights_the_right_band() {
        let rate = 48_000;
        let mut a = Analyzer::new();
        let hz = 1000.0;
        *a.samples_mut() = (0..FFT_SIZE)
            .map(|i| (2.0 * std::f32::consts::PI * hz * i as f32 / rate as f32).sin() * 0.5)
            .collect();
        let bands = a.bands(rate, 32);
        let loudest = bands.iter().enumerate().max_by(|x, y| x.1.total_cmp(y.1)).unwrap().0;
        // 1 kHz on a 30 Hz..16 kHz log scale sits a little past the middle.
        let expected = ((hz as f64 / MIN_HZ).ln() / (MAX_HZ / MIN_HZ).ln() * 32.0) as usize;
        assert!(loudest.abs_diff(expected) <= 1, "loudest band {loudest}, expected {expected}");
        assert!(bands[loudest] > 0.8);
    }
}

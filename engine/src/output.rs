use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use rtrb::{Consumer, Producer, RingBuffer};

use crate::shared::Shared;
use crate::OutputInfo;

pub struct Output {
    pub _stream: cpal::Stream,
    pub producer: Producer<f32>,
    pub format: OutputInfo,
    failed: Arc<AtomicBool>,
}

impl Output {
    pub fn is_failed(&self) -> bool {
        self.failed.load(Ordering::Acquire)
    }
}

pub fn default_device_name() -> Option<String> {
    let host = cpal::default_host();
    let device = host.default_output_device()?;
    Some(device.name().unwrap_or_else(|_| "Unknown device".into()))
}

const BUFFER_SECS: f32 = 0.5;

pub fn open(shared: Arc<Shared>) -> Result<Output, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "No audio output device found".to_string())?;
    let name = device.name().unwrap_or_else(|_| "Unknown device".into());
    let supported = device
        .default_output_config()
        .map_err(|e| format!("Could not read the output device's format: {e}"))?;
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.config();
    let rate = config.sample_rate.0;
    let channels = config.channels as usize;

    let frames = (rate as f32 * BUFFER_SECS) as usize;
    let (producer, consumer) = RingBuffer::<f32>::new(frames * channels);
    let failed = Arc::new(AtomicBool::new(false));

    let stream = match sample_format {
        SampleFormat::F32 => build::<f32>(&device, &config, consumer, shared.clone(), failed.clone()),
        SampleFormat::F64 => build::<f64>(&device, &config, consumer, shared.clone(), failed.clone()),
        SampleFormat::I16 => build::<i16>(&device, &config, consumer, shared.clone(), failed.clone()),
        SampleFormat::I32 => build::<i32>(&device, &config, consumer, shared.clone(), failed.clone()),
        SampleFormat::U16 => build::<u16>(&device, &config, consumer, shared.clone(), failed.clone()),
        other => return Err(format!("Output sample format {other} is not supported yet")),
    }?;
    stream
        .play()
        .map_err(|e| format!("Could not start the output stream: {e}"))?;

    Ok(Output {
        _stream: stream,
        producer,
        format: OutputInfo {
            device: name,
            sample_rate: rate,
            channels: channels as u32,
            sample_format: sample_format.to_string(),
            resampling: false,
            exclusive: false,
        },
        failed,
    })
}

fn build<T>(
    device: &cpal::Device,
    config: &StreamConfig,
    mut consumer: Consumer<f32>,
    shared: Arc<Shared>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = config.channels as usize;
    let err_shared = shared.clone();
    let mut gain = f32::from_bits(shared.gain.load(Ordering::Relaxed));

    device
        .build_output_stream(
            config,
            move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
                if shared.flush_req.load(Ordering::Acquire) {
                    let n = consumer.slots();
                    if let Ok(chunk) = consumer.read_chunk(n) {
                        chunk.commit_all();
                    }
                    shared
                        .played_frames
                        .fetch_add((n / channels) as u64, Ordering::AcqRel);
                    shared.flush_req.store(false, Ordering::Release);
                }

                if shared.paused.load(Ordering::Relaxed) {
                    data.fill(T::EQUILIBRIUM);
                    return;
                }

                let target = f32::from_bits(shared.gain.load(Ordering::Relaxed));
                let avail = (consumer.slots().min(data.len()) / channels) * channels;
                let mut written = 0;
                if avail > 0 {
                    if let Ok(chunk) = consumer.read_chunk(avail) {
                        let mut scope = shared.scope.try_lock();
                        let (a, b) = chunk.as_slices();
                        let inv = 1.0 / channels as f32;
                        let mut out_frames = data[..avail].chunks_exact_mut(channels);
                        for src in [a, b] {
                            for (frame, dst) in src.chunks_exact(channels).zip(&mut out_frames) {
                                gain += (target - gain) * 0.002;
                                let mut mono = 0.0f32;
                                for (&s, d) in frame.iter().zip(dst.iter_mut()) {
                                    *d = T::from_sample((s * gain).clamp(-1.0, 1.0));
                                    mono += s;
                                }
                                if let Some(scope) = scope.as_mut() {
                                    scope.push(mono * inv);
                                }
                            }
                        }
                        chunk.commit_all();
                        written = avail;
                    }
                }
                data[written..].fill(T::EQUILIBRIUM);
                shared
                    .played_frames
                    .fetch_add((written / channels) as u64, Ordering::AcqRel);
            },
            move |err| {
                failed.store(true, Ordering::Release);
                err_shared.set_error(format!("Audio output error: {err}"));
            },
            None,
        )
        .map_err(|e| format!("Could not open the output stream: {e}"))
}

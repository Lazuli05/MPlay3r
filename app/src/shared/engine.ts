// Types shared by the main process, the preload bridge and the UI.
// They mirror what the Rust engine (../engine) exposes through napi-rs.

export type PlaybackState = 'stopped' | 'playing' | 'paused'

/** Format of the track being decoded, as read from the file. */
export interface TrackFormat {
  codec: string
  sampleRate: number
  channels: number
  /** Bits per sample of the source, when the codec has one (FLAC, WAV, ALAC). */
  bitsPerSample: number | null
}

/** Where the samples go after decoding. */
export interface OutputInfo {
  device: string
  sampleRate: number
  channels: number
  /** e.g. "f32", "i16", "i24", "i32" */
  sampleFormat: string
  /** True when the engine has to resample the track to the device rate. */
  resampling: boolean
  /** True for WASAPI exclusive / ALSA hw (bit-perfect paths). */
  exclusive: boolean
}

export interface EngineStatus {
  state: PlaybackState
  /** Index into the queue, -1 when the queue is empty. */
  index: number
  path: string | null
  positionSecs: number
  durationSecs: number
  volume: number
  format: TrackFormat | null
  output: OutputInfo | null
  /** Last error from the engine, cleared on the next successful track start. */
  error: string | null
}

export interface EngineInfo {
  /** False when the native module has not been built yet. */
  available: boolean
  version: string | null
  loadError: string | null
}

/** Commands the UI can send. The main process forwards them to the engine. */
export interface EngineCommands {
  setQueue(paths: string[], startIndex: number): void
  /** Replaces the tracks after the one playing, without interrupting it. */
  setUpcoming(paths: string[]): void
  play(): void
  pause(): void
  toggle(): void
  stop(): void
  next(): void
  previous(): void
  jump(index: number): void
  seek(seconds: number): void
  setVolume(volume: number): void
}

export type EngineCommand = keyof EngineCommands

/** Number of spectrum bands the engine produces for visualizers. */
export const SPECTRUM_BANDS = 64

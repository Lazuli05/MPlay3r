export type PlaybackState = 'stopped' | 'playing' | 'paused'

export interface TrackFormat {
  codec: string
  sampleRate: number
  channels: number
  bitsPerSample: number | null
}

export interface OutputInfo {
  device: string
  sampleRate: number
  channels: number
  sampleFormat: string
  resampling: boolean
  exclusive: boolean
}

export interface EngineStatus {
  state: PlaybackState
  index: number
  path: string | null
  positionSecs: number
  durationSecs: number
  volume: number
  format: TrackFormat | null
  output: OutputInfo | null
  error: string | null
}

export interface EngineInfo {
  available: boolean
  version: string | null
  loadError: string | null
}

export interface EngineCommands {
  setQueue(paths: string[], startIndex: number): void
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

export const SPECTRUM_BANDS = 64

export const ENGINE_COMMANDS: readonly EngineCommand[] = [
  'setQueue', 'setUpcoming', 'play', 'pause', 'toggle', 'stop', 'next', 'previous', 'jump', 'seek', 'setVolume'
]

export function engineCommands(run: (name: EngineCommand, args: unknown[]) => void): EngineCommands {
  return Object.fromEntries(
    ENGINE_COMMANDS.map((name) => [name, (...args: unknown[]) => run(name, args)])
  ) as unknown as EngineCommands
}

export const IDLE_STATUS: EngineStatus = {
  state: 'stopped', index: -1, path: null, positionSecs: 0, durationSecs: 0,
  volume: 1, format: null, output: null, error: null
}

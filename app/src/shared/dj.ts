// The DJ: types shared by the main process, the preload bridge and the UI.
// See docs/dj-module-spec.md.

/** Length of the DSP feature vector the native module writes. */
export const DJ_VECTOR_LEN = 25

export const DJ_VECTOR_LAYOUT = [
  'band_mean_20_80',
  'band_mean_80_200',
  'band_mean_200_500',
  'band_mean_500_1200',
  'band_mean_1200_3000',
  'band_mean_3000_7000',
  'band_mean_7000_11025',
  'band_std_20_80',
  'band_std_80_200',
  'band_std_200_500',
  'band_std_500_1200',
  'band_std_1200_3000',
  'band_std_3000_7000',
  'band_std_7000_11025',
  'spectral_centroid_mean',
  'spectral_centroid_std',
  'spectral_bandwidth_mean',
  'spectral_flatness_mean',
  'spectral_rolloff85_mean',
  'zcr_mean',
  'spectral_flux_mean',
  'rms_std',
  'pulse_regularity',
  'harmonic_share',
  'onsets_per_second'
] as const

export type DjGenreMode = 'loose' | 'normal' | 'strict'
export type DjNoRepeatHours = 1 | 6 | 24 | 72

export type DjSeedKind = 'queue' | 'track' | 'random' | 'genre'

export interface DjSeed {
  kind: DjSeedKind
  /** The album or playlist tracks, or one song. */
  paths: string[]
  /** "Blonde", "Nights", "Random: Nights", "Jazz". */
  label: string
}

export interface DjOptions {
  /** 0 focused .. 1 adventurous. */
  variety: number
  noRepeatHours: number
  genre: DjGenreMode
  /** Families jumped to by recent genre changes, so they aren't picked again. */
  recentGenreChanges?: string[]
}

export interface DjRequest {
  seed: DjSeed
  /** Queue boundary, newest first, only for transitions and cooldowns. */
  transition?: string[]
  /** Completed DJ picks, newest first. */
  recent: string[]
  /** Skipped in this session, newest first. */
  skipped: string[]
  /** Everything currently in the queue. */
  exclude: string[]
  /** How many picks to return. */
  count: number
  options?: Partial<DjOptions>
}

export interface DjPick {
  path: string
  score: number
  reasons: string[]
}

export interface DjResult {
  picks: DjPick[]
  /** 'tags' when the DSP analysis isn't available or mostly not done. */
  mode: 'full' | 'tags'
  /** Echoed back; for changeGenre, the new seed. */
  seed: DjSeed
}

export interface DjFailedFile {
  path: string
  error: string
}

export interface DjStatus {
  /** The native analysis module is loaded. */
  available: boolean
  analysed: number
  total: number
  failed: number
  running: boolean
  paused: boolean
  current: string | null
  failedFiles: DjFailedFile[]
}

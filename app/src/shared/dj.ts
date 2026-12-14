// The DJ: types shared by the main process, the preload bridge and the UI.
// See docs/dj-module-spec.md.

/** Length of the DSP feature vector the native module writes (analysis version 3). */
export const DJ_VECTOR_LEN = 40
/** Entries 0..DJ_SOUND_DIMS describe the sound; the rest is tempo. */
export const DJ_SOUND_DIMS = 38
export const DJ_TEMPO_BPM = 38
export const DJ_TEMPO_CONFIDENCE = 39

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
  'onsets_per_second',
  ...Array.from({ length: 12 }, (_, i) => `mfcc_${i + 1}`),
  'reserved',
  'tempo_bpm',
  'tempo_confidence'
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

/**
 * The DJ's real parameters. A candidate's score is
 *   (sum of weight x similarity over the parts both songs have) / (sum of those weights)
 *   minus any penalties,
 * and each pick is drawn from the best `topK` with probability proportional to
 * exp(score / temperature).
 */
export interface DjTuning {
  /** Weight of shared genre tags (TF-IDF cosine over exact tags and tag words). */
  wTags: number
  /** Weight of tags that appear together across the library (latent tag SVD), so "trap" relates to "cloud rap". */
  wRelatedTags: number
  /** Weight of direct sound similarity (decorrelated timbre, spectrum, rhythm and voice features). */
  wSound: number
  /** Weight of how alike the songs' genres sound on average across your library. */
  wGenreSound: number
  /** Weight of staying near the current intensity (loudness, brightness, density). */
  wIntensity: number
  /** Weight of tempo matching with the previous song. */
  wTempo: number
  /** Weight of release year closeness. */
  wEra: number
  /** Songs it takes for the seed's pull to halve as the session moves on. */
  seedHalfLife: number
  /** Softmax temperature: a score gap of one temperature makes a song e (2.7x) less likely. */
  temperature: number
  /** Number of best-scoring songs the pick is drawn from. */
  topK: number
  /** Years apart at which era similarity falls to 37%. */
  eraYears: number
  /** Tempo difference (percent) at which tempo similarity falls to 37%. Half and double time count at 70%. */
  tempoPct: number
  /** Intensity distance (in typical within-album spreads) at which intensity similarity falls to 37%. */
  intensitySpread: number
  /** Subtracted when the artist is one of the last 2 songs'. */
  penaltyArtist: number
  /** Subtracted when the album is among the last 8 songs'. */
  penaltyAlbum: number
  /** Subtracted when a song sounds and is tagged like something skipped this session. */
  penaltySkip: number
  /** Subtracted from songs under 75 seconds (skits, intros) unless the seed is one. */
  penaltyShort: number
}

export const DEFAULT_TUNING: DjTuning = {
  wTags: 0.28,
  wRelatedTags: 0.12,
  wSound: 0.30,
  wGenreSound: 0.06,
  wIntensity: 0.12,
  wTempo: 0.06,
  wEra: 0.06,
  seedHalfLife: 4,
  temperature: 0.06,
  topK: 24,
  eraYears: 15,
  tempoPct: 6,
  intensitySpread: 2,
  penaltyArtist: 0.25,
  penaltyAlbum: 0.30,
  penaltySkip: 0.25,
  penaltyShort: 0.18
}

/** Fills missing or invalid values with the defaults and clamps to sane ranges. */
export function cleanTuning(raw: unknown): DjTuning {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = { ...DEFAULT_TUNING }
  const range: Record<keyof DjTuning, [number, number]> = {
    wTags: [0, 1], wRelatedTags: [0, 1], wSound: [0, 1], wGenreSound: [0, 1], wIntensity: [0, 1], wTempo: [0, 1], wEra: [0, 1],
    seedHalfLife: [1, 50], temperature: [0.005, 1], topK: [1, 200], eraYears: [1, 100], tempoPct: [1, 50],
    intensitySpread: [0.25, 10], penaltyArtist: [0, 1], penaltyAlbum: [0, 1], penaltySkip: [0, 1], penaltyShort: [0, 1]
  }
  for (const k of Object.keys(range) as (keyof DjTuning)[]) {
    const v = o[k]
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(range[k][1], Math.max(range[k][0], v))
  }
  out.topK = Math.round(out.topK)
  return out
}

export interface DjOptions {
  /** Old 0..1 slider; only used for the temperature when no tuning is given. */
  variety: number
  tuning?: DjTuning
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

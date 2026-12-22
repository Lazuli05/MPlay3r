export const DJ_VECTOR_LEN = 40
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
  paths: string[]
  label: string
}

export interface DjTuning {
  wTags: number
  wRelatedTags: number
  wSound: number
  wGenreSound: number
  wIntensity: number
  wTempo: number
  wEra: number
  seedHalfLife: number
  temperature: number
  topK: number
  eraYears: number
  tempoPct: number
  intensitySpread: number
  penaltyArtist: number
  penaltyAlbum: number
  penaltySkip: number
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
  variety: number
  tuning?: DjTuning
  noRepeatHours: number
  genre: DjGenreMode
  recentGenreChanges?: string[]
}

export interface DjRequest {
  seed: DjSeed
  transition?: string[]
  recent: string[]
  skipped: string[]
  exclude: string[]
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
  mode: 'full' | 'tags'
  seed: DjSeed
}

export interface DjFailedFile {
  path: string
  error: string
}

export interface DjStatus {
  available: boolean
  analysed: number
  total: number
  failed: number
  running: boolean
  paused: boolean
  current: string | null
  failedFiles: DjFailedFile[]
}

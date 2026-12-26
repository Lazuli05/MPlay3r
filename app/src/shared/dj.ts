export const DJ_VECTOR_LEN = 40
export const DJ_SOUND_DIMS = 38
export const DJ_TEMPO_BPM = 38
export const DJ_TEMPO_CONFIDENCE = 39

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

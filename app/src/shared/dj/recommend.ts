import { calibrateMotion, continuity, dot as soundDot, type Motion, learnSounds, mixSounds, soundLink, type GenreSound, type SoundMix } from './sounds'
import { normalise } from '@shared/library'
import {
  DEFAULT_TUNING,
  DJ_SOUND_DIMS,
  DJ_TEMPO_BPM,
  DJ_TEMPO_CONFIDENCE,
  DJ_VECTOR_LEN,
  type DjTuning,
  type DjGenreMode,
  type DjOptions,
  type DjPick,
  type DjRequest,
  type DjResult,
  type DjSeed
} from '@shared/dj'
import {
  GENRE_CHANGE_TOP_K,
  LOOSE_TAG_WEIGHT_SCALE,
  MAX_DURATION_SECS,
  MIN_ANALYSED_FRAC,
  MIN_DURATION_SECS,
  MIN_GENRE_CHANGE_TRACKS,
  RANDOM_ANALYSED_BOOST,
  RANDOM_MIN_DURATION_SECS,
  RANDOM_NO_REPEAT_HOURS,
  RANDOM_PLAY_EXPONENT,
  EMA_RETAIN,
  EMA_HISTORY,
  SKIP_AVOID_LIMIT,
  SKIP_SIM_THRESHOLD,
  SKIT_DURATION_SECS,
  STRICT_TAG_SIM_MIN,
  SVD_DIM,
  SVD_OVERSAMPLE,
  SVD_POWER_ITERS,
  TEMP_BASE,
  TEMP_VARIETY_SCALE
} from './constants'
import { buildTagInfo, displayTag } from './genres'
import { rankMoods, type Mood } from './mood'

export interface TrackMetadataInput {
  path: string
  title: string
  artist: string | null
  album: string | null
  albumArtist: string | null
  albumId: string
  genre: string | null
  year: number | null
  duration: number
}

export interface FeatureInput {
  path: string
  loudness?: number | null
  loudnessRange?: number | null
  energy?: number | null
  vector?: Float32Array | number[] | null
  error?: string | null
}

export interface PlayRecord {
  count: number
  last: number
}

export interface CatalogueTrack {
  index: number
  motion: Motion | null
  mood: Mood | null
  pathKey: string
  path: string
  albumId: string
  artistKey: string
  exactTags: string[]
  year: number | null
  duration: number
  hasDsp: boolean
  energy: number | null
  bpm: number | null
  bpmConf: number
  tfidfStart: number
  tfidfEnd: number
  hasTags: boolean
}

export interface DjCatalogue {
  tracks: CatalogueTrack[]
  byPath: Map<string, number>
  analysedCount: number
  dspReady: boolean
  vocabSize: number
  tfidfTermIds: Int32Array
  tfidfWeights: Float32Array
  svdDim: number
  svdFlat: Float32Array
  dspFlat: Float32Array
  genreSounds: Map<string, GenreSound>
  trackSounds: (SoundMix | null)[]
  tagIndex: Map<string, { indices: number[]; svdCentroid: Float32Array | null }>
}

export interface RecommendContext {
  catalogue: DjCatalogue
  recentHistoryPaths: Set<string>
  plays: Record<string, PlayRecord>
  nowMs?: number
  rng?: () => number
}

const DEFAULT_OPTIONS: Required<Omit<DjOptions, 'tuning'>> & Pick<DjOptions, 'tuning'> = {
  variety: 0.35,
  noRepeatHours: 6,
  genre: 'normal',
  recentGenreChanges: [],
  tuning: undefined
}

const normPathKey = (p: string): string => p.replace(/\//g, '\\').toLowerCase()
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))

type Vec = Float32Array | Float64Array

function dotAt(a: Vec, ao: number, b: Vec, bo: number, len: number): number {
  let s = 0
  for (let d = 0; d < len; d++) s += a[ao + d] * b[bo + d]
  return s
}

function addAt(into: Vec, from: Vec, off: number, w = 1): void {
  for (let d = 0; d < into.length; d++) into[d] += from[off + d] * w
}

function normalizeAt(v: Vec, from = 0, to = v.length): void {
  let s = 0
  for (let i = from; i < to; i++) s += v[i] * v[i]
  if (s <= 1e-12) return
  const inv = 1 / Math.sqrt(s)
  for (let i = from; i < to; i++) v[i] *= inv
}

function weightedPick<T>(items: T[], weights: ArrayLike<number>, rng: () => number): T {
  let total = 0
  for (let i = 0; i < weights.length; i++) total += weights[i]
  let r = rng() * total
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

export function buildCatalogue(
  rawTracks: TrackMetadataInput[],
  rawFeatures: FeatureInput[],
  nativeAvailable = true
): DjCatalogue {
  const n = rawTracks.length
  const featureMap = new Map<string, FeatureInput>()
  for (const f of rawFeatures) {
    if (!f.error && f.vector && f.vector.length === DJ_VECTOR_LEN) {
      featureMap.set(normPathKey(f.path), f)
    }
  }

  const parsedTokens: Array<Array<[string, number]>> = new Array(n)
  const exactTagsList: string[][] = new Array(n)
  const termToId = new Map<string, number>()
  const dfCounts: number[] = []
  let totalNnz = 0

  for (let i = 0; i < n; i++) {
    const info = buildTagInfo(rawTracks[i].genre)
    exactTagsList[i] = info.exact
    parsedTokens[i] = info.tokens
    totalNnz += info.tokens.length
    for (const [term] of info.tokens) {
      let id = termToId.get(term)
      if (id === undefined) {
        id = dfCounts.push(0) - 1
        termToId.set(term, id)
      }
      dfCounts[id]++
    }
  }

  const vocabSize = dfCounts.length
  const vocabIdf = Float32Array.from(dfCounts, (df) => Math.log((n + 1) / (df + 1)) + 1)

  const tfidfTermIds = new Int32Array(totalNnz)
  const tfidfWeights = new Float32Array(totalNnz)
  const dspSum = new Float64Array(DJ_VECTOR_LEN)
  const dspSq = new Float64Array(DJ_VECTOR_LEN)
  const dspRaw: Array<Float32Array | number[] | null> = new Array(n)

  const tracks: CatalogueTrack[] = new Array(n)
  const byPath = new Map<string, number>()
  let cursor = 0
  let analysedCount = 0

  for (let i = 0; i < n; i++) {
    const rt = rawTracks[i]
    const start = cursor
    for (const [term, weight] of parsedTokens[i]) {
      const tid = termToId.get(term)!
      tfidfTermIds[cursor] = tid
      tfidfWeights[cursor++] = weight * vocabIdf[tid]
    }
    const end = cursor
    normalizeAt(tfidfWeights, start, end)

    const pathKey = normPathKey(rt.path)
    const feat = featureMap.get(pathKey) ?? null
    const vec = feat?.vector ?? null
    dspRaw[i] = vec
    if (vec) {
      analysedCount++
      for (let d = 0; d < DJ_VECTOR_LEN; d++) {
        const v = Number.isFinite(vec[d]) ? vec[d] : 0
        dspSum[d] += v
        dspSq[d] += v * v
      }
    }

    tracks[i] = {
      index: i,
      motion: null,
      mood: null,
      pathKey,
      path: rt.path,
      albumId: rt.albumId,
      artistKey: normalise(rt.albumArtist ?? rt.artist ?? ''),
      exactTags: exactTagsList[i],
      year: rt.year,
      duration: rt.duration,
      hasDsp: vec !== null,
      energy: feat?.energy ?? null,
      bpm: vec && vec[DJ_TEMPO_BPM] > 0 ? vec[DJ_TEMPO_BPM] : null,
      bpmConf: vec ? clamp01(vec[DJ_TEMPO_CONFIDENCE] || 0) : 0,
      tfidfStart: start,
      tfidfEnd: end,
      hasTags: end > start
    }
    byPath.set(rt.path, i)
    byPath.set(pathKey, i)
  }

  const dspMean = new Float32Array(DJ_VECTOR_LEN)
  const dspStd = new Float32Array(DJ_VECTOR_LEN).fill(1)
  const dspFlat = new Float32Array(n * DJ_VECTOR_LEN)
  const S = DJ_SOUND_DIMS

  if (analysedCount > 0) {
    for (let d = 0; d < S; d++) {
      const mean = dspSum[d] / analysedCount
      const variance = Math.max(0, dspSq[d] / analysedCount - mean * mean)
      const std = Math.sqrt(variance)
      dspMean[d] = mean
      dspStd[d] = std > 1e-6 ? std : 1
    }
    const z = new Float64Array(S)
    const standardize = (vec: ArrayLike<number>): void => {
      for (let d = 0; d < S; d++) z[d] = Number.isFinite(vec[d]) ? (vec[d] - dspMean[d]) / dspStd[d] : 0
    }
    const cov = new Float64Array(S * S)
    for (const vec of dspRaw) {
      if (!vec) continue
      standardize(vec)
      for (let a = 0; a < S; a++) for (let b = a; b < S; b++) cov[a * S + b] += z[a] * z[b]
    }
    for (let a = 0; a < S; a++) for (let b = a; b < S; b++) {
      cov[a * S + b] /= analysedCount
      cov[b * S + a] = cov[a * S + b]
    }
    const whiten = zcaMatrix(cov, S, analysedCount)
    for (let i = 0; i < n; i++) {
      const vec = dspRaw[i]
      if (!vec) continue
      standardize(vec)
      const off = i * DJ_VECTOR_LEN
      for (let a = 0; a < S; a++) dspFlat[off + a] = dotAt(whiten, a * S, z, 0, S)
      normalizeAt(dspFlat, off, off + S)
    }
  }

  const { dim: svdDim, flat: svdFlat } = computeSparseTagSvd({ rows: tracks, cols: vocabSize, ids: tfidfTermIds, weights: tfidfWeights }, SVD_DIM)

  const tagBuckets = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    for (const tag of tracks[i].exactTags) {
      let arr = tagBuckets.get(tag)
      if (!arr) tagBuckets.set(tag, (arr = []))
      arr.push(i)
    }
  }
  const tagIndex = new Map<string, { indices: number[]; svdCentroid: Float32Array | null }>()
  for (const [tag, indices] of tagBuckets) {
    let centroid: Float32Array | null = null
    if (svdDim > 0) {
      centroid = new Float32Array(svdDim)
      for (const idx of indices) addAt(centroid, svdFlat, idx * svdDim)
      normalizeAt(centroid)
    }
    tagIndex.set(tag, { indices, svdCentroid: centroid })
  }

  calibrateMotion(tracks, dspRaw, tracks.map(t => featureMap.get(t.pathKey)?.loudnessRange ?? null))
  rankMoods(tracks.map((t, i) => (dspRaw[i] ? { energy: t.energy, vector: dspRaw[i]! } : null))).forEach((m, i) => (tracks[i].mood = m))
  const genreSounds = learnSounds(tracks, dspFlat, tagBuckets)
  const mixes = new Map<string, SoundMix>()
  const trackSounds = tracks.map(t => {
    if (!t.exactTags.length) return null
    const key = t.exactTags.join('|')
    const cached = mixes.get(key)
    if (cached) return cached
    const mix = mixSounds(t.exactTags.map(tag => {
      const sound = genreSounds.get(tag)!
      return [sound, sound.weight]
    }))
    if (mix) mixes.set(key, mix)
    return mix
  })
  const dspReady = nativeAvailable && n > 0 && analysedCount / n >= MIN_ANALYSED_FRAC

  return {
    tracks,
    byPath,
    analysedCount,
    dspReady,
    vocabSize,
    tfidfTermIds,
    tfidfWeights,
    svdDim,
    svdFlat,
    dspFlat,
    genreSounds,
    trackSounds,
    tagIndex
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface TagMatrix {
  rows: CatalogueTrack[]
  cols: number
  ids: Int32Array
  weights: Float32Array
}

function computeSparseTagSvd(tags: TagMatrix, targetK: number): { dim: number; flat: Float32Array } {
  const n = tags.rows.length
  const maxRank = Math.min(n, tags.cols)
  if (maxRank < 2) return { dim: 0, flat: new Float32Array(0) }
  const k = Math.min(targetK, maxRank)
  const l = Math.min(k + SVD_OVERSAMPLE, maxRank)

  const rand = mulberry32(0x51a7c0de)
  const omega = new Float64Array(tags.cols * l).map(() => rand() + rand() + rand() - 1.5)
  const y = new Float64Array(n * l)
  const z = new Float64Array(tags.cols * l)
  sparseMatMul(tags, l, omega, y, false)
  orthonormalizeCols(y, n, l)
  for (let iter = 0; iter < SVD_POWER_ITERS; iter++) {
    sparseMatMul(tags, l, y, z, true)
    sparseMatMul(tags, l, z, y, false)
    orthonormalizeCols(y, n, l)
  }
  sparseMatMul(tags, l, y, z, true)

  const gram = new Float64Array(l * l)
  for (let i = 0; i < l; i++) {
    for (let j = i; j < l; j++) {
      let s = 0
      for (let t = 0; t < tags.cols; t++) s += z[t * l + i] * z[t * l + j]
      gram[i * l + j] = gram[j * l + i] = s
    }
  }

  const { values, vectors } = jacobiEigen(gram, l)
  const order = Array.from({ length: l }, (_, idx) => idx).sort((a, b) => values[b] - values[a])
  const flat = new Float32Array(n * k)
  for (let r = 0; r < n; r++) {
    if (!tags.rows[r].hasTags) continue
    for (let c = 0; c < k; c++) {
      let dot = 0
      for (let j = 0; j < l; j++) dot += y[r * l + j] * vectors[j * l + order[c]]
      flat[r * k + c] = dot * Math.sqrt(Math.max(0, values[order[c]]))
    }
    normalizeAt(flat, r * k, (r + 1) * k)
  }
  return { dim: k, flat }
}

function sparseMatMul({ rows, ids, weights }: TagMatrix, l: number, from: Float64Array, out: Float64Array, transpose: boolean): void {
  out.fill(0)
  for (let i = 0; i < rows.length; i++) {
    for (let p = rows[i].tfidfStart; p < rows[i].tfidfEnd; p++) {
      const w = weights[p]
      const src = (transpose ? i : ids[p]) * l
      const dst = (transpose ? ids[p] : i) * l
      for (let c = 0; c < l; c++) out[dst + c] += w * from[src + c]
    }
  }
}

function orthonormalizeCols(mat: Float64Array, rows: number, cols: number): void {
  for (let c = 0; c < cols; c++) {
    for (let prev = 0; prev < c; prev++) {
      let dot = 0
      for (let r = 0; r < rows; r++) dot += mat[r * cols + prev] * mat[r * cols + c]
      for (let r = 0; r < rows; r++) mat[r * cols + c] -= dot * mat[r * cols + prev]
    }
    let normSq = 0
    for (let r = 0; r < rows; r++) {
      const v = mat[r * cols + c]
      normSq += v * v
    }
    const inv = normSq > 1e-18 ? 1 / Math.sqrt(normSq) : 0
    for (let r = 0; r < rows; r++) mat[r * cols + c] *= inv
  }
}

export function zcaMatrix(cov: Float64Array, s: number, samples: number): Float64Array {
  const { values, vectors } = jacobiEigen(cov, s)
  let trace = 0
  for (let i = 0; i < s; i++) trace += Math.max(0, values[i])
  const shrink = (trace / s) * (0.5 + s / Math.max(1, samples))
  const out = new Float64Array(s * s)
  for (let k = 0; k < s; k++) {
    const scale = 1 / Math.sqrt(Math.max(0, values[k]) + shrink)
    for (let a = 0; a < s; a++) {
      const ea = vectors[a * s + k] * scale
      for (let b = 0; b < s; b++) out[a * s + b] += ea * vectors[b * s + k]
    }
  }
  return out
}

function jacobiEigen(aIn: Float64Array, n: number): { values: Float64Array; vectors: Float64Array } {
  const a = new Float64Array(aIn)
  const v = new Float64Array(n * n)
  for (let i = 0; i < n; i++) v[i * n + i] = 1

  const maxSweeps = 40
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let maxOff = 0
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]
        const absApq = Math.abs(apq)
        if (absApq > maxOff) maxOff = absApq
        if (absApq < 1e-12) continue

        const app = a[p * n + p]
        const aqq = a[q * n + q]
        const tau = (aqq - app) / (2 * apq)
        const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau))
        const c = 1 / Math.sqrt(1 + t * t)
        const s = t * c

        a[p * n + p] = app - t * apq
        a[q * n + q] = aqq + t * apq
        a[p * n + q] = 0
        a[q * n + p] = 0

        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue
          const arp = a[r * n + p]
          const arq = a[r * n + q]
          a[r * n + p] = c * arp - s * arq
          a[p * n + r] = a[r * n + p]
          a[r * n + q] = s * arp + c * arq
          a[q * n + r] = a[r * n + q]
        }
        for (let r = 0; r < n; r++) {
          const vrp = v[r * n + p]
          const vrq = v[r * n + q]
          v[r * n + p] = c * vrp - s * vrq
          v[r * n + q] = s * vrp + c * vrq
        }
      }
    }
    if (maxOff < 1e-10) break
  }

  const values = new Float64Array(n)
  for (let i = 0; i < n; i++) values[i] = a[i * n + i]
  return { values, vectors: v }
}

interface SessionProfile {
  motion: Motion | null
  sound: SoundMix | null
  tfidfDense: Float32Array | null
  exactTagSet: Set<string>
  svd: Float32Array | null
  dsp: Float32Array | null
  year: number | null
  energy: number | null
  seedHasShort: boolean
  seedHasLong: boolean
  anchor: number
}

function resolveIndices(cat: DjCatalogue, paths: string[]): number[] {
  return paths.map((p) => cat.byPath.get(p) ?? cat.byPath.get(normPathKey(p))).filter((i) => i !== undefined)
}

export function sessionWeights(seed: number[], recent: number[], retain = EMA_RETAIN) {
  const weighted: {idx:number; w:number}[] = []
  let remaining = 1
  for (const idx of recent.slice(0, EMA_HISTORY)) {
    weighted.push({idx, w: remaining * (1 - retain)})
    remaining *= retain
  }
  for (const idx of seed) weighted.push({idx, w: remaining / seed.length})
  return weighted
}

function buildProfile(cat: DjCatalogue, seedIndices: number[], recentIndices: number[], tuning: DjTuning): SessionProfile {
  const weighted = sessionWeights(seedIndices, recentIndices, 0.5 ** (1 / tuning.seedHalfLife))

  const tfidfDense = cat.vocabSize > 0 ? new Float32Array(cat.vocabSize) : null
  const exactTagSet = new Set<string>()
  const svd = cat.svdDim > 0 ? new Float32Array(cat.svdDim) : null
  const dsp = new Float32Array(DJ_VECTOR_LEN)

  let hasTfidf = false
  let hasSvd = false
  let hasDsp = false
  let intensity = 0, contrast = 0, motionW = 0
  let energySum = 0
  let energyW = 0
  const years: Array<{ y: number; w: number }> = []

  for (const { idx, w } of weighted) {
    const t = cat.tracks[idx]
    if (tfidfDense && t.hasTags) {
      hasTfidf = true
      for (let p = t.tfidfStart; p < t.tfidfEnd; p++) {
        tfidfDense[cat.tfidfTermIds[p]] += cat.tfidfWeights[p] * w
      }
      for (const tag of t.exactTags) exactTagSet.add(tag)
    }
    if (svd && t.hasTags) {
      hasSvd = true
      addAt(svd, cat.svdFlat, idx * cat.svdDim, w)
    }
    if (t.hasDsp) {
      hasDsp = true
      addAt(dsp, cat.dspFlat, idx * DJ_VECTOR_LEN, w)
    }
    if (t.motion) {
      intensity += t.motion.intensity*w
      contrast += t.motion.contrast*w
      motionW += w
    }
    if (t.energy !== null) {
      energySum += t.energy * w
      energyW += w
    }
    if (t.year !== null && t.year > 1800 && t.year < 2200) {
      years.push({ y: t.year, w })
    }
  }

  if (tfidfDense) normalizeAt(tfidfDense)
  if (svd) normalizeAt(svd)
  normalizeAt(dsp)

  years.sort((a, b) => a.y - b.y)
  const halfW = years.reduce((s, e) => s + e.w, 0) * 0.5
  let acc = 0
  const year = (years.find((e) => (acc += e.w) >= halfW) ?? years.at(-1))?.y ?? null
  const seedDurations = seedIndices.map((idx) => cat.tracks[idx].duration)

  return {
    motion: motionW ? {intensity:intensity/motionW, contrast:contrast/motionW} : null,
    sound: mixSounds(weighted.flatMap(({idx,w}): [SoundMix,number][] => {
      const sound = cat.trackSounds[idx]
      return sound ? [[sound,w]] : []
    })),
    tfidfDense: hasTfidf ? tfidfDense : null,
    exactTagSet,
    svd: hasSvd ? svd : null,
    dsp: hasDsp ? dsp : null,
    year,
    energy: energyW > 0 ? energySum / energyW : null,
    seedHasShort: seedDurations.some((d) => d > 0 && d < MIN_DURATION_SECS),
    seedHasLong: seedDurations.some((d) => d > MAX_DURATION_SECS),
    anchor: seedIndices.at(-1) ?? -1
  }
}

interface ScoredCandidate {
  idx: number
  score: number
  tfidfSim: number
  svdSim: number
  dspSim: number
  genreSoundSim: number
  intensitySim: number
  tempoSim: number
  eraSim: number
  wTfidf: number
  wSvd: number
  wDsp: number
  wGenreSound: number
  wIntensity: number
  wTempo: number
  wEra: number
}

function closeness(distance: number, width: number): number {
  const x = distance / Math.max(1e-9, width)
  return Math.exp(-x * x)
}

function intensityCloseness(a: Motion | null, b: Motion | null, width: number): number | null {
  if (!a || !b) return null
  return closeness(Math.hypot(a.intensity - b.intensity, a.contrast - b.contrast), width)
}

export function tempoCloseness(a: number, b: number, tempoPct: number): number {
  const width = Math.log2(1 + tempoPct / 100)
  const r = Math.log2(b / a)
  return Math.max(closeness(r, width), 0.7 * closeness(Math.min(Math.abs(r - 1), Math.abs(r + 1)), width))
}

interface FilterSettings {
  useNoRepeat: boolean
  genreMode: DjGenreMode
  excludeSeedAlbums: boolean
}



function soundSimilarity(cat: DjCatalogue, vec: Float32Array, off: number, track: number): number {
  return (dotAt(vec, off, cat.dspFlat, track * DJ_VECTOR_LEN, DJ_SOUND_DIMS) + 1) * 0.5
}

function combinedTrackSimilarity(cat: DjCatalogue, a: number, b: number, useDsp: boolean): number {
  const ta = cat.tracks[a]
  const tb = cat.tracks[b]
  let num = 0
  let den = 0
  if (ta.hasTags && tb.hasTags && cat.svdDim > 0) {
    num += 0.65 * Math.max(0, dotAt(cat.svdFlat, a * cat.svdDim, cat.svdFlat, b * cat.svdDim, cat.svdDim))
    den += 0.65
  }
  if (useDsp && ta.hasDsp && tb.hasDsp) {
    num += 0.35 * soundSimilarity(cat, cat.dspFlat, a * DJ_VECTOR_LEN, b)
    den += 0.35
  }
  return den > 0 ? num / den : 0
}

const tagMeans = new WeakMap<DjCatalogue, { tfidf: Float32Array; svd: Float32Array } | null>()

function libraryTagMeans(cat: DjCatalogue): { tfidf: Float32Array; svd: Float32Array } | null {
  if (tagMeans.has(cat)) return tagMeans.get(cat)!
  const tfidf = new Float32Array(cat.vocabSize)
  const svd = new Float32Array(cat.svdDim)
  let n = 0
  for (const t of cat.tracks) {
    if (!t.hasTags) continue
    n++
    for (let p = t.tfidfStart; p < t.tfidfEnd; p++) tfidf[cat.tfidfTermIds[p]] += cat.tfidfWeights[p]
    addAt(svd, cat.svdFlat, t.index * cat.svdDim)
  }
  const out = n ? { tfidf: tfidf.map((v) => v / n), svd: svd.map((v) => v / n) } : null
  tagMeans.set(cat, out)
  return out
}

function untaggedTagPrior(cat: DjCatalogue, profile: SessionProfile): { tfidf: number; svd: number } {
  const means = libraryTagMeans(cat)
  return {
    tfidf: means && profile.tfidfDense ? clamp01(dotAt(profile.tfidfDense, 0, means.tfidf, 0, cat.vocabSize)) : 0,
    svd: means && profile.svd ? clamp01((dotAt(profile.svd, 0, means.svd, 0, cat.svdDim) + 1) * 0.5) : 0.5
  }
}

function scoreCandidates(
  cat: DjCatalogue,
  profile: SessionProfile,
  excludeNorm: Set<string>,
  seedAlbumIds: Set<string>,
  noRepeatNorm: Set<string>,
  recentIndices: number[],
  avoidIndices: number[],
  useDsp: boolean,
  filters: FilterSettings,
  tuning: DjTuning
): ScoredCandidate[] {
  const n = cat.tracks.length
  const tfidfDense = profile.tfidfDense
  const profSvd = profile.svd
  const profDsp = useDsp ? profile.dsp : null
  const svdDim = cat.svdDim

  const last2Artists = new Set<string>()
  const last8Albums = new Set<string>()
  const last10ArtistCount = new Map<string, number>()

  for (let i = 0; i < Math.min(recentIndices.length, 10); i++) {
    const rt = cat.tracks[recentIndices[i]]
    if (i < 2 && rt.artistKey) last2Artists.add(rt.artistKey)
    if (i < 8 && rt.albumId) last8Albums.add(rt.albumId)
    if (rt.artistKey) last10ArtistCount.set(rt.artistKey, (last10ArtistCount.get(rt.artistKey) ?? 0) + 1)
  }

  const previous = recentIndices.length ? cat.tracks[recentIndices[0]] : null
  const tempoRef = previous ?? (profile.anchor >= 0 ? cat.tracks[profile.anchor] : null)
  const tagScale = filters.genreMode === 'loose' ? LOOSE_TAG_WEIGHT_SCALE : 1
  const TOP_K = tuning.topK
  const untagged = untaggedTagPrior(cat, profile)

  const top: ScoredCandidate[] = []
  let minTopScore = -Infinity

  for (let i = 0; i < n; i++) {
    const t = cat.tracks[i]
    const np = t.pathKey
    if (excludeNorm.has(np)) continue
    if (filters.excludeSeedAlbums && t.albumId && seedAlbumIds.has(t.albumId)) continue
    if (filters.useNoRepeat && noRepeatNorm.has(np)) continue

    if (t.duration > 0) {
      if (!profile.seedHasShort && t.duration < MIN_DURATION_SECS) continue
      if (!profile.seedHasLong && t.duration > MAX_DURATION_SECS) continue
    }

    let tfidfSim = 0
    let wTfidf = 0
    if (tfidfDense) {
      for (let p = t.tfidfStart; p < t.tfidfEnd; p++) tfidfSim += tfidfDense[cat.tfidfTermIds[p]] * cat.tfidfWeights[p]
      tfidfSim = t.hasTags ? clamp01(tfidfSim) : untagged.tfidf
      wTfidf = tuning.wTags * tagScale
    }

    let svdSim = 0
    let wSvd = 0
    if (profSvd) {
      svdSim = t.hasTags ? clamp01((dotAt(profSvd, 0, cat.svdFlat, i * svdDim, svdDim) + 1) * 0.5) : untagged.svd
      wSvd = tuning.wRelatedTags * tagScale
    }

    if (filters.genreMode === 'strict' && tfidfDense) {
      const combinedTag = wTfidf + wSvd > 0 ? (tfidfSim * 0.65 + svdSim * 0.35) : 0
      if (!t.hasTags || combinedTag < STRICT_TAG_SIM_MIN) continue
    }

    let dspSim = 0
    let wDsp = 0
    if (profDsp && t.hasDsp) {
      dspSim = clamp01(soundSimilarity(cat, profDsp, 0, i))
      wDsp = tuning.wSound
    }

    let genreSoundSim = 0
    let wGenreSound = 0
    const sound = cat.trackSounds[i]
    if (useDsp && tuning.wGenreSound > 0 && profile.sound && sound) {
      const trust = Math.sqrt(profile.sound.confidence * sound.confidence)
      if (trust > 1e-3) {
        genreSoundSim = (1 + soundDot(profile.sound.direction, sound.direction)) / 2
        wGenreSound = tuning.wGenreSound * trust
      }
    }

    let intensitySim = 0
    let wIntensity = 0
    if (useDsp && t.motion) {
      const toSession = intensityCloseness(profile.motion, t.motion, tuning.intensitySpread)
      const toPrevious = intensityCloseness(previous?.motion ?? null, t.motion, tuning.intensitySpread)
      if (toSession !== null || toPrevious !== null) {
        intensitySim = toSession === null ? toPrevious! : toPrevious === null ? toSession : (toSession + toPrevious) / 2
        wIntensity = tuning.wIntensity
      }
    }

    let tempoSim = 0
    let wTempo = 0
    if (useDsp && tempoRef?.bpm && t.bpm) {
      tempoSim = tempoCloseness(tempoRef.bpm, t.bpm, tuning.tempoPct)
      wTempo = tuning.wTempo * Math.min(1, 2 * Math.sqrt(tempoRef.bpmConf * t.bpmConf))
    }

    let eraSim = 0
    let wEra = 0
    if (profile.year !== null && t.year !== null) {
      eraSim = closeness(t.year - profile.year, tuning.eraYears)
      wEra = tuning.wEra
    }

    const wSum = wTfidf + wSvd + wDsp + wGenreSound + wIntensity + wTempo + wEra
    let score = wSum > 0
      ? (wTfidf * tfidfSim + wSvd * svdSim + wDsp * dspSim + wGenreSound * genreSoundSim +
         wIntensity * intensitySim + wTempo * tempoSim + wEra * eraSim) / wSum
      : 0.5

    if (t.artistKey && last2Artists.has(t.artistKey)) score -= tuning.penaltyArtist
    if (t.albumId && last8Albums.has(t.albumId)) score -= tuning.penaltyAlbum
    if (t.artistKey && (last10ArtistCount.get(t.artistKey) ?? 0) >= 2) score -= tuning.penaltyArtist * 0.8
    if (!profile.seedHasShort && t.duration > 0 && t.duration < SKIT_DURATION_SECS) score -= tuning.penaltyShort

    if (top.length >= TOP_K && score <= minTopScore) continue

    if (avoidIndices.some((a) => combinedTrackSimilarity(cat, i, a, useDsp) > SKIP_SIM_THRESHOLD)) {
      score -= tuning.penaltySkip
      if (top.length >= TOP_K && score <= minTopScore) continue
    }

    let pos = Math.min(top.length, TOP_K - 1)
    for (; pos > 0 && top[pos - 1].score < score; pos--) top[pos] = top[pos - 1]
    top[pos] = {
      idx: i, score,
      tfidfSim, svdSim, dspSim, genreSoundSim, intensitySim, tempoSim, eraSim,
      wTfidf, wSvd, wDsp, wGenreSound, wIntensity, wTempo, wEra
    }

    if (top.length === TOP_K) minTopScore = top[TOP_K - 1].score
  }
  return top
}

function softmaxPick<T extends { score: number }>(items: T[], temperature: number, rng: () => number): T {
  if (items.length === 1) return items[0]
  const temp = Math.max(0.005, temperature)
  return weightedPick(items, items.map((it) => Math.exp((it.score - items[0].score) / temp)), rng)
}

function openingPick(cat: DjCatalogue, top: ScoredCandidate[], temperature: number, rng: () => number): ScoredCandidate {
  const albums = new Map<string | number, ScoredCandidate[]>()
  for (const candidate of top) {
    const key = cat.tracks[candidate.idx].albumId || candidate.idx
    const group = albums.get(key)
    if (group) group.push(candidate)
    else albums.set(key, [candidate])
  }
  const choices = Array.from(albums.values(), songs => ({ score: songs[0].score, songs }))
  const album = choices.length > 1 && rng() < 0.15
    ? choices[1 + Math.floor(rng() * Math.min(5, choices.length - 1))]
    : softmaxPick(choices, temperature, rng)
  return softmaxPick(album.songs, temperature, rng)
}

function buildReasons(cat: DjCatalogue, profile: SessionProfile, cand: ScoredCandidate): string[] {
  const t = cat.tracks[cand.idx]
  const contribs: Array<{ val: number; text: string }> = []
  const add = (w: number, sim: number, min: number, text: string): void => {
    if (w > 0 && sim > min) contribs.push({ val: w * sim, text })
  }

  if (t.exactTags.length > 0) {
    const shared = t.exactTags.filter((tag) => profile.exactTagSet.has(tag))
    const label = shared.slice(0, 2).join(', ')
    add(cand.wTfidf, cand.tfidfSim, 0.05, !shared.length ? 'Related tag words' : shared.length === 1 ? `Same tag: ${label}` : `Shared tags: ${label}`)
    add(cand.wSvd, cand.svdSim, 0.55, 'Related tag scene')
  }
  add(cand.wDsp, cand.dspSim, 0.55, cand.dspSim > 0.8 ? 'Very similar sound' : 'Similar sound & texture')
  add(cand.wGenreSound, cand.genreSoundSim, 0.6, 'Similar sounding genres')
  add(cand.wTempo, cand.tempoSim, 0.8, `Similar tempo (${Math.round(t.bpm ?? 0)} BPM)`)
  add(cand.wIntensity, cand.intensitySim, 0.8, 'Same energy level')
  add(cand.wEra, cand.eraSim, 0.7, `Similar era (${t.year})`)

  contribs.sort((a, b) => b.val - a.val)
  return contribs.length ? contribs.slice(0, 2).map((c) => c.text) : ['Matches session vibe']
}

function buildNoRepeatSet(
  ctx: RecommendContext,
  hours: number
): Set<string> {
  const out = new Set([...ctx.recentHistoryPaths].map(normPathKey))
  const cutoffMs = (ctx.nowMs ?? Date.now()) - hours * 3600 * 1000
  for (const [path, stat] of Object.entries(ctx.plays)) {
    if (stat.last >= cutoffMs) out.add(normPathKey(path))
  }
  return out
}

function tuningOf(opts: typeof DEFAULT_OPTIONS): DjTuning {
  if (opts.tuning) return opts.tuning
  return { ...DEFAULT_TUNING, temperature: TEMP_BASE + TEMP_VARIETY_SCALE * clamp01(opts.variety) }
}

const UNIFORM_GENRE_TEMPERATURE = 0.15

function openSession(req: DjRequest, ctx: RecommendContext) {
  const cat = ctx.catalogue
  const opts = { ...DEFAULT_OPTIONS, ...req.options }
  const tuning = tuningOf(opts)
  const seedIndices = resolveIndices(cat, req.seed.paths)
  const heard = resolveIndices(cat, req.recent)
  return {
    cat, opts, tuning, seedIndices, heard,
    rng: ctx.rng ?? Math.random,
    useDsp: cat.dspReady,
    mode: cat.dspReady ? 'full' as const : 'tags' as const,
    profile: buildProfile(cat, seedIndices, heard, tuning),
    excludeNorm: new Set(req.exclude.map(normPathKey)),
    noRepeatNorm: buildNoRepeatSet(ctx, opts.noRepeatHours)
  }
}

export function recommend(req: DjRequest, ctx: RecommendContext): DjResult {
  const { cat, opts, tuning, seedIndices, heard, rng, useDsp, mode, profile, excludeNorm, noRepeatNorm } = openSession(req, ctx)
  const tail = resolveIndices(cat, req.transition ?? [])
  const virtualRecent = [...tail, ...heard]
  const avoidIndices = resolveIndices(cat, req.skipped.slice(0, SKIP_AVOID_LIMIT))
  for (const p of req.seed.paths) excludeNorm.add(normPathKey(p))
  const seedAlbumIds = new Set(seedIndices.map((idx) => cat.tracks[idx].albumId))

  const relaxationLadder: FilterSettings[] = [
    { useNoRepeat: true, genreMode: opts.genre, excludeSeedAlbums: true },
    { useNoRepeat: false, genreMode: opts.genre, excludeSeedAlbums: true },
    { useNoRepeat: false, genreMode: 'normal', excludeSeedAlbums: true },
    { useNoRepeat: false, genreMode: 'normal', excludeSeedAlbums: false }
  ]

  const picks: DjPick[] = []
  const count = Math.max(0, req.count)

  for (let step = 0; step < count; step++) {
    let top: ScoredCandidate[] = []

    for (const filters of relaxationLadder) {
      top = scoreCandidates(cat, profile, excludeNorm, seedAlbumIds, noRepeatNorm, virtualRecent, avoidIndices, useDsp, filters, tuning)
      if (top.length > 0) break
    }

    if (top.length === 0) break

    const opening = step === 0 && !req.recent.length && !req.skipped.length &&
      (!tail.length || tail[0] === profile.anchor)
    const chosen = opening ? openingPick(cat, top, tuning.temperature, rng) : softmaxPick(top, tuning.temperature, rng)
    const track = cat.tracks[chosen.idx]
    picks.push({ path: track.path, score: chosen.score, reasons: buildReasons(cat, profile, chosen) })

    excludeNorm.add(track.pathKey)
    virtualRecent.unshift(chosen.idx)
  }

  return { picks, mode, seed: req.seed }
}

export function changeGenre(req: DjRequest, ctx: RecommendContext): DjResult {
  const { cat, opts, tuning, rng, useDsp, mode, profile, excludeNorm, noRepeatNorm } = openSession(req, ctx)
  const blockedTags = new Set([...profile.exactTagSet, ...(opts.recentGenreChanges ?? []).slice(0, 2).map((g) => g.toLowerCase())])
  const playable = (idx: number): boolean => {
    const t = cat.tracks[idx]
    return !excludeNorm.has(t.pathKey) && !(t.duration > 0 && (t.duration < MIN_DURATION_SECS || t.duration > MAX_DURATION_SECS))
  }
  const collectTags = (minTracks: number) =>
    [...cat.tagIndex].filter(([tag, { indices }]) => !blockedTags.has(tag) && indices.length >= minTracks && indices.some(playable))

  const eligible = [MIN_GENRE_CHANGE_TRACKS, 3, 1].map(collectTags).find((tags) => tags.length > 0)
  if (!eligible) {
    return recommend({ ...req, options: { ...opts, genre: 'loose', tuning: { ...tuning, temperature: Math.max(tuning.temperature, 0.2) } } }, ctx)
  }

  const tagWeights = eligible.map(([tag, { svdCentroid }]) => {
    const target = cat.genreSounds.get(tag)
    let w = 1
    if (tuning.temperature < UNIFORM_GENRE_TEMPERATURE && profile.svd && svdCentroid) {
      const sim = Math.max(0, (dotAt(profile.svd, 0, svdCentroid, 0, cat.svdDim) + 1) * 0.5)
      w = (useDsp && profile.sound && target ? soundLink(profile.sound, target, sim) : sim) + 0.2
    }
    return useDsp && target?.motion ? w * continuity(profile.motion, target.motion) : w
  })
  const [chosenTag, { indices: chosenIndices }] = weightedPick(eligible, tagWeights, rng)

  const inTagCandidates: Array<{ idx: number; score: number }> = []
  for (const idx of chosenIndices.filter(playable)) {
    const t = cat.tracks[idx]

    let score = 0.5
    if (useDsp && profile.dsp && t.hasDsp) {
      score = soundSimilarity(cat, profile.dsp, 0, idx) * Math.sqrt(continuity(profile.motion, t.motion))
    } else if (profile.energy !== null && t.energy !== null) {
      score = 1 - Math.abs(profile.energy - t.energy)
    }
    if (noRepeatNorm.has(t.pathKey)) score -= 0.35
    inTagCandidates.push({ idx, score })
  }

  inTagCandidates.sort((a, b) => b.score - a.score)
  const bridgePick = softmaxPick(inTagCandidates.slice(0, GENRE_CHANGE_TOP_K), tuning.temperature, rng)
  const bridgeTrack = cat.tracks[bridgePick.idx]
  const tagLabel = displayTag(chosenTag)

  const newSeed: DjSeed = { kind: 'genre', paths: [bridgeTrack.path], label: tagLabel }

  const firstPick: DjPick = {
    path: bridgeTrack.path,
    score: bridgePick.score,
    reasons: [`Switched to ${tagLabel}`, useDsp && bridgeTrack.hasDsp ? 'Matched current energy & sound' : 'Fresh genre bridge']
  }



  const followUp = recommend(
    {
      seed: newSeed,
      transition: [bridgeTrack.path],
      recent: [],
      skipped: req.skipped,
      exclude: [...req.exclude, bridgeTrack.path],
      count: req.count - 1,
      options: { ...opts, tuning }
    },
    ctx
  )

  return { picks: [firstPick, ...followUp.picks], mode, seed: newSeed }
}

export function randomSeed(ctx: RecommendContext): string | null {
  const { tracks, dspReady } = ctx.catalogue
  const noRepeat = buildNoRepeatSet(ctx, RANDOM_NO_REPEAT_HOURS)
  const longEnough = tracks.filter((t) => !(t.duration > 0 && t.duration <= RANDOM_MIN_DURATION_SECS))
  const pool = [longEnough.filter((t) => !noRepeat.has(t.pathKey)), longEnough, tracks].find((p) => p.length > 0)
  if (!pool) return null
  const weights = pool.map((t) =>
    (dspReady && t.hasDsp ? RANDOM_ANALYSED_BOOST : 1) / Math.pow(1 + (ctx.plays[t.path]?.count ?? 0), RANDOM_PLAY_EXPONENT))
  return weightedPick(pool, weights, ctx.rng ?? Math.random).path
}

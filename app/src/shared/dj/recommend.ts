// Pure, zero-hardcoding DJ recommendation engine (no Electron, no IO).
//
// Algorithm:
//   1. Exact + Sub-word Tag TF-IDF cosine (0.42)
//   2. Learned Latent Tag-SVD cosine via deterministic randomized SVD (0.23)
//   3. Z-scored 25-D DSP timbre/energy cosine (0.30)
//   4. Release year / era proximity (0.05)
//   + Seed/Recent session blending, skip repulsion, skit penalty, artist/album
//     cooldowns, and variety-controlled softmax sampling.
//
// Zero hardcoded genre tables or synonym maps.

import { calibrateMotion, continuity, type Motion, learnSounds, mixSounds, soundLink, type GenreSound, type SoundMix } from './sounds'
import { normalise } from '@shared/library'
import {
  DJ_VECTOR_LEN,
  type DjGenreMode,
  type DjOptions,
  type DjPick,
  type DjRequest,
  type DjResult,
  type DjSeed
} from '@shared/dj'
import {
  ERA_SIGMA_YEARS,
  GENRE_CHANGE_TOP_K,
  LOOSE_TAG_WEIGHT_SCALE,
  MAX_DURATION_SECS,
  MIN_ANALYSED_FRAC,
  MIN_DURATION_SECS,
  MIN_GENRE_CHANGE_TRACKS,
  PENALTIES,
  RANDOM_ANALYSED_BOOST,
  RANDOM_MIN_DURATION_SECS,
  RANDOM_NO_REPEAT_HOURS,
  RANDOM_PLAY_EXPONENT,
  EMA_RETAIN,
  EMA_HISTORY,
  SCORE_WEIGHTS,
  SKIP_AVOID_LIMIT,
  SKIP_SIM_THRESHOLD,
  SKIT_DURATION_SECS,
  STRICT_TAG_SIM_MIN,
  SVD_DIM,
  SVD_OVERSAMPLE,
  SVD_POWER_ITERS,
  TEMP_BASE,
  TEMP_VARIETY_SCALE,
  TOP_K
} from './constants'
import { buildTagInfo, displayTag } from './genres'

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
  /** ms since epoch */
  last: number
}

export interface CatalogueTrack {
  index: number
  motion: Motion | null
  pathKey: string
  path: string
  title: string
  albumId: string
  artistKey: string
  exactTags: string[]
  year: number | null
  duration: number
  hasDsp: boolean
  energy: number | null
  loudness: number | null
  /** Slice bounds into catalogue.tfidfTermIds / tfidfWeights. */
  tfidfStart: number
  tfidfEnd: number
  hasTags: boolean
}

export interface DjCatalogue {
  tracks: CatalogueTrack[]
  byPath: Map<string, number>
  /** Number of tracks with valid 25-D DSP vectors. */
  analysedCount: number
  /** True when >= 20% of library has DSP features. */
  dspReady: boolean
  /** Vocabulary size for TF-IDF. */
  vocabSize: number
  vocabTerms: string[]
  vocabIdf: Float32Array
  /** Packed sparse L2-normalized TF-IDF matrix. */
  tfidfTermIds: Int32Array
  tfidfWeights: Float32Array
  /** Packed L2-normalized latent Tag-SVD embeddings: N * svdDim. */
  svdDim: number
  svdFlat: Float32Array
  /** Packed L2-normalized z-scored 25-D DSP vectors: N * DJ_VECTOR_LEN. */
  dspFlat: Float32Array
  dspMean: Float32Array
  dspStd: Float32Array
  /** Exact tag -> track indices + precomputed normalized Tag-SVD centroid. */
  genreSounds: Map<string, GenreSound>
  trackSounds: (SoundMix | null)[]
  tagIndex: Map<string, { indices: number[]; svdCentroid: Float32Array | null }>
}

export interface RecommendContext {
  catalogue: DjCatalogue
  /** Paths recently played in dj_history within the active no-repeat window. */
  recentHistoryPaths: Set<string>
  /** Library play stats (for no-repeat fallback and randomSeed weighting). */
  plays: Record<string, PlayRecord>
  /** Current wall time in ms (injectable for deterministic tests). */
  nowMs?: number
  /** Optional RNG returning [0, 1) (injectable for deterministic tests). */
  rng?: () => number
}

const DEFAULT_OPTIONS: Required<DjOptions> = {
  variety: 0.35,
  noRepeatHours: 6,
  genre: 'normal',
  recentGenreChanges: []
}

function normPathKey(p: string): string {
  return p.replace(/\//g, '\\').toLowerCase()
}

// ---- Catalogue Construction (TF-IDF + Tag-SVD + Z-scored 25-D DSP) ----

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

  // 1. Parse tags + sub-word tokens and collect document frequencies
  const parsedTokens: Array<Array<[string, number]>> = new Array(n)
  const exactTagsList: string[][] = new Array(n)
  const termToId = new Map<string, number>()
  const vocabTerms: string[] = []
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
        id = vocabTerms.length
        termToId.set(term, id)
        vocabTerms.push(term)
        dfCounts.push(0)
      }
      dfCounts[id]++
    }
  }

  const vocabSize = vocabTerms.length
  const vocabIdf = new Float32Array(vocabSize)
  const nPlus1 = n + 1
  for (let t = 0; t < vocabSize; t++) {
    vocabIdf[t] = Math.log(nPlus1 / (dfCounts[t] + 1)) + 1.0
  }

  // 2. Pack L2-normalized sparse TF-IDF arrays + DSP stats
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
    const toks = parsedTokens[i]
    const start = cursor
    let normSq = 0
    for (let k = 0; k < toks.length; k++) {
      const tid = termToId.get(toks[k][0])!
      const w = toks[k][1] * vocabIdf[tid]
      tfidfTermIds[cursor] = tid
      tfidfWeights[cursor] = w
      normSq += w * w
      cursor++
    }
    const end = cursor
    if (normSq > 1e-12) {
      const inv = 1 / Math.sqrt(normSq)
      for (let k = start; k < end; k++) tfidfWeights[k] *= inv
    }

    const pathKey = normPathKey(rt.path)
    const feat = featureMap.get(pathKey) ?? null
    const vec = feat?.vector && feat.vector.length === DJ_VECTOR_LEN ? feat.vector : null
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
      pathKey,
      path: rt.path,
      title: rt.title,
      albumId: rt.albumId,
      artistKey: normalise(rt.albumArtist ?? rt.artist ?? ''),
      exactTags: exactTagsList[i],
      year: rt.year,
      duration: rt.duration,
      hasDsp: vec !== null,
      energy: feat?.energy ?? null,
      loudness: feat?.loudness ?? null,
      tfidfStart: start,
      tfidfEnd: end,
      hasTags: end > start
    }
    byPath.set(rt.path, i)
    byPath.set(pathKey, i)
  }

  // 3. Z-score and L2-normalize 25-D DSP vectors across analysed tracks
  const dspMean = new Float32Array(DJ_VECTOR_LEN)
  const dspStd = new Float32Array(DJ_VECTOR_LEN)
  const dspFlat = new Float32Array(n * DJ_VECTOR_LEN)

  if (analysedCount > 0) {
    for (let d = 0; d < DJ_VECTOR_LEN; d++) {
      const mean = dspSum[d] / analysedCount
      const variance = Math.max(0, dspSq[d] / analysedCount - mean * mean)
      const std = Math.sqrt(variance)
      dspMean[d] = mean
      dspStd[d] = std > 1e-6 ? std : 1
    }
    for (let i = 0; i < n; i++) {
      const vec = dspRaw[i]
      if (!vec) continue
      const off = i * DJ_VECTOR_LEN
      let normSq = 0
      for (let d = 0; d < DJ_VECTOR_LEN; d++) {
        const v = Number.isFinite(vec[d]) ? vec[d] : dspMean[d]
        const z = (v - dspMean[d]) / dspStd[d]
        dspFlat[off + d] = z
        normSq += z * z
      }
      if (normSq > 1e-12) {
        const inv = 1 / Math.sqrt(normSq)
        for (let d = 0; d < DJ_VECTOR_LEN; d++) dspFlat[off + d] *= inv
      }
    }
  }

  // 4. Deterministic Randomized Truncated SVD on sparse TF-IDF matrix
  const { dim: svdDim, flat: svdFlat } = computeSparseTagSvd(
    n,
    vocabSize,
    tracks,
    tfidfTermIds,
    tfidfWeights,
    SVD_DIM
  )

  // 5. Build exact-tag index + Tag-SVD centroids (for zero-hardcoding changeGenre)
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
      for (const idx of indices) {
        const off = idx * svdDim
        for (let d = 0; d < svdDim; d++) centroid[d] += svdFlat[off + d]
      }
      l2NormalizeInPlace(centroid)
    }
    tagIndex.set(tag, { indices, svdCentroid: centroid })
  }

  calibrateMotion(tracks, dspRaw, tracks.map(t => featureMap.get(t.pathKey)?.loudnessRange ?? null))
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
    vocabTerms,
    vocabIdf,
    tfidfTermIds,
    tfidfWeights,
    svdDim,
    svdFlat,
    dspFlat,
    dspMean,
    dspStd,
    genreSounds,
    trackSounds,
    tagIndex
  }
}

// ---- Deterministic Pure-TS Randomized Truncated SVD ----

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function l2NormalizeInPlace(v: Float32Array): number {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  if (s > 1e-12) {
    const inv = 1 / Math.sqrt(s)
    for (let i = 0; i < v.length; i++) v[i] *= inv
    return Math.sqrt(s)
  }
  return 0
}

/**
 * Computes L2-normalized k-dimensional latent Tag-SVD embeddings `U * S`
 * from the sparse L2-normalized TF-IDF matrix X (n x vocabSize).
 * Deterministic (fixed PRNG seed), zero external dependencies.
 */
function computeSparseTagSvd(
  n: number,
  vocabSize: number,
  tracks: CatalogueTrack[],
  termIds: Int32Array,
  termWeights: Float32Array,
  targetK: number
): { dim: number; flat: Float32Array } {
  const maxRank = Math.min(n, vocabSize)
  if (maxRank < 2) {
    return { dim: 0, flat: new Float32Array(0) }
  }
  const k = Math.min(targetK, maxRank)
  const l = Math.min(k + SVD_OVERSAMPLE, maxRank)

  const rand = mulberry32(0x51a7c0de)

  // Random test matrix Omega (vocabSize x l)
  const omega = new Float64Array(vocabSize * l)
  for (let i = 0; i < omega.length; i++) {
    // Box-Muller / fast sum-of-uniforms approx Gaussian
    omega[i] = rand() + rand() + rand() - 1.5
  }

  // Y = X * Omega (n x l)
  const y = new Float64Array(n * l)
  sparseMatMul(n, l, tracks, termIds, termWeights, omega, y)
  orthonormalizeCols(y, n, l)

  // Power iterations: Y = orth(X * (X^T * Y))
  const z = new Float64Array(vocabSize * l)
  for (let iter = 0; iter < SVD_POWER_ITERS; iter++) {
    sparseTransposeMatMul(n, vocabSize, l, tracks, termIds, termWeights, y, z)
    sparseMatMul(n, l, tracks, termIds, termWeights, z, y)
    orthonormalizeCols(y, n, l)
  }

  // B = Q^T * X (l x vocabSize) -> compute via Z = X^T * Q (vocabSize x l), so B^T = Z
  sparseTransposeMatMul(n, vocabSize, l, tracks, termIds, termWeights, y, z)

  // Small l x l symmetric Gram matrix G = B * B^T = Z^T * Z
  const gram = new Float64Array(l * l)
  for (let i = 0; i < l; i++) {
    for (let j = i; j < l; j++) {
      let s = 0
      for (let t = 0; t < vocabSize; t++) {
        s += z[t * l + i] * z[t * l + j]
      }
      gram[i * l + j] = s
      gram[j * l + i] = s
    }
  }

  // Jacobi eigendecomposition of symmetric l x l matrix G = V * diag(lambda) * V^T
  const { values, vectors } = jacobiEigen(gram, l)
  const order = Array.from({ length: l }, (_, idx) => idx).sort((a, b) => values[b] - values[a])

  // Track embeddings: (Q * V_k) * diag(sqrt(lambda_k)), L2-normalized per row
  const flat = new Float32Array(n * k)
  const sigmas = new Float64Array(k)
  for (let c = 0; c < k; c++) {
    sigmas[c] = Math.sqrt(Math.max(0, values[order[c]]))
  }

  for (let r = 0; r < n; r++) {
    if (!tracks[r].hasTags) continue
    const yOff = r * l
    const fOff = r * k
    let normSq = 0
    for (let c = 0; c < k; c++) {
      const col = order[c]
      let dot = 0
      for (let j = 0; j < l; j++) {
        dot += y[yOff + j] * vectors[j * l + col]
      }
      const val = dot * sigmas[c]
      flat[fOff + c] = val
      normSq += val * val
    }
    if (normSq > 1e-12) {
      const inv = 1 / Math.sqrt(normSq)
      for (let c = 0; c < k; c++) flat[fOff + c] *= inv
    }
  }

  return { dim: k, flat }
}

function sparseMatMul(
  n: number,
  l: number,
  tracks: CatalogueTrack[],
  termIds: Int32Array,
  termWeights: Float32Array,
  rhs: Float64Array,
  out: Float64Array
): void {
  out.fill(0)
  for (let i = 0; i < n; i++) {
    const s = tracks[i].tfidfStart
    const e = tracks[i].tfidfEnd
    if (s === e) continue
    const rowOff = i * l
    for (let p = s; p < e; p++) {
      const w = termWeights[p]
      const rOff = termIds[p] * l
      for (let c = 0; c < l; c++) {
        out[rowOff + c] += w * rhs[rOff + c]
      }
    }
  }
}

function sparseTransposeMatMul(
  n: number,
  _vocabSize: number,
  l: number,
  tracks: CatalogueTrack[],
  termIds: Int32Array,
  termWeights: Float32Array,
  lhs: Float64Array,
  out: Float64Array
): void {
  out.fill(0)
  for (let i = 0; i < n; i++) {
    const s = tracks[i].tfidfStart
    const e = tracks[i].tfidfEnd
    if (s === e) continue
    const rowOff = i * l
    for (let p = s; p < e; p++) {
      const w = termWeights[p]
      const tOff = termIds[p] * l
      for (let c = 0; c < l; c++) {
        out[tOff + c] += w * lhs[rowOff + c]
      }
    }
  }
}

/** Modified Gram-Schmidt orthonormalization on columns of row-major (rows x cols) matrix. */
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
    if (normSq > 1e-18) {
      const inv = 1 / Math.sqrt(normSq)
      for (let r = 0; r < rows; r++) mat[r * cols + c] *= inv
    } else {
      for (let r = 0; r < rows; r++) mat[r * cols + c] = 0
    }
  }
}

/** Symmetric Jacobi eigensolver for small l x l matrices. */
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

// ---- Profile Construction ----

interface SessionProfile {
  motion: Motion | null
  sound: SoundMix | null
  /** Dense TF-IDF weights indexed by vocab termId (L2-normalized), null if no tags. */
  tfidfDense: Float32Array | null
  /** Top exact tags of the profile for reason labeling. */
  exactTagSet: Set<string>
  /** Normalized latent Tag-SVD vector, null if unavailable. */
  svd: Float32Array | null
  /** Normalized z-scored 25-D DSP vector, null if unavailable. */
  dsp: Float32Array | null
  /** Weighted median release year, null if unknown. */
  year: number | null
  /** Mean energy 0..1 if available. */
  energy: number | null
  /** Allow short/long tracks if the seed itself is short/long. */
  seedHasShort: boolean
  seedHasLong: boolean
}

function resolveIndex(cat: DjCatalogue, path: string): number {
  const direct = cat.byPath.get(path)
  if (direct !== undefined) return direct
  return cat.byPath.get(normPathKey(path)) ?? -1
}

// Expand the EMA from newest-first play history. Replaying a short history
// keeps it valid after retagging, a catalogue rebuild or an app restart.
export function sessionWeights(seed: number[], recent: number[]) {
  const weighted: {idx:number; w:number}[] = []
  let remaining = 1
  for (const idx of recent.slice(0, EMA_HISTORY)) {
    weighted.push({idx, w: remaining * (1 - EMA_RETAIN)})
    remaining *= EMA_RETAIN
  }
  for (const idx of seed) weighted.push({idx, w: remaining / seed.length})
  return weighted
}

function buildProfile(cat: DjCatalogue, seedIndices: number[], recentIndices: number[]): SessionProfile {
  const weighted = sessionWeights(seedIndices,recentIndices)

  // Blend TF-IDF into dense Float32Array for O(nnz) scoring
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
      const off = idx * cat.svdDim
      for (let d = 0; d < cat.svdDim; d++) svd[d] += cat.svdFlat[off + d] * w
    }
    if (t.hasDsp) {
      hasDsp = true
      const off = idx * DJ_VECTOR_LEN
      for (let d = 0; d < DJ_VECTOR_LEN; d++) dsp[d] += cat.dspFlat[off + d] * w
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

  if (tfidfDense && hasTfidf) l2NormalizeInPlace(tfidfDense)
  if (svd && hasSvd) l2NormalizeInPlace(svd)
  if (hasDsp) l2NormalizeInPlace(dsp)

  let year: number | null = null
  if (years.length > 0) {
    years.sort((a, b) => a.y - b.y)
    const halfW = years.reduce((s, e) => s + e.w, 0) * 0.5
    let acc = 0
    for (const e of years) {
      acc += e.w
      if (acc >= halfW) {
        year = e.y
        break
      }
    }
    if (year === null) year = years[years.length - 1].y
  }

  let seedHasShort = false
  let seedHasLong = false
  for (const idx of seedIndices) {
    const d = cat.tracks[idx].duration
    if (d > 0 && d < MIN_DURATION_SECS) seedHasShort = true
    if (d > MAX_DURATION_SECS) seedHasLong = true
  }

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
    seedHasShort,
    seedHasLong
  }
}

// ---- Scoring & Picking ----

interface ScoredCandidate {
  idx: number
  score: number
  tfidfSim: number
  svdSim: number
  learnedLink: boolean
  dspSim: number
  eraSim: number
  wTfidf: number
  wSvd: number
  wDsp: number
  wEra: number
}

interface FilterSettings {
  useNoRepeat: boolean
  genreMode: DjGenreMode
  excludeSeedAlbums: boolean
}

function buildAvoidSet(cat: DjCatalogue, skippedPaths: string[]): number[] {
  const out: number[] = []
  for (const p of skippedPaths.slice(0, SKIP_AVOID_LIMIT)) {
    const idx = resolveIndex(cat, p)
    if (idx >= 0) out.push(idx)
  }
  return out
}

function combinedTrackSimilarity(cat: DjCatalogue, a: number, b: number, useDsp: boolean): number {
  const ta = cat.tracks[a]
  const tb = cat.tracks[b]
  let num = 0
  let den = 0

  if (ta.hasTags && tb.hasTags && cat.svdDim > 0) {
    let dot = 0
    const oa = a * cat.svdDim
    const ob = b * cat.svdDim
    for (let d = 0; d < cat.svdDim; d++) dot += cat.svdFlat[oa + d] * cat.svdFlat[ob + d]
    const sa = cat.trackSounds[a], sb = cat.trackSounds[b]
    const raw = Math.max(0, dot)
    const learned = useDsp && sa && sb
    const factor = learned && ta.hasDsp && tb.hasDsp ? Math.sqrt(sa.weight * sb.weight) : 1
    num += 0.65 * factor * (learned ? soundLink(sa, sb, raw) : raw)
    den += 0.65 * factor
  }
  if (useDsp && ta.hasDsp && tb.hasDsp) {
    let dot = 0
    const oa = a * DJ_VECTOR_LEN
    const ob = b * DJ_VECTOR_LEN
    for (let d = 0; d < DJ_VECTOR_LEN; d++) dot += cat.dspFlat[oa + d] * cat.dspFlat[ob + d]
    num += 0.35 * ((dot + 1) * 0.5)
    den += 0.35
  }
  return den > 0 ? num / den : 0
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
  filters: FilterSettings
): ScoredCandidate[] {
  const n = cat.tracks.length
  const tfidfDense = profile.tfidfDense
  const profSvd = profile.svd
  const profDsp = useDsp ? profile.dsp : null
  const svdDim = cat.svdDim

  // Cooldown lookup sets built from recent track indices (newest first)
  const last2Artists = new Set<string>()
  const last8Albums = new Set<string>()
  const last10ArtistCount = new Map<string, number>()

  for (let i = 0; i < Math.min(recentIndices.length, 10); i++) {
    const rt = cat.tracks[recentIndices[i]]
    if (i < 2 && rt.artistKey) last2Artists.add(rt.artistKey)
    if (i < 8 && rt.albumId) last8Albums.add(rt.albumId)
    if (rt.artistKey) last10ArtistCount.set(rt.artistKey, (last10ArtistCount.get(rt.artistKey) ?? 0) + 1)
  }

  const previous = cat.tracks[recentIndices[0]]
  const baseTfidfW = filters.genreMode === 'loose' ? SCORE_WEIGHTS.tfidf * LOOSE_TAG_WEIGHT_SCALE : SCORE_WEIGHTS.tfidf
  const baseSvdW = filters.genreMode === 'loose' ? SCORE_WEIGHTS.svd * LOOSE_TAG_WEIGHT_SCALE : SCORE_WEIGHTS.svd
  const baseDspW = useDsp ? SCORE_WEIGHTS.dsp : 0
  const baseEraW = SCORE_WEIGHTS.era

  // Keep only top K candidates in a small sorted array for O(N * log K) / tiny allocs
  const top: ScoredCandidate[] = []
  let minTopScore = -Infinity

  for (let i = 0; i < n; i++) {
    const t = cat.tracks[i]
    const np = t.pathKey
    if (excludeNorm.has(np)) continue
    if (filters.excludeSeedAlbums && t.albumId && seedAlbumIds.has(t.albumId)) continue
    if (filters.useNoRepeat && noRepeatNorm.has(np)) continue

    // Duration filter (bypassed if seed itself is unusually short/long or duration unknown)
    if (t.duration > 0) {
      if (!profile.seedHasShort && t.duration < MIN_DURATION_SECS) continue
      if (!profile.seedHasLong && t.duration > MAX_DURATION_SECS) continue
    }

    // 1. Exact + Sub-word TF-IDF cosine (in 0..1 since TF-IDF weights are non-negative)
    let tfidfSim = 0
    let wTfidf = 0
    if (tfidfDense && t.hasTags) {
      let dot = 0
      for (let p = t.tfidfStart; p < t.tfidfEnd; p++) {
        dot += tfidfDense[cat.tfidfTermIds[p]] * cat.tfidfWeights[p]
      }
      tfidfSim = dot > 1 ? 1 : dot < 0 ? 0 : dot
      wTfidf = baseTfidfW
    }

    // 2. Latent Tag-SVD cosine mapped to 0..1
    let svdSim = 0
    let wSvd = 0
    if (profSvd && t.hasTags && svdDim > 0) {
      let dot = 0
      const off = i * svdDim
      for (let d = 0; d < svdDim; d++) dot += profSvd[d] * cat.svdFlat[off + d]
      svdSim = Math.max(0, Math.min(1, (dot + 1) * 0.5))
      wSvd = baseSvdW
    }

    // Strict genre filter (zero-hardcoding: based on combined TF-IDF + SVD tag signal)
    if (filters.genreMode === 'strict' && tfidfDense) {
      const combinedTag = wTfidf + wSvd > 0 ? (tfidfSim * 0.65 + svdSim * 0.35) : 0
      if (!t.hasTags || combinedTag < STRICT_TAG_SIM_MIN) continue
    }

    // 3. Z-scored 25-D DSP cosine mapped to 0..1
    let dspSim = 0
    let wDsp = 0
    if (profDsp && t.hasDsp) {
      let dot = 0
      const off = i * DJ_VECTOR_LEN
      for (let d = 0; d < DJ_VECTOR_LEN; d++) dot += profDsp[d] * cat.dspFlat[off + d]
      dspSim = Math.max(0, Math.min(1, (dot + 1) * 0.5))
      wDsp = baseDspW
    }

    // Preserve strict user constraints above. Replace part of the latent
    // tag score with the learned sound relationship, and transfer unreliable
    // metadata weight to direct audio only when both tracks have analysis.
    const sound = cat.trackSounds[i]
    let learnedLink = false
    if (useDsp && profile.sound && sound) {
      const linked = soundLink(profile.sound, sound, svdSim)
      learnedLink = linked > svdSim
      svdSim = linked
      if (wDsp > 0) {
        const factor = Math.sqrt(Math.sqrt(profile.sound.weight * sound.weight))
        wDsp += (wTfidf + wSvd) * (1-factor)
        wTfidf *= factor
        wSvd *= factor
      }
    }

    // 4. Release year / era proximity
    let eraSim = 0.5
    const wEra = baseEraW
    if (profile.year !== null && t.year !== null) {
      const dy = (t.year - profile.year) / ERA_SIGMA_YEARS
      eraSim = Math.exp(-(dy * dy))
    }

    // Renormalize active weights
    const wSum = wTfidf + wSvd + wDsp + wEra
    let score = wSum > 0 ? (wTfidf * tfidfSim + wSvd * svdSim + wDsp * dspSim + wEra * eraSim) / wSum : 0.5

    // Similar pulse alone should never outweigh a large jump in intensity.
    if (wDsp) {
      const local = continuity(profile.motion, t.motion)
      // Check the actual queue boundary without training the EMA on unheard picks.
      if (previous?.motion) score *= continuity(previous.motion, t.motion) ** .125
      // A single song can be an outlier. Favor staying in the intensity
      // range of both the track and its tags when cross-album evidence is good.
      const context = profile.sound && sound
        ? 1 - Math.sqrt(profile.sound.confidence * sound.confidence) *
          (1 - continuity(profile.sound.motion, sound.motion)) : 1
      // Keep the original seed relevant as the queue evolves. A broad tag
      // shared by many songs should not outweigh more specific descriptors.
      score *= local ** .25 * context
      if (tfidfDense && t.hasTags && filters.genreMode !== 'loose') {
        score *= Math.sqrt((1 + tfidfSim) / 2)
      }
    }

    // Penalties
    if (t.artistKey && last2Artists.has(t.artistKey)) score -= PENALTIES.artistLast2
    if (t.albumId && last8Albums.has(t.albumId)) score -= PENALTIES.albumLast8
    if (t.artistKey && (last10ArtistCount.get(t.artistKey) ?? 0) >= 2) score -= PENALTIES.artistFreqLast10
    if (!profile.seedHasShort && t.duration > 0 && t.duration < SKIT_DURATION_SECS) score -= PENALTIES.skit

    // Only compute skip repulsion if candidate can still make top K
    if (top.length >= TOP_K && score <= minTopScore) continue

    if (avoidIndices.length > 0) {
      for (let a = 0; a < avoidIndices.length; a++) {
        if (combinedTrackSimilarity(cat, i, avoidIndices[a], useDsp) > SKIP_SIM_THRESHOLD) {
          score -= PENALTIES.skipRepulsion
          break
        }
      }
      if (top.length >= TOP_K && score <= minTopScore) continue
    }

    const cand: ScoredCandidate = {
      idx: i,
      score,
      tfidfSim,
      svdSim,
      learnedLink,
      dspSim,
      eraSim,
      wTfidf,
      wSvd,
      wDsp,
      wEra
    }

    if (top.length < TOP_K) {
      top.push(cand)
      if (top.length === TOP_K) {
        top.sort((a, b) => b.score - a.score)
        minTopScore = top[TOP_K - 1].score
      }
    } else {
      // Insert in descending order and pop tail
      let pos = TOP_K - 1
      while (pos > 0 && top[pos - 1].score < score) {
        top[pos] = top[pos - 1]
        pos--
      }
      top[pos] = cand
      minTopScore = top[TOP_K - 1].score
    }
  }

  if (top.length < TOP_K) {
    top.sort((a, b) => b.score - a.score)
  }
  return top
}

function softmaxPick<T extends { score: number }>(items: T[], variety: number, rng: () => number): T {
  if (items.length === 1) return items[0]
  const v = Math.max(0, Math.min(1, variety))
  const temp = TEMP_BASE + TEMP_VARIETY_SCALE * v
  const maxS = items[0].score
  const weights = new Float64Array(items.length)
  let total = 0
  for (let i = 0; i < items.length; i++) {
    const w = Math.exp((items[i].score - maxS) / temp)
    weights[i] = w
    total += w
  }
  let r = rng() * total
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

function buildReasons(cat: DjCatalogue, profile: SessionProfile, cand: ScoredCandidate): string[] {
  const t = cat.tracks[cand.idx]
  const contribs: Array<{ val: number; text: string }> = []

  if (cand.wTfidf > 0 && cand.tfidfSim > 0.05) {
    const shared = t.exactTags.filter((tag) => profile.exactTagSet.has(tag))
    if (shared.length > 0) {
      const label = shared.slice(0, 2).join(', ')
      contribs.push({
        val: cand.wTfidf * cand.tfidfSim,
        text: shared.length === 1 ? `Same tag: ${label}` : `Shared tags: ${label}`
      })
    } else {
      contribs.push({
        val: cand.wTfidf * cand.tfidfSim,
        text: 'Related tag words'
      })
    }
  }

  if (cand.wSvd > 0 && cand.svdSim > 0.55) {
    contribs.push({
      val: cand.wSvd * cand.svdSim,
      text: cand.learnedLink ? 'Similar sounding genres' : 'Related tag scene'
    })
  }

  if (cand.wDsp > 0 && cand.dspSim > 0.55) {
    contribs.push({
      val: cand.wDsp * cand.dspSim,
      text: cand.dspSim > 0.8 ? 'Very similar sound & energy' : 'Similar sound & texture'
    })
  }

  if (cand.wEra > 0 && profile.year !== null && t.year !== null && cand.eraSim > 0.7) {
    contribs.push({
      val: cand.wEra * cand.eraSim,
      text: `Similar era (${t.year})`
    })
  }

  contribs.sort((a, b) => b.val - a.val)
  const reasons = contribs.slice(0, 2).map((c) => c.text)
  if (reasons.length === 0) reasons.push('Matches session vibe')
  return reasons
}

function buildNoRepeatSet(
  recentHistoryPaths: Set<string>,
  plays: Record<string, PlayRecord>,
  hours: number,
  nowMs: number
): Set<string> {
  const out = new Set<string>()
  for (const p of recentHistoryPaths) out.add(normPathKey(p))
  const cutoffMs = nowMs - hours * 3600 * 1000
  for (const [path, stat] of Object.entries(plays)) {
    if (stat.last >= cutoffMs) out.add(normPathKey(path))
  }
  return out
}

// ---- Public Pure Entry Points ----

/**
 * Generates picks with a stable session EMA and updates transition context between picks
 * so multi-track batches flow naturally rather than clustering on the seed.
 */
export function recommend(req: DjRequest, ctx: RecommendContext): DjResult {
  const cat = ctx.catalogue
  const opts = { ...DEFAULT_OPTIONS, ...req.options }
  const rng = ctx.rng ?? Math.random
  const nowMs = ctx.nowMs ?? Date.now()
  const useDsp = cat.dspReady
  const mode: 'full' | 'tags' = useDsp ? 'full' : 'tags'

  const seedIndices = req.seed.paths.map((p) => resolveIndex(cat, p)).filter((i) => i >= 0)
  const heard = req.recent.map(p => resolveIndex(cat,p)).filter(i => i >= 0)
  const profile = buildProfile(cat, seedIndices, heard)
  const tail = (req.transition ?? []).map(p => resolveIndex(cat,p)).filter(i => i >= 0)
  const virtualRecent = [...tail, ...heard]
  const avoidIndices = buildAvoidSet(cat, req.skipped)

  const excludeNorm = new Set<string>()
  for (const p of req.exclude) excludeNorm.add(normPathKey(p))
  for (const p of req.seed.paths) excludeNorm.add(normPathKey(p))

  const seedAlbumIds = new Set<string>()
  for (const idx of seedIndices) {
    if (cat.tracks[idx].albumId) seedAlbumIds.add(cat.tracks[idx].albumId)
  }

  const noRepeatNorm = buildNoRepeatSet(ctx.recentHistoryPaths, ctx.plays, opts.noRepeatHours, nowMs)

  // Filter relaxation ladder (§6.3): normal -> no-repeat off -> genre strictness off -> allow seed albums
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
      top = scoreCandidates(
        cat,
        profile,
        excludeNorm,
        seedAlbumIds,
        noRepeatNorm,
        virtualRecent,
        avoidIndices,
        useDsp,
        filters
      )
      if (top.length > 0) break
    }

    if (top.length === 0) break

    const chosen = softmaxPick(top, opts.variety, rng)
    const track = cat.tracks[chosen.idx]
    picks.push({
      path: track.path,
      score: chosen.score,
      reasons: buildReasons(cat, profile, chosen)
    })

    excludeNorm.add(track.pathKey)
    virtualRecent.unshift(chosen.idx)
  }

  return { picks, mode, seed: req.seed }
}

/**
 * Zero-hardcoding Change Genre:
 * Discovers candidate tags directly from the library (no hand-written genre families),
 * excludes the current profile's tags and the last 2 jumped tags, picks a target tag
 * weighted by tag and sound proximity (or uniform when variety > 0.7), then picks
 * the best DSP/energy-matched track in that tag as the new seed and continues from it.
 */
export function changeGenre(req: DjRequest, ctx: RecommendContext): DjResult {
  const cat = ctx.catalogue
  const opts = { ...DEFAULT_OPTIONS, ...req.options }
  const rng = ctx.rng ?? Math.random
  const nowMs = ctx.nowMs ?? Date.now()
  const useDsp = cat.dspReady
  const mode: 'full' | 'tags' = useDsp ? 'full' : 'tags'

  const seedIndices = req.seed.paths.map((p) => resolveIndex(cat, p)).filter((i) => i >= 0)
  const recentIndices = req.recent.map((p) => resolveIndex(cat, p)).filter((i) => i >= 0)
  const profile = buildProfile(cat, seedIndices, recentIndices)

  const excludeNorm = new Set<string>()
  for (const p of req.exclude) excludeNorm.add(normPathKey(p))
  const noRepeatNorm = buildNoRepeatSet(ctx.recentHistoryPaths, ctx.plays, opts.noRepeatHours, nowMs)

  const blockedTags = new Set<string>()
  for (const tag of profile.exactTagSet) blockedTags.add(tag)
  for (const prev of (opts.recentGenreChanges ?? []).slice(0, 2)) {
    blockedTags.add(prev.toLowerCase())
  }

  // Collect eligible tags (>= 15 tracks; gracefully relax to >= 3 on tiny libraries)
  const collectTags = (minTracks: number): Array<{ tag: string; indices: number[]; svdCentroid: Float32Array | null }> => {
    const out: Array<{ tag: string; indices: number[]; svdCentroid: Float32Array | null }> = []
    for (const [tag, entry] of cat.tagIndex) {
      if (blockedTags.has(tag)) continue
      if (entry.indices.length < minTracks) continue
      // Ensure at least one playable candidate exists in this tag
      const hasCandidate = entry.indices.some((idx) => {
        const t = cat.tracks[idx]
        const np = t.pathKey
        return !excludeNorm.has(np) && (t.duration === 0 || (t.duration >= MIN_DURATION_SECS && t.duration <= MAX_DURATION_SECS))
      })
      if (hasCandidate) out.push({ tag, ...entry })
    }
    return out
  }

  let eligible = collectTags(MIN_GENRE_CHANGE_TRACKS)
  if (eligible.length === 0) eligible = collectTags(3)
  if (eligible.length === 0) eligible = collectTags(1)

  if (eligible.length === 0) {
    // Library has no tags to switch to — fall back to high-variety recommend
    return recommend({ ...req, options: { ...opts, variety: 1.0, genre: 'loose' } }, ctx)
  }

  // Weight tags: learned sound and Tag-SVD proximity when variety <= 0.7, uniform when variety > 0.7
  const tagWeights = new Float64Array(eligible.length)
  let totalW = 0
  for (let i = 0; i < eligible.length; i++) {
    let w = 1.0
    if (opts.variety <= 0.7 && profile.svd && eligible[i].svdCentroid) {
      let dot = 0
      const c = eligible[i].svdCentroid!
      for (let d = 0; d < profile.svd.length; d++) dot += profile.svd[d] * c[d]
      const sim = Math.max(0, (dot + 1) * 0.5)
      const sound = cat.genreSounds.get(eligible[i].tag)
      w = (cat.dspReady && profile.sound && sound ? soundLink(profile.sound, sound, sim) : sim) + 0.2
    }
    const target = cat.genreSounds.get(eligible[i].tag)
    if (useDsp && target?.motion) w *= continuity(profile.motion, target.motion)
    tagWeights[i] = w
    totalW += w
  }
  let r = rng() * totalW
  let chosenTagEntry = eligible[eligible.length - 1]
  for (let i = 0; i < eligible.length; i++) {
    r -= tagWeights[i]
    if (r <= 0) {
      chosenTagEntry = eligible[i]
      break
    }
  }

  // Inside chosen tag: score ONLY by DSP sound / energy match to current profile (no genre/SVD bias)
  const inTagCandidates: Array<{ idx: number; score: number }> = []
  for (const idx of chosenTagEntry.indices) {
    const t = cat.tracks[idx]
    const np = t.pathKey
    if (excludeNorm.has(np)) continue
    if (t.duration > 0 && (t.duration < MIN_DURATION_SECS || t.duration > MAX_DURATION_SECS)) continue

    let score = 0.5
    if (useDsp && profile.dsp && t.hasDsp) {
      let dot = 0
      const off = idx * DJ_VECTOR_LEN
      for (let d = 0; d < DJ_VECTOR_LEN; d++) dot += profile.dsp[d] * cat.dspFlat[off + d]
      score = (dot + 1) * 0.5 * Math.sqrt(continuity(profile.motion, t.motion))
    } else if (profile.energy !== null && t.energy !== null) {
      score = 1 - Math.abs(profile.energy - t.energy)
    }
    if (noRepeatNorm.has(np)) score -= 0.35
    inTagCandidates.push({ idx, score })
  }

  inTagCandidates.sort((a, b) => b.score - a.score)
  const bridgePool = inTagCandidates.slice(0, GENRE_CHANGE_TOP_K)
  if (bridgePool.length === 0) {
    return recommend({ ...req, options: { ...opts, variety: 1.0, genre: 'loose' } }, ctx)
  }

  const bridgePick = softmaxPick(bridgePool, opts.variety, rng)
  const bridgeTrack = cat.tracks[bridgePick.idx]
  const tagLabel = displayTag(chosenTagEntry.tag)

  const newSeed: DjSeed = {
    kind: 'genre',
    paths: [bridgeTrack.path],
    label: tagLabel
  }

  const firstPick: DjPick = {
    path: bridgeTrack.path,
    score: bridgePick.score,
    reasons: [`Switched to ${tagLabel}`, useDsp && bridgeTrack.hasDsp ? 'Matched current energy & sound' : 'Fresh genre bridge']
  }

  const remaining = Math.max(0, req.count - 1)
  if (remaining === 0) {
    return { picks: [firstPick], mode, seed: newSeed }
  }

  // Continue picking from the new seed with cleared Recent
  const followUp = recommend(
    {
      seed: newSeed,
      transition: [bridgeTrack.path],
      recent: [],
      skipped: req.skipped,
      exclude: [...req.exclude, bridgeTrack.path],
      count: remaining,
      options: opts
    },
    ctx
  )

  return {
    picks: [firstPick, ...followUp.picks],
    mode: followUp.mode,
    seed: newSeed
  }
}

/**
 * Picks a random seed track: > 90 s, not played in 24 h, 3x preference for analysed
 * tracks when >= 20% analysed, lightly weighted toward less-played tracks.
 */
export function randomSeed(ctx: RecommendContext): string | null {
  const cat = ctx.catalogue
  if (cat.tracks.length === 0) return null

  const rng = ctx.rng ?? Math.random
  const nowMs = ctx.nowMs ?? Date.now()
  const noRepeat24 = buildNoRepeatSet(ctx.recentHistoryPaths, ctx.plays, RANDOM_NO_REPEAT_HOURS, nowMs)

  const buildPool = (enforceDuration: boolean, enforceNoRepeat: boolean): Array<{ path: string; w: number }> => {
    const out: Array<{ path: string; w: number }> = []
    for (const t of cat.tracks) {
      if (enforceDuration && t.duration > 0 && t.duration <= RANDOM_MIN_DURATION_SECS) continue
      if (enforceNoRepeat && noRepeat24.has(t.pathKey)) continue
      const playCount = ctx.plays[t.path]?.count ?? 0
      let w = 1 / Math.pow(1 + playCount, RANDOM_PLAY_EXPONENT)
      if (cat.dspReady && t.hasDsp) w *= RANDOM_ANALYSED_BOOST
      out.push({ path: t.path, w })
    }
    return out
  }

  let pool = buildPool(true, true)
  if (pool.length === 0) pool = buildPool(true, false)
  if (pool.length === 0) pool = buildPool(false, false)
  if (pool.length === 0) return null

  let total = 0
  for (const item of pool) total += item.w
  let r = rng() * total
  for (const item of pool) {
    r -= item.w
    if (r <= 0) return item.path
  }
  return pool[pool.length - 1].path
}

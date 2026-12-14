import { DJ_VECTOR_LEN as D } from '../dj'
import type { CatalogueTrack } from './recommend'

// Rank in this library to avoid assuming a fixed mastering level or genre.
// Scale by typical within-album variation, keeping intensity separate from
// dynamic contrast (a track with quiet breaks can still be very intense).
export interface Motion { intensity: number; contrast: number }

export function calibrateMotion(tracks: CatalogueTrack[], features: (Float32Array | number[] | null)[],
  ranges: (number | null)[]): void {
  const ids = tracks.filter(t => t.hasDsp).map(t => t.index)
  function ranks(value: (i: number) => number | null) {
    const values = ids.map(i => ({i, v: value(i)})).filter(x => x.v != null && Number.isFinite(x.v))
    values.sort((a,b) => a.v! - b.v!)
    const result = new Float32Array(tracks.length).fill(.5)
    for (let a=0,b=0; a<values.length; a=b) {
      while (b<values.length && values[b].v === values[a].v) b++
      for (let k=a;k<b;k++) result[values[k].i] = (a+b)/(2*values.length)
    }
    return result
  }
  const power = ranks(i => tracks[i].energy)
  const brightness = ranks(i => features[i]![14])
  const noise = ranks(i => features[i]![17])
  const flux = ranks(i => features[i]![20])
  const contrast = ranks(i => ranges[i])
  const intensity = power.map((x,i) => (x + brightness[i] + noise[i] + flux[i])/4)
  function spread(values: Float32Array) {
    const groups = new Map<string, { n: number; mean: number }>()
    let residual = 0
    for (const i of ids) {
      const id = tracks[i].albumId || tracks[i].path
      let g = groups.get(id)
      if (!g) groups.set(id, g = {n:0, mean:0})
      const delta = values[i]-g.mean
      g.mean += delta / ++g.n
      residual += delta * (values[i]-g.mean)
    }
    // Pool with a library-wide estimate for tiny or singles-only collections.
    const df = ids.length-groups.size
    const prior = Math.sqrt(ids.length)
    const variance = values.reduce((n,x) => n+(x-.5)**2,0)/Math.max(1,ids.length)
    return Math.sqrt((residual + prior*variance)/Math.max(1,df+prior)) || 1
  }
  const a = spread(intensity), b = spread(contrast)
  for (const i of ids) tracks[i].motion = { intensity:(intensity[i]-.5)/a, contrast:(contrast[i]-.5)/b }
}

export function continuity(a: Motion | null, b: Motion | null): number {
  if (!a || !b) return 1
  // Two independent draws from a common album have twice its variance.
  return Math.exp(-((a.intensity-b.intensity)**2 + (a.contrast-b.contrast)**2)/4)
}

export interface GenreSound {
  motion: Motion | null
  albums: number
  songs: number
  direction: Float32Array
  // Excess cross-album similarity above the library baseline.
  cohesion: number
  // Estimated fraction of centroid power that persists across albums.
  confidence: number
  // Scale for metadata, reverting to ordinary tag matching without evidence.
  weight: number
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let d = 0; d < D; d++) s += a[d] * b[d]
  return Math.min(1, Math.max(-1, s))
}

function normalize(v: Float32Array): number {
  let power = 0
  for (const x of v) power += x*x
  if (power > 1e-12) {
    const length = Math.sqrt(power)
    for (let d = 0; d < D; d++) v[d] /= length
  }
  return power
}

// Average cosine between tracks from DISTINCT albums, giving each album
// equal weight. Squaring the sum removes the need for a quadratic pair loop.
function population(indices: Iterable<number>, tracks: CatalogueTrack[], audio: Float32Array) {
  const groups = new Map<string, { sum: Float32Array; n: number; intensity: number; contrast: number }>()
  let songs = 0
  for (const i of indices) {
    if (!tracks[i].hasDsp) continue
    const id = tracks[i].albumId || tracks[i].path
    let group = groups.get(id)
    if (!group) groups.set(id, group = { sum: new Float32Array(D), n: 0, intensity: 0, contrast: 0 })
    for (let d = 0; d < D; d++) group.sum[d] += audio[i*D + d]
    group.intensity += tracks[i].motion?.intensity ?? 0
    group.contrast += tracks[i].motion?.contrast ?? 0
    group.n++
    songs++
  }
  const direction = new Float32Array(D)
  let self = 0
  const motion = {intensity:0, contrast:0}
  for (const { sum, n, intensity, contrast } of groups.values()) {
    motion.intensity += intensity / n / groups.size
    motion.contrast += contrast / n / groups.size
    for (let d = 0; d < D; d++) {
      const x = sum[d] / n
      direction[d] += x
      self += x*x
    }
  }
  const albums = groups.size
  const power = normalize(direction)
  const pair = albums > 1 ? (power-self) / (albums*(albums-1)) : 0
  return { albums, songs, motion: albums ? motion : null, direction, pair, power: albums ? power / (albums*albums) : 0 }
}

export function learnSounds(tracks: CatalogueTrack[], audio: Float32Array, buckets: Map<string, number[]>) {
  const sounds = new Map<string, GenreSound>()
  const library = population(tracks.keys(), tracks, audio)
  for (const [tag, indices] of buckets) {
    const { albums, songs, motion, direction, pair, power } = population(indices, tracks, audio)
    const baseline = library.pair
    const excess = albums > 1 ? Math.max(0, pair - baseline) : 0
    const cohesion = Math.min(1, excess / Math.max(1e-8, 1-baseline))
    // Attenuate small samples even if their albums are nearly identical.
    const support = albums > 1 ? (albums-1)/albums : 0
    const confidence = support * Math.min(1, excess / Math.max(1e-8, power-baseline))
    const weight = 1 - support * (1 - Math.sqrt(cohesion))
    sounds.set(tag, { albums, songs, motion, direction, cohesion, confidence, weight })
  }
  return sounds
}

// Pool all tags on a song once when building the catalogue. The session uses
// the same operation with seed and recent-play weights.
export type SoundMix = Pick<GenreSound, 'motion' | 'direction' | 'weight' | 'confidence'>
export function mixSounds(items: [SoundMix, number][]): SoundMix | null {
  if (!items.length) return null
  const direction = new Float32Array(D)
  const motion = {intensity:0, contrast:0}
  let total = 0, weight = 0, confidence = 0
  for (const [s, w] of items) {
    total += w
    weight += w * s.weight
    confidence += w * s.confidence
    motion.intensity += w * s.confidence * (s.motion?.intensity ?? 0)
    motion.contrast += w * s.confidence * (s.motion?.contrast ?? 0)
    for (let d = 0; d < D; d++) direction[d] += w * s.confidence * s.direction[d]
  }
  if (!total) return null
  const power = normalize(direction)
  if (confidence) {
    motion.intensity /= confidence
    motion.contrast /= confidence
  }
  return { motion: confidence ? motion : null, direction, weight: weight / total, confidence: power > 1e-12 ? Math.min(confidence, Math.sqrt(power)) / total : 0 }
}

// Blend learned acoustic proximity into tag co-occurrence. No similarity
// boost from an unsupported tag, including a single multi-track album.
export function soundLink(a: SoundMix, b: SoundMix, prior: number): number {
  const trust = Math.sqrt(a.confidence * b.confidence)
  const acoustic = (1 + dot(a.direction, b.direction)) / 2
  return prior + trust * (acoustic * continuity(a.motion,b.motion)**2 - prior)
}

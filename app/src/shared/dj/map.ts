import { DJ_SOUND_DIMS as S, DJ_VECTOR_LEN as D } from '../dj'
import type { DjCatalogue } from './recommend'

export interface MapTrack {
  path: string
  albumId: string
  tags: string[]
  /** The DJ's normalized, whitened sound vector (first DJ_SOUND_DIMS entries used). */
  sound: number[] | null
}

export function mapTracks(cat: DjCatalogue): MapTrack[] {
  return cat.tracks.map(t => {
    const offset = t.index * D
    const vector = t.hasDsp ? cat.dspFlat.subarray(offset, offset + S) : null
    return {
      path: t.path, albumId: t.albumId, tags: t.exactTags,
      sound: vector?.some(v => v !== 0) ? Array.from(vector) : null
    }
  })
}

export type Layer = 'Albums' | 'Songs' | 'Genres'
export interface Point { x: number; y: number }
export interface Entry {
  id: string
  layer: Layer
  tracks: MapTrack[]
  mapped: number
  point: Point | null
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0
  for (let i = 0; i < S; i++) s += a[i] * b[i]
  return s
}

function unit(v: number[]): number[] | null {
  const length = Math.sqrt(dot(v, v))
  return length > 1e-9 ? v.map(x => x / length) : null
}

function valid(t: MapTrack): t is MapTrack & { sound: number[] } {
  return !!t.sound && t.sound.length >= S && t.sound.slice(0, S).every(Number.isFinite)
}

/**
 * t-SNE: places points so each one's nearest neighbours in the full sound
 * space stay its neighbours on the map. Distances between far-apart clusters
 * mean little; closeness within a cluster is what it preserves. Seeded, so
 * the same library always gives the same map.
 */
export function layout(vectors: number[][], perplexity = 12): Point[] {
  const n = vectors.length
  if (n === 0) return []
  if (n === 1) return [{ x: 0.5, y: 0.5 }]
  if (n === 2) return [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }]

  // Squared distances between unit vectors: 2 - 2 cos.
  const d2 = new Float64Array(n * n)
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const d = Math.max(0, 2 - 2 * dot(vectors[a], vectors[b]))
    d2[a * n + b] = d2[b * n + a] = d
  }

  // Conditional probabilities with a per-point width that gives the perplexity.
  const perp = Math.min(perplexity, (n - 1) / 3)
  const target = Math.log(perp)
  const P = new Float64Array(n * n)
  for (let a = 0; a < n; a++) {
    let lo = 0, hi = Infinity, beta = 1
    for (let tries = 0; tries < 60; tries++) {
      let sum = 0, weighted = 0
      for (let b = 0; b < n; b++) {
        if (b === a) continue
        const p = Math.exp(-beta * d2[a * n + b])
        P[a * n + b] = p
        sum += p
        weighted += p * d2[a * n + b]
      }
      sum = sum || 1e-12
      const entropy = Math.log(sum) + beta * weighted / sum
      for (let b = 0; b < n; b++) P[a * n + b] /= sum
      if (Math.abs(entropy - target) < 1e-4) break
      if (entropy > target) { lo = beta; beta = hi === Infinity ? beta * 2 : (beta + hi) / 2 }
      else { hi = beta; beta = (beta + lo) / 2 }
    }
  }
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const p = Math.max(1e-12, (P[a * n + b] + P[b * n + a]) / (2 * n))
    P[a * n + b] = P[b * n + a] = p
  }

  // Seeded small random start.
  let seed = 0x9e3779b9
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5
  }
  const y = new Float64Array(2 * n).map(() => rand() * 1e-2)
  const velocity = new Float64Array(2 * n)
  const gains = new Float64Array(2 * n).fill(1)
  const iterations = n > 1500 ? 300 : 600
  // Learning rate n / exaggeration (Belkina et al. 2019): stable for a dozen
  // albums and for thousands.
  const rate = Math.max(1, n / 12)
  const num = new Float64Array(n * n)
  const grad = new Float64Array(2 * n)
  for (let it = 0; it < iterations; it++) {
    const exaggerate = it < 120 ? 12 : 1
    const momentum = it < 120 ? 0.5 : 0.8
    let Z = 0
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
      const dx = y[2 * a] - y[2 * b], dy = y[2 * a + 1] - y[2 * b + 1]
      const q = 1 / (1 + dx * dx + dy * dy)
      num[a * n + b] = num[b * n + a] = q
      Z += 2 * q
    }
    for (let a = 0; a < n; a++) {
      let gx = 0, gy = 0
      for (let b = 0; b < n; b++) {
        if (b === a) continue
        const q = num[a * n + b]
        const f = (exaggerate * P[a * n + b] - q / Z) * q
        gx += f * (y[2 * a] - y[2 * b])
        gy += f * (y[2 * a + 1] - y[2 * b + 1])
      }
      grad[2 * a] = 4 * gx
      grad[2 * a + 1] = 4 * gy
    }
    for (let k = 0; k < 2 * n; k++) {
      const g = grad[k]
      gains[k] = Math.sign(g) !== Math.sign(velocity[k]) ? gains[k] + 0.2 : Math.max(0.01, gains[k] * 0.8)
      velocity[k] = momentum * velocity[k] - rate * gains[k] * g
      y[k] += velocity[k]
    }
  }
  return Array.from({ length: n }, (_, a) => ({ x: y[2 * a], y: y[2 * a + 1] }))
}

// Scale to 0..1, letting the outer 2% overhang so one odd album can't squeeze
// everything else into a corner.
function fit(points: Point[]): void {
  if (!points.length) return
  for (const key of ['x', 'y'] as const) {
    const sorted = points.map(p => p[key]).sort((a, b) => a - b)
    const lo = sorted[Math.floor((sorted.length - 1) * 0.02)]
    const hi = sorted[Math.ceil((sorted.length - 1) * 0.98)]
    for (const p of points) p[key] = hi - lo > 1e-8 ? Math.max(-0.05, Math.min(1.05, (p[key] - lo) / (hi - lo))) : 0.5
  }
}

/**
 * Albums are laid out by t-SNE from their average sound. A song sits among the albums
 * that sound most like it (its own album usually first). A genre sits at the
 * mean of its mapped songs. Unanalysed songs count towards totals only.
 */
export function musicMap(rows: MapTrack[]): Record<Layer, Entry[]> {
  const songs = rows.filter(valid)
  const albumIds: string[] = []
  const sums = new Map<string, number[]>()
  for (const t of songs) {
    const id = t.albumId || t.path
    let sum = sums.get(id)
    if (!sum) { sums.set(id, sum = new Array<number>(S).fill(0)); albumIds.push(id) }
    for (let i = 0; i < S; i++) sum[i] += t.sound[i]
  }
  const centroids = albumIds.map(id => unit(sums.get(id)!) ?? new Array<number>(S).fill(0))
  const albumPoints = layout(centroids)
  fit(albumPoints)
  const albumAt = new Map(albumIds.map((id, i) => [id, albumPoints[i]]))

  const songAt = new Map<string, Point>()
  for (const t of songs) {
    const v = unit(t.sound.slice(0, S))
    if (!v) { songAt.set(t.path, { ...albumAt.get(t.albumId || t.path)! }); continue }
    const near = centroids
      .map((c, i) => ({ i, sim: dot(c, v) }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 3)
    let x = 0, y = 0, w = 0
    for (const { i, sim } of near) {
      const weight = Math.max(1e-6, (1 + sim) / 2) ** 8
      x += albumPoints[i].x * weight; y += albumPoints[i].y * weight; w += weight
    }
    songAt.set(t.path, { x: x / w, y: y / w })
  }

  function group(layer: Layer, keys: (t: MapTrack) => string[], at: (t: MapTrack, id: string) => Point | undefined): Entry[] {
    const groups = new Map<string, Entry & { sum: Point }>()
    for (const t of rows) {
      for (const id of new Set(keys(t))) {
        let entry = groups.get(id)
        if (!entry) groups.set(id, entry = { layer, id, tracks: [], mapped: 0, point: null, sum: { x: 0, y: 0 } })
        entry.tracks.push(t)
        const p = songAt.has(t.path) ? at(t, id) : undefined
        if (!p) continue
        entry.sum.x += p.x
        entry.sum.y += p.y
        entry.mapped++
      }
    }
    return [...groups.values()]
      .map(({ sum, ...entry }) => ({ ...entry, point: entry.mapped ? { x: sum.x / entry.mapped, y: sum.y / entry.mapped } : null }))
      .sort((a, b) => b.tracks.length - a.tracks.length)
  }
  return {
    Albums: group('Albums', t => [t.albumId || t.path], (_, id) => albumAt.get(id)),
    Songs: group('Songs', t => [t.path], t => songAt.get(t.path)),
    Genres: group('Genres', t => t.tags, t => songAt.get(t.path))
  }
}

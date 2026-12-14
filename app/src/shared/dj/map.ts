import { DJ_VECTOR_LEN as D } from '../dj'
import type { DjCatalogue } from './recommend'

export interface MapTrack {
  path: string
  albumId: string
  tags: string[]
  sound: number[] | null
}

export function mapTracks(cat: DjCatalogue): MapTrack[] {
  return cat.tracks.map(t => {
    const offset = t.index * D
    const vector = t.hasDsp ? cat.dspFlat.subarray(offset, offset + D) : null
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

const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0)
const zeros = () => Array<number>(D).fill(0)

// Orthogonal power iteration on the covariance of the DJ's normalized audio
// vectors. A fixed start and sign keep the view stable across redraws.
function axis(cov: number[][], previous?: number[]): number[] {
  let v = zeros().map((_, i) => Math.sin(i + (previous ? 7 : 1)))
  for (let step = 0; step < 80; step++) {
    const next = cov.map(row => dot(row, v))
    if (previous) {
      const overlap = dot(next, previous)
      for (let i = 0; i < D; i++) next[i] -= overlap * previous[i]
    }
    const length = Math.hypot(...next)
    if (length < 1e-9) return zeros()
    v = next.map(x => x / length)
  }
  const largest = v.reduce((a, b) => Math.abs(a) > Math.abs(b) ? a : b)
  return largest < 0 ? v.map(x => -x) : v
}

function project(rows: MapTrack[]) {
  const valid = rows.filter((t): t is MapTrack & {sound: number[]} =>
    t.sound?.length === D && t.sound.every(Number.isFinite))
  const points = new Map<string, Point>()
  if (!valid.length) return points
  const mean = zeros()
  for (const t of valid) for (let i = 0; i < D; i++) mean[i] += t.sound[i] / valid.length
  const cov = Array.from({length: D}, zeros)
  for (const t of valid) {
    const v = t.sound.map((n, i) => n - mean[i])
    for (let i = 0; i < D; i++) for (let j = 0; j < D; j++) cov[i][j] += v[i] * v[j]
  }
  const x = axis(cov)
  const y = axis(cov, x)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const t of valid) {
    const p = { x: dot(x, t.sound), y: dot(y, t.sound) }
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
    minY = Math.min(minY, p.y)
    maxY = Math.max(maxY, p.y)
    points.set(t.path, p)
  }
  for (const p of points.values()) {
    p.x = maxX - minX > 1e-8 ? (p.x - minX) / (maxX - minX) : .5
    p.y = maxY - minY > 1e-8 ? (p.y - minY) / (maxY - minY) : .5
  }
  return points
}

// Fit once to songs. Every album and tag is placed at its member songs' mean.
// Unanalysed songs count towards totals but never pull a point towards (0,0).
export function musicMap(rows: MapTrack[]): Record<Layer, Entry[]> {
  const points = project(rows)
  function group(layer: Layer, keys: (t: MapTrack) => string[]): Entry[] {
    const groups = new Map<string, Entry>()
    for (const t of rows) {
      for (const id of new Set(keys(t))) {
        let entry = groups.get(id)
        if (!entry) {
          entry = { layer, id, tracks: [], mapped: 0, point: null }
          groups.set(id, entry)
        }
        entry.tracks.push(t)
        const p = points.get(t.path)
        if (!p) continue
        const center = entry.point ??= { x: 0, y: 0 }
        center.x += p.x
        center.y += p.y
        entry.mapped++
      }
    }
    for (const entry of groups.values()) {
      if (entry.point) {
        entry.point.x /= entry.mapped
        entry.point.y /= entry.mapped
      }
    }
    return [...groups.values()].sort((a, b) => b.tracks.length - a.tracks.length)
  }
  return { Albums: group('Albums', t => [t.albumId]), Songs: group('Songs', t => [t.path]), Genres: group('Genres', t => t.tags) }
}

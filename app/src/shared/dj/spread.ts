import { DJ_SOUND_DIMS as S } from '../dj'
import type { MapTrack } from './map'

export interface GenreProfile {
  genre: string
  paths: string[]
  tags: Map<string, number>
  sound: number[] | null
}

const TAG_SHARE = 0.6
const SPREAD_POWER = 4
/** Only genres at least this close to the furthest available one stay in the draw. */
const SPREAD_KEEP = 0.9

function unitTags(v: Map<string, number>): Map<string, number> {
  const length = Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0)) || 1
  return new Map([...v].map(([k, x]) => [k, x / length]))
}

function unitSound(v: ArrayLike<number>): number[] | null {
  let power = 0
  for (let i = 0; i < S; i++) power += v[i] * v[i]
  if (!(power > 1e-12) || !Number.isFinite(power)) return null
  const length = Math.sqrt(power)
  return Array.from({ length: S }, (_, i) => v[i] / length)
}

export function tagRarity(rows: MapTrack[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const t of rows) for (const tag of new Set(t.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return new Map([...counts].map(([tag, n]) => [tag, Math.log(1 + rows.length / n)]))
}

function profileOf(genre: string, tracks: MapTrack[], rarity: Map<string, number>): GenreProfile {
  const tags = new Map<string, number>()
  const sum = new Array<number>(S).fill(0)
  for (const t of tracks) {
    for (const [tag, w] of unitTags(new Map(t.tags.map((g) => [g, rarity.get(g) ?? 0])))) tags.set(tag, (tags.get(tag) ?? 0) + w)
    const sound = t.sound && unitSound(t.sound)
    if (sound) for (let i = 0; i < S; i++) sum[i] += sound[i]
  }
  return { genre, paths: tracks.map((t) => t.path), tags: unitTags(tags), sound: unitSound(sum) }
}

export function genreProfiles(rows: MapTrack[], minTracks: number): GenreProfile[] {
  const rarity = tagRarity(rows)
  const byGenre = new Map<string, MapTrack[]>()
  for (const t of rows) {
    for (const tag of new Set(t.tags)) {
      const list = byGenre.get(tag)
      if (list) list.push(t)
      else byGenre.set(tag, [t])
    }
  }
  return [...byGenre].filter(([, l]) => l.length >= minTracks).map(([g, l]) => profileOf(g, l, rarity))
}

/** 0 for nothing in common, 1 for the same tags and the same sound. */
export function likeness(a: GenreProfile, b: GenreProfile): number {
  let tags = 0
  for (const [tag, w] of a.tags) tags += w * (b.tags.get(tag) ?? 0)
  if (!a.sound || !b.sound) return tags
  let sound = 0
  for (let i = 0; i < S; i++) sound += a.sound[i] * b.sound[i]
  return TAG_SHARE * tags + (1 - TAG_SHARE) * ((1 + sound) / 2)
}

/** Draws genres at random, each one well away from those already drawn. */
export function spreadGenres(genres: GenreProfile[], n: number, rng: () => number = Math.random): GenreProfile[] {
  const pool = genres.map((g) => ({ g, distance: 1 }))
  const out: GenreProfile[] = []
  while (out.length < n && pool.length > 0) {
    const cut = Math.max(...pool.map((p) => p.distance)) * SPREAD_KEEP
    const weights = pool.map((p) => (p.distance >= cut ? Math.sqrt(p.g.paths.length) * Math.max(1e-6, p.distance) ** SPREAD_POWER : 0))
    let r = rng() * weights.reduce((s, w) => s + w, 0)
    let at = weights.findLastIndex((w) => w > 0)
    for (let i = 0; i < weights.length; i++) {
      if (weights[i] === 0) continue
      r -= weights[i]
      if (r <= 0) {
        at = i
        break
      }
    }
    const { g } = pool.splice(at, 1)[0]
    out.push(g)
    for (const p of pool) p.distance = Math.min(p.distance, 1 - likeness(p.g, g))
  }
  return out
}

/** The songs that belong to each genre: every song goes only to the genre it is most like. */
export function divideTracks(rows: MapTrack[], genres: GenreProfile[]): Set<string>[] {
  const out = genres.map(() => new Set<string>())
  if (genres.length === 0) return out
  const rarity = tagRarity(rows)
  for (const t of rows) {
    const own = profileOf('', [t], rarity)
    let best = 0
    let bestScore = -Infinity
    genres.forEach((g, i) => {
      const score = likeness(own, g)
      if (score > bestScore) {
        best = i
        bestScore = score
      }
    })
    out[best].add(t.path)
  }
  return out
}

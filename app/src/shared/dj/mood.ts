import type { MapTrack } from './map'

/** How music feels, each from 0 to 1. For an analysed song it is its rank within the library. */
export interface Mood {
  /** Calm to intense. */
  energy: number
  /** Dark and muffled to bright and crisp. */
  bright: number
  /** Free-flowing to a steady machine beat. */
  pulse: number
  /** Noisy to melodic. */
  melody: number
}

export const MOOD_KEYS = ['energy', 'bright', 'pulse', 'melody'] as const

const CENTROID = 14, FLATNESS = 17, FLUX = 20, PULSE = 22, HARMONIC = 23, ONSETS = 24

/** Averages pull towards the middle. This spreads playlists back over the whole range. */
const SPREAD = 1.6

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))

/** Each value's place among all of them, from 0 to 1. Equal values share a place. */
function ranks(values: number[]): number[] {
  const order = values.map((v, i) => ({ v: Number.isFinite(v) ? v : 0, i })).sort((a, b) => a.v - b.v)
  const out = new Array<number>(values.length)
  for (let a = 0, b = 0; a < order.length; a = b) {
    while (b < order.length && order[b].v === order[a].v) b++
    for (let k = a; k < b; k++) out[order[k].i] = (a + b) / (2 * order.length)
  }
  return out
}

export function rankMoods(features: Array<{ energy: number | null; vector: ArrayLike<number> } | null>): Array<Mood | null> {
  const known = features.flatMap((f, i) => (f ? [{ i, f }] : []))
  const by = (value: (f: { energy: number | null; vector: ArrayLike<number> }) => number): number[] => ranks(known.map(({ f }) => value(f)))
  const energy = by((f) => f.energy ?? 0)
  const flux = by((f) => f.vector[FLUX])
  const onsets = by((f) => f.vector[ONSETS])
  const bright = by((f) => f.vector[CENTROID])
  const pulse = by((f) => f.vector[PULSE])
  const harmonic = by((f) => f.vector[HARMONIC])
  const flatness = by((f) => f.vector[FLATNESS])
  const out = new Array<Mood | null>(features.length).fill(null)
  known.forEach(({ i }, k) => {
    out[i] = {
      energy: energy[k] * 0.6 + flux[k] * 0.25 + onsets[k] * 0.15,
      bright: bright[k],
      pulse: pulse[k],
      melody: harmonic[k] * 0.65 + (1 - flatness[k]) * 0.35
    }
  })
  return out
}

/** A fair guess from genre alone, for songs that have not been analysed. [energy, bright, pulse, melody] */
const GENRE_MOODS: Array<[RegExp, [number, number, number, number]]> = [
  [/ambient|drone|new age|sleep/, [0.08, 0.3, 0.2, 0.75]],
  [/classical|piano|chamber|orchestra/, [0.12, 0.3, 0.2, 0.95]],
  [/slowcore|folk|acoustic|singer|ballad/, [0.2, 0.4, 0.3, 0.85]],
  [/jazz|soul|bossa|blues|lounge/, [0.35, 0.45, 0.45, 0.8]],
  [/shoegaze|dream|ethereal|post.?rock/, [0.5, 0.45, 0.35, 0.55]],
  [/trip.?hop|downtempo|chill|lo.?fi/, [0.35, 0.3, 0.65, 0.6]],
  [/metal|hardcore|noise|grind|industrial/, [0.9, 0.6, 0.45, 0.2]],
  [/hardstyle|gabber|techno|hard trance|drum and bass|jungle|breaks/, [0.9, 0.65, 0.9, 0.35]],
  [/trance|house|disco|dance|electro|edm|rave/, [0.72, 0.68, 0.9, 0.55]],
  [/punk|grunge|hard rock/, [0.8, 0.6, 0.5, 0.35]],
  [/trap|drill|rap|hip.?hop|phonk|plugg|rage/, [0.6, 0.5, 0.65, 0.35]],
  [/pop|synth|new wave/, [0.6, 0.65, 0.7, 0.65]],
  [/rock|indie/, [0.62, 0.55, 0.5, 0.5]]
]

export function guessMood(tags: string[]): Mood | null {
  const hits = tags.flatMap((tag) => GENRE_MOODS.find(([re]) => re.test(tag))?.[1].slice(0, 4) ?? [])
  if (hits.length === 0) return null
  const mean = (k: number): number => {
    let sum = 0
    for (let i = k; i < hits.length; i += 4) sum += hits[i]
    return sum / (hits.length / 4)
  }
  return { energy: mean(0), bright: mean(1), pulse: mean(2), melody: mean(3) }
}

/** The average mood of these songs. The middle of everything when nothing is known about them. */
export function averageMood(rows: Array<Pick<MapTrack, 'mood' | 'tags'>>): Mood {
  const moods = rows.map((t) => t.mood ?? guessMood(t.tags)).filter((m): m is Mood => !!m)
  const mean = (k: keyof Mood): number =>
    moods.length ? clamp01(0.5 + (moods.reduce((s, m) => s + m[k], 0) / moods.length - 0.5) * SPREAD) : 0.5
  return { energy: mean('energy'), bright: mean('bright'), pulse: mean('pulse'), melody: mean('melody') }
}

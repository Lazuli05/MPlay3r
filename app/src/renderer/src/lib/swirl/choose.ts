import { MOOD_KEYS, type Mood } from '@shared/dj/mood'
import { hash } from './colors'
import type { DRAWINGS } from './looks'

export type Look = keyof typeof DRAWINGS

/** The music each look suits: energy, bright, pulse, melody. */
const SUITS: Record<Look, [number, number, number, number]> = {
  nebula: [0.1, 0.25, 0.2, 0.55],
  ripples: [0.12, 0.45, 0.45, 0.85],
  clouds: [0.25, 0.65, 0.25, 0.7],
  water: [0.32, 0.5, 0.5, 0.8],
  aurora: [0.35, 0.3, 0.5, 0.65],
  silk: [0.42, 0.4, 0.65, 0.75],
  ink: [0.45, 0.25, 0.35, 0.35],
  bokeh: [0.52, 0.7, 0.7, 0.7],
  agate: [0.55, 0.55, 0.45, 0.5],
  marble: [0.65, 0.45, 0.4, 0.3],
  crystal: [0.7, 0.8, 0.75, 0.6],
  vortex: [0.78, 0.5, 0.65, 0.5],
  beams: [0.8, 0.65, 0.95, 0.55],
  flames: [0.95, 0.5, 0.4, 0.2]
}
export const LOOKS = Object.keys(SUITS) as Look[]

const WEIGHTS = [1.5, 0.7, 0.8, 0.8]
const CHANCE = 0.3
const REPEAT = 0.7
/** How far a playlist's mood has to move before its look is up for change. */
const MOVED = 0.2

export interface Chosen { look: Look; mood: Mood }

const distance = (a: number[], b: number[]): number =>
  Math.sqrt(a.reduce((s, x, i) => s + WEIGHTS[i] * (x - b[i]) ** 2, 0))
const values = (m: Mood): number[] => MOOD_KEYS.map((k) => m[k])

/**
 * A look that suits the mood, with some chance in it so that alike playlists still differ, and
 * avoiding those the other playlists have. A playlist keeps its look until its music really changes.
 */
export function chooseLook(id: string, mood: Mood, others: Look[], before?: Chosen): Look {
  if (before && LOOKS.includes(before.look) && distance(values(before.mood), values(mood)) < MOVED) return before.look
  let best = LOOKS[0]
  let bestScore = -Infinity
  for (const look of LOOKS) {
    const score = CHANCE * (hash(`${id} ${look}`) / 2 ** 32) - distance(values(mood), SUITS[look]) - REPEAT * others.filter((o) => o === look).length
    if (score > bestScore) {
      bestScore = score
      best = look
    }
  }
  return best
}

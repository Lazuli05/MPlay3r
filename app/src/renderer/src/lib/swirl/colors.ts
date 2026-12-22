import type { Mood } from '@shared/dj/mood'

export type Lab = [number, number, number]

export const SWIRL_COLORS = 5
export const GLOWS = 3

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

export function toLab(r: number, g: number, b: number): Lab {
  const R = linear(r / 255), G = linear(g / 255), B = linear(b / 255)
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

export function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

const chroma = (c: Lab): number => Math.hypot(c[1], c[2])
/** Hue counts for more than lightness, so a red and a blue of equal brightness stay apart. */
const distance = (a: Lab, b: Lab): number => (a[0] - b[0]) ** 2 * 0.6 + ((a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) * 4

export interface Spot { c: Lab; w: number }

export interface Palette {
  /** Darkest first. */
  colors: Lab[]
  /** Highlights, used sparingly. Each is from another album where possible. */
  glows: Lab[]
}

/** Groups similar colours. Vivid ones pull harder, so clusters do not average out to mud. */
function cluster(spots: Spot[], k: number): Spot[] {
  if (spots.length === 0) return []
  const centres: Lab[] = [spots.reduce((a, b) => (b.w > a.w ? b : a)).c]
  while (centres.length < k) {
    let far: Spot | null = null
    let farthest = 1e-4
    for (const s of spots) {
      const d = Math.min(...centres.map((c) => distance(s.c, c))) * Math.sqrt(s.w)
      if (d > farthest) {
        farthest = d
        far = s
      }
    }
    if (!far) break
    centres.push(far.c)
  }
  let groups: Spot[] = []
  for (let round = 0; round < 8; round++) {
    const sums = centres.map(() => [0, 0, 0, 0])
    for (const { c, w } of spots) {
      let at = 0
      for (let i = 1; i < centres.length; i++) if (distance(c, centres[i]) < distance(c, centres[at])) at = i
      const s = sums[at]
      s[0] += c[0] * w; s[1] += c[1] * w; s[2] += c[2] * w; s[3] += w
    }
    groups = sums.flatMap((s, i) => {
      if (s[3] === 0) return []
      centres[i] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]
      return [{ c: centres[i], w: s[3] }]
    })
  }
  return groups
}

/** The few colours that sum up one album cover, from its RGBA pixels. Weights add up to 1. */
export function coverColors(data: ArrayLike<number>): Spot[] {
  const spots: Spot[] = []
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    const c = toLab(data[i], data[i + 1], data[i + 2])
    spots.push({ c, w: 0.12 + Math.min(1, chroma(c) * 6) })
  }
  const groups = cluster(spots, 4)
  const total = groups.reduce((s, g) => s + g.w, 0)
  return groups.map((g) => ({ c: g.c, w: g.w / total }))
}

const GREY = 0.035
/** Covers less colourful than this together count as black and white. */
const MONOCHROME = 0.012
const hue = (c: Lab): number => Math.atan2(c[2], c[1])
const polar = (l: number, c: number, h: number): Lab => [l, c * Math.cos(h), c * Math.sin(h)]
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const degrees = Math.PI / 180

const SILVER: Lab[] = [[0.9, 0, 0], [0.72, 0, 0], [0.82, 0, 0]]

/** Calm music leans to blue, then violet and pink, and the most intense to red and orange. */
const moodHue = (mood: Mood): number => mix(245, 400, mood.energy) * degrees

/** How colourful covers are as a whole. */
export function colourfulness(covers: Spot[][]): number {
  const spots = covers.flat()
  const total = spots.reduce((s, g) => s + g.w, 0)
  return total ? spots.reduce((s, g) => s + chroma(g.c) * g.w, 0) / total : 0
}

/**
 * Highlights from different albums: first the colour that suits the mood best, then those of other
 * albums that differ most from the ones already taken.
 */
function pickGlows(covers: Spot[][], mood: Mood): Lab[] {
  const want = moodHue(mood)
  const strength = mix(0.1, 0.19, mood.energy)
  const light = mix(0.6, 0.76, mood.bright)
  const spots = covers.flatMap((cover, album) => cover.filter((g) => chroma(g.c) >= GREY * 1.4).map((g) => ({
    album, h: hue(g.c), c: g.c, score: Math.min(chroma(g.c), 0.2) * g.w ** 0.25 * (1.6 + Math.cos(hue(g.c) - want))
  })))
  const taken: typeof spots = []
  while (taken.length < GLOWS) {
    const value = (s: (typeof spots)[number]): number =>
      taken.some((t) => t.album === s.album) ? 0 : s.score * Math.min(1, ...taken.map((t) => 0.08 + (1 - Math.cos(s.h - t.h)) * 1.2))
    const best = spots.reduce<(typeof spots)[number] | null>((a, s) => (value(s) > (a ? value(a) : 0) ? s : a), null)
    if (!best) break
    taken.push(best)
  }
  const glows = taken.map(({ c, h }) =>
    polar(mix(c[0], light, 0.6), Math.min(0.24, Math.max(chroma(c) * mix(1, 1.35, mood.energy), strength)), h))
  return Array.from({ length: GLOWS }, (_, i) => glows[i % glows.length])
}

/** The colours of a whole playlist, graded to its mood. Null when there is nothing to go on. */
export function blendColors(covers: Spot[][], mood: Mood): Palette | null {
  const groups = cluster(covers.flat(), SWIRL_COLORS + 1)
  if (groups.length === 0) return null
  const mono = colourfulness(covers) < MONOCHROME
  const glows = mono ? SILVER : pickGlows(covers, mood)

  // Grey is most of many covers. Two greys are plenty, so the rest of the places go to colour.
  const vivid = groups.filter((g) => chroma(g.c) >= GREY).sort((a, b) => b.w - a.w)
  const greys = groups.filter((g) => chroma(g.c) < GREY).sort((a, b) => b.w - a.w).slice(0, vivid.length ? 2 : SWIRL_COLORS)
  const chosen = [...vivid.slice(0, SWIRL_COLORS - Math.min(greys.length, 2)), ...greys].slice(0, SWIRL_COLORS).map((g) => g.c)
  const sources = vivid.length ? vivid.map((g) => g.c) : greys.map((g) => g.c)
  for (let i = 0; chosen.length < SWIRL_COLORS; i++) {
    const [l, a, b] = sources[i % sources.length]
    chosen.push([l > 0.5 ? l - 0.22 : l + 0.22, a * 0.75, b * 0.75])
  }

  const boost = mono ? 0 : mix(0.95, 1.5, mood.energy)
  const out = chosen.map(([l, a, b]): Lab => {
    const c = Math.hypot(a, b) * boost
    const k = c > 0.22 ? (0.22 / c) * boost : boost
    return [l, a * k, b * k]
  })
  out.sort((a, b) => a[0] - b[0])

  // Calm music is misty and close in tone; intense music runs from near black to near white.
  const lo = mix(0.36, 0.17, mood.energy) + mix(-0.03, 0.05, mood.bright)
  const hi = mix(0.74, 0.88, mood.energy) + mix(-0.06, 0.08, mood.bright)
  const from = out[0][0], span = out[SWIRL_COLORS - 1][0] - from
  const colors = out.map(([l, a, b], i): Lab => {
    const even = i / (SWIRL_COLORS - 1)
    const t = span > 0.02 ? mix((l - from) / span, even, 0.4) : even
    return [mix(lo, hi, t), a, b]
  })
  return { colors, glows }
}

import { describe, expect, it } from 'vitest'
import type { Mood } from '@shared/dj/mood'
import { blendColors, coverColors, GLOWS, SWIRL_COLORS, toLab, type Lab } from './colors'

const flat = (...pixels: number[][]): number[] => pixels.flatMap((p) => Array.from({ length: 50 }, () => [...p, 255]).flat())
const hue = (c: Lab): number => Math.atan2(c[2], c[1])
const chroma = (c: Lab): number => Math.hypot(c[1], c[2])
const lab = (c: number[]): Lab => toLab(c[0], c[1], c[2])
const RED = [210, 30, 30], BLUE = [30, 60, 210], GREY = [90, 90, 90]
const CALM: Mood = { energy: 0.05, bright: 0.2, pulse: 0.2, melody: 0.9 }
const INTENSE: Mood = { energy: 0.95, bright: 0.7, pulse: 0.8, melody: 0.2 }
const blend = (mood: Mood, ...covers: number[][][]) => blendColors(covers.map((c) => coverColors(flat(...c))), mood)!

describe('swirl colours', () => {
  it('keeps the colours of every album', () => {
    const { colors } = blend(CALM, [RED], [BLUE])
    expect(colors).toHaveLength(SWIRL_COLORS)
    for (const c of [RED, BLUE]) expect(colors.some((o) => Math.abs(hue(o) - hue(lab(c))) < 0.1)).toBe(true)
  })

  it('runs from dark to light, even for one flat colour', () => {
    const { colors } = blend(CALM, [GREY])
    for (let i = 1; i < colors.length; i++) expect(colors[i][0]).toBeGreaterThanOrEqual(colors[i - 1][0])
    expect(colors[SWIRL_COLORS - 1][0] - colors[0][0]).toBeGreaterThan(0.3)
  })

  it('has more contrast and colour for intense music', () => {
    const range = (m: Mood) => { const { colors } = blend(m, [RED], [BLUE]); return colors[SWIRL_COLORS - 1][0] - colors[0][0] }
    expect(range(INTENSE)).toBeGreaterThan(range(CALM) + 0.2)
    expect(chroma(blend(INTENSE, [RED]).glows[0])).toBeGreaterThan(chroma(blend(CALM, [RED]).glows[0]))
  })

  it('leads with the highlight that suits the mood and adds other albums', () => {
    for (const [mood, first, second] of [[CALM, BLUE, RED], [INTENSE, RED, BLUE]] as const) {
      const { glows } = blend(mood, [RED], [BLUE])
      expect(glows).toHaveLength(GLOWS)
      expect(hue(glows[0])).toBeCloseTo(hue(lab(first)), 1)
      expect(hue(glows[1])).toBeCloseTo(hue(lab(second)), 1)
    }
  })

  it('keeps black and white covers black and white', () => {
    const { colors, glows } = blend(INTENSE, [GREY, [250, 250, 250], [5, 5, 5]], [[70, 68, 66]])
    for (const c of [...colors, ...glows]) expect(chroma(c)).toBeLessThan(0.01)
  })

  it('has nothing to offer without covers', () => {
    expect(blendColors([], CALM)).toBeNull()
    expect(blendColors([coverColors([0, 0, 0, 0])], CALM)).toBeNull()
  })
})

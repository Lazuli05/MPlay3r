import { describe, expect, it } from 'vitest'
import { DJ_VECTOR_LEN } from '../dj'
import { averageMood, guessMood, MOOD_KEYS, rankMoods } from './mood'

const song = (x: number) => ({ energy: x, vector: new Array(DJ_VECTOR_LEN).fill(x) })

describe('mood', () => {
  it('ranks songs within the library and leaves unanalysed ones out', () => {
    const [low, none, high] = rankMoods([song(0.1), null, song(0.9)])
    expect(none).toBeNull()
    for (const k of ['energy', 'bright', 'pulse'] as const) expect(low![k]).toBeLessThan(high![k])
  })

  it('copes with values that are not numbers', () => {
    for (const m of rankMoods([song(NaN), song(1)])) for (const k of MOOD_KEYS) expect(m![k]).toBeGreaterThanOrEqual(0)
  })

  it('falls back to genre, then to the middle', () => {
    expect(guessMood(['ambient'])!.energy).toBeLessThan(guessMood(['hardstyle'])!.energy)
    expect(guessMood(['no such thing'])).toBeNull()
    expect(averageMood([{ mood: null, tags: [] }])).toEqual({ energy: 0.5, bright: 0.5, pulse: 0.5, melody: 0.5 })
  })

  it('stays within 0 to 1', () => {
    const all = averageMood([{ mood: { energy: 1, bright: 0, pulse: 1, melody: 0 }, tags: [] }])
    for (const k of MOOD_KEYS) expect(all[k] >= 0 && all[k] <= 1).toBe(true)
  })
})

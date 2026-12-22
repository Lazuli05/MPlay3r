import { describe, expect, it } from 'vitest'
import type { Mood } from '@shared/dj/mood'
import { chooseLook, LOOKS, type Look } from './choose'

const mood = (energy: number, bright: number, pulse: number, melody: number): Mood => ({ energy, bright, pulse, melody })
const AMBIENT = mood(0.08, 0.2, 0.3, 0.85), HARD = mood(0.95, 0.6, 0.6, 0.2)
const ids = Array.from({ length: 200 }, (_, i) => `p${i}`)

describe('choosing a look', () => {
  it('suits the music', () => {
    const calm = new Set(ids.map((id) => chooseLook(id, AMBIENT, [])))
    const hard = new Set(ids.map((id) => chooseLook(id, HARD, [])))
    expect(calm.size).toBeGreaterThan(1)
    expect(hard.size).toBeGreaterThan(1)
    for (const look of calm) expect(hard).not.toContain(look)
  })

  it('uses every look once before repeating one, even for alike playlists', () => {
    const used: Look[] = []
    for (let i = 0; i < LOOKS.length; i++) used.push(chooseLook(`p${i}`, mood(0.5, 0.5, 0.5, 0.5), used))
    expect(new Set(used).size).toBe(LOOKS.length)
  })

  it('replaces a saved look that no longer exists', () => {
    expect(LOOKS).toContain(chooseLook('a', HARD, [], { look: 'gone' as Look, mood: HARD }))
  })

  it('stays put for small changes and moves on for big ones', () => {
    const before = { look: chooseLook('a', AMBIENT, []), mood: AMBIENT }
    expect(chooseLook('a', mood(0.14, 0.25, 0.3, 0.8), [before.look], before)).toBe(before.look)
    expect(chooseLook('a', HARD, [], before)).not.toBe(before.look)
  })
})

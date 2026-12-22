import { describe, expect, it } from 'vitest'
import { DJ_SOUND_DIMS } from '../dj'
import type { MapTrack } from './map'
import { divideTracks, genreProfiles, likeness, spreadGenres } from './spread'

const FAMILIES = [
  ['electronic', ['trance', 'hardstyle', 'house']],
  ['rock', ['grunge', 'shoegaze', 'metal']],
  ['hip hop', ['trap', 'boom bap', 'cloud rap']]
] as const

function sound(family: number, style: number): number[] {
  const v = new Array<number>(DJ_SOUND_DIMS).fill(0)
  v[family] = 1
  v[4 + family * 3 + style] = 0.4
  return v
}

function library(withSound: boolean): MapTrack[] {
  return FAMILIES.flatMap(([parent, styles], f) =>
    styles.flatMap((style, s) =>
      Array.from({ length: 10 }, (_, i) => ({
        path: `${parent}/${style}/${i}`, albumId: `${style}${i}`, tags: [style, parent], sound: withSound ? sound(f, s) : null
      }))
    )
  )
}

const familyOf = (genre: string): number => FAMILIES.findIndex(([p, styles]) => p === genre || (styles as readonly string[]).includes(genre))

describe('spread genres', () => {
  for (const withSound of [true, false]) {
    it(`never draws two from one family ${withSound ? 'with' : 'without'} sound analysis`, () => {
      const profiles = genreProfiles(library(withSound), 5)
      for (let i = 0; i < 200; i++) {
        const picked = spreadGenres(profiles, 3)
        expect(new Set(picked.map((g) => familyOf(g.genre))).size).toBe(3)
      }
    })
  }

  it('rates related genres as more alike than unrelated ones', () => {
    const by = new Map(genreProfiles(library(true), 5).map((g) => [g.genre, g]))
    expect(likeness(by.get('trance')!, by.get('hardstyle')!)).toBeGreaterThan(likeness(by.get('trance')!, by.get('grunge')!))
  })

  it('gives every song to one genre, the closest', () => {
    const rows = library(true)
    const picked = genreProfiles(rows, 5).filter((g) => ['trance', 'grunge', 'trap'].includes(g.genre))
    const shares = divideTracks(rows, picked)
    expect(shares.reduce((n, s) => n + s.size, 0)).toBe(rows.length)
    picked.forEach((g, i) => {
      for (const p of shares[i]) expect(p.startsWith(FAMILIES[familyOf(g.genre)][0])).toBe(true)
    })
  })

  it('copes with small or untagged libraries', () => {
    expect(spreadGenres([], 3)).toEqual([])
    expect(spreadGenres(genreProfiles(library(false).slice(0, 10), 5), 3)).toHaveLength(2)
    expect(divideTracks([{ path: 'a', albumId: '', tags: [], sound: null }], [])).toEqual([])
  })
})

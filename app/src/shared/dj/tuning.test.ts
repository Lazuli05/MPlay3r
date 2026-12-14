import { describe, expect, it } from 'vitest'
import { DEFAULT_TUNING, DJ_SOUND_DIMS, DJ_TEMPO_BPM, DJ_TEMPO_CONFIDENCE, DJ_VECTOR_LEN, cleanTuning } from '../dj'
import { buildCatalogue, recommend, tempoCloseness, zcaMatrix } from './recommend'

describe('DJ tuning', () => {
  it('tempo closeness treats half/double time as a partial match', () => {
    expect(tempoCloseness(120, 120, 6)).toBeCloseTo(1)
    expect(tempoCloseness(120, 127.2, 6)).toBeCloseTo(Math.exp(-1), 2)
    expect(tempoCloseness(120, 60, 6)).toBeCloseTo(0.7)
    expect(tempoCloseness(120, 90, 6)).toBeLessThan(0.01)
  })

  it('whitening counts two copies of a feature once', () => {
    // Two perfectly correlated features and one independent one.
    const rows = Array.from({ length: 400 }, (_, i) => {
      const a = Math.sin(i * 1.3), c = Math.cos(i * 0.7)
      return [a, a, c]
    })
    const cov = new Float64Array(9)
    for (const r of rows) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j] += r[i] * r[j] / rows.length
    const w = zcaMatrix(cov, 3, rows.length)
    const out = rows.map(r => [0, 1, 2].map(i => w[i * 3] * r[0] + w[i * 3 + 1] * r[1] + w[i * 3 + 2] * r[2]))
    const energy = (k: number) => out.reduce((s, r) => s + r[k] * r[k], 0)
    // The duplicated pair together carries about as much as the single feature.
    expect((energy(0) + energy(1)) / energy(2)).toBeGreaterThan(0.7)
    expect((energy(0) + energy(1)) / energy(2)).toBeLessThan(1.4)
  })

  it('cleans bad values and keeps defaults', () => {
    const t = cleanTuning({ wSound: 5, topK: 3.6, temperature: 'x' })
    expect(t.wSound).toBe(1)
    expect(t.topK).toBe(4)
    expect(t.temperature).toBe(DEFAULT_TUNING.temperature)
  })

  it('weights change what gets picked', () => {
    // Seed: tag "a" with sound X at 120 BPM. Candidates: same tag but other
    // sound, or other tag with the same sound.
    const vector = (dir: number, bpm: number) => {
      const v = Array(DJ_VECTOR_LEN).fill(0).map((_, i) => (i < DJ_SOUND_DIMS ? Math.sin(i * (dir + 1)) : 0))
      v[DJ_TEMPO_BPM] = bpm
      v[DJ_TEMPO_CONFIDENCE] = 0.9
      return v
    }
    const tracks: Parameters<typeof buildCatalogue>[0] = []
    const features: Parameters<typeof buildCatalogue>[1] = []
    const add = (path: string, genre: string, dir: number, bpm: number) => {
      tracks.push({ path, title: path, artist: path, album: path, albumArtist: path, albumId: path, genre, year: 2000, duration: 200 })
      features.push({ path, vector: vector(dir, bpm), energy: 0.5, loudness: -10, loudnessRange: 5 })
    }
    add('seed', 'alpha', 0, 120)
    add('sameTag', 'alpha', 3, 120)
    add('sameSound', 'beta', 0, 120)
    for (let i = 0; i < 6; i++) add(`filler${i}`, `gamma${i}`, 5 + i, 120)
    const cat = buildCatalogue(tracks, features, true)
    const pick = (tuning: Partial<typeof DEFAULT_TUNING>) => recommend({
      seed: { kind: 'track', paths: ['seed'], label: 'seed' }, recent: [], skipped: [], exclude: [], count: 1,
      options: { variety: 0, noRepeatHours: 6, genre: 'loose', tuning: cleanTuning({ ...DEFAULT_TUNING, temperature: 0.005, ...tuning }) }
    }, { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: () => 0.5 }).picks[0].path
    expect(pick({ wTags: 1, wRelatedTags: 0, wSound: 0, wGenreSound: 0 })).toBe('sameTag')
    expect(pick({ wTags: 0, wRelatedTags: 0, wSound: 1, wGenreSound: 0 })).toBe('sameSound')
  })
})

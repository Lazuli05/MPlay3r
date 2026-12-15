import { describe, expect, it } from 'vitest'
import { DJ_VECTOR_LEN } from '@shared/dj'
import {
  buildCatalogue,
  changeGenre,
  randomSeed,
  recommend,
  type FeatureInput,
  type TrackMetadataInput
} from './recommend'

function seededRng(seed = 42): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function makeVec(base: number, energy: number, jitter = 0): Float32Array {
  const v = new Float32Array(DJ_VECTOR_LEN)
  for (let i = 0; i < DJ_VECTOR_LEN; i++) {
    v[i] = Math.sin(base * (i + 1) * 0.7) * (0.5 + energy) + (i % 2 === 0 ? jitter : -jitter)
  }
  return v
}

function buildMixedLibrary(numTracks = 120): { tracks: TrackMetadataInput[]; features: FeatureInput[] } {
  const scenes = [
    { tags: 'shoegaze; alternative metal; grunge', dspBase: 1.0, energy: 0.85, year: 1998 },
    { tags: 'ambient; downtempo; trip hop', dspBase: 3.1, energy: 0.25, year: 2002 },
    { tags: 'hyperpop; digicore; electropop', dspBase: 5.7, energy: 0.92, year: 2023 },
    { tags: 'post-punk; indie rock; garage rock', dspBase: 8.4, energy: 0.72, year: 2006 }
  ]

  const tracks: TrackMetadataInput[] = []
  const features: FeatureInput[] = []

  for (let i = 0; i < numTracks; i++) {
    const sc = scenes[i % scenes.length]
    const artistIdx = Math.floor(i / 4)
    const albumIdx = Math.floor(i / 4)
    const path = `C:\\Music\\Artist${artistIdx}\\Album${albumIdx}\\Track${i}.flac`
    tracks.push({
      path,
      title: `Track ${i}`,
      artist: `Artist ${artistIdx}`,
      album: `Album ${albumIdx}`,
      albumArtist: `Artist ${artistIdx}`,
      albumId: `alb_${albumIdx}`,
      genre: sc.tags,
      year: sc.year + (i % 5) - 2,
      duration: 210 + (i % 60)
    })
    features.push({
      path,
      loudness: -20 + sc.energy * 12,
      loudnessRange: 6,
      energy: sc.energy,
      vector: makeVec(sc.dspBase, sc.energy, (i % 7) * 0.01)
    })
  }
  return { tracks, features }
}

describe('MPlay3r DJ zero-hardcoding recommender', () => {
  it('gives equally matched albums one opening vote each and sometimes draws an alternative', () => {
    const { tracks } = buildMixedLibrary(10)
    for (const [i, track] of tracks.entries()) {
      track.albumId = i === 0 ? 'seed' : i < 8 ? 'large' : 'other'
      track.genre = 'ambient'
      track.year = 2020
      track.duration = 200
    }
    const catalogue = buildCatalogue(tracks, [], false)
    const pick = (...draws: number[]) => recommend({
      seed: { kind: 'track', paths: [tracks[0].path], label: 'seed' },
      recent: [], skipped: [], exclude: [tracks[9].path], count: 1
    }, { catalogue, recentHistoryPaths: new Set(), plays: {}, rng: () => draws.shift() ?? 0 }).picks[0].path
    expect(pick(0.9, 0.3)).toBe(tracks[1].path)
    expect(pick(0.9, 0.6)).toBe(tracks[8].path)
    expect(pick(0.1, 0)).toBe(tracks[8].path)
  })

  it('never returns tracks in exclude, seed album, or no-repeat window', () => {
    const { tracks, features } = buildMixedLibrary(120)
    const cat = buildCatalogue(tracks, features, true)
    const seedTrack = tracks[0] // alb_0
    const seedAlbumPaths = new Set(tracks.filter((t) => t.albumId === seedTrack.albumId).map((t) => t.path))
    const excluded = [tracks[4].path, tracks[8].path]
    const recentlyPlayed = new Set([tracks[12].path, tracks[16].path])
    const nowMs = Date.UTC(2026, 11, 9, 12, 0, 0)
    const plays = {
      [tracks[20].path]: { count: 3, last: nowMs - 2 * 3600 * 1000 } // 2h ago (< 6h window)
    }

    const res = recommend(
      {
        seed: { kind: 'track', paths: [seedTrack.path], label: seedTrack.title },
        recent: [seedTrack.path],
        skipped: [],
        exclude: [seedTrack.path, ...excluded],
        count: 10,
        options: { variety: 0.25, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: recentlyPlayed, plays, nowMs, rng: seededRng(1) }
    )

    expect(res.mode).toBe('full')
    expect(res.picks.length).toBe(10)
    for (const p of res.picks) {
      expect(excluded).not.toContain(p.path)
      expect(seedAlbumPaths.has(p.path)).toBe(false)
      expect(recentlyPlayed.has(p.path)).toBe(false)
      expect(p.path).not.toBe(tracks[20].path)
      expect(p.reasons.length).toBeGreaterThan(0)
    }
  })

  it('produces no back-to-back same artist across a 20-pick run on a mixed library', () => {
    const { tracks, features } = buildMixedLibrary(160)
    const cat = buildCatalogue(tracks, features, true)
    const byPath = new Map(tracks.map((t) => [t.path, t]))

    const res = recommend(
      {
        seed: { kind: 'track', paths: [tracks[0].path], label: tracks[0].title },
        recent: [tracks[0].path],
        skipped: [],
        exclude: [tracks[0].path],
        count: 20,
        options: { variety: 0.2, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(7) }
    )

    expect(res.picks.length).toBe(20)
    for (let i = 1; i < res.picks.length; i++) {
      const prevArtist = byPath.get(res.picks[i - 1].path)!.artist
      const curArtist = byPath.get(res.picks[i].path)!.artist
      expect(curArtist).not.toBe(prevArtist)
    }
  })

  it('ranks same-tag & similar-DSP tracks above different-scene tracks', () => {
    const { tracks, features } = buildMixedLibrary(120)
    const cat = buildCatalogue(tracks, features, true)
    const byPath = new Map(tracks.map((t) => [t.path, t]))
    const seed = tracks[0] // shoegaze; alternative metal; grunge

    const res = recommend(
      {
        seed: { kind: 'track', paths: [seed.path], label: seed.title },
        recent: [seed.path],
        skipped: [],
        exclude: [seed.path],
        count: 5,
        options: { variety: 0.0, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(99) }
    )

    expect(res.picks.length).toBe(5)
    for (const pick of res.picks) {
      const t = byPath.get(pick.path)!
      expect(t.genre).toContain('shoegaze')
    }
  })

  it('does not favour untagged songs just because their tag terms are missing', () => {
    const { tracks, features } = buildMixedLibrary(120)
    const seed = tracks[0] // shoegaze; alternative metal; grunge
    // The seed's own scene sounds a bit unlike it.
    for (let i = 4; i < tracks.length; i += 4) features[i].vector = makeVec(1.15, 0.85, (i % 7) * 0.01)
    // A handful of untagged songs from other scenes that happen to sound just like the seed.
    for (const i of [2, 6, 10, 14, 18, 22, 26, 30]) {
      tracks[i].genre = null
      tracks[i].year = seed.year
      features[i].vector = makeVec(1.0, 0.85, 0.005)
      features[i].energy = 0.85
      features[i].loudness = features[0].loudness
    }
    const cat = buildCatalogue(tracks, features, true)
    const byPath = new Map(tracks.map((t) => [t.path, t]))
    const res = recommend(
      {
        seed: { kind: 'track', paths: [seed.path], label: seed.title },
        recent: [seed.path],
        skipped: [],
        exclude: [seed.path],
        count: 6,
        options: { variety: 0.0, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(7) }
    )
    const untagged = res.picks.filter((p) => byPath.get(p.path)!.genre === null)
    expect(untagged.length).toBeLessThanOrEqual(1)
    for (const p of untagged) expect(p.reasons.join(' ')).not.toMatch(/tag/i)
  })

  it('works cleanly in tags-only mode with zero DSP features and bridges tags via Tag-SVD', () => {
    const { tracks } = buildMixedLibrary(80)
    const cat = buildCatalogue(tracks, [], false)
    expect(cat.dspReady).toBe(false)

    const res = recommend(
      {
        seed: { kind: 'track', paths: [tracks[1].path], label: tracks[1].title },
        recent: [tracks[1].path],
        skipped: [],
        exclude: [tracks[1].path],
        count: 5,
        options: { variety: 0.1, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(5) }
    )

    expect(res.mode).toBe('tags')
    expect(res.picks.length).toBe(5)
    const byPath = new Map(tracks.map((t) => [t.path, t]))
    for (const pick of res.picks) {
      expect(byPath.get(pick.path)!.genre).toContain('ambient')
    }
  })

  it('changeGenre always jumps to a different tag when one exists', () => {
    const { tracks, features } = buildMixedLibrary(120)
    const cat = buildCatalogue(tracks, features, true)
    const byPath = new Map(tracks.map((t) => [t.path, t]))
    const seed = tracks[0] // shoegaze; alternative metal; grunge

    const res = changeGenre(
      {
        seed: { kind: 'track', paths: [seed.path], label: seed.title },
        recent: [seed.path],
        skipped: [],
        exclude: [seed.path],
        count: 3,
        options: { variety: 0.35, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(13) }
    )

    expect(res.seed.kind).toBe('genre')
    expect(res.picks.length).toBe(3)
    const firstTrack = byPath.get(res.picks[0].path)!
    expect(firstTrack.genre).not.toContain('shoegaze')
    expect(firstTrack.genre).not.toContain('alternative metal')
  })

  it('picks valid randomSeed tracks > 90 s and avoids 24 h recent plays', () => {
    const { tracks, features } = buildMixedLibrary(40)
    tracks[0].duration = 35 // too short
    const cat = buildCatalogue(tracks, features, true)
    const picked = randomSeed({
      catalogue: cat,
      recentHistoryPaths: new Set([tracks[1].path]),
      plays: {},
      rng: seededRng(21)
    })
    expect(picked).not.toBeNull()
    expect(picked).not.toBe(tracks[0].path)
    expect(picked).not.toBe(tracks[1].path)
  })

  it('scores 20,000 tracks in under 100 ms', () => {
    const { tracks, features } = buildMixedLibrary(20_000)
    const cat = buildCatalogue(tracks, features, true)

    // Warm up JIT once
    recommend(
      {
        seed: { kind: 'track', paths: [tracks[0].path], label: tracks[0].title },
        recent: [tracks[0].path],
        skipped: [],
        exclude: [tracks[0].path],
        count: 1,
        options: { variety: 0.35, noRepeatHours: 6, genre: 'normal' }
      },
      { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(2) }
    )

    // Best of five, so a garbage-collection pause doesn't fail the run.
    let elapsedMs = Infinity
    let res!: ReturnType<typeof recommend>
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now()
      res = recommend(
        {
          seed: { kind: 'track', paths: [tracks[0].path], label: tracks[0].title },
          recent: [tracks[0].path],
          skipped: [],
          exclude: [tracks[0].path],
          count: 1,
          options: { variety: 0.35, noRepeatHours: 6, genre: 'normal' }
        },
        { catalogue: cat, recentHistoryPaths: new Set(), plays: {}, rng: seededRng(3) }
      )
      elapsedMs = Math.min(elapsedMs, performance.now() - t0)
    }

    expect(res.picks.length).toBe(1)
    expect(elapsedMs).toBeLessThan(100)
  })
})

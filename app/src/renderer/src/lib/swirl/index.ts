import { parseTags } from '@shared/dj/genres'
import { averageMood, type Mood } from '@shared/dj/mood'
import type { LibTrack } from '@shared/library'
import { bridge } from '../engine/bridge'
import { daylists } from '../state/daylists.svelte'
import { library } from '../state/library.svelte'
import { chooseLook, type Chosen } from './choose'
import { blendColors, coverColors, hash, type Spot } from './colors'
import { paint } from './paint'

const SAMPLE = 24
const MAX_ALBUMS = 60
const LOOKS_KEY = 'muq.looks.v1'
const REFRESH_MS = 60_000

const albumSpots = new Map<string, Promise<Spot[]>>()
const made = new Map<string, { key: string; url: Promise<string | null> }>()

async function readSpots(src: string): Promise<Spot[]> {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = src
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SAMPLE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return []
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE)
  return coverColors(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data)
}

function spotsOf(src: string): Promise<Spot[]> {
  let job = albumSpots.get(src)
  if (!job) {
    job = readSpots(src).catch(() => {
      albumSpots.delete(src)
      return []
    })
    albumSpots.set(src, job)
  }
  return job
}

let moods: Promise<Map<string, Mood | null | undefined>> | null = null
let moodsAt = 0

function readMoods(): NonNullable<typeof moods> {
  moodsAt = Date.now()
  return (moods = bridge.dj.genreMap().then((rows) => new Map(rows.map((t) => [t.path, t.mood])), () => new Map()))
}

async function moodOf(tracks: LibTrack[]): Promise<Mood> {
  let known = await (moods ?? readMoods())
  // Songs may have been added or analysed since.
  if (Date.now() - moodsAt > REFRESH_MS && tracks.some((t) => !known.get(t.path))) known = await readMoods()
  return averageMood(tracks.map((t) => ({ mood: known.get(t.path), tags: parseTags(t.genre) })))
}

function savedLooks(): Record<string, Chosen> {
  try {
    return (JSON.parse(localStorage.getItem(LOOKS_KEY) ?? '{}') as Record<string, Chosen> | null) ?? {}
  } catch {
    return {}
  }
}

/** Reads and saves in one go, so that covers made at the same time see each other's look. */
function lookFor(id: string, mood: Mood): Chosen {
  const saved = savedLooks()
  const lists = new Set([id, ...library.playlists.map((p) => p.id), ...daylists.lists.map((d) => d.id)])
  // Until everything has loaded, a list that seems gone may only be late.
  const loaded = library.playlists.length > 0 && daylists.lists.length > 0
  const kept = Object.fromEntries(Object.entries(saved).filter(([key]) => !loaded || lists.has(key)))
  const others = Object.entries(kept).flatMap(([key, c]) => (key === id ? [] : [c.look]))
  const before = kept[id]
  const look = chooseLook(id, mood, others, before)
  // The mood it was chosen for stays, so that many small changes still add up to a big one.
  if (look !== before?.look) kept[id] = { look, mood }
  localStorage.setItem(LOOKS_KEY, JSON.stringify(kept))
  return kept[id]
}

async function make(id: string, tracks: LibTrack[], covers: Array<{ src: string; songs: number }>): Promise<string | null> {
  const [mood, spots] = await Promise.all([
    moodOf(tracks),
    Promise.all(covers.map(async ({ src, songs }) => (await spotsOf(src)).map((s) => ({ c: s.c, w: s.w * Math.sqrt(songs) }))))
  ])
  const palette = blendColors(spots, mood)
  if (!palette) return null
  const blob = await paint(palette, mood, lookFor(id, mood).look, hash(id))
  return blob && URL.createObjectURL(blob)
}

/** A cover in the colours and the mood of these songs, or null when none of their album covers can be read. */
export function swirlCover(id: string, tracks: LibTrack[]): Promise<string | null> {
  const albums = new Map<string, number>()
  for (const t of tracks) albums.set(t.albumId, (albums.get(t.albumId) ?? 0) + 1)
  const all = [...albums].map(([album, songs]) => ({ src: library.coverUrl(album, 160), songs })).filter((c) => c.src)
  const step = Math.max(1, all.length / MAX_ALBUMS)
  const covers = Array.from({ length: Math.min(all.length, MAX_ALBUMS) }, (_, i) => all[Math.floor(i * step)])
  const key = [...tracks.map((t) => t.id).sort(), ...covers.map((c) => c.src)].join('\n')
  const old = made.get(id)
  if (old?.key === key) return old.url
  const url = make(id, tracks, covers).catch((e) => {
    console.warn('swirl:', e)
    return null
  })
  made.set(id, { key, url })
  void url.then((u) => {
    if (!u && made.get(id)?.key === key) made.delete(id)
  })
  // Give the replaced picture time to leave the screen.
  if (old) void old.url.then((u) => u && setTimeout(() => URL.revokeObjectURL(u), 10_000))
  return url
}

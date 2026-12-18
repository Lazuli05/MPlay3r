// Daylists: three mixes made for you, remade every eight hours (at midnight,
// 8 am and 4 pm local time). Each starts from a random genre in the library
// and lets the DJ's recommender wander into the genres that sound like it.
// Saved locally, so the same three stay until the next eight-hour turn.

import { displayTag, parseTags } from '@shared/dj/genres'
import type { LibTrack } from '@shared/library'
import { bridge } from '../engine/bridge'
import { browse } from './browse.svelte'
import { library } from './library.svelte'
import { player } from './player.svelte'
import { settings } from './settings.svelte'

export interface Daylist {
  id: string
  name: string
  /** The genres it leans on most, for the subtitle. */
  genres: string[]
  paths: string[]
  createdAt: number
}

interface Saved {
  slot: number
  lists: Daylist[]
  /** Genres the last batch started from, so the next one tries others. */
  usedGenres: string[]
}

const KEY = 'muq.daylists.v1'
const PERIOD_MS = 8 * 3600 * 1000
const COUNT = 3
const LENGTH = 30
/** A genre needs this many songs to start a daylist. */
const MIN_GENRE_TRACKS = 5
const SEEDS = 4
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const PARTS = ['late night', 'daytime', 'evening']
/** An old-style name's "Thursday daytime " start, from before names were genres only. */
const OLD_PREFIX = new RegExp(`^(${WEEKDAYS.join('|')}) (${PARTS.join('|')}) `, 'i')

/** "Thursday daytime": when the turn `slot` starts, for the description. */
function whenOf(slot: number): string {
  const start = new Date(slotEnd(slot - 1))
  return `${WEEKDAYS[start.getDay()]} ${PARTS[Math.floor(start.getHours() / 8)] ?? 'daytime'}`
}

/**
 * Genres with overlaps dropped: "east coast hip hop" already says "hip hop",
 * so a genre inside one already kept (or holding one), as whole words, goes.
 */
function distinct(genres: string[]): string[] {
  const within = (a: string, b: string): boolean => ` ${b} `.includes(` ${a} `)
  const out: string[] = []
  for (const g of genres) if (!out.some((o) => within(g, o) || within(o, g))) out.push(g)
  return out
}

/** A daylist's name: its first two genres, "Shoegaze & dream pop". */
function nameFor(genres: string[]): string {
  return capitalise(genres.length ? genres.slice(0, 2).map(displayTag).join(' & ').toLowerCase() : 'daylist mix')
}

/** "shoegaze & dream pop" -> "Shoegaze & dream pop". */
const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** Which eight-hour turn of the local day `ms` falls in, counted from 1970. */
function slotOf(ms: number): number {
  const local = ms - new Date(ms).getTimezoneOffset() * 60_000
  return Math.floor(local / PERIOD_MS)
}

/** When the turn after `slot` starts (ms, real time). */
function slotEnd(slot: number): number {
  const localEnd = (slot + 1) * PERIOD_MS
  // Close enough across a clock change: the offset at that moment.
  return localEnd + new Date(localEnd).getTimezoneOffset() * 60_000
}

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
    if (s && Array.isArray(s.lists)) {
      // Names saved by older versions (with the day and time, or a repeated
      // genre) are rebuilt from the genres.
      const lists = s.lists.map((d) => {
        const genres = distinct(d.genres ?? [])
        return { ...d, genres, name: genres.length ? nameFor(genres) : capitalise(d.name.replace(OLD_PREFIX, '')) }
      })
      return { slot: s.slot ?? -1, lists, usedGenres: s.usedGenres ?? [] }
    }
  } catch {
    // Start fresh.
  }
  return { slot: -1, lists: [], usedGenres: [] }
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Picks `n` distinct keys, each weighted by `weight`. */
function weightedPicks<T>(items: T[], weight: (t: T) => number, n: number): T[] {
  const pool = [...items]
  const out: T[] = []
  while (out.length < n && pool.length > 0) {
    const total = pool.reduce((s, t) => s + weight(t), 0)
    let r = Math.random() * total
    let at = pool.length - 1
    for (let i = 0; i < pool.length; i++) {
      r -= weight(pool[i])
      if (r <= 0) {
        at = i
        break
      }
    }
    out.push(pool.splice(at, 1)[0])
  }
  return out
}

class Daylists {
  lists = $state<Daylist[]>([])
  slot = $state(-1)
  making = $state(false)
  /** When the next three arrive (ms). */
  nextAt = $derived(slotEnd(this.slot))
  /** "Thursday daytime": the turn these three were made for. */
  when = $derived(whenOf(this.slot))

  private usedGenres: string[] = []
  private timer: ReturnType<typeof setInterval> | null = null

  start(): void {
    this.reload()
    $effect.root(() => {
      $effect(() => {
        // Wait for the library; then check now and every few minutes.
        if (!library.loaded || library.snap.tracks.length === 0) return
        void this.check()
        this.timer ??= setInterval(() => void this.check(), 5 * 60_000)
      })
    })
  }

  /** Re-reads the saved daylists (after a handoff from the other surface). */
  reload(): void {
    const s = load()
    this.lists = s.lists
    this.slot = s.slot
    this.usedGenres = s.usedGenres
  }

  byId(id: string): Daylist | undefined {
    return this.lists.find((d) => d.id === id)
  }

  /** A daylist's songs that are still in the library. */
  tracks(d: Daylist): LibTrack[] {
    return d.paths.map((p) => library.trackByPath.get(p)).filter((t): t is LibTrack => !!t)
  }

  /** Plays a daylist from `start` (default: first song). */
  play(d: Daylist, start = 0): void {
    player.playPaths(this.tracks(d).map((t) => t.path), start, true, true, { kind: 'daylist', id: d.id })
  }

  /** Keeps a daylist as an ordinary playlist and opens it. */
  async save(d: Daylist): Promise<void> {
    const p = await library.createPlaylist(d.name, this.tracks(d).map((t) => t.path))
    browse.open({ kind: 'playlist', id: p.id })
  }

  /** Makes a new batch if the eight-hour turn has moved on. */
  async check(): Promise<void> {
    const now = slotOf(Date.now())
    if (now === this.slot && this.lists.length > 0) return
    await this.make(now)
  }

  /** Makes a fresh batch now (the Refresh button), for the current turn. */
  remake(): Promise<void> {
    return this.make(slotOf(Date.now()))
  }

  private async make(slot: number): Promise<void> {
    if (this.making) return
    this.making = true
    try {
      const lists = await this.generate(slot)
      if (lists.length === 0) return
      this.lists = lists
      this.slot = slot
      const saved: Saved = { slot, lists, usedGenres: this.usedGenres }
      localStorage.setItem(KEY, JSON.stringify(saved))
    } catch (e) {
      console.warn('daylists:', e)
    } finally {
      this.making = false
    }
  }

  private async generate(slot: number): Promise<Daylist[]> {
    const tracks = library.snap.tracks.filter((t) => t.duration === 0 || t.duration > 60)
    if (tracks.length < 10) return []

    // Songs per genre tag.
    const byGenre = new Map<string, LibTrack[]>()
    for (const t of tracks) {
      for (const tag of parseTags(t.genre)) {
        let list = byGenre.get(tag)
        if (!list) byGenre.set(tag, (list = []))
        list.push(t)
      }
    }
    let genres = [...byGenre.entries()].filter(([, l]) => l.length >= MIN_GENRE_TRACKS)
    // Try genres the last batch didn't start from, if there are enough.
    const fresh = genres.filter(([g]) => !this.usedGenres.includes(g))
    if (fresh.length >= COUNT) genres = fresh
    // Bigger genres come up more often, but not overwhelmingly so.
    const picked = weightedPicks(genres, ([, l]) => Math.sqrt(l.length), COUNT)

    const out: Daylist[] = []
    const taken = new Set<string>()

    // An untagged library: random starting songs instead of genres.
    const starts: Array<{ genre: string | null; seeds: string[] }> = picked.map(([genre, list]) => ({
      genre,
      seeds: shuffle(list).slice(0, SEEDS).map((t) => t.path)
    }))
    while (starts.length < COUNT) {
      const seed = await bridge.dj.randomSeed().catch(() => null)
      if (!seed) break
      starts.push({ genre: null, seeds: [seed] })
    }

    for (const [n, s] of starts.entries()) {
      const seeds = s.seeds.filter((p) => !taken.has(p))
      if (seeds.length === 0) continue
      const res = await bridge.dj.recommend({
        seed: { kind: 'genre', paths: seeds, label: s.genre ? displayTag(s.genre) : 'Daylist' },
        recent: [],
        skipped: [],
        // Each daylist gets songs of its own.
        exclude: [...taken],
        count: LENGTH - seeds.length,
        options: {
          // Loose genre matching and some variety: wander into neighbours.
          variety: 0.6,
          tuning: { ...$state.snapshot(settings.djTuning), temperature: Math.max(0.09, settings.djTuning.temperature) },
          noRepeatHours: 1,
          genre: 'loose'
        }
      })
      // The starting songs spread through the mix rather than all up front.
      const picks = res.picks.map((p) => p.path).filter((p) => !taken.has(p))
      const paths: string[] = []
      const gap = Math.max(2, Math.floor(picks.length / Math.max(1, seeds.length)))
      seeds.forEach((seed, i) => {
        paths.push(seed, ...picks.slice(i * gap, (i + 1) * gap))
      })
      paths.push(...picks.slice(seeds.length * gap))
      if (paths.length < 6) continue
      for (const p of paths) taken.add(p)

      const top = this.topGenres(paths, s.genre)
      out.push({
        id: `d${slot}-${n}`,
        // Just the genres; the day and time go in the description.
        name: nameFor(top),
        genres: top,
        paths,
        createdAt: Date.now()
      })
    }
    this.usedGenres = starts.map((s) => s.genre).filter((g): g is string => !!g)
    return out
  }

  /** The genres most common in `paths`, the starting genre first. */
  private topGenres(paths: string[], first: string | null): string[] {
    const counts = new Map<string, number>()
    for (const p of paths) {
      for (const tag of parseTags(library.trackByPath.get(p)?.genre)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g)
    const order = first ? [first, ...ranked.filter((g) => g !== first)] : ranked
    return distinct(order).slice(0, 4)
  }
}

export const daylists = new Daylists()

/** "in 5 h" / "in 40 min" until `ms`. */
export function untilLabel(ms: number): string {
  const mins = Math.max(1, Math.round((ms - Date.now()) / 60_000))
  return mins < 60 ? `in ${mins} min` : `in ${Math.round(mins / 60)} h`
}

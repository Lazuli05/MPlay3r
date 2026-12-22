import { displayTag, parseTags } from '@shared/dj/genres'
import type { MapTrack } from '@shared/dj/map'
import { divideTracks, genreProfiles, spreadGenres, tagRarity } from '@shared/dj/spread'
import type { LibTrack } from '@shared/library'
import { bridge } from '../engine/bridge'
import { browse } from './browse.svelte'
import { library } from './library.svelte'
import { player, shuffled } from './player.svelte'
import { settings } from './settings.svelte'

export interface Daylist {
  id: string
  name: string
  genres: string[]
  paths: string[]
  createdAt: number
}

interface Saved {
  recipe?: number
  slot: number
  lists: Daylist[]
  usedGenres: string[]
}

const KEY = 'muq.daylists.v1'
/** Raise when the way daylists are made changes, so saved ones are made again. */
const RECIPE = 2
const PERIOD_MS = 8 * 3600 * 1000
const COUNT = 3
const LENGTH = 30
const MIN_GENRE_TRACKS = 5
const SEEDS = 4
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const PARTS = ['late night', 'daytime', 'evening']
const OLD_PREFIX = new RegExp(`^(${WEEKDAYS.join('|')}) (${PARTS.join('|')}) `, 'i')

function whenOf(slot: number): string {
  const start = new Date(slotEnd(slot - 1))
  return `${WEEKDAYS[start.getDay()]} ${PARTS[Math.floor(start.getHours() / 8)] ?? 'daytime'}`
}

function distinct(genres: string[]): string[] {
  const within = (a: string, b: string): boolean => ` ${b} `.includes(` ${a} `)
  const out: string[] = []
  for (const g of genres) if (!out.some((o) => within(g, o) || within(o, g))) out.push(g)
  return out
}

function nameFor(genres: string[]): string {
  return capitalise(genres.length ? genres.slice(0, 2).map(displayTag).join(' & ').toLowerCase() : 'daylist mix')
}

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

function slotOf(ms: number): number {
  const local = ms - new Date(ms).getTimezoneOffset() * 60_000
  return Math.floor(local / PERIOD_MS)
}

function slotEnd(slot: number): number {
  const localEnd = (slot + 1) * PERIOD_MS
  return localEnd + new Date(localEnd).getTimezoneOffset() * 60_000
}

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
    if (s && Array.isArray(s.lists)) {
      const lists = s.lists.map((d) => {
        const genres = distinct(d.genres ?? [])
        return { ...d, genres, name: genres.length ? nameFor(genres) : capitalise(d.name.replace(OLD_PREFIX, '')) }
      })
      return { slot: s.recipe === RECIPE ? s.slot ?? -1 : -1, lists, usedGenres: s.usedGenres ?? [] }
    }
  } catch {
  }
  return { slot: -1, lists: [], usedGenres: [] }
}

class Daylists {
  lists = $state<Daylist[]>([])
  slot = $state(-1)
  making = $state(false)
  nextAt = $derived(slotEnd(this.slot))
  when = $derived(whenOf(this.slot))

  private usedGenres: string[] = []
  private timer: ReturnType<typeof setInterval> | null = null

  start(): void {
    this.reload()
    $effect.root(() => {
      $effect(() => {
        if (!library.loaded || library.snap.tracks.length === 0) return
        void this.check()
        this.timer ??= setInterval(() => void this.check(), 5 * 60_000)
      })
    })
  }

  reload(): void {
    const s = load()
    this.lists = s.lists
    this.slot = s.slot
    this.usedGenres = s.usedGenres
  }

  byId(id: string): Daylist | undefined {
    return this.lists.find((d) => d.id === id)
  }

  tracks(d: Daylist): LibTrack[] {
    return d.paths.map((p) => library.trackByPath.get(p)).filter((t): t is LibTrack => !!t)
  }

  play(d: Daylist, start?: number): void {
    player.playPaths(this.tracks(d).map((t) => t.path), start, true, true, { kind: 'daylist', id: d.id })
  }

  async save(d: Daylist): Promise<void> {
    const p = await library.createPlaylist(d.name, this.tracks(d).map((t) => t.path))
    browse.open({ kind: 'playlist', id: p.id })
  }

  async check(): Promise<void> {
    const now = slotOf(Date.now())
    if (now === this.slot && this.lists.length > 0) return
    await this.make(now)
  }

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
      const saved: Saved = { recipe: RECIPE, slot, lists, usedGenres: this.usedGenres }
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

    const rows = await this.rows(tracks)
    const rarity = tagRarity(rows)
    let genres = genreProfiles(rows, MIN_GENRE_TRACKS)
    const fresh = genres.filter((g) => !this.usedGenres.includes(g.genre))
    if (fresh.length >= COUNT) genres = fresh
    const picked = spreadGenres(genres, COUNT)
    const shares = divideTracks(rows, picked)

    const out: Daylist[] = []
    const taken = new Set<string>()

    const starts: Array<{ genre: string | null; seeds: string[]; outside: string[] }> = picked.map((g, i) => {
      const own = g.paths.filter((p) => shares[i].has(p))
      return {
        genre: g.genre,
        seeds: shuffled(own.length > 0 ? own : g.paths).slice(0, SEEDS),
        outside: rows.filter((t) => !shares[i].has(t.path)).map((t) => t.path)
      }
    })
    while (starts.length < COUNT) {
      const seed = await bridge.dj.randomSeed().catch(() => null)
      if (!seed) break
      starts.push({ genre: null, seeds: [seed], outside: [] })
    }

    for (const [n, s] of starts.entries()) {
      const seeds = s.seeds.filter((p) => !taken.has(p))
      if (seeds.length === 0) continue
      const res = await bridge.dj.recommend({
        seed: { kind: 'genre', paths: seeds, label: s.genre ? displayTag(s.genre) : 'Daylist' },
        recent: [],
        skipped: [],
        exclude: [...new Set([...taken, ...s.outside])],
        count: LENGTH - seeds.length,
        options: {
          variety: 0.6,
          tuning: { ...$state.snapshot(settings.djTuning), temperature: Math.max(0.09, settings.djTuning.temperature) },
          noRepeatHours: 1,
          genre: 'normal'
        }
      })
      const picks = res.picks.map((p) => p.path).filter((p) => !taken.has(p))
      const paths: string[] = []
      const gap = Math.max(2, Math.floor(picks.length / Math.max(1, seeds.length)))
      seeds.forEach((seed, i) => {
        paths.push(seed, ...picks.slice(i * gap, (i + 1) * gap))
      })
      paths.push(...picks.slice(seeds.length * gap))
      if (paths.length < 6) continue
      for (const p of paths) taken.add(p)

      const top = this.topGenres(paths, s.genre, rarity, new Set([...picked.map((g) => g.genre), ...out.flatMap((d) => d.genres.slice(0, 2))]))
      out.push({
        id: `d${slot}-${n}`,
        name: nameFor(top),
        genres: top,
        paths,
        createdAt: Date.now()
      })
    }
    this.usedGenres = starts.map((s) => s.genre).filter((g): g is string => !!g)
    return out
  }

  private async rows(tracks: LibTrack[]): Promise<MapTrack[]> {
    const mapped = await bridge.dj.genreMap().catch(() => [])
    const sounds = new Map(mapped.map((t) => [t.path, t.sound]))
    return tracks.map((t) => ({ path: t.path, albumId: t.albumId, tags: parseTags(t.genre), sound: sounds.get(t.path) ?? null }))
  }

  /** The list's own genre, then the most telling ones in it. Those naming another list go last. */
  private topGenres(paths: string[], first: string | null, rarity: Map<string, number>, others: Set<string>): string[] {
    const scores = new Map<string, number>()
    for (const p of paths) {
      for (const tag of parseTags(library.trackByPath.get(p)?.genre)) scores.set(tag, (scores.get(tag) ?? 0) + (rarity.get(tag) ?? 0))
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g).filter((g) => g !== first)
    const order = [...(first ? [first] : []), ...ranked.filter((g) => !others.has(g)), ...ranked.filter((g) => others.has(g))]
    return distinct(order).slice(0, 4)
  }
}

export const daylists = new Daylists()

export function untilLabel(ms: number): string {
  const mins = Math.max(1, Math.round((ms - Date.now()) / 60_000))
  return mins < 60 ? `in ${mins} min` : `in ${Math.round(mins / 60)} h`
}

/**
 * Multi-source online metadata lookup engine:
 * - MusicBrainz (release + release-group first-release-date + multi-value genres/tags + artist tags)
 * - Deezer API (free, fast, studio tracklists + 1000px covers + BPM + ISRC + genre)
 * - iTunes Search API (strong modern/underground/niche coverage + 1000px covers)
 * - Cover Art Archive (front-1200 / front / front-500)
 * - LRCLIB (synced .lrc + optional plain lyrics + instrumental detection + 14-day miss cache)
 * - Optional Last.fm API (community microgenre tag enrichment for AI DJ quality)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  AlbumCandidate,
  CoverCandidate,
  CoverInfo,
  LyricsCandidate,
  LyricsState,
  ReleaseTrackCandidate,
  SongCandidate,
  TaggerSettings
} from '@shared/types'
import type { NativeTaggerEngine } from './engine'
import type { CoverStore } from './covers'

const UA = 'MuQDJ-Tagger/1.0.0 (https://github.com/muqdj)'
const MB = 'https://musicbrainz.org/ws/2/'
const DEEZER = 'https://api.deezer.com/'
const ITUNES = 'https://itunes.apple.com/'
const LRCLIB = 'https://lrclib.net/api/'
const LASTFM = 'https://ws.audioscrobbler.com/2.0/'

const GENRE_SPECIAL: Record<string, string> = {
  'r&b': 'R&B',
  rnb: 'R&B',
  'r&b/soul': 'R&B/Soul',
  edm: 'EDM',
  idm: 'IDM',
  dnb: 'DnB',
  'd&b': 'D&B',
  ebm: 'EBM',
  ost: 'OST',
  uk: 'UK',
  us: 'US',
  dj: 'DJ',
  'k-pop': 'K-Pop',
  'j-pop': 'J-Pop',
  'j-rock': 'J-Rock',
  'hip-hop': 'Hip-Hop',
  'hip hop': 'Hip-Hop',
  'lo-fi': 'Lo-Fi',
  'nu-disco': 'Nu-Disco',
  'post-punk': 'Post-Punk',
  'post-rock': 'Post-Rock',
  'post-metal': 'Post-Metal',
  'synth-pop': 'Synth-Pop',
  synthpop: 'Synth-Pop',
  'alt-rock': 'Alt-Rock',
  'art-rock': 'Art-Rock',
  'prog-rock': 'Prog-Rock',
  'trip-hop': 'Trip-Hop',
  'dance-pop': 'Dance-Pop',
  'dream pop': 'Dream Pop',
  'edm trap': 'EDM Trap',
  and: 'and',
  of: 'of',
  the: 'the'
}

const JUNK_TAGS = new Set([
  'seen live',
  'favorites',
  'favourite',
  'favorite',
  'my music',
  'albums i own',
  'under 2000 listeners',
  'awesome',
  'amazing',
  'love',
  'cool',
  'music',
  'other',
  'misc',
  'various',
  'unknown',
  'american',
  'british',
  'english',
  'swedish',
  'japanese',
  'female vocalists',
  'male vocalists',
  'spotify',
  'all',
  '00s',
  '90s',
  '80s',
  '70s',
  '2010s',
  '2020s',
  '1990s',
  '2000s'
])

export function formatGenre(raw: string): string {
  const s = (raw || '').trim()
  if (!s) return ''
  const low = s.toLowerCase()
  if (JUNK_TAGS.has(low) || low.length < 2 || low.length > 36) return ''
  if (GENRE_SPECIAL[low]) return GENRE_SPECIAL[low]
  return s
    .split(/\s+/)
    .map((w, idx) => {
      const wl = w.toLowerCase()
      if (GENRE_SPECIAL[wl]) {
        const val = GENRE_SPECIAL[wl]
        return idx === 0 && (wl === 'and' || wl === 'of' || wl === 'the')
          ? val[0].toUpperCase() + val.slice(1)
          : val
      }
      if (w.includes('/')) return w.split('/').map(formatGenre).filter(Boolean).join('/')
      if (w.includes('-')) {
        return w
          .split('-')
          .map((p) => GENRE_SPECIAL[p.toLowerCase()] ?? (p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : ''))
          .join('-')
      }
      return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ''
    })
    .filter(Boolean)
    .join(' ')
}

export function cleanGenreList(items: string[], maxCount = 4): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    for (const piece of (raw || '').split(/[;,/|]/)) {
      const f = formatGenre(piece)
      if (!f) continue
      const key = f.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        out.push(f)
        if (out.length >= maxCount) return out
      }
    }
  }
  return out
}

function luceneEscape(s: string): string {
  return s.replace(/([+\-!(){}[\]^"~*?:\\/]|&&|\|\|)/g, '\\$1')
}

function mbCredit(credits: unknown): string {
  if (!Array.isArray(credits)) return ''
  return credits
    .map((c: Record<string, unknown>) => {
      const artist = c.artist as Record<string, unknown> | undefined
      const name = (c.name as string) || (artist?.name as string) || ''
      const join = (c.joinphrase as string) || ''
      return name + join
    })
    .join('')
    .trim()
}

function mbGenresFromObj(data: Record<string, unknown>, maxCount = 4): string[] {
  const rg = (data['release-group'] as Record<string, unknown>) || {}
  const scored: { name: string; count: number }[] = []
  for (const bucket of [data.genres, rg.genres, data.tags, rg.tags]) {
    if (!Array.isArray(bucket)) continue
    for (const item of bucket as Record<string, unknown>[]) {
      const name = typeof item?.name === 'string' ? item.name : ''
      const count = Number(item?.count ?? 0)
      if (name) scored.push({ name, count })
    }
  }
  // Also gather artist-credit genres/tags if present
  const ac = data['artist-credit']
  if (Array.isArray(ac)) {
    for (const c of ac as Record<string, unknown>[]) {
      const art = c.artist as Record<string, unknown> | undefined
      for (const bucket of [art?.genres, art?.tags]) {
        if (!Array.isArray(bucket)) continue
        for (const item of bucket as Record<string, unknown>[]) {
          const name = typeof item?.name === 'string' ? item.name : ''
          const count = Number(item?.count ?? 0)
          if (name) scored.push({ name, count })
        }
      }
    }
  }
  scored.sort((a, b) => b.count - a.count)
  return cleanGenreList(scored.map((s) => s.name), maxCount)
}

class HostPacer {
  private nextSlot = 0
  constructor(private readonly intervalMs: number) {}
  async wait(signal?: AbortSignal): Promise<void> {
    const now = Date.now()
    const slot = Math.max(now, this.nextSlot)
    this.nextSlot = slot + this.intervalMs
    const delay = slot - now
    if (delay > 0) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('Aborted'))
        const t = setTimeout(resolve, delay)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t)
            reject(new Error('Aborted'))
          },
          { once: true }
        )
      })
    }
  }
}

export class LyricsMissCache {
  private seen = new Map<string, number>()
  private readonly maxAgeMs = 14 * 86400 * 1000
  constructor(private readonly filePath: string) {
    try {
      if (existsSync(filePath)) {
        const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, number>
        const cutoff = Date.now() - this.maxAgeMs
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === 'number' && v > cutoff) this.seen.set(k, v)
        }
      }
    } catch {
      /* ignore corrupt cache */
    }
  }
  key(artist: string, title: string): string {
    return `${artist.trim().toLowerCase()}|${title.trim().toLowerCase()}`
  }
  has(artist: string, title: string): boolean {
    return this.seen.has(this.key(artist, title))
  }
  add(artist: string, title: string): void {
    this.seen.set(this.key(artist, title), Date.now())
  }
  save(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      writeFileSync(this.filePath, JSON.stringify(Object.fromEntries(this.seen)), 'utf-8')
    } catch {
      /* non-fatal */
    }
  }
}

export class LookupService {
  private readonly mbPacer = new HostPacer(1120)
  private readonly itunesPacer = new HostPacer(1800)
  private readonly deezerPacer = new HostPacer(250)
  private readonly lastfmPacer = new HostPacer(350)
  private readonly coverCache = new Map<string, CoverInfo | null>()
  private readonly artistTagCache = new Map<string, string[]>()
  readonly lyricsMisses: LyricsMissCache

  constructor(
    private readonly engine: NativeTaggerEngine,
    private readonly covers: CoverStore,
    cacheFile: string
  ) {
    this.lyricsMisses = new LyricsMissCache(cacheFile)
  }

  private async fetchBytes(url: string, signal?: AbortSignal, accept?: string): Promise<Buffer | null> {
    const host = new URL(url).hostname.toLowerCase()
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new Error('Aborted')
      if (host.includes('musicbrainz.org')) await this.mbPacer.wait(signal)
      else if (host.includes('itunes.apple.com')) await this.itunesPacer.wait(signal)
      else if (host.includes('deezer.com')) await this.deezerPacer.wait(signal)
      else if (host.includes('audioscrobbler.com')) await this.lastfmPacer.wait(signal)

      try {
        const res = await fetch(url, {
          signal: AbortSignal.any(signal ? [signal, AbortSignal.timeout(12000)] : [AbortSignal.timeout(12000)]),
          headers: {
            'User-Agent': UA,
            ...(accept ? { Accept: accept } : {})
          }
        })
        if (res.status === 404) return null
        if ([429, 500, 502, 503, 504].includes(res.status) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)))
          continue
        }
        if (!res.ok) return null
        const ab = await res.arrayBuffer()
        if (ab.byteLength > 25 * 1024 * 1024) return null
        return Buffer.from(ab)
      } catch (err) {
        if (signal?.aborted) throw err
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 900 * (attempt + 1)))
          continue
        }
        return null
      }
    }
    return null
  }

  private async fetchJson<T = Record<string, unknown>>(
    url: string,
    params?: Record<string, string | number>,
    signal?: AbortSignal
  ): Promise<T | null> {
    const u = new URL(url)
    if (params) {
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v))
    }
    const raw = await this.fetchBytes(u.toString(), signal, 'application/json')
    if (!raw) return null
    try {
      return JSON.parse(raw.toString('utf-8')) as T
    } catch {
      return null
    }
  }

  /** Fetch community microgenre tags for an artist via Last.fm (if key set) or MusicBrainz artist tags. */
  async fetchArtistMicrogenres(
    artist: string,
    settings: TaggerSettings,
    signal?: AbortSignal
  ): Promise<string[]> {
    const key = artist.trim().toLowerCase()
    if (!key) return []
    const cached = this.artistTagCache.get(key)
    if (cached) return cached

    const gathered: string[] = []
    if (settings.lastfmApiKey.trim()) {
      const data = await this.fetchJson<{ toptags?: { tag?: { name: string; count: number }[] } }>(
        LASTFM,
        {
          method: 'artist.gettoptags',
          artist: artist.trim(),
          api_key: settings.lastfmApiKey.trim(),
          format: 'json'
        },
        signal
      )
      const tags = data?.toptags?.tag ?? []
      for (const t of tags.slice(0, 10)) {
        if (Number(t.count ?? 100) >= 15) gathered.push(t.name)
      }
    }

    if (gathered.length < 2) {
      const mb = await this.fetchJson<{ artists?: { tags?: { name: string; count: number }[] }[] }>(
        MB + 'artist',
        { query: `artist:"${luceneEscape(artist.trim())}"`, limit: 1, fmt: 'json' },
        signal
      )
      const first = mb?.artists?.[0]
      if (first?.tags) {
        const sorted = [...first.tags].sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
        for (const t of sorted.slice(0, 8)) gathered.push(t.name)
      }
    }

    const cleaned = cleanGenreList(gathered, settings.maxGenres)
    this.artistTagCache.set(key, cleaned)
    return cleaned
  }

  /** Fetch a full MusicBrainz release including tracklist, first-release-date, label, and multi-genres. */
  async fetchMbRelease(
    releaseId: string,
    settings: TaggerSettings,
    signal?: AbortSignal
  ): Promise<AlbumCandidate | null> {
    const data = await this.fetchJson<Record<string, unknown>>(
      `${MB}release/${releaseId}`,
      { inc: 'recordings+artist-credits+release-groups+genres+tags+labels+isrcs', fmt: 'json' },
      signal
    )
    if (!data) return null
    const albumArtist = mbCredit(data['artist-credit'])
    const rg = (data['release-group'] as Record<string, unknown>) || {}
    const relDate = ((data.date as string) || '').slice(0, 4)
    const origDate = ((rg['first-release-date'] as string) || relDate).slice(0, 4)
    const labelInfo = Array.isArray(data['label-info']) ? (data['label-info'] as Record<string, unknown>[]) : []
    const label = ((labelInfo[0]?.label as Record<string, unknown>)?.name as string) || ''

    let genres = mbGenresFromObj(data, settings.maxGenres)
    if (settings.multiGenre && genres.length < 2 && albumArtist) {
      const extra = await this.fetchArtistMicrogenres(albumArtist, settings, signal)
      genres = cleanGenreList([...genres, ...extra], settings.maxGenres)
    }

    const media = Array.isArray(data.media) ? (data.media as Record<string, unknown>[]) : []
    const tracks: ReleaseTrackCandidate[] = []
    media.forEach((m, dIdx) => {
      const mTracks = Array.isArray(m.tracks) ? (m.tracks as Record<string, unknown>[]) : []
      const discPos = Number(m.position ?? dIdx + 1)
      mTracks.forEach((tr, tIdx) => {
        const rec = (tr.recording as Record<string, unknown>) || {}
        const num = Number(tr.position ?? tIdx + 1) || tIdx + 1
        const lenMs = Number(tr.length ?? rec.length ?? 0)
        const isrcs = Array.isArray(rec.isrcs) ? (rec.isrcs as string[]) : []
        tracks.push({
          title: (tr.title as string) || (rec.title as string) || '',
          artist: mbCredit(tr['artist-credit']) || mbCredit(rec['artist-credit']) || albumArtist,
          number: num,
          total: mTracks.length,
          disc: discPos,
          discs: media.length,
          duration: lenMs / 1000,
          recordingId: (rec.id as string) || '',
          bpm: '',
          isrc: isrcs[0] || ''
        })
      })
    })
    if (!tracks.length) return null

    const rgId = (rg.id as string) || ''
    return {
      id: `mb:${releaseId}`,
      source: 'MusicBrainz',
      title: (data.title as string) || '',
      artist: albumArtist,
      year: settings.preferOriginalYear ? origDate || relDate : relDate || origDate,
      originalYear: origDate || relDate,
      genres,
      label,
      trackCount: tracks.length,
      releaseId,
      releaseGroupId: rgId,
      coverUrl: `https://coverartarchive.org/release/${releaseId}/front-500`,
      score: 1.0,
      tracks
    }
  }

  /** Fetch a full Deezer album with tracklist, BPM, ISRC, label, genre, and 1000px cover. */
  async fetchDeezerAlbum(
    albumId: string,
    settings: TaggerSettings,
    signal?: AbortSignal
  ): Promise<AlbumCandidate | null> {
    const data = await this.fetchJson<Record<string, unknown>>(`${DEEZER}album/${albumId}`, undefined, signal)
    if (!data || data.error) return null
    const artist = ((data.artist as Record<string, unknown>)?.name as string) || ''
    const year = ((data.release_date as string) || '').slice(0, 4)
    const genresRaw: string[] = []
    const gData = ((data.genres as Record<string, unknown>)?.data as Record<string, unknown>[]) || []
    for (const g of gData) {
      if (typeof g?.name === 'string') genresRaw.push(g.name)
    }
    let genres = cleanGenreList(genresRaw, settings.maxGenres)
    if (settings.multiGenre && genres.length < 2 && artist) {
      const extra = await this.fetchArtistMicrogenres(artist, settings, signal)
      genres = cleanGenreList([...genres, ...extra], settings.maxGenres)
    }
    const rawTracks = (((data.tracks as Record<string, unknown>)?.data as Record<string, unknown>[]) || [])
    const tracks: ReleaseTrackCandidate[] = rawTracks.map((t, idx) => ({
      title: (t.title as string) || '',
      artist: ((t.artist as Record<string, unknown>)?.name as string) || artist,
      number: Number(t.track_position ?? idx + 1) || idx + 1,
      total: rawTracks.length,
      disc: Number(t.disk_number ?? 1) || 1,
      discs: 1,
      duration: Number(t.duration ?? 0),
      recordingId: '',
      bpm: Number(t.bpm) > 0 ? String(Math.round(Number(t.bpm))) : '',
      isrc: (t.isrc as string) || ''
    }))
    if (!tracks.length) return null
    const maxDisc = tracks.reduce((m, t) => Math.max(m, t.disc), 1)
    for (const t of tracks) t.discs = maxDisc

    const coverXl = ((data.cover_xl as string) || (data.cover_big as string) || '').replace('500x500', '1000x1000')
    return {
      id: `dz:${albumId}`,
      source: 'Deezer',
      title: (data.title as string) || '',
      artist,
      year,
      originalYear: year,
      genres,
      label: (data.label as string) || '',
      trackCount: tracks.length,
      releaseId: '',
      releaseGroupId: '',
      coverUrl: coverXl,
      score: 1.0,
      tracks
    }
  }

  /** Fetch a full iTunes album with tracklist and 1000px cover. */
  async fetchItunesAlbum(
    collectionId: string,
    settings: TaggerSettings,
    signal?: AbortSignal
  ): Promise<AlbumCandidate | null> {
    const data = await this.fetchJson<{ results?: Record<string, unknown>[] }>(
      `${ITUNES}lookup`,
      { id: collectionId, entity: 'song' },
      signal
    )
    const results = data?.results ?? []
    const col = results.find((r) => r.wrapperType === 'collection') || results[0]
    const songs = results.filter((r) => r.wrapperType === 'track')
    if (!col || !songs.length) return null
    const artist = (col.artistName as string) || ''
    const year = ((col.releaseDate as string) || '').slice(0, 4)
    let genres = cleanGenreList([(col.primaryGenreName as string) || ''], settings.maxGenres)
    if (settings.multiGenre && genres.length < 2 && artist) {
      const extra = await this.fetchArtistMicrogenres(artist, settings, signal)
      genres = cleanGenreList([...genres, ...extra], settings.maxGenres)
    }
    const tracks: ReleaseTrackCandidate[] = songs.map((s, idx) => ({
      title: (s.trackName as string) || '',
      artist: (s.artistName as string) || artist,
      number: Number(s.trackNumber ?? idx + 1) || idx + 1,
      total: Number(s.trackCount ?? songs.length) || songs.length,
      disc: Number(s.discNumber ?? 1) || 1,
      discs: Number(s.discCount ?? 1) || 1,
      duration: Number(s.trackTimeMillis ?? 0) / 1000,
      recordingId: '',
      bpm: '',
      isrc: ''
    }))
    const coverUrl = ((col.artworkUrl100 as string) || '').replace('100x100bb', '3000x3000bb')
    return {
      id: `it:${collectionId}`,
      source: 'iTunes',
      title: (col.collectionName as string) || '',
      artist,
      year,
      originalYear: year,
      genres,
      label: (col.copyright as string)?.slice(0, 60) || '',
      trackCount: tracks.length,
      releaseId: '',
      releaseGroupId: '',
      coverUrl,
      score: 1.0,
      tracks
    }
  }

  /** Search ranked album candidates across MusicBrainz + Deezer + iTunes simultaneously. */
  async searchAlbumCandidates(
    artist: string,
    album: string,
    trackCount: number,
    settings: TaggerSettings,
    signal?: AbortSignal
  ): Promise<AlbumCandidate[]> {
    const cleanArtist = artist.trim()
    const cleanAlbum = album.trim()
    if (!cleanAlbum && !cleanArtist) return []

    const [mbRes, dzRes, itRes] = await Promise.all([
      (async (): Promise<AlbumCandidate[]> => {
        const q = cleanAlbum
          ? `release:"${luceneEscape(cleanAlbum)}"${cleanArtist ? ` AND artist:"${luceneEscape(cleanArtist)}"` : ''}`
          : `artist:"${luceneEscape(cleanArtist)}"`
        const data = await this.fetchJson<{ releases?: Record<string, unknown>[] }>(
          `${MB}release`,
          { query: q, limit: 10, fmt: 'json' },
          signal
        )
        const out: AlbumCandidate[] = []
        const seen = new Set<string>()
        for (const r of data?.releases ?? []) {
          const rid = (r.id as string) || ''
          if (!rid || seen.has(rid)) continue
          seen.add(rid)
          const rg = (r['release-group'] as Record<string, unknown>) || {}
          const title = (r.title as string) || ''
          const rArtist = mbCredit(r['artist-credit'])
          const tc = Number(r['track-count'] ?? 0)
          const relDate = ((r.date as string) || '').slice(0, 4)
          const origDate = ((rg['first-release-date'] as string) || relDate).slice(0, 4)
          const albSim = cleanAlbum ? this.engine.textSimilarity(cleanAlbum, title) : 0.7
          const artSim = cleanArtist ? this.engine.textSimilarity(cleanArtist, rArtist) : 0.8
          const tcBonus = trackCount > 0 && tc === trackCount ? 0.12 : trackCount > 0 ? Math.max(0, 0.08 - Math.abs(tc - trackCount) * 0.015) : 0
          const officialBonus = String(r.status || '').toLowerCase() === 'official' ? 0.05 : 0
          const score = Math.min(1, albSim * 0.55 + artSim * 0.30 + tcBonus + officialBonus)
          out.push({
            id: `mb:${rid}`,
            source: 'MusicBrainz',
            title,
            artist: rArtist,
            year: settings.preferOriginalYear ? origDate || relDate : relDate || origDate,
            originalYear: origDate || relDate,
            genres: [],
            label: '',
            trackCount: tc,
            releaseId: rid,
            releaseGroupId: (rg.id as string) || '',
            coverUrl: `https://coverartarchive.org/release/${rid}/front-250`,
            score
          })
        }
        return out
      })(),
      (async (): Promise<AlbumCandidate[]> => {
        const term = `${cleanArtist} ${cleanAlbum}`.trim()
        const data = await this.fetchJson<{ data?: Record<string, unknown>[] }>(
          `${DEEZER}search/album`,
          { q: term, limit: 8 },
          signal
        )
        const out: AlbumCandidate[] = []
        for (const a of data?.data ?? []) {
          const id = String(a.id ?? '')
          if (!id) continue
          const title = (a.title as string) || ''
          const rArtist = ((a.artist as Record<string, unknown>)?.name as string) || ''
          const tc = Number(a.nb_tracks ?? 0)
          const albSim = cleanAlbum ? this.engine.textSimilarity(cleanAlbum, title) : 0.7
          const artSim = cleanArtist ? this.engine.textSimilarity(cleanArtist, rArtist) : 0.8
          const tcBonus = trackCount > 0 && tc === trackCount ? 0.12 : 0
          const score = Math.min(1, albSim * 0.58 + artSim * 0.30 + tcBonus)
          out.push({
            id: `dz:${id}`,
            source: 'Deezer',
            title,
            artist: rArtist,
            year: '',
            originalYear: '',
            genres: [],
            label: '',
            trackCount: tc,
            releaseId: '',
            releaseGroupId: '',
            coverUrl: (a.cover_medium as string) || (a.cover_big as string) || '',
            score
          })
        }
        return out
      })(),
      (async (): Promise<AlbumCandidate[]> => {
        const term = `${cleanArtist} ${cleanAlbum}`.trim()
        const data = await this.fetchJson<{ results?: Record<string, unknown>[] }>(
          `${ITUNES}search`,
          { term, entity: 'album', limit: 8 },
          signal
        )
        const out: AlbumCandidate[] = []
        for (const a of data?.results ?? []) {
          const id = String(a.collectionId ?? '')
          if (!id) continue
          const title = (a.collectionName as string) || ''
          const rArtist = (a.artistName as string) || ''
          const tc = Number(a.trackCount ?? 0)
          const year = ((a.releaseDate as string) || '').slice(0, 4)
          const albSim = cleanAlbum ? this.engine.textSimilarity(cleanAlbum, title) : 0.7
          const artSim = cleanArtist ? this.engine.textSimilarity(cleanArtist, rArtist) : 0.8
          const tcBonus = trackCount > 0 && tc === trackCount ? 0.12 : 0
          const score = Math.min(1, albSim * 0.58 + artSim * 0.30 + tcBonus)
          out.push({
            id: `it:${id}`,
            source: 'iTunes',
            title,
            artist: rArtist,
            year,
            originalYear: year,
            genres: cleanGenreList([(a.primaryGenreName as string) || ''], settings.maxGenres),
            label: '',
            trackCount: tc,
            releaseId: '',
            releaseGroupId: '',
            coverUrl: ((a.artworkUrl100 as string) || '').replace('100x100bb', '300x300bb'),
            score
          })
        }
        return out
      })()
    ])

    const all = [...mbRes, ...dzRes, ...itRes]
    all.sort((a, b) => b.score - a.score)
    return all.slice(0, 18)
  }

  /** Load full tracklist & metadata for a chosen AlbumCandidate id ("mb:...", "dz:...", "it:..."). */
  async resolveAlbumCandidate(
    candidateId: string,
    settings: TaggerSettings,
    signal?: AbortSignal
  ): Promise<AlbumCandidate | null> {
    const [prefix, rawId] = candidateId.split(':', 2)
    if (!rawId) return null
    if (prefix === 'mb') return this.fetchMbRelease(rawId, settings, signal)
    if (prefix === 'dz') return this.fetchDeezerAlbum(rawId, settings, signal)
    if (prefix === 'it') return this.fetchItunesAlbum(rawId, settings, signal)
    return null
  }

  /** Search ranked single-song candidates across Deezer + iTunes + MusicBrainz. */
  async searchSongCandidates(
    title: string,
    artist: string,
    album: string,
    duration: number,
    settings: TaggerSettings,
    allowSwap = true,
    signal?: AbortSignal
  ): Promise<SongCandidate[]> {
    const cleanTitle = title.trim()
    const cleanArtist = artist.trim()
    const cleanAlbum = album.trim()
    if (!cleanTitle && !cleanArtist) return []

    const term = `${cleanArtist} ${cleanTitle}`.trim()

    const [dzList, itList, mbList] = await Promise.all([
      (async (): Promise<SongCandidate[]> => {
        const data = await this.fetchJson<{ data?: Record<string, unknown>[] }>(
          `${DEEZER}search/track`,
          { q: term, limit: 8 },
          signal
        )
        const out: SongCandidate[] = []
        for (const t of data?.data ?? []) {
          const cTitle = (t.title as string) || ''
          const cArtist = ((t.artist as Record<string, unknown>)?.name as string) || ''
          const alb = (t.album as Record<string, unknown>) || {}
          const cAlbum = (alb.title as string) || ''
          const cDur = Number(t.duration ?? 0)
          let sc = this.engine.scoreSongMatch(cleanTitle, cleanArtist, duration, cTitle, cArtist, cDur, allowSwap)
          if (sc >= 0.55 && cleanAlbum && this.engine.textSimilarity(cleanAlbum, cAlbum) >= 0.72) {
            sc = Math.min(1, sc + 0.05)
          }
          if (sc < 0.45) continue
          out.push({
            id: `dz:${t.id}`,
            source: 'Deezer',
            title: cTitle,
            artist: cArtist,
            album: cAlbum,
            albumArtist: cArtist,
            track: '',
            trackTotal: '',
            disc: '',
            discTotal: '',
            year: '',
            originalYear: '',
            genres: [],
            bpm: Number(t.bpm) > 0 ? String(Math.round(Number(t.bpm))) : '',
            isrc: (t.isrc as string) || '',
            label: '',
            duration: cDur,
            coverUrl: ((alb.cover_xl as string) || (alb.cover_big as string) || '').replace('500x500', '1000x1000'),
            mbTrackId: '',
            mbAlbumId: '',
            mbReleaseGroupId: '',
            score: sc
          })
        }
        return out
      })(),
      (async (): Promise<SongCandidate[]> => {
        const data = await this.fetchJson<{ results?: Record<string, unknown>[] }>(
          `${ITUNES}search`,
          { term: cleanAlbum ? `${term} ${cleanAlbum}` : term, entity: 'song', limit: 8 },
          signal
        )
        const out: SongCandidate[] = []
        for (const it of data?.results ?? []) {
          const cTitle = (it.trackName as string) || ''
          const cArtist = (it.artistName as string) || ''
          const cAlbum = (it.collectionName as string) || ''
          const cDur = Number(it.trackTimeMillis ?? 0) / 1000
          let sc = this.engine.scoreSongMatch(cleanTitle, cleanArtist, duration, cTitle, cArtist, cDur, allowSwap)
          if (sc >= 0.55 && cleanAlbum && this.engine.textSimilarity(cleanAlbum, cAlbum) >= 0.72) {
            sc = Math.min(1, sc + 0.05)
          }
          if (sc < 0.45) continue
          const yr = ((it.releaseDate as string) || '').slice(0, 4)
          out.push({
            id: `it:${it.trackId}`,
            source: 'iTunes',
            title: cTitle,
            artist: cArtist,
            album: cAlbum,
            albumArtist: (it.collectionArtistName as string) || cArtist,
            track: it.trackNumber ? String(it.trackNumber) : '',
            trackTotal: it.trackCount ? String(it.trackCount) : '',
            disc: it.discNumber ? String(it.discNumber) : '',
            discTotal: it.discCount ? String(it.discCount) : '',
            year: yr,
            originalYear: yr,
            genres: cleanGenreList([(it.primaryGenreName as string) || ''], settings.maxGenres),
            bpm: '',
            isrc: '',
            label: '',
            duration: cDur,
            coverUrl: ((it.artworkUrl100 as string) || '').replace('100x100bb', '3000x3000bb'),
            mbTrackId: '',
            mbAlbumId: '',
            mbReleaseGroupId: '',
            score: sc
          })
        }
        return out
      })(),
      (async (): Promise<SongCandidate[]> => {
        const q = `recording:"${luceneEscape(cleanTitle)}"${cleanArtist ? ` AND artist:"${luceneEscape(cleanArtist)}"` : ''}`
        const data = await this.fetchJson<{ recordings?: Record<string, unknown>[] }>(
          `${MB}recording`,
          { query: q, limit: 6, fmt: 'json' },
          signal
        )
        const out: SongCandidate[] = []
        for (const rec of data?.recordings ?? []) {
          const cTitle = (rec.title as string) || ''
          const cArtist = mbCredit(rec['artist-credit'])
          const cDur = Number(rec.length ?? 0) / 1000
          const sc = this.engine.scoreSongMatch(cleanTitle, cleanArtist, duration, cTitle, cArtist, cDur, allowSwap)
          if (sc < 0.45) continue
          const rels = Array.isArray(rec.releases) ? (rec.releases as Record<string, unknown>[]) : []
          const bestRel = rels.find((r) => String(r.status || '').toLowerCase() === 'official') || rels[0] || {}
          const rg = (bestRel['release-group'] as Record<string, unknown>) || {}
          const relDate = ((bestRel.date as string) || '').slice(0, 4)
          const origDate = ((rg['first-release-date'] as string) || relDate).slice(0, 4)
          const relId = (bestRel.id as string) || ''
          const tags = Array.isArray(rec.tags)
            ? cleanGenreList((rec.tags as { name: string }[]).map((x) => x.name), settings.maxGenres)
            : []
          out.push({
            id: `mb:${rec.id}`,
            source: 'MusicBrainz',
            title: cTitle,
            artist: cArtist,
            album: (bestRel.title as string) || '',
            albumArtist: mbCredit(bestRel['artist-credit']) || cArtist,
            track: '',
            trackTotal: '',
            disc: '',
            discTotal: '',
            year: settings.preferOriginalYear ? origDate || relDate : relDate || origDate,
            originalYear: origDate || relDate,
            genres: tags,
            bpm: '',
            isrc: '',
            label: '',
            duration: cDur,
            coverUrl: relId ? `https://coverartarchive.org/release/${relId}/front-500` : '',
            mbTrackId: (rec.id as string) || '',
            mbAlbumId: relId,
            mbReleaseGroupId: (rg.id as string) || '',
            score: sc
          })
        }
        return out
      })()
    ])

    const combined = [...dzList, ...itList, ...mbList]
    combined.sort((a, b) => b.score - a.score)
    return combined.slice(0, 15)
  }

  /** Download & normalize a cover image via the Rust image engine. */
  async fetchNormalizedCover(
    url: string,
    source: string,
    signal?: AbortSignal,
    allowSmall = false
  ): Promise<CoverInfo | null> {
    if (!url) return null
    const cached = this.coverCache.get(url)
    if (cached !== undefined) return cached
    const raw = await this.fetchBytes(url, signal, 'image/*')
    if (!raw) {
      this.coverCache.set(url, null)
      return null
    }
    const norm = this.engine.normalizeCoverBytes(raw, allowSmall)
    if (!norm) {
      this.coverCache.set(url, null)
      return null
    }
    const origDim = this.engine.probeImageDimensions(raw)
    const info = this.covers.put(norm.data, norm.mime, norm.width, norm.height, source, {
      fullResRaw: raw,
      origWidth: origDim?.width ?? norm.width,
      origHeight: origDim?.height ?? norm.height
    })
    this.coverCache.set(url, info)
    return info
  }

  clearLocalCoverCache(localCoverPath?: string | null): void {
    if (localCoverPath) this.coverCache.delete(`local:${localCoverPath}`)
  }

  /** Load and normalize a local cover image file sitting in the album folder (preserving full-res path!). */
  loadLocalCover(localCoverPath: string | null | undefined): CoverInfo | null {
    if (!localCoverPath || !existsSync(localCoverPath)) return null
    const cacheKey = `local:${localCoverPath}`
    const cached = this.coverCache.get(cacheKey)
    if (cached !== undefined) return cached
    try {
      const raw = readFileSync(localCoverPath)
      const origDim = this.engine.probeImageDimensions(raw)
      const norm = this.engine.normalizeCoverBytes(raw, true)
      if (norm) {
        const info = this.covers.put(norm.data, norm.mime, norm.width, norm.height, 'Folder Image', {
          existingFullResPath: localCoverPath,
          origWidth: origDim?.width ?? norm.width,
          origHeight: origDim?.height ?? norm.height
        })
        this.coverCache.set(cacheKey, info)
        return info
      }
    } catch {
      /* ignore */
    }
    this.coverCache.set(cacheKey, null)
    return null
  }

  /** Fetch best available cover: LOCAL FOLDER COVER FIRST, then CAA -> direct URL -> Deezer. */
  async fetchBestCover(
    opts: {
      localCoverPath?: string | null
      releaseId?: string
      releaseGroupId?: string
      directUrl?: string
      artist?: string
      album?: string
    },
    signal?: AbortSignal
  ): Promise<CoverInfo | null> {
    // 1. Always prefer a cover image stored locally in the album folder above online sources!
    const localCov = this.loadLocalCover(opts.localCoverPath)
    if (localCov) return localCov

    if (opts.releaseId) {
      for (const suffix of ['front', 'front-1200', 'front-500']) {
        const cov = await this.fetchNormalizedCover(
          `https://coverartarchive.org/release/${opts.releaseId}/${suffix}`,
          'Cover Art Archive',
          signal
        )
        if (cov) return cov
      }
    }
    if (opts.releaseGroupId) {
      for (const suffix of ['front', 'front-1200']) {
        const cov = await this.fetchNormalizedCover(
          `https://coverartarchive.org/release-group/${opts.releaseGroupId}/${suffix}`,
          'Cover Art Archive',
          signal
        )
        if (cov) return cov
      }
    }
    if (opts.directUrl) {
      const cov = await this.fetchNormalizedCover(opts.directUrl, opts.directUrl.includes('deezer') ? 'Deezer' : 'iTunes', signal)
      if (cov) return cov
    }
    if (opts.album) {
      const dz = await this.fetchJson<{ data?: Record<string, unknown>[] }>(
        `${DEEZER}search/album`,
        { q: `${opts.artist || ''} ${opts.album}`.trim(), limit: 3 },
        signal
      )
      for (const a of dz?.data ?? []) {
        if (this.engine.textSimilarity(opts.album, (a.title as string) || '') >= 0.7) {
          const url = ((a.cover_xl as string) || (a.cover_big as string) || '').replace('500x500', '1000x1000')
          const cov = await this.fetchNormalizedCover(url, 'Deezer', signal)
          if (cov) return cov
        }
      }
    }
    return null
  }

  /** Fetch multiple cover candidates from CAA, Deezer (album + track), iTunes (album + song), and local folder. */
  async searchCoverCandidates(
    artist: string,
    album: string,
    releaseId: string,
    releaseGroupId: string,
    localCoverPath: string | null,
    trackTitle = '',
    signal?: AbortSignal
  ): Promise<CoverCandidate[]> {
    const urls: { source: string; url: string }[] = []
    if (releaseId) {
      urls.push({ source: 'Cover Art Archive (Release)', url: `https://coverartarchive.org/release/${releaseId}/front-1200` })
    }
    if (releaseGroupId) {
      urls.push({ source: 'Cover Art Archive (Group)', url: `https://coverartarchive.org/release-group/${releaseGroupId}/front-1200` })
    }

    const albumTerm = `${artist} ${album}`.trim()
    const trackTerm = `${artist} ${trackTitle}`.trim()
    const jobs: Promise<void>[] = []

    if (trackTitle.trim()) {
      jobs.push(
        (async () => {
          const [dzT, itT] = await Promise.all([
            this.fetchJson<{ data?: Record<string, unknown>[] }>(`${DEEZER}search/track`, { q: trackTerm, limit: 4 }, signal),
            this.fetchJson<{ results?: Record<string, unknown>[] }>(`${ITUNES}search`, { term: trackTerm, entity: 'song', limit: 4 }, signal)
          ])
          for (const t of dzT?.data ?? []) {
            const alb = (t.album as Record<string, unknown>) || {}
            const u = ((alb.cover_xl as string) || (alb.cover_big as string) || '').replace('500x500', '1000x1000')
            if (u) urls.push({ source: `Deezer · ${(alb.title as string) || (t.title as string) || ''}`.slice(0, 34), url: u })
          }
          for (const s of itT?.results ?? []) {
            const u = ((s.artworkUrl100 as string) || '').replace('100x100bb', '1000x1000bb')
            if (u) urls.push({ source: `iTunes · ${(s.collectionName as string) || (s.trackName as string) || ''}`.slice(0, 34), url: u })
          }
        })()
      )
    }

    if (albumTerm && album.trim()) {
      jobs.push(
        (async () => {
          const [dz, it] = await Promise.all([
            this.fetchJson<{ data?: Record<string, unknown>[] }>(`${DEEZER}search/album`, { q: albumTerm, limit: 4 }, signal),
            this.fetchJson<{ results?: Record<string, unknown>[] }>(`${ITUNES}search`, { term: albumTerm, entity: 'album', limit: 4 }, signal)
          ])
          for (const a of dz?.data ?? []) {
            const u = ((a.cover_xl as string) || (a.cover_big as string) || '').replace('500x500', '1000x1000')
            if (u) urls.push({ source: `Deezer · ${(a.title as string) || ''}`.slice(0, 34), url: u })
          }
          for (const a of it?.results ?? []) {
            const u = ((a.artworkUrl100 as string) || '').replace('100x100bb', '1000x1000bb')
            if (u) urls.push({ source: `iTunes · ${(a.collectionName as string) || ''}`.slice(0, 34), url: u })
          }
        })()
      )
    }

    await Promise.all(jobs)

    const out: CoverCandidate[] = []
    const localCov = this.loadLocalCover(localCoverPath)
    if (localCov && localCoverPath) {
      out.push({
        id: 'local',
        coverId: localCov.id,
        source: 'Folder Image',
        sourceUrl: localCoverPath,
        url: localCov.url,
        filePath: localCov.filePath,
        fullResPath: localCov.fullResPath,
        mime: localCov.mime,
        width: localCov.width,
        height: localCov.height,
        origWidth: localCov.origWidth,
        origHeight: localCov.origHeight
      })
    }

    const seen = new Set<string>()
    const resolved = await Promise.all(
      urls.slice(0, 12).map(async (item, idx) => {
        if (seen.has(item.url)) return null
        seen.add(item.url)
        const cov = await this.fetchNormalizedCover(item.url, item.source, signal)
        if (!cov) return null
        return {
          id: `cov_${idx}`,
          coverId: cov.id,
          source: item.source,
          sourceUrl: item.url,
          url: cov.url,
          filePath: cov.filePath,
          fullResPath: cov.fullResPath,
          mime: cov.mime,
          width: cov.width,
          height: cov.height,
          origWidth: cov.origWidth,
          origHeight: cov.origHeight
        } satisfies CoverCandidate
      })
    )
    for (const r of resolved) {
      if (r) out.push(r)
    }
    return out
  }

  /** Fetch synced/plain lyrics from LRCLIB. */
  async fetchLyrics(
    title: string,
    artist: string,
    album: string,
    duration: number,
    allowPlain: boolean,
    skipMissCache = false,
    signal?: AbortSignal
  ): Promise<LyricsState> {
    if (!title.trim() || !artist.trim()) {
      return { text: null, synced: false, instrumental: false, source: '', note: 'Skipped' }
    }
    if (!skipMissCache && !allowPlain && this.lyricsMisses.has(artist, title)) {
      return { text: null, synced: false, instrumental: false, source: '', note: 'Not found (cached)' }
    }

    const params: Record<string, string | number> = {
      track_name: title.trim(),
      artist_name: artist.trim()
    }
    if (album.trim()) params.album_name = album.trim()
    if (duration > 0) params.duration = Math.round(duration)

    const exact = await this.fetchJson<Record<string, unknown>>(`${LRCLIB}get`, params, signal)
    if (exact) {
      if (exact.instrumental) {
        return { text: null, synced: false, instrumental: true, source: 'LRCLIB', note: 'Instrumental' }
      }
      if (typeof exact.syncedLyrics === 'string' && exact.syncedLyrics.trim()) {
        return { text: exact.syncedLyrics.trim(), synced: true, instrumental: false, source: 'LRCLIB', note: 'Synced .lrc' }
      }
      if (allowPlain && typeof exact.plainLyrics === 'string' && exact.plainLyrics.trim()) {
        return { text: exact.plainLyrics.trim(), synced: false, instrumental: false, source: 'LRCLIB', note: 'Plain lyrics' }
      }
    }

    // Fallback search
    const hits = await this.fetchJson<Record<string, unknown>[]>(
      `${LRCLIB}search`,
      { track_name: title.trim(), artist_name: artist.trim() },
      signal
    )
    if (Array.isArray(hits)) {
      for (const h of hits) {
        const sc = this.engine.scoreSongMatch(
          title,
          artist,
          duration,
          (h.trackName as string) || '',
          (h.artistName as string) || '',
          Number(h.duration ?? 0),
          false
        )
        if (sc < 0.72) continue
        if (h.instrumental) {
          return { text: null, synced: false, instrumental: true, source: 'LRCLIB', note: 'Instrumental' }
        }
        if (typeof h.syncedLyrics === 'string' && h.syncedLyrics.trim()) {
          return { text: h.syncedLyrics.trim(), synced: true, instrumental: false, source: 'LRCLIB', note: 'Synced .lrc' }
        }
        if (allowPlain && typeof h.plainLyrics === 'string' && h.plainLyrics.trim()) {
          return { text: h.plainLyrics.trim(), synced: false, instrumental: false, source: 'LRCLIB', note: 'Plain lyrics' }
        }
      }
    }

    if (!allowPlain) this.lyricsMisses.add(artist, title)
    return { text: null, synced: false, instrumental: false, source: '', note: 'Not found' }
  }

  /** Interactive LRCLIB search returning multiple previewable candidates. */
  async searchLyricsCandidates(
    title: string,
    artist: string,
    signal?: AbortSignal
  ): Promise<LyricsCandidate[]> {
    const q = `${artist} ${title}`.trim()
    if (!q) return []
    const hits = await this.fetchJson<Record<string, unknown>[]>(
      `${LRCLIB}search`,
      artist.trim() && title.trim()
        ? { track_name: title.trim(), artist_name: artist.trim() }
        : { q },
      signal
    )
    if (!Array.isArray(hits)) return []
    return hits.slice(0, 10).map((h, idx) => {
      const syncedText = typeof h.syncedLyrics === 'string' ? h.syncedLyrics.trim() : ''
      const plainText = typeof h.plainLyrics === 'string' ? h.plainLyrics.trim() : ''
      return {
        id: `lrc_${h.id ?? idx}`,
        title: (h.trackName as string) || '',
        artist: (h.artistName as string) || '',
        album: (h.albumName as string) || '',
        duration: Number(h.duration ?? 0),
        synced: Boolean(syncedText),
        instrumental: Boolean(h.instrumental),
        text: syncedText || plainText,
        source: 'LRCLIB'
      }
    })
  }
}

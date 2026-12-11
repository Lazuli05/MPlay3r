// Client for an MPlay3r library server (../../../server): a Raspberry Pi or
// another computer sharing its music. Runs in the phone's page and in the
// desktop's main process (both have fetch).
//
// A remote track's path is "mplay3r://<server id>/<path on the server>", so
// playlists, play counts and the DJ's history keep working if the server
// moves to a new address.

import type { FeatureInput } from './dj/recommend'
import { idFor, type IndexedTrack } from './group'
import { parseLrc, titleFromPath, type TrackMeta } from './meta'

export const REMOTE_PREFIX = 'mplay3r://'
export const DEFAULT_PORT = 8723

/** A library server the user added. */
export interface RemoteSource {
  /** The server's own id (from /api/info). */
  id: string
  /** Base URL as typed and cleaned up, e.g. "http://192.168.1.20:8723". */
  url: string
  /** Access key, if the server has one. */
  key: string
  /** The server's name, for display. */
  name: string
}

export interface RemoteStatus {
  id: string
  name: string
  url: string
  online: boolean
  tracks: number
  analysed: number
  scanning: boolean
  error: string | null
}

interface ServerInfo {
  app: string
  version: string
  id: string
  name: string
  revision: number
  tracks: number
  analysed: number
  scan: { running: boolean; done: number; total: number; current: string | null }
}

interface ServerTrack extends Omit<IndexedTrack, 'id'> {}

/** "192.168.1.20" → "http://192.168.1.20:8723"; keeps a given scheme and port. */
export function cleanUrl(input: string): string {
  let s = input.trim().replace(/\/+$/, '')
  if (!s) throw new Error('Enter the server address')
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  const u = new URL(s)
  if (!u.port && u.protocol === 'http:') u.port = String(DEFAULT_PORT)
  return u.origin + u.pathname.replace(/\/+$/, '')
}

export function isRemotePath(path: string): boolean {
  return path.startsWith(REMOTE_PREFIX)
}

/** Splits "mplay3r://<id>/<path>" into its server id and server path. */
export function splitRemotePath(path: string): { id: string; path: string } | null {
  if (!isRemotePath(path)) return null
  const rest = path.slice(REMOTE_PREFIX.length)
  const i = rest.indexOf('/')
  if (i <= 0) return null
  return { id: rest.slice(0, i), path: rest.slice(i + 1) }
}

/** Asks a server who it is; throws a readable error when it can't be reached. */
export async function probeServer(url: string, key: string, timeoutMs = 6000): Promise<ServerInfo> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(withKey(`${url}/api/info`, key), { signal: ctl.signal, cache: 'no-store' })
  } catch {
    throw new Error(`No answer from ${url}. Check the address, and that the server is running on the same network.`)
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 401) throw new Error(key ? 'The server refused that key.' : 'The server needs a key.')
  if (!res.ok) throw new Error(`The server answered ${res.status}.`)
  const info = (await res.json()) as ServerInfo
  if (info.app !== 'mplay3r-server' || !info.id) throw new Error('That address is not an MPlay3r library server.')
  return info
}

function withKey(url: string, key: string): string {
  return key ? `${url}${url.includes('?') ? '&' : '?'}k=${encodeURIComponent(key)}` : url
}

export class RemoteLibrary {
  /** Tracks as the grouping code wants them, with mplay3r:// paths. */
  tracks: IndexedTrack[] = []
  folders: string[] = []
  status: RemoteStatus
  private revision = 0
  private features: FeatureInput[] = []
  private featuresAt = 0

  constructor(readonly source: RemoteSource) {
    this.status = {
      id: source.id, name: source.name, url: source.url, online: false,
      tracks: 0, analysed: 0, scanning: false, error: null
    }
  }

  get id(): string {
    return this.source.id
  }

  /** The scope that keeps this server's albums apart from others. */
  get scope(): string {
    return `remote:${this.source.id}|`
  }

  private api(path: string, params: Record<string, string | number> = {}): string {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) q.set(k, String(v))
    if (this.source.key) q.set('k', this.source.key)
    const qs = q.toString()
    return `${this.source.url}/api/${path}${qs ? '?' + qs : ''}`
  }

  /** Fetches the track list if it changed. Returns true when it did. */
  async refresh(): Promise<boolean> {
    let info: ServerInfo
    try {
      info = await probeServer(this.source.url, this.source.key)
    } catch (err) {
      this.status = { ...this.status, online: false, error: err instanceof Error ? err.message : String(err) }
      return false
    }
    this.status = {
      ...this.status,
      name: info.name, online: true, error: null,
      tracks: info.tracks, analysed: info.analysed, scanning: info.scan.running
    }
    if (info.revision === this.revision && this.tracks.length > 0) return false
    const res = await fetch(this.api('tracks'), { cache: 'no-store' })
    if (!res.ok) return false
    const body = (await res.json()) as { revision: number; folders: string[]; tracks: ServerTrack[] }
    const prefix = `${REMOTE_PREFIX}${this.source.id}/`
    this.tracks = body.tracks.map((t) => {
      const path = prefix + t.path
      return { ...t, path, id: idFor(path) }
    })
    this.folders = body.folders
    this.revision = body.revision
    this.featuresAt = 0
    return true
  }

  streamUrl(path: string): string {
    const p = splitRemotePath(path)
    return p ? this.api('stream', { p: p.path }) : ''
  }

  coverUrl(trackPath: string, size: number): string {
    const p = splitRemotePath(trackPath)
    return p ? this.api('cover', { p: p.path, s: size }) : ''
  }

  async meta(path: string, base: Partial<TrackMeta>): Promise<TrackMeta> {
    const meta: TrackMeta = {
      path,
      title: base.title ?? titleFromPath(path),
      artist: base.artist ?? null,
      album: base.album ?? null,
      albumArtist: base.albumArtist ?? null,
      year: base.year ?? null,
      trackNo: base.trackNo ?? null,
      cover: this.coverUrl(path, 640) || null,
      syncedLyrics: null,
      plainLyrics: null
    }
    const p = splitRemotePath(path)
    if (!p) return meta
    try {
      const res = await fetch(this.api('lyrics', { p: p.path }))
      if (res.ok) {
        const { lrc, lyrics } = (await res.json()) as { lrc: string | null; lyrics: string | null }
        // A sidecar .lrc wins, as on the desktop; many taggers put LRC text in the lyrics tag.
        meta.syncedLyrics = (lrc && parseLrc(lrc)) || (lyrics && parseLrc(lyrics)) || null
        if (!meta.syncedLyrics && lyrics) meta.plainLyrics = lyrics.trim()
      }
    } catch {
      // offline: no lyrics
    }
    return meta
  }

  /** DJ features the server has worked out so far (re-fetched at most every 5 minutes). */
  async djFeatures(): Promise<FeatureInput[]> {
    if (Date.now() - this.featuresAt < 5 * 60_000) return this.features
    try {
      const res = await fetch(this.api('features'), { cache: 'no-store' })
      if (res.ok) {
        const prefix = `${REMOTE_PREFIX}${this.source.id}/`
        const list = (await res.json()) as FeatureInput[]
        this.features = list.map((f) => ({ ...f, path: prefix + f.path }))
        this.featuresAt = Date.now()
      }
    } catch {
      // keep what we had
    }
    return this.features
  }

  async rescan(): Promise<void> {
    try {
      await fetch(this.api('rescan'), { method: 'POST' })
    } catch {
      // offline
    }
  }
}

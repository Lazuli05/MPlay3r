import type { FeatureInput } from './dj/recommend'
import { idFor, type IndexedTrack } from './group'
import { blankMeta, parseLrc, type TrackMeta } from './meta'

export const REMOTE_PREFIX = 'mplay3r://'
export const DEFAULT_PORT = 8723

export interface RemoteSource {
  id: string
  url: string
  key: string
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

export function splitRemotePath(path: string): { id: string; path: string } | null {
  if (!isRemotePath(path)) return null
  const rest = path.slice(REMOTE_PREFIX.length)
  const i = rest.indexOf('/')
  if (i <= 0) return null
  return { id: rest.slice(0, i), path: rest.slice(i + 1) }
}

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

  async refresh(): Promise<boolean> {
    let info: ServerInfo
    try {
      info = await probeServer(this.source.url, this.source.key)
    } catch (err) {
      this.status = { ...this.status, online: false, error: err instanceof Error ? err.message : String(err) }
      return false
    }
    const { analysed } = this.status
    this.status = {
      ...this.status,
      name: info.name, online: true, error: null,
      tracks: info.tracks, analysed: info.analysed, scanning: info.scan.running
    }
    if (info.revision === this.revision && this.tracks.length > 0) {
      if (info.analysed === analysed) return false
      this.featuresAt = 0
      return true
    }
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
    const meta = { ...blankMeta(path, base), cover: this.coverUrl(path, 640) || null }
    const p = splitRemotePath(path)
    if (!p) return meta
    try {
      const res = await fetch(this.api('lyrics', { p: p.path }))
      if (res.ok) {
        const { lrc, lyrics } = (await res.json()) as { lrc: string | null; lyrics: string | null }
        meta.syncedLyrics = (lrc && parseLrc(lrc)) || (lyrics && parseLrc(lyrics)) || null
        if (!meta.syncedLyrics && lyrics) meta.plainLyrics = lyrics.trim()
      }
    } catch {
    }
    return meta
  }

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
    }
    return this.features
  }

  async rescan(): Promise<void> {
    try {
      await fetch(this.api('rescan'), { method: 'POST' })
    } catch {
    }
  }
}

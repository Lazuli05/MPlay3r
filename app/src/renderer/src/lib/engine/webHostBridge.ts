import { engineCommands, type EngineInfo, type EngineStatus } from '@shared/engine'
import type { TrackMeta } from '@shared/meta'
import type { LibrarySnapshot, PlayStat, Playlist, ScanProgress } from '@shared/library'
import type { DjRequest, DjResult, DjStatus } from '@shared/dj'
import type { RemoteStatus } from '@shared/remote'
import type { HandoffState } from '@shared/handoff'
import type { Bridge, Unsubscribe } from './bridge'

export function createWebHostBridge(token: string): Bridge {
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const auth = { 'content-type': 'application/json', 'x-muq-token': token }

  const subscribe = <T>(channel: string, listener: (value: T) => void): Unsubscribe => {
    const set = listeners.get(channel) ?? new Set()
    listeners.set(channel, set)
    const fn = listener as (data: unknown) => void
    set.add(fn)
    return () => set.delete(fn)
  }

  const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`)
  const channels = [
    'engine:status',
    'engine:spectrum',
    'library:changed',
    'library:progress',
    'library:plays',
    'library:playlists',
    'remotes:changed',
    'dj:status'
  ]
  for (const ch of channels) {
    es.addEventListener(ch, (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data)
        const value = ch === 'engine:spectrum' ? Float32Array.from(parsed) : parsed
        listeners.get(ch)?.forEach((l) => l(value))
      } catch {
      }
    })
  }

  const onPageHide = (e: PageTransitionEvent): void => {
    if (e.persisted) return
    try {
      navigator.sendBeacon(`/api/tab-closed?token=${encodeURIComponent(token)}`)
    } catch {
    }
  }
  window.addEventListener('pagehide', onPageHide)

  async function rpc<T>(method: string, ...args: unknown[]): Promise<T> {
    const res = await fetch('/api/rpc', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ method, args })
    })
    const body = (await res.json()) as { ok: boolean; result?: T; error?: string }
    if (!res.ok || !body.ok) throw new Error(body.error ?? `RPC ${method} failed (${res.status})`)
    return body.result as T
  }



  return {
    demo: false,
    platform: 'desktop',
    info: () => rpc<EngineInfo>('engine:info'),
    onStatus: (l) => subscribe<EngineStatus>('engine:status', l),
    onSpectrum: (l) => subscribe<Float32Array>('engine:spectrum', l),
    setSpectrumDemand: () => {},
    meta: (path) => rpc<TrackMeta>('library:meta', path),
    openAudio: () => rpc<string[]>('dialog:open-audio'),
    ...engineCommands((name, args) => void rpc('engine:command', name, args)),
    library: {
      get: () => rpc<LibrarySnapshot>('library:get'),
      progress: () => rpc<ScanProgress>('library:progress'),
      addFolder: () => rpc<boolean>('library:add-folder'),
      removeFolder: (folder) => rpc<void>('library:remove-folder', folder),
      rescan: () => rpc<void>('library:rescan'),
      onChanged: (l) => subscribe<LibrarySnapshot>('library:changed', l),
      onProgress: (l) => subscribe<ScanProgress>('library:progress', l),
      onPlays: (l) => subscribe<Record<string, PlayStat>>('library:plays', l),
      onPlaylists: (l) => subscribe<Playlist[]>('library:playlists', l),
      coverUrl: (id, size = 320, version = 0) => `/cover/album/${id}?s=${size}&v=${version}&t=${encodeURIComponent(token)}`,
      trackCoverUrl: (id, size = 320, version = 0) => `/cover/track/${id}?s=${size}&v=${version}&t=${encodeURIComponent(token)}`,
      remotes: {
        list: () => rpc<RemoteStatus[]>('remotes:list'),
        add: (url, key) => rpc<RemoteStatus>('remotes:add', url, key),
        remove: (id) => rpc<void>('remotes:remove', id),
        onChanged: (l) => subscribe<RemoteStatus[]>('remotes:changed', l)
      }
    },
    playlists: {
      create: (name, paths = []) => rpc<Playlist>('playlists:create', name, paths),
      rename: (id, name) => rpc<void>('playlists:rename', id, name),
      setPaths: (id, paths) => rpc<void>('playlists:set-paths', id, paths),
      add: (id, paths) => rpc<void>('playlists:add', id, paths),
      remove: (id) => rpc<void>('playlists:delete', id)
    },
    dj: {
      genreMap: () => rpc<import('@shared/dj/map').MapTrack[]>('dj:genre-map'),
      recommend: (req: DjRequest) => rpc<DjResult>('dj:recommend', req),
      changeGenre: (req: DjRequest) => rpc<DjResult>('dj:change-genre', req),
      randomSeed: () => rpc<string | null>('dj:random-seed'),
      recordPlay: (path, source, skipped, seed) => void rpc('dj:record-play', path, source, skipped, seed),
      status: () => rpc<DjStatus>('dj:status'),
      analyse: (force = false) => rpc<void>('dj:analyse', force),
      pauseAnalysis: () => void rpc('dj:pause-analysis'),
      resumeAnalysis: () => void rpc('dj:resume-analysis'),
      onStatus: (l) => subscribe<DjStatus>('dj:status', l)
    },
    host: {
      mode: 'browser',
      switchSurface: async (handoff: HandoffState): Promise<void> => {
        window.removeEventListener('pagehide', onPageHide)
        es.close()
        try {
          await fetch('/api/open-app', { method: 'POST', headers: auth, body: JSON.stringify(handoff) })
        } catch {
        }
        window.close()
      },
      takeHandoff: async () => null
    }
  }
}

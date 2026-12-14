import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { EngineCommand, EngineCommands, EngineInfo, EngineStatus } from '@shared/engine'
import type { TrackMeta } from '@shared/meta'
import type { LibrarySnapshot, PlayStat, Playlist, ScanProgress } from '@shared/library'
import type { DjRequest, DjResult, DjStatus } from '@shared/dj'
import type { RemoteStatus } from '@shared/remote'
import type { HandoffState } from '@shared/handoff'
import type { DownloadProgress } from '@shared/online'

function command<K extends EngineCommand>(name: K) {
  return (...args: Parameters<EngineCommands[K]>): Promise<void> =>
    ipcRenderer.invoke('engine:command', name, args)
}

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  online: process.platform === 'win32' ? {
    search: (query: string): Promise<Array<{
      id: string; title: string; artist: string; year: string; cover_url: string; track_count: number; owned: number
    }>> => ipcRenderer.invoke('online:search', query),
    tracks: (id: string): Promise<Array<{
      number: number; disc: number; title: string; duration: number; owned?: boolean
    }>> => ipcRenderer.invoke('online:tracks', id),
    download: async (id: string, index?: number, onProgress?: (progress: DownloadProgress) => void): Promise<void> => {
      const token = id + '/' + (index ?? 'album') + '/' + Math.random().toString(36).slice(2)
      const handler = (_event: IpcRendererEvent, from: string, progress: DownloadProgress): void => {
        if (from === token) onProgress?.(progress)
      }
      ipcRenderer.on('online:progress', handler)
      try {
        await ipcRenderer.invoke('online:download', id, index, token)
      } finally {
        ipcRenderer.removeListener('online:progress', handler)
      }
    }
  } : undefined,
  engine: {
    info: (): Promise<EngineInfo> => ipcRenderer.invoke('engine:info'),
    status: (): Promise<EngineStatus> => ipcRenderer.invoke('engine:status'),
    onStatus: (listener: (status: EngineStatus) => void) => subscribe('engine:status', listener),
    onSpectrum: (listener: (bands: Float32Array) => void) => subscribe('engine:spectrum', listener),
    setSpectrumDemand: (on: boolean): Promise<void> => ipcRenderer.invoke('engine:spectrum-demand', on),
    setQueue: command('setQueue'),
    setUpcoming: command('setUpcoming'),
    play: command('play'),
    pause: command('pause'),
    toggle: command('toggle'),
    stop: command('stop'),
    next: command('next'),
    previous: command('previous'),
    jump: command('jump'),
    seek: command('seek'),
    setVolume: command('setVolume')
  },
  library: {
    meta: (path: string): Promise<TrackMeta> => ipcRenderer.invoke('library:meta', path),
    get: (): Promise<LibrarySnapshot> => ipcRenderer.invoke('library:get'),
    progress: (): Promise<ScanProgress> => ipcRenderer.invoke('library:progress'),
    addFolder: (): Promise<boolean> => ipcRenderer.invoke('library:add-folder'),
    removeFolder: (folder: string): Promise<void> => ipcRenderer.invoke('library:remove-folder', folder),
    rescan: (): Promise<void> => ipcRenderer.invoke('library:rescan'),
    onChanged: (listener: (snap: LibrarySnapshot) => void) => subscribe('library:changed', listener),
    onProgress: (listener: (p: ScanProgress) => void) => subscribe('library:progress', listener),
    onPlays: (listener: (plays: Record<string, PlayStat>) => void) => subscribe('library:plays', listener),
    onPlaylists: (listener: (lists: Playlist[]) => void) => subscribe('library:playlists', listener),
    remotes: {
      list: (): Promise<RemoteStatus[]> => ipcRenderer.invoke('remotes:list'),
      add: (url: string, key: string): Promise<RemoteStatus> => ipcRenderer.invoke('remotes:add', url, key),
      remove: (id: string): Promise<void> => ipcRenderer.invoke('remotes:remove', id),
      onChanged: (listener: (list: RemoteStatus[]) => void) => subscribe('remotes:changed', listener)
    }
  },
  playlists: {
    create: (name: string, paths: string[] = []): Promise<Playlist> => ipcRenderer.invoke('playlists:create', name, paths),
    rename: (id: string, name: string): Promise<void> => ipcRenderer.invoke('playlists:rename', id, name),
    setPaths: (id: string, paths: string[]): Promise<void> => ipcRenderer.invoke('playlists:set-paths', id, paths),
    add: (id: string, paths: string[]): Promise<void> => ipcRenderer.invoke('playlists:add', id, paths),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('playlists:delete', id)
  },
  dialogs: {
    openAudio: (): Promise<string[]> => ipcRenderer.invoke('dialog:open-audio')
  },
  dj: {
    genreMap: (): Promise<import('@shared/dj/map').MapTrack[]> => ipcRenderer.invoke('dj:genre-map'),
    recommend: (req: DjRequest): Promise<DjResult> => ipcRenderer.invoke('dj:recommend', req),
    changeGenre: (req: DjRequest): Promise<DjResult> => ipcRenderer.invoke('dj:change-genre', req),
    randomSeed: (): Promise<string | null> => ipcRenderer.invoke('dj:random-seed'),
    recordPlay: (path: string, source: 'dj' | 'user', skipped: boolean, seed?: string): Promise<void> =>
      ipcRenderer.invoke('dj:record-play', path, source, skipped, seed),
    status: (): Promise<DjStatus> => ipcRenderer.invoke('dj:status'),
    analyse: (force = false): Promise<void> => ipcRenderer.invoke('dj:analyse', force),
    pauseAnalysis: (): Promise<void> => ipcRenderer.invoke('dj:pause-analysis'),
    resumeAnalysis: (): Promise<void> => ipcRenderer.invoke('dj:resume-analysis'),
    onStatus: (listener: (status: DjStatus) => void) => subscribe('dj:status', listener)
  },
  host: {
    openInBrowser: (handoff: HandoffState): Promise<void> => ipcRenderer.invoke('host:open-in-browser', handoff),
    takeHandoff: (): Promise<HandoffState | null> => ipcRenderer.invoke('host:take-handoff')
  }
}

export type MuqApi = typeof api

contextBridge.exposeInMainWorld('muq', api)

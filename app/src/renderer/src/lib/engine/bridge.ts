// The UI talks to playback and the library only through this interface.
// Inside Electron it is the preload bridge (window.muq); in a plain browser
// (design preview) it is a simulation, so layouts and themes can be worked on
// without audio or files.

import type { EngineCommands, EngineInfo, EngineStatus } from '@shared/engine'
import type { TrackMeta } from '@shared/meta'
import type { LibrarySnapshot, PlayStat, Playlist, ScanProgress } from '@shared/library'
import { createDemoBridge } from './demo'

export type Unsubscribe = () => void

export interface LibraryBridge {
  get(): Promise<LibrarySnapshot>
  progress(): Promise<ScanProgress>
  addFolder(): Promise<boolean>
  removeFolder(folder: string): Promise<void>
  rescan(): Promise<void>
  onChanged(listener: (snap: LibrarySnapshot) => void): Unsubscribe
  onProgress(listener: (p: ScanProgress) => void): Unsubscribe
  onPlays(listener: (plays: Record<string, PlayStat>) => void): Unsubscribe
  onPlaylists(listener: (lists: Playlist[]) => void): Unsubscribe
  /** URL of an album's cover at roughly `size` px, or null if it has none. */
  coverUrl(albumId: string, size?: number): string
}

export interface PlaylistBridge {
  create(name: string, paths?: string[]): Promise<Playlist>
  rename(id: string, name: string): Promise<void>
  setPaths(id: string, paths: string[]): Promise<void>
  add(id: string, paths: string[]): Promise<void>
  remove(id: string): Promise<void>
}

export interface Bridge extends EngineCommands {
  readonly demo: boolean
  info(): Promise<EngineInfo>
  onStatus(listener: (status: EngineStatus) => void): Unsubscribe
  onSpectrum(listener: (bands: Float32Array) => void): Unsubscribe
  meta(path: string): Promise<TrackMeta>
  /** Asks the user for files; empty when cancelled. */
  openAudio(): Promise<string[]>
  library: LibraryBridge
  playlists: PlaylistBridge
}

function electronBridge(): Bridge {
  const { engine, library, playlists, dialogs } = window.muq
  return {
    demo: false,
    info: engine.info,
    onStatus: engine.onStatus,
    onSpectrum: engine.onSpectrum,
    meta: library.meta,
    openAudio: dialogs.openAudio,
    setQueue: (paths, start) => void engine.setQueue(paths, start),
    setUpcoming: (paths) => void engine.setUpcoming(paths),
    play: () => void engine.play(),
    pause: () => void engine.pause(),
    toggle: () => void engine.toggle(),
    stop: () => void engine.stop(),
    next: () => void engine.next(),
    previous: () => void engine.previous(),
    jump: (i) => void engine.jump(i),
    seek: (s) => void engine.seek(s),
    setVolume: (v) => void engine.setVolume(v),
    library: {
      get: library.get,
      progress: library.progress,
      addFolder: library.addFolder,
      removeFolder: library.removeFolder,
      rescan: library.rescan,
      onChanged: library.onChanged,
      onProgress: library.onProgress,
      onPlays: library.onPlays,
      onPlaylists: library.onPlaylists,
      coverUrl: (albumId, size = 320) => `muq-cover://album/${albumId}?s=${size}`
    },
    playlists
  }
}

export const bridge: Bridge = typeof window.muq === 'undefined' ? createDemoBridge() : electronBridge()

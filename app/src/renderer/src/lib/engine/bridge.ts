import type { EngineCommands, EngineInfo, EngineStatus } from '@shared/engine'
import type { TrackMeta } from '@shared/meta'
import type { LibrarySnapshot, PlayStat, Playlist, ScanProgress } from '@shared/library'
import type { DjRequest, DjResult, DjStatus } from '@shared/dj'
import type { RemoteStatus } from '@shared/remote'
import type { HandoffState } from '@shared/handoff'
import { createDemoBridge } from './demo'
import { createMobileBridge, isNativeApp } from './mobile'
import { createWebHostBridge } from './webHostBridge'

export type Unsubscribe = () => void

export interface HostBridge {
  readonly mode: 'app' | 'browser'
  switchSurface(handoff: HandoffState): Promise<void>
  takeHandoff(): Promise<HandoffState | null>
}

export interface RemotesBridge {
  list(): Promise<RemoteStatus[]>
  add(url: string, key: string): Promise<RemoteStatus>
  remove(id: string): Promise<void>
  onChanged(listener: (list: RemoteStatus[]) => void): Unsubscribe
}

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
  coverUrl(albumId: string, size?: number, version?: number): string
  trackCoverUrl(trackId: string, size?: number, version?: number): string
  remotes: RemotesBridge
}

export interface PlaylistBridge {
  create(name: string, paths?: string[]): Promise<Playlist>
  rename(id: string, name: string): Promise<void>
  setPaths(id: string, paths: string[]): Promise<void>
  add(id: string, paths: string[]): Promise<void>
  remove(id: string): Promise<void>
}

export interface DjBridge {
  genreMap(): Promise<import('@shared/dj/map').MapTrack[]>
  recommend(req: DjRequest): Promise<DjResult>
  changeGenre(req: DjRequest): Promise<DjResult>
  randomSeed(): Promise<string | null>
  recordPlay(path: string, source: 'dj' | 'user', skipped: boolean, seed?: string): void
  status(): Promise<DjStatus>
  analyse(force?: boolean): Promise<void>
  pauseAnalysis(): void
  resumeAnalysis(): void
  onStatus(listener: (status: DjStatus) => void): Unsubscribe
}

export interface Bridge extends EngineCommands {
  readonly demo: boolean
  readonly platform: 'desktop' | 'phone' | 'demo'
  info(): Promise<EngineInfo>
  onStatus(listener: (status: EngineStatus) => void): Unsubscribe
  onSpectrum(listener: (bands: Float32Array) => void): Unsubscribe
  setSpectrumDemand(on: boolean): void
  meta(path: string): Promise<TrackMeta>
  openAudio(): Promise<string[]>
  library: LibraryBridge
  playlists: PlaylistBridge
  dj: DjBridge
  host?: HostBridge
}

function electronBridge(): Bridge {
  const { engine, library, playlists, dialogs, dj, host } = window.muq
  return {
    demo: false,
    platform: 'desktop',
    ...engine,
    meta: library.meta,
    openAudio: dialogs.openAudio,
    library: {
      ...library,
      coverUrl: (id, size = 320, version = 0) => `muq-cover://album/${id}?s=${size}&v=${version}`,
      trackCoverUrl: (id, size = 320, version = 0) => `muq-cover://track/${id}?s=${size}&v=${version}`
    },
    playlists,
    dj,
    host: {
      mode: 'app',
      switchSurface: host.openInBrowser,
      takeHandoff: host.takeHandoff
    }
  }
}

function webHostToken(): string | null {
  if (typeof document === 'undefined') return null
  const el = document.querySelector<HTMLMetaElement>('meta[name="muq-host"]')
  return el?.content?.trim() || null
}

const hostToken = webHostToken()

export const bridge: Bridge =
  typeof window.muq !== 'undefined'
    ? electronBridge()
    : hostToken
      ? createWebHostBridge(hostToken)
      : isNativeApp()
        ? createMobileBridge()
        : createDemoBridge()

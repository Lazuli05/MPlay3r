import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AlbumCandidate,
  ApplyScope,
  BackupSessionSummary,
  CoverCandidate,
  CoverInfo,
  EngineInfo,
  FolderPlan,
  LyricsCandidate,
  MatchProgress,
  SongCandidate,
  TaggerSettings,
  WriteJobResultEvent,
  WriteQueueItem,
  WriteQueueState
} from '@shared/types'

const api = {
  engineInfo: (): Promise<EngineInfo> => ipcRenderer.invoke('tagger:engine-info'),
  getSettings: (): Promise<TaggerSettings> => ipcRenderer.invoke('tagger:get-settings'),
  saveSettings: (next: TaggerSettings): Promise<TaggerSettings> => ipcRenderer.invoke('tagger:save-settings', next),

  pickFolders: (): Promise<string[]> => ipcRenderer.invoke('tagger:pick-folders'),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke('tagger:pick-files'),
  pickImage: (): Promise<CoverInfo | null> => ipcRenderer.invoke('tagger:pick-image'),
  pickDb: (): Promise<string | null> => ipcRenderer.invoke('tagger:pick-db'),
  detectLibrary: (): Promise<string[]> => ipcRenderer.invoke('tagger:detect-library'),

  scan: (paths: string[]): Promise<FolderPlan[]> => ipcRenderer.invoke('tagger:scan', paths),
  recomputeRenames: (fp: FolderPlan): Promise<FolderPlan> => ipcRenderer.invoke('tagger:recompute-renames', fp),
  recomputeRenamesBatch: (folders: FolderPlan[]): Promise<FolderPlan[]> =>
    ipcRenderer.invoke('tagger:recompute-renames-batch', folders),
  matchFolders: (
    folders: FolderPlan[],
    forceDeep = false
  ): Promise<{ updated: FolderPlan[]; skippedCount: number }> =>
    ipcRenderer.invoke('tagger:match-folders', folders, forceDeep),
  cancelMatch: (): Promise<void> => ipcRenderer.invoke('tagger:cancel-match'),
  clearTaggingDb: (roots: string[]): Promise<number> => ipcRenderer.invoke('tagger:clear-tagging-db', roots),

  searchAlbums: (artist: string, album: string, trackCount: number): Promise<AlbumCandidate[]> =>
    ipcRenderer.invoke('tagger:search-albums', artist, album, trackCount),
  useAlbumCandidate: (fp: FolderPlan, candidateId: string, forceOverwrite: boolean): Promise<FolderPlan> =>
    ipcRenderer.invoke('tagger:use-album-candidate', fp, candidateId, forceOverwrite),

  searchSongs: (title: string, artist: string, album: string, duration: number): Promise<SongCandidate[]> =>
    ipcRenderer.invoke('tagger:search-songs', title, artist, album, duration),
  useSongCandidate: (
    fp: FolderPlan,
    trackIndex: number,
    song: SongCandidate,
    forceOverwrite: boolean
  ): Promise<FolderPlan> => ipcRenderer.invoke('tagger:use-song-candidate', fp, trackIndex, song, forceOverwrite),

  searchCovers: (
    artist: string,
    album: string,
    releaseId: string,
    releaseGroupId: string,
    localCoverPath: string | null,
    trackTitle?: string
  ): Promise<CoverCandidate[]> =>
    ipcRenderer.invoke('tagger:search-covers', artist, album, releaseId, releaseGroupId, localCoverPath, trackTitle),

  searchLyrics: (title: string, artist: string): Promise<LyricsCandidate[]> =>
    ipcRenderer.invoke('tagger:search-lyrics', title, artist),
  readLrc: (lrcPath: string): Promise<string> => ipcRenderer.invoke('tagger:read-lrc', lrcPath),

  // Non-blocking FIFO write queue
  enqueueApply: (
    fp: FolderPlan,
    scope: ApplyScope,
    onlyTrackPaths?: string[]
  ): Promise<WriteQueueItem | null> => ipcRenderer.invoke('tagger:enqueue-apply', fp, scope, onlyTrackPaths),

  enqueueGlobal: (folders: FolderPlan[], scope: ApplyScope): Promise<WriteQueueItem[]> =>
    ipcRenderer.invoke('tagger:enqueue-global', folders, scope),

  getQueueState: (): Promise<WriteQueueState> => ipcRenderer.invoke('tagger:queue-state'),
  cancelQueue: (): Promise<number> => ipcRenderer.invoke('tagger:cancel-queue'),
  clearQueueHistory: (): Promise<boolean> => ipcRenderer.invoke('tagger:clear-queue-history'),

  listBackups: (): Promise<BackupSessionSummary[]> => ipcRenderer.invoke('tagger:list-backups'),
  rollbackBackup: (sessionId: string): Promise<{ ok: boolean; restored: number; errors: string[] }> =>
    ipcRenderer.invoke('tagger:rollback-backup', sessionId),
  deleteBackup: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('tagger:delete-backup', sessionId),
  deleteAllBackups: (): Promise<number> => ipcRenderer.invoke('tagger:delete-all-backups'),

  pathForFile: (file: File): string => webUtils.getPathForFile(file),

  onProgress: (cb: (p: MatchProgress) => void): (() => void) => {
    const fn = (_e: Electron.IpcRendererEvent, p: MatchProgress): void => cb(p)
    ipcRenderer.on('tagger:progress', fn)
    return () => ipcRenderer.off('tagger:progress', fn)
  },
  onFolderUpdated: (cb: (fp: FolderPlan) => void): (() => void) => {
    const fn = (_e: Electron.IpcRendererEvent, fp: FolderPlan): void => cb(fp)
    ipcRenderer.on('tagger:folder-updated', fn)
    return () => ipcRenderer.off('tagger:folder-updated', fn)
  },
  onQueueUpdate: (cb: (state: WriteQueueState) => void): (() => void) => {
    const fn = (_e: Electron.IpcRendererEvent, s: WriteQueueState): void => cb(s)
    ipcRenderer.on('tagger:queue-update', fn)
    return () => ipcRenderer.off('tagger:queue-update', fn)
  },
  onJobComplete: (cb: (ev: WriteJobResultEvent) => void): (() => void) => {
    const fn = (_e: Electron.IpcRendererEvent, ev: WriteJobResultEvent): void => cb(ev)
    ipcRenderer.on('tagger:job-complete', fn)
    return () => ipcRenderer.off('tagger:job-complete', fn)
  }
}

contextBridge.exposeInMainWorld('tagger', api)
export type TaggerApi = typeof api

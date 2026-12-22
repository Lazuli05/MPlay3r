import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

export interface NativeTrackRow {
  path: string
  title: string
  artist?: string
  album?: string
  albumArtist?: string
  genre?: string
  year?: number
  trackNo?: number
  discNo?: number
  duration: number
  fileSize: number
  fileMtime: number
}

export interface NativeFeatureRow {
  path: string
  loudness?: number
  loudnessRange?: number
  energy?: number
  vector?: Float32Array
  error?: string
}

export interface NativeAnalysisProgress {
  done: number
  total: number
  failed: number
  current?: string
  finished: boolean
}

export interface NativeAnalyzer {
  add(paths: string[]): void
  prioritise(paths: string[]): void
  pause(): void
  resume(): void
  cancel(): void
  onProgress(cb: (p: NativeAnalysisProgress) => void): void
  onAnalysed(cb: (paths: string[]) => void): void
}

interface NativeDjModule {
  openDb(dbPath: string): void
  syncTracks(dbPath: string, tracks: NativeTrackRow[], roots: string[]): Promise<void>
  pendingAnalysis(dbPath: string): Promise<string[]>
  loadFeatures(dbPath: string): Promise<NativeFeatureRow[]>
  clearFeatures(dbPath: string): Promise<void>
  recordPlay(dbPath: string, path: string, source: 'dj' | 'user', skipped: boolean, seed?: string): void
  recentPlays(dbPath: string, sinceSecs: number): Promise<string[]>
}

export interface NativeDj extends NativeDjModule {
  readonly available: boolean
  createAnalyzer(dbPath: string): NativeAnalyzer
}

export function loadNativeDj(): NativeDj {
  const entry = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '..'), 'dj', 'index.js')
  try {
    if (!existsSync(entry)) {
      throw new Error(`DJ module not built: ${entry} is missing. Run "npm run build:dj".`)
    }
    const mod = createRequire(entry)(entry) as NativeDjModule & { Analyzer: new (dbPath: string, threads: number) => NativeAnalyzer }
    return { ...mod, available: true, createAnalyzer: (db) => new mod.Analyzer(db, 0) }
  } catch (err) {
    console.warn('[dj]', err instanceof Error ? err.message : err)
    const noop = (): void => {}
    return {
      available: false,
      openDb: noop,
      syncTracks: async () => {},
      pendingAnalysis: async () => [],
      loadFeatures: async () => [],
      clearFeatures: async () => {},
      recordPlay: noop,
      recentPlays: async () => [],
      createAnalyzer: () => ({ add: noop, prioritise: noop, pause: noop, resume: noop, cancel: noop, onProgress: noop, onAnalysed: noop })
    }
  }
}

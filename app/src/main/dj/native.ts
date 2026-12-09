// Loads the Rust DJ native module (../dj) and gives the rest of the main
// process one typed interface. When the native module has not been built yet,
// returns a stand-in with `available: false` so the app still starts and the DJ
// falls back to tags-only picks.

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
  bpm?: number
  bpmConfidence?: number
  key?: number
  mode?: number
  keyConfidence?: number
  loudness?: number
  loudnessRange?: number
  energy?: number
  danceability?: number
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

interface RawNativeDjModule {
  ANALYSIS_VERSION: number
  VECTOR_LEN: number
  djVersion(): string
  openDb(dbPath: string): void
  syncTracks(dbPath: string, tracks: NativeTrackRow[], roots: string[]): Promise<void>
  pendingAnalysis(dbPath: string): Promise<string[]>
  loadFeatures(dbPath: string): Promise<NativeFeatureRow[]>
  analyseFile(path: string): Promise<NativeFeatureRow>
  clearFeatures(dbPath: string): Promise<void>
  recordPlay(dbPath: string, path: string, source: string, skipped: boolean, seed?: string): void
  recentPlays(dbPath: string, sinceSecs: number): Promise<string[]>
  Analyzer: new (dbPath: string, threads: number) => NativeAnalyzer
}

export interface NativeDj {
  readonly available: boolean
  readonly version: string | null
  readonly loadError: string | null
  openDb(dbPath: string): void
  syncTracks(dbPath: string, tracks: NativeTrackRow[], roots: string[]): Promise<void>
  pendingAnalysis(dbPath: string): Promise<string[]>
  loadFeatures(dbPath: string): Promise<NativeFeatureRow[]>
  analyseFile(path: string): Promise<NativeFeatureRow>
  clearFeatures(dbPath: string): Promise<void>
  recordPlay(dbPath: string, path: string, source: 'dj' | 'user', skipped: boolean, seed?: string): void
  recentPlays(dbPath: string, sinceSecs: number): Promise<string[]>
  createAnalyzer(dbPath: string, threads?: number): NativeAnalyzer
}

function djDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'dj')
    : join(app.getAppPath(), '..', 'dj')
}

export function loadNativeDj(): NativeDj {
  const dir = djDir()
  const entry = join(dir, 'index.js')
  try {
    if (!existsSync(entry)) {
      throw new Error(`DJ module not built: ${entry} is missing. Run "npm run build:dj".`)
    }
    const mod = createRequire(entry)(entry) as RawNativeDjModule
    return {
      available: true,
      version: mod.djVersion(),
      loadError: null,
      openDb: (p) => mod.openDb(p),
      syncTracks: (p, t, r) => mod.syncTracks(p, t, r),
      pendingAnalysis: (p) => mod.pendingAnalysis(p),
      loadFeatures: (p) => mod.loadFeatures(p),
      analyseFile: (p) => mod.analyseFile(p),
      clearFeatures: (p) => mod.clearFeatures(p),
      recordPlay: (db, p, src, skip, seed) => mod.recordPlay(db, p, src, skip, seed),
      recentPlays: (db, since) => mod.recentPlays(db, since),
      createAnalyzer: (db, threads = 0) => new mod.Analyzer(db, threads)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn('[dj]', message)
    return missingNativeDj(message)
  }
}

function missingNativeDj(loadError: string): NativeDj {
  const noop = (): void => {}
  const stubAnalyzer: NativeAnalyzer = {
    add: noop,
    prioritise: noop,
    pause: noop,
    resume: noop,
    cancel: noop,
    onProgress: noop,
    onAnalysed: noop
  }
  return {
    available: false,
    version: null,
    loadError,
    openDb: noop,
    syncTracks: async () => {},
    pendingAnalysis: async () => [],
    loadFeatures: async () => [],
    analyseFile: async (path) => ({ path, error: loadError }),
    clearFeatures: async () => {},
    recordPlay: noop,
    recentPlays: async () => [],
    createAnalyzer: () => stubAnalyzer
  }
}

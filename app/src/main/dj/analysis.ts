import { EventEmitter } from 'node:events'
import type { DjFailedFile, DjStatus } from '@shared/dj'
import type { ScanProgress } from '@shared/library'
import type { Library } from '../library'
import { isRemotePath } from '@shared/remote'
import type { NativeAnalyzer, NativeDj, NativeFeatureRow, NativeTrackRow } from './native'

const STARTUP_DELAY_MS = 10_000
const pathKey = (path: string): string => path.replace(/\//g, '\\').toLowerCase()

export class DjAnalysis extends EventEmitter {
  private analyzer: NativeAnalyzer | null = null
  private features: NativeFeatureRow[] = []
  private featureByPath = new Map<string, NativeFeatureRow>()
  running = false
  private userPaused = false
  private scanPaused = false
  private current: string | null = null
  private startTimer: NodeJS.Timeout | undefined
  private started = false
  private syncing = false
  private resyncNeeded = false
  private closed = false
  private skipped = new Set<string>()
  private retried = new Set<string>()

  constructor(
    private readonly native: NativeDj,
    private readonly dbPath: string,
    private readonly library: Library
  ) {
    super()
  }

  async init(): Promise<void> {
    if (!this.native.available) return
    try {
      this.native.openDb(this.dbPath)
      await this.syncFromLibrary()
      await this.reloadFeatures()
    } catch (err) {
      console.warn('[dj] init failed', err)
    }

    this.analyzer = this.native.createAnalyzer(this.dbPath)
    this.analyzer.onProgress((p) => {
      if (this.closed) return
      this.running = !p.finished
      this.current = p.finished ? null : (p.current ?? null)
      this.emitStatus()
    })
    this.analyzer.onAnalysed((paths) => {
      if (this.closed || paths.length === 0) return
      void this.reloadFeatures().then(() => {
        this.emit('features', paths.length)
        this.emitStatus()
      })
    })

    this.library.on('changed', () => void this.onLibraryChanged())
    this.library.on('progress', (p: ScanProgress) => this.onScanProgress(p))
    this.emitStatus()
  }

  scheduleStart(): void {
    if (!this.analyzer || this.started || this.closed) return
    clearTimeout(this.startTimer)
    this.startTimer = setTimeout(() => {
      this.started = true
      void this.enqueuePending()
    }, STARTUP_DELAY_MS)
  }

  private async onLibraryChanged(): Promise<void> {
    if (this.closed) return
    await this.syncFromLibrary()
    await this.reloadFeatures()
    this.emit('features', -1)
    this.emitStatus()
    if (this.started) await this.enqueuePending()
  }

  private onScanProgress(p: ScanProgress): void {
    const pause = p.running && p.total > 0
    if (pause === this.scanPaused) return
    this.scanPaused = pause
    if (pause) this.analyzer?.pause()
    else if (!this.userPaused) this.analyzer?.resume()
    this.emitStatus()
  }

  private async syncFromLibrary(): Promise<void> {
    if (this.syncing) {
      this.resyncNeeded = true
      return
    }
    this.syncing = true
    try {
      const snap = this.library.snapshot()
      const skipped = this.library.skippedTracks()
      this.skipped = new Set(skipped.map(t => t.path))
      const rows: NativeTrackRow[] = [...snap.tracks, ...skipped].filter((t) => !isRemotePath(t.path)).map((t) => ({
        path: t.path,
        title: t.title,
        artist: t.artist ?? undefined,
        album: t.album ?? undefined,
        albumArtist: t.albumArtist ?? undefined,
        genre: t.genre ?? undefined,
        year: t.year ?? undefined,
        trackNo: t.trackNo ?? undefined,
        discNo: t.discNo ?? undefined,
        duration: t.duration,
        fileSize: this.library.fileSize(t.path),
        fileMtime: t.mtime / 1000
      }))
      await this.native.syncTracks(this.dbPath, rows, snap.folders)
    } catch (err) {
      console.warn('[dj] syncTracks failed', err)
    } finally {
      this.syncing = false
      if (this.resyncNeeded && !this.closed) {
        this.resyncNeeded = false
        await this.syncFromLibrary()
      }
    }
  }

  private async reloadFeatures(): Promise<void> {
    try {
      this.features = await this.native.loadFeatures(this.dbPath)
      this.featureByPath = new Map(this.features.map((f) => [pathKey(f.path), f]))
    } catch (err) {
      console.warn('[dj] loadFeatures failed', err)
    }
  }

  private async enqueuePending(): Promise<void> {
    if (!this.analyzer || this.closed) return
    try {
      const paths = new Set(await this.native.pendingAnalysis(this.dbPath))
      for (const row of this.features) {
        if (row.error && !this.retried.has(row.path) && !this.skipped.has(row.path)) {
          paths.add(row.path)
          this.retried.add(row.path)
        }
      }
      const pending = [...paths].filter(path => !this.skipped.has(path))
      if (pending.length > 0) {
        this.running = true
        this.analyzer.add(pending)
        if (this.userPaused || this.scanPaused) this.analyzer.pause()
        this.emitStatus()
      }
    } catch (err) {
      console.warn('[dj] pendingAnalysis failed', err)
    }
  }

  prioritise(paths: string[]): void {
    if (!this.analyzer || paths.length === 0) return
    this.analyzer.prioritise(paths.filter(path => !this.skipped.has(path)))
  }

  async analyse(force = false): Promise<void> {
    if (!this.analyzer || this.closed) return
    clearTimeout(this.startTimer)
    this.started = true
    this.userPaused = false
    if (force) {
      this.analyzer.cancel()
      await this.native.clearFeatures(this.dbPath)
      await this.reloadFeatures()
      this.emit('features', -1)
    }
    await this.syncFromLibrary()
    await this.enqueuePending()
    if (!this.scanPaused) this.analyzer.resume()
    this.emitStatus()
  }

  pause(): void {
    this.userPaused = true
    this.analyzer?.pause()
    this.emitStatus()
  }

  resume(): void {
    this.userPaused = false
    if (!this.scanPaused) this.analyzer?.resume()
    this.emitStatus()
  }

  cancel(): void {
    this.closed = true
    clearTimeout(this.startTimer)
    this.analyzer?.cancel()
  }

  getFeatures(): NativeFeatureRow[] {
    return this.features
  }

  status(): DjStatus {
    const local = this.library.snapshot().tracks.filter((t) => !isRemotePath(t.path))
    let analysed = 0
    const failedFiles: DjFailedFile[] = []
    for (const t of local) {
      const f = this.featureByPath.get(pathKey(t.path))
      if (f?.error) failedFiles.push({ path: t.path, error: f.error })
      else if (f?.vector) analysed++
    }
    return {
      available: this.native.available,
      analysed,
      total: local.length,
      failed: failedFiles.length,
      running: this.running,
      paused: this.userPaused || this.scanPaused,
      current: this.current,
      failedFiles
    }
  }

  private emitStatus(): void {
    this.emit('status')
  }
}

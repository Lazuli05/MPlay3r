// Keeps music.db in step with the player's JSON library and manages background
// DSP analysis (delayed startup, rescan auto-pause, prioritisation, quit cleanup).

import { EventEmitter } from 'node:events'
import type { DjFailedFile, DjStatus } from '@shared/dj'
import type { LibrarySnapshot, ScanProgress } from '@shared/library'
import type { Library } from '../library'
import { isRemotePath } from '@shared/remote'
import type { NativeAnalyzer, NativeDj, NativeFeatureRow, NativeTrackRow } from './native'

const STARTUP_DELAY_MS = 10_000

export class DjAnalysis extends EventEmitter {
  private analyzer: NativeAnalyzer | null = null
  private features: NativeFeatureRow[] = []
  private featureByPath = new Map<string, NativeFeatureRow>()
  private running = false
  private userPaused = false
  private scanPaused = false
  private current: string | null = null
  private startTimer: NodeJS.Timeout | null = null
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

  /** Opens/migrates music.db, loads cached features immediately, and wires library events. */
  async init(): Promise<void> {
    if (!this.native.available) {
      this.emitStatus()
      return
    }
    try {
      this.native.openDb(this.dbPath)
      await this.syncFromLibrary(this.library.snapshot())
      await this.reloadFeatures()
    } catch (err) {
      console.warn('[dj] init failed', err)
    }

    this.analyzer = this.native.createAnalyzer(this.dbPath, 0)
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

    this.library.on('changed', (snap: LibrarySnapshot) => {
      void this.onLibraryChanged(snap)
    })
    this.library.on('progress', (p: ScanProgress) => {
      this.onScanProgress(p)
    })

    this.emitStatus()
  }

  /** Schedules background analysis to begin 10 s after the window is shown. */
  scheduleStart(): void {
    if (!this.native.available || this.started || this.closed) return
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = setTimeout(() => {
      this.startTimer = null
      this.started = true
      void this.enqueuePending()
    }, STARTUP_DELAY_MS)
  }

  private async onLibraryChanged(snap: LibrarySnapshot): Promise<void> {
    if (!this.native.available || this.closed) return
    await this.syncFromLibrary(snap)
    await this.reloadFeatures()
    this.emit('features', snap.tracks.length)
    this.emitStatus()
    if (this.started) {
      await this.enqueuePending()
    }
  }

  private onScanProgress(p: ScanProgress): void {
    if (!this.analyzer) return
    if (p.running && !this.scanPaused) {
      this.scanPaused = true
      this.analyzer.pause()
      this.emitStatus()
    } else if (!p.running && this.scanPaused) {
      this.scanPaused = false
      if (!this.userPaused) this.analyzer.resume()
      this.emitStatus()
    }
  }

  private async syncFromLibrary(snap: LibrarySnapshot): Promise<void> {
    if (this.syncing) {
      this.resyncNeeded = true
      return
    }
    this.syncing = true
    try {
      // Library servers analyse their own tracks.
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
        // Library stores mtime in ms; music.db stores seconds (matching tagger).
        fileMtime: t.mtime / 1000
      }))
      await this.native.syncTracks(this.dbPath, rows, snap.folders)
    } catch (err) {
      console.warn('[dj] syncTracks failed', err)
    } finally {
      this.syncing = false
      if (this.resyncNeeded && !this.closed) {
        this.resyncNeeded = false
        await this.syncFromLibrary(this.library.snapshot())
      }
    }
  }

  private async reloadFeatures(): Promise<void> {
    if (!this.native.available) return
    try {
      this.features = await this.native.loadFeatures(this.dbPath)
      this.featureByPath = new Map(this.features.map((f) => [f.path.replace(/\//g, '\\').toLowerCase(), f]))
    } catch (err) {
      console.warn('[dj] loadFeatures failed', err)
    }
  }

  private async enqueuePending(): Promise<void> {
    if (!this.native.available || !this.analyzer || this.closed) return
    try {
      const paths = new Set(await this.native.pendingAnalysis(this.dbPath))
      // Retry stale failures once per session without clearing successful analyses.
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

  /** Moves important tracks (current queue, seed album) to the front of the analysis queue. */
  prioritise(paths: string[]): void {
    if (!this.analyzer || paths.length === 0) return
    this.analyzer.prioritise(paths.filter(path => !this.skipped.has(path)))
  }

  /** Triggers analysis immediately; when `force` is true, clears cached features first. */
  async analyse(force = false): Promise<void> {
    if (!this.native.available || !this.analyzer || this.closed) return
    if (this.startTimer) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
    this.started = true
    this.userPaused = false
    if (force) {
      this.analyzer.cancel()
      await this.native.clearFeatures(this.dbPath)
      await this.reloadFeatures()
      this.emit('features', -1)
    }
    await this.syncFromLibrary(this.library.snapshot())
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
    if (this.startTimer) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
    this.analyzer?.cancel()
  }

  getFeatures(): NativeFeatureRow[] {
    return this.features
  }

  status(): DjStatus {
    const snap = this.library.snapshot()
    const local = snap.tracks.filter((t) => !isRemotePath(t.path))
    const total = local.length
    let analysed = 0
    const failedFiles: DjFailedFile[] = []

    for (const t of local) {
      const f = this.featureByPath.get(t.path.replace(/\//g, '\\').toLowerCase())
      if (!f) continue
      if (f.error) {
        failedFiles.push({ path: t.path, error: f.error })
      } else if (f.vector) {
        analysed++
      }
    }

    return {
      available: this.native.available,
      analysed,
      total,
      failed: failedFiles.length,
      running: this.running,
      paused: this.userPaused || this.scanPaused,
      current: this.current,
      failedFiles
    }
  }

  private emitStatus(): void {
    this.emit('status', this.status())
  }
}

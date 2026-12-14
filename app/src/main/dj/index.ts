// Main-process DJ service: owns the native addon, background analysis,
// in-memory catalogue (TF-IDF + Tag-SVD + whitened 40-D DSP), and IPC handlers.

import { join } from 'node:path'
import { mapTracks } from '@shared/dj/map'
import { ipcMain } from 'electron'
import { cleanTuning, type DjOptions, type DjRequest, type DjResult, type DjSeed, type DjStatus } from '@shared/dj'
import type { Library } from '../library'
import { DjAnalysis } from './analysis'
import { CATALOGUE_REBUILD_FRAC } from '@shared/dj/constants'
import { loadNativeDj, type NativeDj } from './native'
import { buildCatalogue, changeGenre, randomSeed, recommend, type DjCatalogue, type FeatureInput } from '@shared/dj/recommend'

const isString = (v: unknown): v is string => typeof v === 'string'
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)

function parseSeed(raw: unknown): DjSeed {
  if (!raw || typeof raw !== 'object') throw new Error('dj: invalid seed')
  const o = raw as Record<string, unknown>
  const kind = o['kind']
  if (kind !== 'queue' && kind !== 'track' && kind !== 'random' && kind !== 'genre') {
    throw new Error('dj: invalid seed kind')
  }
  if (!isStringArray(o['paths'])) throw new Error('dj: invalid seed paths')
  if (!isString(o['label'])) throw new Error('dj: invalid seed label')
  return { kind, paths: o['paths'], label: o['label'] }
}

function parseOptions(raw: unknown): DjOptions | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object') throw new Error('dj: invalid options')
  const o = raw as Record<string, unknown>
  const variety = typeof o['variety'] === 'number' && Number.isFinite(o['variety'])
    ? Math.max(0, Math.min(1, o['variety']))
    : 0.35
  const h = o['noRepeatHours']
  const noRepeatHours = h === 1 || h === 6 || h === 24 || h === 72 ? h : 6
  const g = o['genre']
  const genre = g === 'loose' || g === 'normal' || g === 'strict' ? g : 'normal'
  const recentGenreChanges = isStringArray(o['recentGenreChanges']) ? o['recentGenreChanges'] : []
  const tuning = o['tuning'] === undefined ? undefined : cleanTuning(o['tuning'])
  return { variety, noRepeatHours, genre, recentGenreChanges, tuning }
}

function parseRequest(raw: unknown): DjRequest {
  if (!raw || typeof raw !== 'object') throw new Error('dj: invalid request')
  const o = raw as Record<string, unknown>
  const seed = parseSeed(o['seed'])
  if (!isStringArray(o['recent'])) throw new Error('dj: invalid recent')
  if (!isStringArray(o['skipped'])) throw new Error('dj: invalid skipped')
  if (!isStringArray(o['exclude'])) throw new Error('dj: invalid exclude')
  const count = typeof o['count'] === 'number' && Number.isFinite(o['count'])
    ? Math.max(0, Math.min(50, Math.floor(o['count'])))
    : 3
  const options = parseOptions(o['options'])
  const transition = isStringArray(o['transition']) ? o['transition'].slice(0,10) : []
  return { seed, transition, recent: o['recent'], skipped: o['skipped'], exclude: o['exclude'], count, options }
}

export class DjService {
  private readonly native: NativeDj
  private readonly dbPath: string
  private readonly analysis: DjAnalysis
  private catalogue: DjCatalogue | null = null
  /** Features worked out by library servers for their tracks. */
  private remoteFeatures: FeatureInput[] = []
  private dirtyCount = 0
  private lastBuildAnalysed = 0
  private lastStatusEmit = 0
  private statusTimer: NodeJS.Timeout | null = null

  constructor(
    dataDir: string,
    private readonly library: Library,
    private readonly send: (channel: string, value: unknown) => void
  ) {
    this.native = loadNativeDj()
    this.dbPath = join(dataDir, 'music.db')
    this.analysis = new DjAnalysis(this.native, this.dbPath, this.library)
  }

  async init(): Promise<void> {
    await this.analysis.init()
    this.rebuildCatalogue()

    // Rebuild catalogue when library changes or > 5% of library gets newly analysed
    this.library.on('changed', () => {
      this.rebuildCatalogue()
    })
    this.analysis.on('features', (delta: number) => {
      const total = Math.max(1, this.library.snapshot().tracks.length)
      if (delta < 0) {
        this.rebuildCatalogue()
        return
      }
      this.dirtyCount += delta
      const crossedReady = this.lastBuildAnalysed / total < 0.20 && this.analysis.status().analysed / total >= 0.20
      if (!this.analysis.status().running || crossedReady || this.dirtyCount / total >= CATALOGUE_REBUILD_FRAC) {
        this.rebuildCatalogue()
      }
    })
    this.analysis.on('status', (st: DjStatus) => {
      this.pushStatusThrottled(st)
    })
  }

  setRemoteFeatures(features: FeatureInput[]): void {
    this.remoteFeatures = features
    this.rebuildCatalogue()
  }

  /** Called once the main window is shown to start background analysis after 10 s. */
  onWindowReady(): void {
    this.analysis.scheduleStart()
  }

  /** Prioritises tracks (e.g. current queue or seed album) in the background analyzer. */
  prioritise(paths: string[]): void {
    this.analysis.prioritise(paths)
  }

  shutdown(): void {
    if (this.statusTimer) {
      clearTimeout(this.statusTimer)
      this.statusTimer = null
    }
    this.analysis.cancel()
  }

  private pushStatusThrottled(st: DjStatus): void {
    const now = Date.now()
    const elapsed = now - this.lastStatusEmit
    if (elapsed >= 250 || !st.running) {
      this.lastStatusEmit = now
      if (this.statusTimer) {
        clearTimeout(this.statusTimer)
        this.statusTimer = null
      }
      this.send('dj:status', st)
      return
    }
    if (!this.statusTimer) {
      this.statusTimer = setTimeout(() => {
        this.statusTimer = null
        this.lastStatusEmit = Date.now()
        this.send('dj:status', this.analysis.status())
      }, 250 - elapsed)
    }
  }

  private rebuildCatalogue(): void {
    const snap = this.library.snapshot()
    const features = [...this.analysis.getFeatures(), ...this.remoteFeatures]
    this.catalogue = buildCatalogue(snap.tracks, features, this.native.available || this.remoteFeatures.length > 0)
    this.dirtyCount = 0
    this.lastBuildAnalysed = this.catalogue.analysedCount
  }

  private ensureCatalogue(): DjCatalogue {
    if (!this.catalogue) this.rebuildCatalogue()
    return this.catalogue!
  }

  private async recentHistory(hours: number): Promise<Set<string>> {
    if (!this.native.available) return new Set()
    const sinceSecs = Date.now() / 1000 - hours * 3600
    try {
      const list = await this.native.recentPlays(this.dbPath, sinceSecs)
      return new Set(list)
    } catch {
      return new Set()
    }
  }

  private expandSeedAlbumPaths(seedPaths: string[]): string[] {
    const snap = this.library.snapshot()
    const byPath = new Map(snap.tracks.map((t) => [t.path, t]))
    const albumIds = new Set<string>()
    for (const p of seedPaths) {
      const t = byPath.get(p)
      if (t) albumIds.add(t.albumId)
    }
    const out = new Set(seedPaths)
    for (const t of snap.tracks) {
      if (albumIds.has(t.albumId)) out.add(t.path)
    }
    return [...out]
  }

  registerIpc(
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => void = (ch, fn) =>
      ipcMain.handle(ch, (_e, ...args) => fn(...args))
  ): void {
    handle('dj:recommend', async (rawReq: unknown): Promise<DjResult> => {
      const req = parseRequest(rawReq)
      this.analysis.prioritise(this.expandSeedAlbumPaths(req.seed.paths))
      const hours = req.options?.noRepeatHours ?? 6
      const recentHistoryPaths = await this.recentHistory(hours)
      return recommend(req, {
        catalogue: this.ensureCatalogue(),
        recentHistoryPaths,
        plays: this.library.snapshot().plays
      })
    })

    handle('dj:change-genre', async (rawReq: unknown): Promise<DjResult> => {
      const req = parseRequest(rawReq)
      const hours = req.options?.noRepeatHours ?? 6
      const recentHistoryPaths = await this.recentHistory(hours)
      const res = changeGenre(req, {
        catalogue: this.ensureCatalogue(),
        recentHistoryPaths,
        plays: this.library.snapshot().plays
      })
      if (res.seed.paths.length > 0) {
        this.analysis.prioritise(this.expandSeedAlbumPaths(res.seed.paths))
      }
      return res
    })

    handle('dj:random-seed', async (): Promise<string | null> => {
      const recentHistoryPaths = await this.recentHistory(24)
      const picked = randomSeed({
        catalogue: this.ensureCatalogue(),
        recentHistoryPaths,
        plays: this.library.snapshot().plays
      })
      if (picked) this.analysis.prioritise(this.expandSeedAlbumPaths([picked]))
      return picked
    })

    handle(
      'dj:record-play',
      (path: unknown, source: unknown, skipped: unknown, seed?: unknown): void => {
        if (!isString(path) || path.length === 0) throw new Error('dj:record-play needs path')
        if (source !== 'dj' && source !== 'user') throw new Error('dj:record-play invalid source')
        const isSkipped = Boolean(skipped)
        const seedStr = isString(seed) ? seed : undefined
        if (this.native.available) {
          try {
            this.native.recordPlay(this.dbPath, path, source, isSkipped, seedStr)
          } catch (err) {
            console.warn('[dj] recordPlay failed', err)
          }
        }
      }
    )

    handle('dj:status', (): DjStatus => this.analysis.status())
    handle('dj:genre-map', () => {
      if (this.dirtyCount > 0) this.rebuildCatalogue()
      return mapTracks(this.ensureCatalogue())
    })

    handle('dj:analyse', async (force?: unknown): Promise<void> => {
      await this.analysis.analyse(Boolean(force))
    })

    handle('dj:pause-analysis', (): void => {
      this.analysis.pause()
    })

    handle('dj:resume-analysis', (): void => {
      this.analysis.resume()
    })
  }
}

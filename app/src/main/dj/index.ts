import { join } from 'node:path'
import { cleanTuning, type DjOptions, type DjRequest, type DjResult, type DjStatus } from '@shared/dj'
import { CATALOGUE_REBUILD_FRAC } from '@shared/dj/constants'
import { mapTracks } from '@shared/dj/map'
import { buildCatalogue, changeGenre, randomSeed, recommend, type DjCatalogue, type FeatureInput, type RecommendContext } from '@shared/dj/recommend'
import type { Library } from '../library'
import { DjAnalysis } from './analysis'
import { loadNativeDj } from './native'

const isString = (v: unknown): v is string => typeof v === 'string'
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)
const clamped = (v: unknown, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : fallback
const oneOf = <T>(v: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(v as T) ? (v as T) : fallback

function fields(raw: unknown, name: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') throw new Error(`dj: invalid ${name}`)
  return raw as Record<string, unknown>
}

function paths(o: Record<string, unknown>, name: string): string[] {
  const v = o[name]
  if (!isStringArray(v)) throw new Error(`dj: invalid ${name}`)
  return v
}

function parseOptions(raw: unknown): DjOptions | undefined {
  if (raw == null) return undefined
  const o = fields(raw, 'options')
  return {
    variety: clamped(o['variety'], 1, 0.35),
    noRepeatHours: oneOf(o['noRepeatHours'], [1, 6, 24, 72], 6),
    genre: oneOf(o['genre'], ['loose', 'normal', 'strict'] as const, 'normal'),
    recentGenreChanges: isStringArray(o['recentGenreChanges']) ? o['recentGenreChanges'] : [],
    tuning: o['tuning'] === undefined ? undefined : cleanTuning(o['tuning'])
  }
}

function parseRequest(raw: unknown): DjRequest {
  const o = fields(raw, 'request')
  const seed = fields(o['seed'], 'seed')
  const kind = oneOf(seed['kind'], ['queue', 'track', 'random', 'genre', null] as const, null)
  if (!kind) throw new Error('dj: invalid seed kind')
  if (!isString(seed['label'])) throw new Error('dj: invalid seed label')
  return {
    seed: { kind, paths: paths(seed, 'paths'), label: seed['label'] },
    transition: isStringArray(o['transition']) ? o['transition'].slice(0, 10) : [],
    recent: paths(o, 'recent'),
    skipped: paths(o, 'skipped'),
    exclude: paths(o, 'exclude'),
    count: Math.floor(clamped(o['count'], 50, 3)),
    options: parseOptions(o['options'])
  }
}

export class DjService {
  private readonly native = loadNativeDj()
  private readonly dbPath: string
  private readonly analysis: DjAnalysis
  private catalogue: DjCatalogue | null = null
  private remoteFeatures: FeatureInput[] = []
  private dirtyCount = 0
  private lastStatusEmit = 0
  private statusTimer: NodeJS.Timeout | undefined

  constructor(
    dataDir: string,
    private readonly library: Library,
    private readonly send: (channel: string, value: unknown) => void
  ) {
    this.dbPath = join(dataDir, 'music.db')
    this.analysis = new DjAnalysis(this.native, this.dbPath, library)
  }

  async init(): Promise<void> {
    this.analysis.on('status', () => this.pushStatus())
    this.analysis.on('features', (delta: number) => {
      this.dirtyCount += delta
      if (delta < 0 || !this.analysis.running) return this.invalidate()
      const total = Math.max(1, this.library.snapshot().tracks.length)
      const crossedReady = (this.catalogue?.analysedCount ?? 0) / total < 0.20 && this.analysis.status().analysed / total >= 0.20
      if (crossedReady || this.dirtyCount / total >= CATALOGUE_REBUILD_FRAC) this.invalidate()
    })
    if (!this.native.available) this.library.on('changed', () => this.invalidate())
    await this.analysis.init()
  }

  setRemoteFeatures(features: FeatureInput[]): void {
    this.remoteFeatures = features
    this.invalidate()
  }

  onWindowReady(): void {
    this.analysis.scheduleStart()
  }

  prioritise(paths: string[]): void {
    this.analysis.prioritise(paths)
  }

  shutdown(): void {
    clearTimeout(this.statusTimer)
    this.analysis.cancel()
  }

  private pushStatus(): void {
    clearTimeout(this.statusTimer)
    const wait = this.analysis.running ? this.lastStatusEmit + 250 - Date.now() : 0
    if (wait > 0) {
      this.statusTimer = setTimeout(() => this.pushStatus(), wait)
      return
    }
    this.lastStatusEmit = Date.now()
    this.send('dj:status', this.analysis.status())
  }

  private invalidate(): void {
    this.catalogue = null
    this.dirtyCount = 0
  }

  private rebuildCatalogue(): DjCatalogue {
    const features = [...this.analysis.getFeatures(), ...this.remoteFeatures]
    this.dirtyCount = 0
    return (this.catalogue = buildCatalogue(
      this.library.snapshot().tracks, features, this.native.available || this.remoteFeatures.length > 0
    ))
  }

  private async context(hours: number): Promise<RecommendContext> {
    const recent = await this.native.recentPlays(this.dbPath, Date.now() / 1000 - hours * 3600).catch(() => [])
    return {
      catalogue: this.catalogue ?? this.rebuildCatalogue(),
      recentHistoryPaths: new Set(recent),
      plays: this.library.snapshot().plays
    }
  }

  private prioritiseAlbums(seedPaths: string[]): void {
    const { tracks } = this.library.snapshot()
    const seeds = new Set(seedPaths)
    const albums = new Set(tracks.filter((t) => seeds.has(t.path)).map((t) => t.albumId))
    this.analysis.prioritise([...seeds, ...tracks.filter((t) => albums.has(t.albumId)).map((t) => t.path)])
  }

  registerIpc(handle: (channel: string, fn: (...args: unknown[]) => unknown) => void): void {
    handle('dj:recommend', async (raw: unknown): Promise<DjResult> => {
      const req = parseRequest(raw)
      this.prioritiseAlbums(req.seed.paths)
      return recommend(req, await this.context(req.options?.noRepeatHours ?? 6))
    })
    handle('dj:change-genre', async (raw: unknown): Promise<DjResult> => {
      const req = parseRequest(raw)
      const res = changeGenre(req, await this.context(req.options?.noRepeatHours ?? 6))
      this.prioritiseAlbums(res.seed.paths)
      return res
    })
    handle('dj:random-seed', async (): Promise<string | null> => {
      const picked = randomSeed(await this.context(24))
      if (picked) this.prioritiseAlbums([picked])
      return picked
    })
    handle('dj:record-play', (path: unknown, source: unknown, skipped: unknown, seed?: unknown): void => {
      if (!isString(path) || path.length === 0) throw new Error('dj:record-play needs path')
      if (source !== 'dj' && source !== 'user') throw new Error('dj:record-play invalid source')
      try {
        this.native.recordPlay(this.dbPath, path, source, Boolean(skipped), isString(seed) ? seed : undefined)
      } catch (err) {
        console.warn('[dj] recordPlay failed', err)
      }
    })
    handle('dj:status', (): DjStatus => this.analysis.status())
    handle('dj:genre-map', () => mapTracks(!this.catalogue || this.dirtyCount > 0 ? this.rebuildCatalogue() : this.catalogue))
    handle('dj:analyse', (force?: unknown) => this.analysis.analyse(Boolean(force)))
    handle('dj:pause-analysis', () => this.analysis.pause())
    handle('dj:resume-analysis', () => this.analysis.resume())
  }
}

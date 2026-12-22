import { EMA_HISTORY } from '@shared/dj/constants'
import type { DjOptions, DjPick, DjRequest, DjSeed, DjStatus } from '@shared/dj'
import type { PlayOrigin } from '@shared/handoff'
import { titleFromPath } from '@shared/meta'
import { bridge } from '../engine/bridge'
import { library } from './library.svelte'
import { player } from './player.svelte'
import { settings } from './settings.svelte'

const DJ_SESSION_KEY = 'muq.dj.v1'
const LOOKAHEAD = 3

interface SavedDjSession {
  seed: DjSeed | null
  picks: string[]
  reasons: Record<string, string[]>
  recent: string[]
  skipped: string[]
  recentGenreChanges: string[]
}

class Dj {
  status = $state<DjStatus | null>(null)
  seed = $state<DjSeed | null>(null)
  mode = $state<'full' | 'tags'>('full')
  picks = $state<Set<string>>(new Set())
  reasons = $state<Record<string, string[]>>({})
  notice = $state<string | null>(null)
  busy = $state(false)

  picking = $derived(this.picks.size > 0 || this.seed !== null)

  private recent: string[] = []
  private skipped: string[] = []
  private recentGenreChanges: string[] = []
  private sessionGen = 0
  private topUpPending = false
  private inflight = 0
  private tagsNoticeShown = false
  private noticeTimer: ReturnType<typeof setTimeout> | undefined

  private activePath: string | null = null
  private activePos = 0
  private activeDur = 0
  private activeWasDj = false
  private activeSession = -1
  private manualNavAt = 0

  start(): void {
    void bridge.dj.status().then((s) => (this.status = s))
    bridge.dj.onStatus((s) => (this.status = s))

    player.onQueueReplaced(() => this.clearSession())
    player.onManualNavigate(() => {
      this.manualNavAt = performance.now()
    })

    addEventListener('pagehide', () => this.saveSession())
    this.restoreSession()

    $effect.root(() => {
      $effect(() => {
        if (!library.loaded) return
        const valid = library.trackByPath
        const dead = new Set([...this.picks].filter((p) => !valid.has(p)))
        if (dead.size > 0) {
          this.picks = new Set([...this.picks].filter((p) => !dead.has(p)))
          this.reasons = Object.fromEntries(Object.entries(this.reasons).filter(([p]) => !dead.has(p)))
          player.removeUpcoming((p) => dead.has(p))
        }
        this.recent = this.recent.filter((p) => valid.has(p))
        this.skipped = this.skipped.filter((p) => valid.has(p))
      })

      $effect(() => {
        const s = player.status
        const idx = s.index
        const qLen = player.queue.length
        const armed = settings.dj
        const curSeed = this.seed

        if (s.path && s.path === this.activePath) {
          this.activePos = s.positionSecs
          this.activeDur = s.durationSecs
        }

        if (s.path !== this.activePath) {
          const prev = this.activePath
          if (prev) {
            const recentManual = performance.now() - this.manualNavAt < 2500
            const skipped =
              recentManual &&
              this.activePos < 30 &&
              (this.activeDur <= 0 || this.activePos / this.activeDur < 0.4)
            this.onTrackEnded(prev, this.activeWasDj, skipped)
          }

          this.activePath = s.path
          this.activePos = s.positionSecs
          this.activeDur = s.durationSecs
          this.activeSession = this.sessionGen
          this.activeWasDj = s.path !== null && (this.picks.has(s.path) || !!this.reasons[s.path])

          if (s.path && this.picks.has(s.path)) {
            const next = new Set(this.picks)
            next.delete(s.path)
            this.picks = next
          }
        }

        if (armed && !curSeed && idx >= 0 && qLen > 0 && idx === qLen - 1 && !this.topUpPending) {
          const seedPaths = player.queueSource.length > 0 ? [...player.queueSource] : [...player.queue]
          this.seed = { kind: 'queue', paths: seedPaths, label: this.labelForQueue(seedPaths) }
          this.tagsNoticeShown = false
          void this.topUp()
          return
        }

        if (armed && curSeed && idx >= 0 && !this.topUpPending) {
          const upcoming = player.queue.slice(idx + 1)
          const upcomingDj = upcoming.filter((p) => this.picks.has(p)).length
          if (upcomingDj < LOOKAHEAD) void this.topUp(LOOKAHEAD - upcomingDj)
        }
      })
    })
  }

  private onTrackEnded(path: string, wasDj: boolean, skipped: boolean): void {
    bridge.dj.recordPlay(path, wasDj ? 'dj' : 'user', skipped, this.seed?.label)
    if (!this.seed || this.activeSession !== this.sessionGen) return
    if (skipped) {
      this.skipped = [path, ...this.skipped.filter((p) => p !== path)].slice(0, 10)
    } else if (wasDj && !this.seed.paths.includes(path)) {
      this.recent = [path, ...this.recent].slice(0, EMA_HISTORY)
    }
  }

  private labelForQueue(paths: string[]): string {
    if (paths.length === 0) return 'Queue'
    const first = library.trackByPath.get(paths[0])
    if (paths.length === 1) return this.labelForTrack(paths[0])

    if (first?.albumId) {
      const sameAlbum = paths.every((p) => library.trackByPath.get(p)?.albumId === first.albumId)
      if (sameAlbum) {
        const album = library.albumById.get(first.albumId)
        if (album) return album.title
        if (first.album) return first.album
      }
    }
    const pathSet = new Set(paths)
    const matchingPlaylist = library.playlists.find(
      (pl) => pl.paths.length > 0 && pl.paths.length === paths.length && pl.paths.every((p) => pathSet.has(p))
    )
    return matchingPlaylist?.name ?? this.labelForTrack(paths[0])
  }

  private labelForTrack(path: string): string {
    return library.trackByPath.get(path)?.title ?? titleFromPath(path)
  }

  private options(): DjOptions {
    return {
      variety: settings.djVariety,
      tuning: $state.snapshot(settings.djTuning),
      noRepeatHours: settings.djNoRepeatHours,
      genre: settings.djGenre,
      recentGenreChanges: [...this.recentGenreChanges]
    }
  }

  private showNotice(text: string): void {
    this.notice = text
    clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => (this.notice = null), 4000)
  }

  private maybeShowTagsNotice(mode: 'full' | 'tags'): void {
    this.mode = mode
    if (mode !== 'tags' || this.tagsNoticeShown) return
    this.tagsNoticeShown = true
    const st = this.status
    const pct = st?.total ? ` (${Math.round((st.analysed / st.total) * 100)} %)` : ''
    this.showNotice('DJ is using tags only ' + (st?.available === false ? '(analysis module not installed)' : `until the library is analysed${pct}`))
  }

  private track(change: number): void {
    this.inflight += change
    this.busy = this.inflight > 0
  }

  private clearSession(): void {
    this.sessionGen++
    this.seed = null
    this.picks = new Set()
    this.reasons = {}
    this.recent = []
    this.skipped = []
    this.recentGenreChanges = []
    this.tagsNoticeShown = false
    this.topUpPending = false
  }

  private saveSession(): void {
    if (!this.seed && this.picks.size === 0) {
      localStorage.removeItem(DJ_SESSION_KEY)
      return
    }
    const data: SavedDjSession = {
      seed: this.seed,
      picks: [...this.picks],
      reasons: this.reasons,
      recent: this.recent,
      skipped: this.skipped,
      recentGenreChanges: this.recentGenreChanges
    }
    try {
      localStorage.setItem(DJ_SESSION_KEY, JSON.stringify(data))
    } catch {
    }
  }

  private restoreSession(): void {
    let saved: SavedDjSession | null = null
    try {
      saved = JSON.parse(localStorage.getItem(DJ_SESSION_KEY) ?? 'null') as SavedDjSession | null
    } catch {
      return
    }
    if (!saved?.seed || player.queue.length === 0) return
    const queued = new Set(player.queue)
    this.seed = saved.seed
    this.picks = new Set((saved.picks ?? []).filter((p) => queued.has(p)))
    this.reasons = saved.reasons ?? {}
    this.recent = (saved.recent ?? []).filter(p => !!this.reasons[p] && !saved.seed!.paths.includes(p)).slice(0, EMA_HISTORY)
    this.skipped = saved.skipped ?? []
    this.recentGenreChanges = saved.recentGenreChanges ?? []
  }

  private async topUp(count = LOOKAHEAD, replaceUpcoming = false): Promise<void> {
    const curSeed = this.seed
    if (!curSeed || count <= 0) return
    this.topUpPending = true
    this.track(1)
    const gen = this.sessionGen

    try {
      const req: DjRequest = {
        seed: curSeed,
        transition: this.picks.size && !replaceUpcoming
          ? player.queue.slice(Math.max(0,player.status.index)).slice(-10).reverse()
          : curSeed.paths.slice(-1),
        recent: [...this.recent],
        skipped: [...this.skipped],
        exclude: replaceUpcoming ? player.queue.slice(0, Math.max(0, player.status.index + 1)) : [...player.queue],
        count,
        options: this.options()
      }
      const res = await bridge.dj.recommend($state.snapshot(req))
      if (gen !== this.sessionGen || !settings.dj) return

      this.maybeShowTagsNotice(res.mode)

      if (res.picks.length === 0) {
        if (this.picks.size === 0) {
          this.showNotice('DJ ran out of songs to pick')
          this.clearSession()
        }
        return
      }

      this.accept(res.picks, replaceUpcoming)
    } finally {
      if (gen === this.sessionGen) this.topUpPending = false
      this.track(-1)
    }
  }

  private accept(picks: DjPick[], replace: boolean): void {
    const paths = picks.map((p) => p.path)
    const reasons = Object.fromEntries(picks.map((p) => [p.path, p.reasons]))
    this.picks = new Set(replace ? paths : [...this.picks, ...paths])
    this.reasons = replace ? reasons : { ...this.reasons, ...reasons }
    if (replace) player.replaceUpcoming(paths)
    else player.enqueue(paths)
  }

  private begin(kind: DjSeed['kind'], path: string, label = this.labelForTrack(path)): void {
    this.clearSession()
    settings.dj = true
    this.seed = { kind, paths: [path], label }
  }

  toggle(): void {
    settings.dj = !settings.dj
    if (settings.dj) return
    const { picks } = this
    if (picks.size > 0) player.removeUpcoming((p) => picks.has(p))
    this.clearSession()
  }

  async startFromCurrent(): Promise<void> {
    const cur = player.status.path
    if (!cur) return
    this.begin('track', cur)
    await this.topUp(LOOKAHEAD, true)
  }

  async startRandom(): Promise<void> {
    this.track(1)
    try {
      const path = await bridge.dj.randomSeed()
      if (!path) {
        this.showNotice('No songs in library to start DJ')
        return
      }
      this.begin('random', path, `Random: ${this.labelForTrack(path)}`)
      player.playPaths([path], 0, false, false)
      await this.topUp(LOOKAHEAD, false)
    } finally {
      this.track(-1)
    }
  }

  async startFrom(path: string): Promise<void> {
    this.begin('track', path)
    player.playPaths([path], 0, false, false)
    await this.topUp(LOOKAHEAD, false)
  }

  startFromCollection(paths: string[], origin: PlayOrigin | null = null): void {
    if (paths.length === 0) return
    settings.dj = true
    player.playPaths(paths, 0, false, true, origin)
  }

  async changeGenre(): Promise<void> {
    if (!this.seed) return
    const gen = ++this.sessionGen
    this.topUpPending = true
    this.track(1)

    try {
      const curIdx = Math.max(0, player.status.index)
      const playedAndCurrent = player.queue.slice(0, curIdx + 1)
      const req: DjRequest = {
        seed: this.seed,
        recent: [...this.recent],
        skipped: [...this.skipped],
        exclude: playedAndCurrent,
        count: LOOKAHEAD,
        options: this.options()
      }
      const res = await bridge.dj.changeGenre($state.snapshot(req))
      if (gen !== this.sessionGen || !settings.dj) return

      this.maybeShowTagsNotice(res.mode)

      if (res.picks.length === 0) {
        this.showNotice('No other genre found to switch to')
        return
      }

      this.seed = res.seed
      this.recent = []
      this.recentGenreChanges = [res.seed.label.toLowerCase(), ...this.recentGenreChanges].slice(0, 2)

      this.accept(res.picks, true)
      this.showNotice(`DJ switched to ${res.seed.label}`)
    } finally {
      if (gen === this.sessionGen) this.topUpPending = false
      this.track(-1)
    }
  }

  pauseAnalysis(): void {
    bridge.dj.pauseAnalysis()
  }

  resumeAnalysis(): void {
    bridge.dj.resumeAnalysis()
  }

  async reanalyse(force = true): Promise<void> {
    await bridge.dj.analyse(force)
  }
}

export const dj = new Dj()

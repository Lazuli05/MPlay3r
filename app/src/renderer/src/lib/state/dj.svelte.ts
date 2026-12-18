// The DJ session in the UI: single owner of DJ behaviour in the renderer.
// Never calls bridge queue commands directly — always goes through `player`.

import { EMA_HISTORY } from '@shared/dj/constants'
import type { DjOptions, DjRequest, DjSeed, DjStatus } from '@shared/dj'
import type { PlayOrigin } from '@shared/handoff'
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
  /** Paths the DJ put in the queue that haven't played yet. */
  picks = $state<Set<string>>(new Set())
  reasons = $state<Record<string, string[]>>({})
  /** Short-lived one-line notice shown in the console area (4 s). */
  notice = $state<string | null>(null)
  busy = $state(false)

  picking = $derived(this.picks.size > 0 || this.seed !== null)

  private recent: string[] = []
  private skipped: string[] = []
  private recentGenreChanges: string[] = []
  private sessionGen = 0
  private topUpPending = false
  /** Requests to the DJ still in flight; busy while any are. A count, not a flag,
   *  so a request that outlives its session can't leave busy stuck on. */
  private inflight = 0
  private tagsNoticeShown = false
  private noticeTimer: ReturnType<typeof setTimeout> | null = null

  // Track-change & skip detection state
  private activePath: string | null = null
  private activePos = 0
  private activeDur = 0
  private activeWasDj = false
  private activeSession = -1
  private manualNavAt = 0

  start(): void {
    void bridge.dj.status().then((s) => (this.status = s))
    bridge.dj.onStatus((s) => (this.status = s))

    // User replacing the queue ends the DJ session; toggle stays as-is (returns to armed).
    player.onQueueReplaced(() => this.clearSession())
    player.onManualNavigate(() => {
      this.manualNavAt = performance.now()
    })

    addEventListener('pagehide', () => this.saveSession())
    this.restoreSession()

    // Reactive watcher for track transitions, skip detection, armed->picking, and lookahead.
    $effect.root(() => {
      // Drop any deleted library tracks from pending DJ picks, reasons and history.
      $effect(() => {
        if (!library.loaded) return
        const valid = library.trackByPath
        if (this.picks.size > 0) {
          const dead = [...this.picks].filter((p) => !valid.has(p))
          if (dead.length > 0) {
            const deadSet = new Set(dead)
            const nextPicks = new Set([...this.picks].filter((p) => !deadSet.has(p)))
            const nextReasons = { ...this.reasons }
            for (const p of dead) delete nextReasons[p]
            this.picks = nextPicks
            this.reasons = nextReasons
            player.removeUpcoming((p) => deadSet.has(p))
          }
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

        // Update running position/duration for active track
        if (s.path && s.path === this.activePath) {
          this.activePos = s.positionSecs
          this.activeDur = s.durationSecs
        }

        // Detect track change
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

          // Prune played track from unplayed picks set
          if (s.path && this.picks.has(s.path)) {
            const next = new Set(this.picks)
            next.delete(s.path)
            this.picks = next
          }
        }

        // Armed -> Picking when the last queue track starts playing
        if (armed && !curSeed && idx >= 0 && qLen > 0 && idx === qLen - 1 && !this.topUpPending) {
          const seedPaths = player.queueSource.length > 0 ? [...player.queueSource] : [...player.queue]
          this.seed = {
            kind: 'queue',
            paths: seedPaths,
            label: this.labelForQueue(seedPaths)
          }
          this.tagsNoticeShown = false
          void this.topUp()
          return
        }

        // Keep 3 DJ picks queued ahead while picking
        if (armed && curSeed && idx >= 0 && !this.topUpPending) {
          const upcoming = player.queue.slice(idx + 1)
          let upcomingDj = 0
          for (const p of upcoming) {
            if (this.picks.has(p)) upcomingDj++
          }
          if (upcomingDj < LOOKAHEAD) {
            void this.topUp(LOOKAHEAD - upcomingDj)
          }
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
    if (paths.length === 1) return first?.title ?? this.basename(paths[0])

    // Check if all tracks share one album
    if (first?.albumId) {
      const sameAlbum = paths.every((p) => library.trackByPath.get(p)?.albumId === first.albumId)
      if (sameAlbum) {
        const album = library.albumById.get(first.albumId)
        if (album) return album.title
        if (first.album) return first.album
      }
    }
    // Check if queue matches a playlist
    const pathSet = new Set(paths)
    const matchingPlaylist = library.playlists.find(
      (pl) => pl.paths.length > 0 && pl.paths.length === paths.length && pl.paths.every((p) => pathSet.has(p))
    )
    if (matchingPlaylist) return matchingPlaylist.name
    return first?.title ?? this.basename(paths[0])
  }

  private labelForTrack(path: string): string {
    return library.trackByPath.get(path)?.title ?? this.basename(path)
  }

  private basename(path: string): string {
    return (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, '')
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
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => {
      this.notice = null
      this.noticeTimer = null
    }, 4000)
  }

  private maybeShowTagsNotice(mode: 'full' | 'tags'): void {
    this.mode = mode
    if (mode !== 'tags' || this.tagsNoticeShown) return
    this.tagsNoticeShown = true
    const st = this.status
    if (st && !st.available) {
      this.showNotice('DJ is using tags only (analysis module not installed)')
    } else if (st && st.total > 0) {
      const pct = Math.round((st.analysed / st.total) * 100)
      this.showNotice(`DJ is using tags only until the library is analysed (${pct} %)`)
    } else {
      this.showNotice('DJ is using tags only until the library is analysed')
    }
  }

  private begin(): void {
    this.inflight++
    this.busy = true
  }

  private end(): void {
    this.inflight = Math.max(0, this.inflight - 1)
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
      // ignore storage quota errors
    }
  }

  private restoreSession(): void {
    let saved: SavedDjSession | null = null
    try {
      saved = JSON.parse(localStorage.getItem(DJ_SESSION_KEY) ?? 'null') as SavedDjSession | null
    } catch {
      return
    }
    if (!saved || !saved.seed) return
    const queueSet = new Set(player.queue)
    const validPicks = (saved.picks ?? []).filter((p) => queueSet.has(p))
    if (player.queue.length === 0) return

    this.seed = saved.seed
    this.picks = new Set(validPicks)
    this.reasons = saved.reasons ?? {}
    this.recent = (saved.recent ?? []).filter(p => !!this.reasons[p] && !saved.seed!.paths.includes(p)).slice(0, EMA_HISTORY)
    this.skipped = saved.skipped ?? []
    this.recentGenreChanges = saved.recentGenreChanges ?? []
  }

  private async topUp(count = LOOKAHEAD, replaceUpcoming = false): Promise<void> {
    const curSeed = this.seed
    if (!curSeed || count <= 0) return
    this.topUpPending = true
    this.begin()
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
      // Plain copies: live $state proxies can't be cloned across IPC.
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

      const paths = res.picks.map((p) => p.path)
      const nextPicks = replaceUpcoming ? new Set<string>(paths) : new Set<string>([...this.picks, ...paths])
      const nextReasons = replaceUpcoming ? {} : { ...this.reasons }
      for (const p of res.picks) nextReasons[p.path] = p.reasons

      this.picks = nextPicks
      this.reasons = nextReasons
      if (replaceUpcoming) {
        player.replaceUpcoming(paths)
      } else {
        player.enqueue(paths)
      }
    } finally {
      if (gen === this.sessionGen) this.topUpPending = false
      this.end()
    }
  }

  // ---- User Actions ----

  /** Toggle DJ on/off. Turning off removes only not-yet-played DJ picks. */
  toggle(): void {
    if (settings.dj) {
      const toRemove = new Set(this.picks)
      settings.dj = false
      if (toRemove.size > 0) {
        player.removeUpcoming((p) => toRemove.has(p))
      }
      this.clearSession()
    } else {
      settings.dj = true
    }
  }

  /** Play icon on DJ pill: keeps current song playing, replaces everything after with DJ picks. */
  async startFromCurrent(): Promise<void> {
    const cur = player.status.path
    if (!cur) return
    this.clearSession()
    settings.dj = true
    this.seed = {
      kind: 'track',
      paths: [cur],
      label: this.labelForTrack(cur)
    }
    await this.topUp(LOOKAHEAD, true)
  }

  /** Shuffle icon on DJ pill: picks a random track, plays it now, and builds DJ queue off it. */
  async startRandom(): Promise<void> {
    this.begin()
    try {
      const path = await bridge.dj.randomSeed()
      if (!path) {
        this.showNotice('No songs in library to start DJ')
        return
      }
      this.clearSession()
      settings.dj = true
      const title = this.labelForTrack(path)
      this.seed = {
        kind: 'random',
        paths: [path],
        label: `Random: ${title}`
      }
      player.playPaths([path], 0, false, false)
      await this.topUp(LOOKAHEAD, false)
    } finally {
      this.end()
    }
  }

  /** Right-click track -> "Start DJ here": plays track now and builds DJ queue off it. */
  async startFrom(path: string): Promise<void> {
    this.clearSession()
    settings.dj = true
    this.seed = {
      kind: 'track',
      paths: [path],
      label: this.labelForTrack(path)
    }
    player.playPaths([path], 0, false, false)
    await this.topUp(LOOKAHEAD, false)
  }

  /** Context menu on album/playlist: plays it and arms DJ to continue when it ends. */
  startFromCollection(paths: string[], origin: PlayOrigin | null = null): void {
    if (paths.length === 0) return
    settings.dj = true
    player.playPaths(paths, 0, false, true, origin)
  }

  /** Change genre icon (only while picking): discards upcoming DJ picks and jumps to another tag. */
  async changeGenre(): Promise<void> {
    if (!this.seed) return
    const gen = ++this.sessionGen
    this.topUpPending = true
    this.begin()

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

      const paths = res.picks.map((p) => p.path)
      const nextReasons: Record<string, string[]> = {}
      for (const p of res.picks) nextReasons[p.path] = p.reasons

      this.picks = new Set(paths)
      this.reasons = nextReasons
      // Keep any user-queued tracks untouched? Spec §1.1: "Throws away the upcoming DJ picks, jumps to a different genre"
      player.replaceUpcoming(paths)
      this.showNotice(`DJ switched to ${res.seed.label}`)
    } finally {
      if (gen === this.sessionGen) this.topUpPending = false
      this.end()
    }
  }

  // ---- Analysis Controls ----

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

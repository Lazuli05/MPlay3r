// Everything the modules read about playback: engine status, the current
// track's tags, album colours, spectrum and beat levels.

import { SPECTRUM_BANDS, type EngineInfo, type EngineStatus } from '@shared/engine'
import type { PlayOrigin } from '@shared/handoff'
import type { TrackMeta } from '@shared/meta'
import { bridge } from '../engine/bridge'
import { initialHandoff, takeAppHandoff } from '../engine/handoff'
import { NEUTRAL, paletteFromImage, type Palette } from './palette'
import { settings } from './settings.svelte'

/** Where the last session left off, saved when the app closes. */
const SESSION_KEY = 'muq.session.v1'
interface Session {
  queue: string[]
  source: string[]
  index: number
  positionSecs: number
  origin?: PlayOrigin | null
}

const IDLE: EngineStatus = {
  state: 'stopped', index: -1, path: null, positionSecs: 0, durationSecs: 0,
  volume: 1, format: null, output: null, error: null
}

/**
 * The beat meters' ranges as sub-bands of the engine's 64 log-spaced bands
 * (30 Hz to 16 kHz, about 10% apart). Low: about 30 to 220 Hz, in five
 * steps. High: about 220 Hz to 7 kHz, in four.
 */
const subBands = (from: number, to: number, step: number): Array<[number, number]> => {
  const out: Array<[number, number]> = []
  for (let a = from; a < to; a += step) out.push([a, Math.min(to, a + step)])
  return out
}
const BEAT_LOW = subBands(0, 20, 4)
const BEAT_HIGH = subBands(20, 52, 8)
/** How many of its usual wobbles a band must jump by to count as a hit. */
const BEAT_THRESHOLD = 1.5

class Player {
  info = $state<EngineInfo | null>(null)
  // Status arrives as complete snapshots, including frequent position updates.
  status = $state.raw<EngineStatus>(IDLE)
  meta = $state<TrackMeta | null>(null)
  palette = $state<Palette>(NEUTRAL)
  queue = $state<string[]>([])
  /** Which album, playlist, daylist, or artist started the current queue. */
  origin = $state<PlayOrigin | null>(null)
  /** Spectrum bands 0..1. Not reactive on purpose: canvases read them each frame. */
  bands: Float32Array = new Float32Array(SPECTRUM_BANDS)
  /** Beat levels 0..1, decaying after each hit. Not reactive; read per frame.
   *  `kick` is the low meter (sub bass to low toms), `snare` the high one
   *  (snare body to hats). */
  kick = 0
  snare = 0
  /** Where in its range each meter's last hit was, 0 (lowest) to 1 (highest). */
  kickTone = 0.3
  snareTone = 0.3

  playing = $derived(this.status.state === 'playing')
  hasTrack = $derived(this.status.path !== null)
  /** Compact source label, e.g. "FLAC" or "MP3 320 kbps". */
  quality = $derived.by(() => {
    const fmt = this.status.format
    if (!fmt) return ''
    const codec = fmt.codec.toUpperCase()
    if (!['MP3', 'FLAC'].includes(codec) || this.meta?.path !== this.status.path) return codec
    const kbps = this.meta?.bitrateKbps
    return kbps && kbps > 0 ? `${codec} ${kbps} kbps` : codec
  })

  /** The queue in the order it was given, for turning shuffle back off. */
  private source: string[] = []
  private metaFor: string | null = null
  /** A saved position to seek to once the restored track has loaded. */
  private resumeAt: { path: string; secs: number } | null = null
  /** Running average and usual deviation per sub-band, low and high meters. */
  private lowAvg = { avg: new Float32Array(BEAT_LOW.length), dev: new Float32Array(BEAT_LOW.length) }
  private highAvg = { avg: new Float32Array(BEAT_HIGH.length), dev: new Float32Array(BEAT_HIGH.length) }
  private lastBeatTime = 0
  private queueReplacedListeners = new Set<() => void>()
  private manualNavListeners = new Set<() => void>()

  /** Original queue tracks in given order (read-only view for DJ seeding). */
  get queueSource(): readonly string[] {
    return this.source
  }

  /** Fires whenever the user replaces the queue (playPaths); DJ uses this to end its session. */
  onQueueReplaced(listener: () => void): () => void {
    this.queueReplacedListeners.add(listener)
    return () => this.queueReplacedListeners.delete(listener)
  }

  /** Fires when the user explicitly skips/jumps tracks via controls. */
  onManualNavigate(listener: () => void): () => void {
    this.manualNavListeners.add(listener)
    return () => this.manualNavListeners.delete(listener)
  }

  start(): void {
    void bridge.info().then((i) => (this.info = i))
    bridge.setVolume(settings.volume)
    bridge.onStatus((s) => {
      // Idle heartbeats repeat the same status: don't re-render the UI for them.
      if (s.state !== 'playing' && this.status.state !== 'playing' && sameStatus(this.status, s)) return
      this.status = s
      if (this.resumeAt && s.path === this.resumeAt.path && s.durationSecs > 0) {
        bridge.seek(this.resumeAt.secs)
        this.resumeAt = null
      }
      if (s.path !== this.metaFor) void this.loadMeta(s.path)
    })
    bridge.onSpectrum((b) => {
      this.bands = b
      this.detectBeat(b)
    })
    // Saved as the window closes; localStorage writes are synchronous, so it
    // lands before the page goes away.
    addEventListener('pagehide', () => this.saveSession())
    // When opened via browser handoff, adopt the live engine's queue without
    // resetting or pausing playback.
    if (initialHandoff && initialHandoff.queue.length > 0) {
      this.adoptHandoff(initialHandoff.queue, initialHandoff.source, initialHandoff.origin ?? null)
      return
    }
    if (bridge.host?.mode === 'app') {
      // Check asynchronously whether we just reopened from the browser tab;
      // if so, adopt its live queue instead of pausing/overwriting the engine.
      void takeAppHandoff(() => bridge.host!.takeHandoff()).then((h) => {
        if (h) {
          this.adoptHandoff(h.queue, h.source, h.origin ?? null)
          return
        }
        this.restoreSession()
      })
      return
    }
    if (bridge.host?.mode === 'browser') return
    if (this.restoreSession()) return
    if (bridge.demo) {
      bridge.setQueue([], 0)
      void bridge.openAudio().then((paths) => {
        this.queue = paths
        this.source = [...paths]
      })
    }
  }

  /** Adopts an active queue from an app <-> browser handoff without touching the engine. */
  adoptHandoff(queue: string[], source: string[], origin: PlayOrigin | null = null): void {
    this.queue = [...queue]
    this.source = source.length > 0 ? [...source] : [...queue]
    this.origin = origin
  }

  private saveSession(): void {
    const i = this.status.index
    if (i < 0 || this.queue.length === 0) {
      localStorage.removeItem(SESSION_KEY)
      return
    }
    const session: Session = {
      queue: this.queue,
      source: this.source,
      index: i,
      positionSecs: this.status.positionSecs,
      origin: this.origin
    }
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    } catch {
      // Storage full or unavailable: start fresh next time.
    }
  }

  /** Opens the last session's queue on its track, paused where it stopped. */
  private restoreSession(): boolean {
    let session: Session
    try {
      session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session
    } catch {
      return false
    }
    if (!session || !Array.isArray(session.queue) || session.queue.length === 0) return false
    const at = Math.max(0, Math.min(session.index, session.queue.length - 1))
    this.queue = session.queue
    this.source = Array.isArray(session.source) ? session.source : [...session.queue]
    this.origin = session.origin ?? null
    bridge.pause()
    bridge.setQueue(session.queue, at)
    if (session.positionSecs > 1) this.resumeAt = { path: session.queue[at], secs: session.positionSecs }
    return true
  }

  private async loadMeta(path: string | null): Promise<void> {
    this.metaFor = path
    if (!path) {
      this.meta = null
      this.palette = NEUTRAL
      return
    }
    const meta = await bridge.meta(path)
    if (this.metaFor !== path) return
    const sameCover = this.meta?.cover === meta.cover
    this.meta = meta
    if (sameCover) return
    const palette = await paletteFromImage(meta.cover)
    if (this.meta?.cover === meta.cover) this.palette = palette
  }

  /**
   * Onset detection: a sub-band is "hit" when it jumps above its own running
   * average. Each meter listens to a range of sub-bands and shows its
   * strongest hit, so an 808 or a tom moves the low meter as well as a kick,
   * and claps and hats move the high one as well as a snare. Where in the
   * range the hit was goes to kickTone / snareTone, which tint the meters.
   */
  private detectBeat(b: Float32Array): void {
    // Keep the original 60 Hz response across different spectrum update rates.
    const now = performance.now()
    const steps = this.lastBeatTime ? Math.max(0.25, Math.min(4, (now - this.lastBeatTime) * 0.06)) : 1
    this.lastBeatTime = now
    const blend = 1 - Math.pow(0.92, steps)
    const decay = Math.pow(0.86, steps)
    const low = onsets(b, BEAT_LOW, this.lowAvg, blend, 6)
    const high = onsets(b, BEAT_HIGH, this.highAvg, blend, 7)
    const kick = this.kick * decay
    const snare = this.snare * decay
    // A new hit sets the tone; the tail of an old one keeps its own.
    if (low.hit > kick) this.kickTone += (low.tone - this.kickTone) * Math.min(1, low.hit * 2)
    if (high.hit > snare) this.snareTone += (high.tone - this.snareTone) * Math.min(1, high.hit * 2)
    this.kick = Math.min(1, Math.max(kick, low.hit))
    this.snare = Math.min(1, Math.max(snare, high.hit))
  }

  async open(): Promise<void> {
    const picked = await bridge.openAudio()
    if (picked.length > 0) this.playPaths(picked, 0)
  }

  /**
   * Replaces the queue and plays from `start`. With shuffle on (and
   * `allowShuffle`), the start track plays first and the rest are mixed.
   */
  playPaths(paths: string[], start = 0, allowShuffle = true, notifyReplace = true, origin: PlayOrigin | null = null): void {
    if (paths.length === 0) return
    let order = paths
    let at = Math.max(0, Math.min(start, paths.length - 1))
    if (settings.shuffle && allowShuffle) {
      order = [paths[at], ...shuffled(paths.filter((_, i) => i !== at))]
      at = 0
    }
    this.source = [...paths]
    this.queue = order
    this.origin = origin
    bridge.setQueue(order, at)
    bridge.play()
    if (notifyReplace) this.queueReplacedListeners.forEach((l) => l())
  }

  /** Replaces everything after the current track without interrupting playback. */
  replaceUpcoming(paths: string[]): void {
    const i = this.status.index
    if (i < 0 || !this.hasTrack) {
      if (paths.length > 0) this.playPaths(paths, 0, false, false)
      return
    }
    const head = this.queue.slice(0, i + 1)
    this.queue = [...head, ...paths]
    this.source = [...head, ...paths]
    bridge.setUpcoming(paths)
  }

  /** Removes matching upcoming tracks after the current one, leaving everything else intact. */
  removeUpcoming(predicate: (path: string) => boolean): void {
    const i = this.status.index
    if (i < 0 || i >= this.queue.length - 1) return
    const head = this.queue.slice(0, i + 1)
    const rest = this.queue.slice(i + 1).filter((p) => !predicate(p))
    this.queue = [...head, ...rest]
    this.source = this.source.filter((p) => head.includes(p) || !predicate(p))
    bridge.setUpcoming(rest)
  }

  /** Removes a single entry at index `at` from the queue. */
  removeAt(at: number): void {
    if (at < 0 || at >= this.queue.length) return
    const cur = this.status.index
    const removed = this.queue[at]
    const nextSource = [...this.source]
    const si = nextSource.indexOf(removed)
    if (si >= 0) nextSource.splice(si, 1)

    // Upcoming track: update the upcoming list in place without interrupting playback.
    if (cur >= 0 && at > cur) {
      const head = this.queue.slice(0, cur + 1)
      const rest = this.queue.slice(cur + 1).filter((_, k) => cur + 1 + k !== at)
      this.queue = [...head, ...rest]
      this.source = nextSource
      bridge.setUpcoming(rest)
      return
    }

    const nextQueue = this.queue.filter((_, k) => k !== at)
    this.queue = nextQueue
    this.source = nextSource
    if (nextQueue.length === 0) {
      this.origin = null
      bridge.stop()
      bridge.setQueue([], 0)
      return
    }
    const wasPlaying = this.playing
    if (at < cur) {
      // Played track removed: shift current index back by 1 and keep current position.
      const pos = this.status.positionSecs
      const nextIdx = cur - 1
      if (pos > 0.25) this.resumeAt = { path: nextQueue[nextIdx], secs: pos }
      bridge.setQueue(nextQueue, nextIdx)
    } else {
      // Current track removed: move to the next track (or the new last track).
      const nextIdx = Math.min(Math.max(0, cur), nextQueue.length - 1)
      bridge.setQueue(nextQueue, nextIdx)
    }
    if (wasPlaying) bridge.play()
    else bridge.pause()
  }

  /** Puts tracks straight after the current one. */
  playNext(paths: string[]): void {
    this.insertUpcoming(paths, true)
  }

  /** Adds tracks to the end of the queue. */
  enqueue(paths: string[]): void {
    this.insertUpcoming(paths, false)
  }

  private insertUpcoming(paths: string[], first: boolean): void {
    if (paths.length === 0) return
    const i = this.status.index
    if (i < 0 || !this.hasTrack) {
      this.playPaths(paths, 0)
      return
    }
    const rest = this.queue.slice(i + 1)
    const upcoming = first ? [...paths, ...rest] : [...rest, ...paths]
    this.queue = [...this.queue.slice(0, i + 1), ...upcoming]
    this.source = [...this.source, ...paths]
    bridge.setUpcoming(upcoming)
  }

  toggle(): void { bridge.toggle() }
  next(): void {
    this.manualNavListeners.forEach((l) => l())
    bridge.next()
  }
  previous(): void {
    this.manualNavListeners.forEach((l) => l())
    bridge.previous()
  }
  seek(secs: number): void { bridge.seek(secs) }
  jump(i: number): void {
    this.manualNavListeners.forEach((l) => l())
    bridge.jump(i)
  }

  setVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, v))
    settings.volume = clamped
    bridge.setVolume(clamped)
  }

  toggleShuffle(): void {
    settings.shuffle = !settings.shuffle
    // Reorder what's left after the current track, keeping it playing.
    // Turning shuffle off puts the rest back in the order it was given.
    const i = this.status.index
    if (i < 0 || i >= this.queue.length - 1) return
    const head = this.queue.slice(0, i + 1)
    const played = new Set(head)
    const rest = settings.shuffle
      ? shuffled(this.queue.slice(i + 1))
      : this.source.filter((p) => !played.has(p))
    this.queue = [...head, ...rest]
    bridge.setUpcoming(rest)
  }
}

function shuffled<T>(list: T[]): T[] {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export const player = new Player()

function sameStatus(a: EngineStatus, b: EngineStatus): boolean {
  return (
    a.state === b.state && a.index === b.index && a.path === b.path &&
    a.positionSecs === b.positionSecs && a.durationSecs === b.durationSecs &&
    a.volume === b.volume && a.error === b.error &&
    JSON.stringify(a.format) === JSON.stringify(b.format) &&
    JSON.stringify(a.output) === JSON.stringify(b.output)
  )
}

let spectrumUsers = 0

/**
 * Asks the engine for spectrum data (player.bands, player.kick, player.snare)
 * while something on screen needs it. Ref-counted: call it when a visualizer
 * mounts and call the returned function when it goes away.
 */
export function useSpectrum(): () => void {
  if (spectrumUsers++ === 0) bridge.setSpectrumDemand(true)
  let released = false
  return () => {
    if (released) return
    released = true
    if (--spectrumUsers === 0) {
      bridge.setSpectrumDemand(false)
      // No more frames are coming: let the levels settle instead of sticking.
      player.bands = new Float32Array(SPECTRUM_BANDS)
      player.kick = 0
      player.snare = 0
    }
  }
}

/** The strongest onset across `ranges` and where it sits in them (0..1). */
function onsets(
  b: Float32Array,
  ranges: Array<[number, number]>,
  stats: { avg: Float32Array; dev: Float32Array },
  blend: number,
  gain: number
): { hit: number; tone: number } {
  const scale = b.length / SPECTRUM_BANDS
  let best = 0
  let sum = 0
  let weighted = 0
  ranges.forEach(([from, to], k) => {
    const a = Math.floor(from * scale)
    const z = Math.max(a + 1, Math.floor(to * scale))
    let level = 0
    for (let i = a; i < z; i++) level += b[i] ?? 0
    level /= z - a
    // Only the part of a jump beyond the band's usual wobble counts, so a
    // busy band doesn't light the meter all the time.
    const d = level - stats.avg[k]
    const hit = Math.max(0, (d - BEAT_THRESHOLD * stats.dev[k] - 0.01) * gain)
    stats.avg[k] += d * blend
    stats.dev[k] += (Math.abs(d) - stats.dev[k]) * blend * 0.5
    if (hit > best) best = hit
    sum += hit
    weighted += hit * k
  })
  // Mostly the strongest band, plus a little for hits spread across several.
  const spread = sum / ranges.length
  return {
    hit: best * 0.85 + spread * 0.6,
    tone: sum > 0 ? weighted / sum / Math.max(1, ranges.length - 1) : 0.3
  }
}

export function clock(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) secs = 0
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

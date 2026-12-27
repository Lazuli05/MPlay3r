import { IDLE_STATUS, SPECTRUM_BANDS, type EngineInfo, type EngineStatus } from '@shared/engine'
import type { HandoffState, PlayOrigin } from '@shared/handoff'
import type { TrackMeta } from '@shared/meta'
import { bridge } from '../engine/bridge'
import { initialHandoff, takeAppHandoff } from '../engine/handoff'
import { NEUTRAL, paletteFromImage, type Palette } from './palette'
import { settings } from './settings.svelte'

const SESSION_KEY = 'muq.session.v1'
interface Session {
  queue: string[]
  source: string[]
  index: number
  positionSecs: number
  origin?: PlayOrigin | null
}

const subBands = (from: number, to: number, step: number): Array<[number, number]> => {
  const out: Array<[number, number]> = []
  for (let a = from; a < to; a += step) out.push([a, Math.min(to, a + step)])
  return out
}
const BEAT_LOW = subBands(0, 20, 4)
const BEAT_HIGH = subBands(20, 52, 8)
const BEAT_THRESHOLD = 1.5

class Player {
  info = $state.raw<EngineInfo | null>(null)
  status = $state.raw<EngineStatus>(IDLE_STATUS)
  path = $state<string | null>(null)
  index = $state(-1)
  playing = $state(false)
  meta = $state.raw<TrackMeta | null>(null)
  palette = $state.raw<Palette>(NEUTRAL)
  queue = $state.raw<string[]>([])
  origin = $state.raw<PlayOrigin | null>(null)
  bands: Float32Array = new Float32Array(SPECTRUM_BANDS)
  kick = 0
  snare = 0
  kickTone = 0.3
  snareTone = 0.3

  hasTrack = $derived(this.path !== null)
  quality = $derived.by(() => {
    const fmt = this.status.format
    if (!fmt) return ''
    const codec = fmt.codec.toUpperCase()
    if (!['MP3', 'FLAC'].includes(codec) || this.meta?.path !== this.path) return codec
    const kbps = this.meta?.bitrateKbps
    return kbps && kbps > 0 ? `${codec} ${kbps} kbps` : codec
  })

  private source: string[] = []
  private metaFor: string | null = null
  private resumeAt: { path: string; secs: number } | null = null
  private seeking: { path: string; secs: number; until: number } | null = null
  private lowAvg = { avg: new Float32Array(BEAT_LOW.length), dev: new Float32Array(BEAT_LOW.length) }
  private highAvg = { avg: new Float32Array(BEAT_HIGH.length), dev: new Float32Array(BEAT_HIGH.length) }
  private lastBeatTime = 0
  private queueReplacedListeners = new Set<() => void>()
  private manualNavListeners = new Set<() => void>()

  get queueSource(): readonly string[] {
    return this.source
  }

  onQueueReplaced(listener: () => void): () => void {
    this.queueReplacedListeners.add(listener)
    return () => this.queueReplacedListeners.delete(listener)
  }

  onManualNavigate(listener: () => void): () => void {
    this.manualNavListeners.add(listener)
    return () => this.manualNavListeners.delete(listener)
  }

  start(): void {
    void bridge.info().then((i) => (this.info = i))
    bridge.setVolume(settings.volume)
    bridge.onStatus((s) => {
      const held = this.seeking
      if (held && s.path === held.path && performance.now() < held.until && Math.abs(s.positionSecs - held.secs) > 2) {
        s = { ...s, positionSecs: held.secs }
      } else this.seeking = null
      if (s.state !== 'playing' && this.status.state !== 'playing' && sameStatus(this.status, s)) return
      this.setStatus(s)
      if (this.resumeAt && s.path && (s.path !== this.resumeAt.path || s.durationSecs > 0)) {
        if (s.path === this.resumeAt.path) this.seek(this.resumeAt.secs)
        this.resumeAt = null
      }
      if (s.path !== this.metaFor) void this.loadMeta(s.path)
    })
    bridge.onSpectrum((b) => {
      this.bands = b
      this.detectBeat(b)
    })
    addEventListener('pagehide', () => this.saveSession())
    if (initialHandoff && initialHandoff.queue.length > 0) return this.adoptHandoff(initialHandoff)
    if (bridge.host?.mode === 'app') {
      void takeAppHandoff(() => bridge.host!.takeHandoff()).then((h) => {
        if (h) this.adoptHandoff(h)
        else this.restoreSession()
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

  private setStatus(s: EngineStatus): void {
    this.status = s
    this.path = s.path
    this.index = s.index
    this.playing = s.state === 'playing'
  }

  private adoptHandoff({ queue, source, origin = null }: HandoffState): void {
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
    }
  }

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

  private detectBeat(b: Float32Array): void {
    const now = performance.now()
    const steps = this.lastBeatTime ? Math.max(0.25, Math.min(4, (now - this.lastBeatTime) * 0.06)) : 1
    this.lastBeatTime = now
    const blend = 1 - Math.pow(0.92, steps)
    const decay = Math.pow(0.86, steps)
    const low = onsets(b, BEAT_LOW, this.lowAvg, blend, 6)
    const high = onsets(b, BEAT_HIGH, this.highAvg, blend, 7)
    const kick = this.kick * decay
    const snare = this.snare * decay
    if (low.hit > kick) this.kickTone += (low.tone - this.kickTone) * Math.min(1, low.hit * 2)
    if (high.hit > snare) this.snareTone += (high.tone - this.snareTone) * Math.min(1, high.hit * 2)
    this.kick = Math.min(1, Math.max(kick, low.hit))
    this.snare = Math.min(1, Math.max(snare, high.hit))
  }

  playPaths(paths: string[], start?: number, allowShuffle = true, notifyReplace = true, origin: PlayOrigin | null = null): void {
    if (paths.length === 0) return
    let order = paths
    const shuffle = settings.shuffle && allowShuffle
    let at = Math.max(0, Math.min(start ?? (shuffle ? Math.floor(Math.random() * paths.length) : 0), paths.length - 1))
    if (shuffle) {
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

  replaceUpcoming(paths: string[]): void {
    const i = this.status.index
    if (i < 0 || !this.hasTrack) return this.playPaths(paths, 0, false, false)
    this.setRest(paths)
    this.source = [...this.queue]
  }

  private split(): { head: string[]; rest: string[] } {
    const next = this.status.index + 1
    return { head: this.queue.slice(0, next), rest: this.queue.slice(next) }
  }

  private setRest(rest: string[]): void {
    this.queue = [...this.split().head, ...rest]
    bridge.setUpcoming(rest)
  }

  removeUpcoming(predicate: (path: string) => boolean): void {
    const i = this.status.index
    if (i < 0 || i >= this.queue.length - 1) return
    const { head, rest } = this.split()
    const played = new Set(head)
    this.source = this.source.filter((p) => played.has(p) || !predicate(p))
    this.setRest(rest.filter((p) => !predicate(p)))
  }

  removeAt(at: number): void {
    if (at < 0 || at >= this.queue.length) return
    const cur = this.status.index
    const nextQueue = this.queue.filter((_, k) => k !== at)
    const si = this.source.indexOf(this.queue[at])
    this.source = this.source.filter((_, k) => k !== si)
    if (cur >= 0 && at > cur) return this.setRest(nextQueue.slice(cur + 1))

    this.queue = nextQueue
    if (nextQueue.length === 0) {
      this.origin = null
      bridge.stop()
      bridge.setQueue([], 0)
      return
    }
    const wasPlaying = this.playing
    const next = at < cur ? cur - 1 : Math.min(Math.max(0, cur), nextQueue.length - 1)
    const secs = this.status.positionSecs
    if (at < cur && secs > 0.25) this.resumeAt = { path: nextQueue[next], secs }
    bridge.setQueue(nextQueue, next)
    if (wasPlaying) bridge.play()
    else bridge.pause()
  }

  playNext(paths: string[]): void {
    this.insertUpcoming(paths, true)
  }

  enqueue(paths: string[]): void {
    this.insertUpcoming(paths, false)
  }

  private insertUpcoming(paths: string[], first: boolean): void {
    if (paths.length === 0) return
    if (this.status.index < 0 || !this.hasTrack) return this.playPaths(paths, 0)
    const { rest } = this.split()
    this.source = [...this.source, ...paths]
    this.setRest(first ? [...paths, ...rest] : [...rest, ...paths])
  }

  toggle(): void { bridge.toggle() }
  next(): void { this.navigate(() => bridge.next()) }
  previous(): void { this.navigate(() => bridge.previous()) }
  jump(i: number): void { this.navigate(() => bridge.jump(i)) }

  seek(secs: number): void {
    const { path, durationSecs } = this.status
    const to = Math.max(0, Math.min(secs, durationSecs || Infinity))
    if (path) {
      this.seeking = { path, secs: to, until: performance.now() + 1000 }
      this.setStatus({ ...this.status, positionSecs: to })
    }
    bridge.seek(to)
  }

  private navigate(go: () => void): void {
    this.manualNavListeners.forEach((l) => l())
    go()
  }

  setVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, v))
    settings.volume = clamped
    bridge.setVolume(clamped)
  }

  toggleShuffle(): void {
    settings.shuffle = !settings.shuffle
    const i = this.status.index
    if (i < 0 || i >= this.queue.length - 1) return
    const { head, rest } = this.split()
    const played = new Set(head)
    this.setRest(settings.shuffle ? shuffled(rest) : this.source.filter((p) => !played.has(p)))
  }
}

export function shuffled<T>(list: T[]): T[] {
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

export function useSpectrum(): () => void {
  if (spectrumUsers++ === 0) bridge.setSpectrumDemand(true)
  let released = false
  return () => {
    if (released) return
    released = true
    if (--spectrumUsers === 0) {
      bridge.setSpectrumDemand(false)
      player.bands = new Float32Array(SPECTRUM_BANDS)
      player.kick = 0
      player.snare = 0
    }
  }
}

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
    const d = level - stats.avg[k]
    const hit = Math.max(0, (d - BEAT_THRESHOLD * stats.dev[k] - 0.01) * gain)
    stats.avg[k] += d * blend
    stats.dev[k] += (Math.abs(d) - stats.dev[k]) * blend * 0.5
    if (hit > best) best = hit
    sum += hit
    weighted += hit * k
  })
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

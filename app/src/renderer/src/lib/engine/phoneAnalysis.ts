// Background DJ analysis of songs stored on the phone. Songs from a library
// server come with their features already worked out by the server.
// Results are kept in IndexedDB, keyed by path and file time.

import { Capacitor } from '@capacitor/core'
import { DJ_VECTOR_LEN } from '@shared/dj'
import type { DjFailedFile, DjStatus } from '@shared/dj'
import type { FeatureInput } from '@shared/dj/recommend'
import type { AnalyseRequest, AnalyseResponse } from './analysisWorker'

export interface PhoneSong {
  path: string
  uri: string
  mtime: number
  duration: number
}

interface StoredFeature {
  path: string
  mtime: number
  loudness: number | null
  loudnessRange: number | null
  energy: number | null
  vector: number[] | null
  error: string | null
}

/** The analysis module sits beside index.html in the phone build. */
const WASM_URL = new URL('djwasm.wasm', document.baseURI).href
const DB = 'mplay3r'
const STORE = 'features'
/** Songs longer than this are skipped (the whole file is read into memory). */
const MAX_BYTES = 200 * 1024 * 1024

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'path' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export class PhoneAnalysis {
  private songs: PhoneSong[] = []
  private stored = new Map<string, StoredFeature>()
  private queue: string[] = []
  private db: Promise<IDBDatabase | null>
  private worker: Worker | null = null
  private running = false
  private paused = false
  private current: string | null = null
  private failed: DjFailedFile[] = []
  private nextId = 1
  private startTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly onStatus: (s: DjStatus) => void) {
    this.db = openDb().catch(() => null)
    void this.db.then(async (db) => {
      if (!db) return
      const all = await new Promise<StoredFeature[]>((resolve) => {
        const req = db.transaction(STORE).objectStore(STORE).getAll()
        req.onsuccess = () => resolve(req.result as StoredFeature[])
        req.onerror = () => resolve([])
      })
      for (const f of all) if (f.vector?.length === DJ_VECTOR_LEN) this.stored.set(f.path, f)
      this.emit()
    })
  }

  setTracks(songs: PhoneSong[]): void {
    this.songs = songs
    this.queue = this.pending()
    this.emit()
  }

  private pending(): string[] {
    return this.songs
      .filter((s) => this.stored.get(s.path)?.mtime !== s.mtime)
      .sort((a, b) => b.mtime - a.mtime)
      .map((s) => s.path)
  }

  /** Moves these songs (the queue, a seed album) to the front. */
  prioritise(paths: string[]): void {
    const wanted = new Set(paths)
    const first = this.queue.filter((p) => wanted.has(p))
    if (first.length === 0) return
    this.queue = [...first, ...this.queue.filter((p) => !wanted.has(p))]
  }

  features(): FeatureInput[] {
    const out: FeatureInput[] = []
    for (const f of this.stored.values()) {
      if (f.vector) out.push({ path: f.path, loudness: f.loudness, loudnessRange: f.loudnessRange, energy: f.energy, vector: f.vector })
    }
    return out
  }

  status(): DjStatus {
    let analysed = 0
    const known = new Set(this.songs.map((s) => s.path))
    for (const f of this.stored.values()) if (f.vector && known.has(f.path)) analysed++
    return {
      available: true,
      analysed,
      total: this.songs.length,
      failed: this.failed.length,
      running: this.running && !this.paused,
      paused: this.paused,
      current: this.current,
      failedFiles: this.failed.slice(-50)
    }
  }

  private emit(): void {
    this.onStatus(this.status())
  }

  /** Starts a little after launch, so the first screen isn't competing with it. */
  scheduleStart(): void {
    if (this.startTimer) return
    this.startTimer = setTimeout(() => void this.start(false), 15_000)
  }

  async start(force: boolean): Promise<void> {
    if (force) {
      this.stored.clear()
      const db = await this.db
      if (db) db.transaction(STORE, 'readwrite').objectStore(STORE).clear()
      this.failed = []
      this.queue = this.pending()
    }
    this.paused = false
    if (this.running) return
    this.running = true
    this.emit()
    try {
      while (this.queue.length > 0 && !this.paused) {
        // The page is frozen in the background anyway; wait to be seen again.
        if (document.visibilityState !== 'visible') {
          await new Promise((r) => setTimeout(r, 2000))
          continue
        }
        const path = this.queue.shift()!
        const song = this.songs.find((s) => s.path === path)
        if (!song) continue
        this.current = path
        this.emit()
        const result = await this.analyse(song)
        await this.put(result)
        if (result.error) this.failed.push({ path, error: result.error })
        this.current = null
        this.emit()
        // Leave the phone some breathing room between songs.
        await new Promise((r) => setTimeout(r, 250))
      }
    } finally {
      this.running = false
      this.current = null
      this.emit()
    }
  }

  pause(): void {
    this.paused = true
    this.emit()
  }

  resume(): void {
    if (!this.paused) return
    void this.start(false)
  }

  private async analyse(song: PhoneSong): Promise<StoredFeature> {
    const base: StoredFeature = { path: song.path, mtime: song.mtime, loudness: null, loudnessRange: null, energy: null, vector: null, error: null }
    try {
      const res = await fetch(Capacitor.convertFileSrc(song.uri))
      if (!res.ok) return { ...base, error: `could not read the file (${res.status})` }
      const size = Number(res.headers.get('content-length') ?? 0)
      if (size > MAX_BYTES) return { ...base, error: 'file too large to analyse on the phone' }
      const bytes = await res.arrayBuffer()
      const ext = (song.path.split('.').pop() ?? '').toLowerCase()
      const r = await this.run(bytes, ext)
      if (!r.ok) return { ...base, error: r.error ?? 'analysis failed' }
      return { ...base, loudness: r.loudness ?? null, loudnessRange: r.loudnessRange ?? null, energy: r.energy ?? null, vector: r.vector ?? null }
    } catch (err) {
      return { ...base, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private run(bytes: ArrayBuffer, ext: string): Promise<AnalyseResponse> {
    this.worker ??= new Worker(new URL('./analysisWorker.ts', import.meta.url), { type: 'module' })
    const worker = this.worker
    const id = this.nextId++
    return new Promise((resolve) => {
      const done = (e: MessageEvent<AnalyseResponse>): void => {
        if (e.data.id !== id) return
        worker.removeEventListener('message', done)
        resolve(e.data)
      }
      worker.addEventListener('message', done)
      const msg: AnalyseRequest = { id, wasmUrl: WASM_URL, bytes, ext }
      worker.postMessage(msg, [bytes])
    })
  }

  private async put(f: StoredFeature): Promise<void> {
    this.stored.set(f.path, f)
    const db = await this.db
    if (!db) return
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(f)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  }
}

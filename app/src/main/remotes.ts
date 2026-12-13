// Library servers added on the desktop: kept in the library folder as
// remotes.json, polled every few minutes, their tracks merged into the library.

import { EventEmitter } from 'node:events'
import { readFile, rename, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { FeatureInput } from '@shared/dj/recommend'
import type { TrackMeta } from '@shared/meta'
import { coverDataUrl } from './meta'
import { cleanUrl, probeServer, RemoteLibrary, splitRemotePath, type RemoteSource, type RemoteStatus } from '@shared/remote'

const POLL_MS = 5 * 60_000

export class Remotes extends EventEmitter {
  private libs = new Map<string, RemoteLibrary>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly dir: string) {
    super()
  }

  async load(): Promise<void> {
    let list: RemoteSource[] = []
    try {
      list = JSON.parse(await readFile(join(this.dir, 'remotes.json'), 'utf8')) as RemoteSource[]
    } catch {
      // none yet
    }
    for (const s of list) this.libs.set(s.id, new RemoteLibrary(s))
  }

  private async save(): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true })
      const tmp = join(this.dir, 'remotes.json.tmp')
      await writeFile(tmp, JSON.stringify([...this.libs.values()].map((l) => l.source)))
      await rename(tmp, join(this.dir, 'remotes.json'))
    } catch (err) {
      console.warn('[remotes] could not save', err)
    }
  }

  /** Fetches every server's track list; emits "tracks" when one changed. */
  async refresh(): Promise<void> {
    const changed = await Promise.all([...this.libs.values()].map((l) => l.refresh().catch(() => false)))
    this.emit('status', this.list())
    if (changed.some(Boolean)) this.emit('tracks')
  }

  start(): void {
    void this.refresh()
    this.timer = setInterval(() => {
      // Nobody is looking (window hidden, no browser tab): catch up when they are.
      if (!this.active) this.stale = true
      else void this.refresh()
    }, POLL_MS)
  }

  private active = true
  private stale = false

  /** Pauses the periodic poll while the UI is hidden; refreshes on return if one was skipped. */
  setActive(on: boolean): void {
    if (on === this.active) return
    this.active = on
    if (on && this.stale) {
      this.stale = false
      void this.refresh()
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  all(): RemoteLibrary[] {
    return [...this.libs.values()]
  }

  list(): RemoteStatus[] {
    return this.all().map((l) => l.status)
  }

  async add(url: string, key: string): Promise<RemoteStatus> {
    const clean = cleanUrl(url)
    const info = await probeServer(clean, key.trim())
    const lib = new RemoteLibrary({ id: info.id, url: clean, key: key.trim(), name: info.name })
    this.libs.set(info.id, lib)
    await this.save()
    await lib.refresh()
    this.emit('status', this.list())
    this.emit('tracks')
    return lib.status
  }

  async remove(id: string): Promise<void> {
    this.libs.delete(id)
    await this.save()
    this.emit('status', this.list())
    this.emit('tracks')
  }

  for(path: string): RemoteLibrary | undefined {
    const p = splitRemotePath(path)
    return p ? this.libs.get(p.id) : undefined
  }

  /** The URL the engine streams a remote path from (other paths unchanged). */
  playable(path: string): string {
    return this.for(path)?.streamUrl(path) || path
  }

  async features(): Promise<FeatureInput[]> {
    const lists = await Promise.all(this.all().map((l) => l.djFeatures()))
    return lists.flat()
  }

  /** Tags, lyrics and the cover (as a data: URL, like local files) of a remote track. */
  async meta(path: string, base: Partial<TrackMeta>): Promise<TrackMeta | null> {
    const lib = this.for(path)
    if (!lib) return null
    const meta = await lib.meta(path, base)
    meta.cover = meta.cover ? await dataUrl(meta.cover) : null
    return meta
  }

  async cover(trackPath: string, size: number): Promise<Buffer | null> {
    const url = this.for(trackPath)?.coverUrl(trackPath, size)
    if (!url) return null
    try {
      const res = await fetch(url)
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null
    } catch {
      return null
    }
  }
}

async function dataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const type = res.headers.get('content-type') ?? 'image/jpeg'
    return coverDataUrl(Buffer.from(await res.arrayBuffer()), type)
  } catch {
    return null
  }
}

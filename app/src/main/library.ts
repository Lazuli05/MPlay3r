import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { emptyAudio, isFrameAudio, readAudio } from './audioInfo'
import {
  AUDIO_EXTENSIONS,
  type LibAlbum,
  type LibrarySnapshot,
  type LibTrack,
  type PlayStat,
  type Playlist,
  type ScanProgress
} from '@shared/library'
import { titleFromPath } from '@shared/meta'
import { groupAlbums, idFor, sortAlbums, type IndexedTrack } from '@shared/group'
import { isRemotePath } from '@shared/remote'

const AUDIO = new Set(AUDIO_EXTENSIONS.map((e) => '.' + e))
const PARSE_CONCURRENCY = 8

const under = (folder: string, path: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
const underAny = (folders: string[], path: string): boolean => folders.some((f) => under(f, path))

type AudioFile = Pick<IndexedTrack, 'path' | 'size' | 'mtime'>

interface Stored {
  folders: string[]
  scannedAt: number | null
  tracks: IndexedTrack[]
}

export class Library extends EventEmitter {
  private folders: string[] = []
  private indexed = new Map<string, IndexedTrack>()
  private tracks: LibTrack[] = []
  private trackById = new Map<string, LibTrack>()
  private albums: LibAlbum[] = []
  private albumById = new Map<string, LibAlbum>()
  private remote: Array<{ scope: string; tracks: IndexedTrack[] }> = []
  private plays: Record<string, PlayStat> = {}
  private playlists: Playlist[] = []
  private scannedAt: number | null = null
  private skipped: IndexedTrack[] = []
  private progress: ScanProgress = { running: false, done: 0, total: 0, changes: 0, current: null }
  private scanQueued = false
  private saveTimers = new Map<string, NodeJS.Timeout>()
  private writing = Promise.resolve()
  private watchers = new Map<string, FSWatcher>()
  private watchTimer: NodeJS.Timeout | undefined
  private watching = false

  constructor(private readonly dir: string) {
    super()
  }

  private file(name: string): string {
    return join(this.dir, name)
  }

  private async readJson<T>(name: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(this.file(name), 'utf8')) as T
    } catch {
      return fallback
    }
  }

  private save(name: string, data: () => unknown, delay = 400): void {
    clearTimeout(this.saveTimers.get(name))
    this.saveTimers.set(
      name,
      setTimeout(() => {
        this.saveTimers.delete(name)
        void this.writeNow(name, data())
      }, delay)
    )
  }

  private writeNow(name: string, data: unknown): Promise<void> {
    const write = async (): Promise<void> => {
      try {
        await mkdir(this.dir, { recursive: true })
        const tmp = this.file(name + '.tmp')
        await writeFile(tmp, JSON.stringify(data))
        await rename(tmp, this.file(name))
      } catch (err) {
        console.warn('[library] could not save', name, err)
      }
    }
    return (this.writing = this.writing.then(write))
  }

  async load(defaultFolder?: string): Promise<void> {
    const stored = await this.readJson<Stored | null>('index.json', null)
    this.folders = stored?.folders ?? []
    if (!stored && defaultFolder && (await stat(defaultFolder).then((s) => s.isDirectory(), () => false))) {
      this.folders = [defaultFolder]
    }
    this.scannedAt = stored?.scannedAt ?? null
    this.indexed = new Map((stored?.tracks ?? []).map((t) => [t.path, t]))
    if (!stored) this.saveIndex()
    this.plays = await this.readJson('plays.json', {})
    this.playlists = await this.readJson('playlists.json', [])
    this.rebuild()
  }

  private stored(): Stored {
    return { folders: this.folders, scannedAt: this.scannedAt, tracks: [...this.indexed.values()] }
  }

  private saveIndex(): void {
    this.save('index.json', () => this.stored())
  }

  async flush(): Promise<void> {
    for (const timer of this.saveTimers.values()) clearTimeout(timer)
    this.saveTimers.clear()
    await Promise.all([
      this.writeNow('index.json', this.stored()),
      this.writeNow('plays.json', this.plays),
      this.writeNow('playlists.json', this.playlists)
    ])
  }

  snapshot(): LibrarySnapshot {
    return {
      folders: [...this.folders],
      tracks: this.tracks,
      skipped: this.skipped.map(t => ({ path: t.path, reason: t.scanIssue! })),
      albums: this.albums,
      plays: this.plays,
      playlists: this.playlists,
      scannedAt: this.scannedAt
    }
  }

  scanProgress(): ScanProgress {
    return { ...this.progress }
  }

  album(id: string): LibAlbum | undefined {
    return this.albumById.get(id)
  }

  track(id: string): LibTrack | undefined {
    return this.trackById.get(id)
  }

  hasPath(path: string): boolean {
    return this.indexed.has(path)
  }

  fileSize(path: string): number {
    return this.indexed.get(path)?.size ?? 0
  }

  skippedTracks(): IndexedTrack[] {
    return this.skipped
  }

  private changed(): void {
    this.emit('changed', this.snapshot())
  }

  async addFolder(folder: string): Promise<void> {
    if (!underAny(this.folders, folder)) {
      this.folders = [...this.folders.filter((f) => !under(folder, f)), folder]
      this.syncWatchers()
      this.saveIndex()
      this.changed()
    }
    await this.scan()
  }

  async removeFolder(folder: string): Promise<void> {
    this.folders = this.folders.filter((f) => f !== folder)
    this.syncWatchers()
    if (this.progress.running) this.scanQueued = true
    const gone = (path: string): boolean => under(folder, path) && !underAny(this.folders, path)
    for (const path of this.indexed.keys()) if (gone(path)) this.indexed.delete(path)
    this.prunePlays(gone)
    this.rebuild()
    this.saveIndex()
    this.changed()
  }

  startWatching(): void {
    this.watching = true
    this.syncWatchers()
  }

  close(): void {
    this.watching = false
    clearTimeout(this.watchTimer)
    for (const folder of this.watchers.keys()) this.unwatch(folder)
  }

  private unwatch(folder: string): void {
    try { this.watchers.get(folder)?.close() } catch {}
    this.watchers.delete(folder)
  }

  private syncWatchers(): void {
    if (!this.watching) return
    for (const folder of this.watchers.keys()) if (!this.folders.includes(folder)) this.unwatch(folder)
    for (const folder of this.folders) {
      if (this.watchers.has(folder)) continue
      try {
        const w = watch(folder, { recursive: true }, () => this.scheduleWatchScan())
        w.on('error', (err) => {
          console.warn('[library] watcher error for', folder, err)
          this.unwatch(folder)
        })
        this.watchers.set(folder, w)
      } catch (err) {
        console.warn('[library] could not watch', folder, err)
      }
    }
  }

  private scheduleWatchScan(): void {
    clearTimeout(this.watchTimer)
    this.watchTimer = setTimeout(() => void this.scan(), 1200)
  }

  private prunePlays(gone: (path: string) => boolean): void {
    const paths = Object.keys(this.plays).filter(gone)
    if (paths.length === 0) return
    for (const p of paths) delete this.plays[p]
    this.savePlays()
  }

  private savePlays(delay?: number): void {
    this.save('plays.json', () => this.plays, delay)
    this.emit('plays', this.plays)
  }

  async scan(): Promise<void> {
    if (this.progress.running) {
      this.scanQueued = true
      return
    }
    this.setProgress({ running: true, done: 0, total: 0, changes: 0, current: null })
    try {
      const files: AudioFile[] = []
      const unreadable: string[] = []
      for (const folder of this.folders) await this.walk(folder, files, unreadable)

      const seen = new Set(files.map((f) => f.path))
      const gone = (path: string): boolean => !seen.has(path) && !underAny(unreadable, path)
      let changes = 0
      for (const path of this.indexed.keys()) if (gone(path) && this.indexed.delete(path)) changes++
      this.prunePlays((path) => !isRemotePath(path) && gone(path))

      const todo = files.filter((f) => {
        const old = this.indexed.get(f.path)
        return !old || old.size !== f.size || old.mtime !== f.mtime ||
          (isFrameAudio(f.path) && old.audioScanVersion !== 1)
      })
      const total = todo.length
      changes += total
      this.setProgress({ running: true, done: 0, total, changes, current: null })

      let done = 0
      let lastEmit = 0
      const worker = async (): Promise<void> => {
        for (let f = todo.shift(); f; f = todo.shift()) {
          this.indexed.set(f.path, await readTrack(f))
          done++
          const now = Date.now()
          if (now - lastEmit > 150) {
            lastEmit = now
            this.setProgress({ running: true, done, total, changes, current: f.path })
          }
        }
      }
      await Promise.all(Array.from({ length: PARSE_CONCURRENCY }, worker))

      const first = this.scannedAt === null
      this.scannedAt = Date.now()
      if (changes || first) {
        this.rebuild()
        this.saveIndex()
        this.changed()
      }
    } catch (err) {
      console.warn('[library] scan failed', err)
    } finally {
      this.setProgress({ ...this.progress, running: false, done: this.progress.total, current: null })
    }
    if (this.scanQueued) {
      this.scanQueued = false
      await this.scan()
    }
  }

  private async walk(dir: string, out: AudioFile[], unreadable: string[]): Promise<void> {
    try {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue
        const path = join(dir, e.name)
        if (e.isDirectory()) {
          await this.walk(path, out, unreadable)
        } else if (e.isFile() && AUDIO.has(extname(e.name).toLowerCase())) {
          try {
            const s = await stat(path)
            out.push({ path, size: s.size, mtime: Math.round(s.mtimeMs) })
          } catch {
            unreadable.push(path)
          }
        }
      }
    } catch {
      unreadable.push(dir)
    }
  }

  private setProgress(p: ScanProgress): void {
    this.progress = p
    this.emit('progress', { ...p })
  }

  private rebuild(): void {
    const local = [...this.indexed.values()]
    this.skipped = local.filter(t => t.scanIssue)
    const { tracks, albums } = groupAlbums(local.filter(t => !t.scanIssue))
    for (const r of this.remote) {
      const g = groupAlbums(r.tracks, r.scope)
      tracks.push(...g.tracks)
      albums.push(...g.albums)
    }
    this.tracks = tracks
    this.trackById = new Map(tracks.map((t) => [t.id, t]))
    this.albums = this.remote.length ? sortAlbums(albums) : albums
    this.albumById = new Map(albums.map((a) => [a.id, a]))
  }

  setRemote(remote: Array<{ scope: string; tracks: IndexedTrack[] }>): void {
    this.remote = remote
    this.rebuild()
    this.changed()
  }

  relocateTracks(moved: Record<string, string>, previous: Record<string, PlayStat>): void {
    if (!Object.keys(moved).length) return
    for (const [from, to] of Object.entries(moved)) {
      const stat = this.plays[from] ?? previous[from]
      if (stat) {
        this.plays[to] = stat
        delete this.plays[from]
      }
    }
    this.savePlays()
    for (const list of this.playlists) list.paths = list.paths.map((path) => Object.hasOwn(moved, path) ? moved[path] : path)
    this.savePlaylists()
  }

  recordPlay(path: string): void {
    const s = this.plays[path] ?? { count: 0, last: 0 }
    this.plays[path] = { count: s.count + 1, last: Date.now() }
    this.savePlays(2000)
  }

  createPlaylist(name: string, paths: string[] = []): Playlist {
    const now = Date.now()
    const p: Playlist = { id: randomUUID(), name: name.trim() || 'New playlist', paths: [...new Set(paths)], createdAt: now, updatedAt: now }
    this.playlists = [...this.playlists, p]
    this.savePlaylists()
    return p
  }

  updatePlaylist(id: string, patch: { name?: string; paths?: string[] }): void {
    this.playlists = this.playlists.map((p) =>
      p.id === id
        ? {
            ...p,
            name: patch.name !== undefined ? patch.name.trim() || p.name : p.name,
            paths: patch.paths !== undefined ? [...patch.paths] : p.paths,
            updatedAt: Date.now()
          }
        : p
    )
    this.savePlaylists()
  }

  addToPlaylist(id: string, paths: string[]): void {
    const p = this.playlists.find((x) => x.id === id)
    if (!p) return
    const have = new Set(p.paths)
    this.updatePlaylist(id, { paths: [...p.paths, ...paths.filter((x) => !have.has(x))] })
  }

  deletePlaylist(id: string): void {
    this.playlists = this.playlists.filter((p) => p.id !== id)
    this.savePlaylists()
  }

  private savePlaylists(): void {
    this.save('playlists.json', () => this.playlists, 200)
    this.emit('playlists', this.playlists)
  }
}

async function readTrack({ path, size, mtime }: AudioFile): Promise<IndexedTrack> {
  const base: IndexedTrack = {
    id: idFor(path),
    path,
    title: titleFromPath(path),
    artist: null,
    album: null,
    albumArtist: null,
    trackNo: null,
    discNo: null,
    year: null,
    genre: null,
    duration: 0,
    mtime,
    size,
    audioScanVersion: 1
  }
  if (size === 0) return { ...base, scanIssue: emptyAudio }
  try {
    const { common, duration, bitrateKbps, issue } = await readAudio(path, true, size)
    return {
      ...base,
      title: common.title?.trim() || base.title,
      artist: common.artist?.trim() || common.artists?.join(', ') || null,
      album: common.album?.trim() || null,
      albumArtist: common.albumArtist?.trim() || null,
      trackNo: common.trackNumber ?? null,
      discNo: common.discNumber ?? null,
      year: common.year ?? null,
      genre: common.genres?.length ? common.genres.join('; ') : null,
      duration, bitrateKbps, scanIssue: issue
    }
  } catch {
    return base
  }
}

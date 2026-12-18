// The music library: scans the user's folders, groups tracks into albums,
// keeps play counts and playlists. Everything is stored as JSON in the app's
// data folder; rescans only re-read files whose size or time changed.

import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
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

interface Stored {
  folders: string[]
  scannedAt: number | null
  tracks: IndexedTrack[]
}

export class Library extends EventEmitter {
  private folders: string[] = []
  private indexed = new Map<string, IndexedTrack>()
  private tracks: LibTrack[] = []
  private albums: LibAlbum[] = []
  /** Tracks of library servers, each with the scope that keeps its albums apart. */
  private remote: Array<{ scope: string; tracks: IndexedTrack[] }> = []
  private plays: Record<string, PlayStat> = {}
  private playlists: Playlist[] = []
  private scannedAt: number | null = null
  private skipped: IndexedTrack[] = []
  private progress: ScanProgress = { running: false, done: 0, total: 0, current: null }
  private scanQueued = false
  private saveTimers = new Map<string, NodeJS.Timeout>()
  private watchers = new Map<string, FSWatcher>()
  private watchTimer: NodeJS.Timeout | null = null
  private watching = false

  constructor(private readonly dir: string) {
    super()
  }

  // ---- persistence ----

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

  /** Writes soon, coalescing bursts; writes to a temp file then renames. */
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

  private async writeNow(name: string, data: unknown): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true })
      const tmp = this.file(name + '.tmp')
      await writeFile(tmp, JSON.stringify(data))
      await rename(tmp, this.file(name))
    } catch (err) {
      console.warn('[library] could not save', name, err)
    }
  }

  /**
   * Loads what was saved. On the very first run (nothing saved yet) the
   * `defaultFolder` (the user's Music folder) is added if it exists; after
   * that the user's own choice of folders stands, even if it is none.
   */
  async load(defaultFolder?: string): Promise<void> {
    const stored = await this.readJson<Stored | null>('index.json', null)
    let folders = stored?.folders ?? []
    if (!stored && defaultFolder) {
      try {
        if ((await stat(defaultFolder)).isDirectory()) folders = [defaultFolder]
      } catch {
        // no Music folder
      }
    }
    this.folders = folders
    this.scannedAt = stored?.scannedAt ?? null
    this.indexed = new Map((stored?.tracks ?? []).map((t) => [t.path, t]))
    if (!stored) this.saveIndex()
    this.plays = await this.readJson('plays.json', {})
    this.playlists = await this.readJson('playlists.json', [])
    this.rebuild()
  }

  private saveIndex(): void {
    this.save('index.json', (): Stored => ({
      folders: this.folders,
      scannedAt: this.scannedAt,
      tracks: [...this.indexed.values()]
    }))
  }

  async flush(): Promise<void> {
    for (const [name, timer] of this.saveTimers) {
      clearTimeout(timer)
      this.saveTimers.delete(name)
    }
    await Promise.all([
      this.writeNow('index.json', { folders: this.folders, scannedAt: this.scannedAt, tracks: [...this.indexed.values()] }),
      this.writeNow('plays.json', this.plays),
      this.writeNow('playlists.json', this.playlists)
    ])
  }

  // ---- reading ----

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
    return this.albums.find((a) => a.id === id)
  }

  track(id: string): LibTrack | undefined {
    return this.tracks.find((t) => t.id === id)
  }

  hasPath(path: string): boolean {
    return this.indexed.has(path)
  }

  /** Raw file size in bytes (used to keep music.db in step with index.json). */
  fileSize(path: string): number {
    return this.indexed.get(path)?.size ?? 0
  }

  // Keep these rows in music.db so a partial download doesn't erase play history.
  skippedTracks(): IndexedTrack[] {
    return this.skipped
  }

  private changed(): void {
    this.emit('changed', this.snapshot())
  }

  // ---- folders and scanning ----

  async addFolder(folder: string): Promise<void> {
    const covered = this.folders.some((f) => folder === f || folder.startsWith(f.endsWith(sep) ? f : f + sep))
    if (covered) return
    // A new parent folder replaces any folders inside it.
    this.folders = [...this.folders.filter((f) => !f.startsWith(folder.endsWith(sep) ? folder : folder + sep)), folder]
    this.syncWatchers()
    this.saveIndex()
    this.changed()
    await this.scan()
  }

  async removeFolder(folder: string): Promise<void> {
    this.folders = this.folders.filter((f) => f !== folder)
    this.syncWatchers()
    const prefix = folder.endsWith(sep) ? folder : folder + sep
    const removed: string[] = []
    for (const path of [...this.indexed.keys()]) {
      if (path.startsWith(prefix) && !this.inFolders(path)) {
        this.indexed.delete(path)
        removed.push(path)
      }
    }
    this.prunePlays(removed)
    this.rebuild()
    this.saveIndex()
    this.changed()
  }

  /** Watches all configured source folders for added, modified or deleted files/folders. */
  startWatching(): void {
    this.watching = true
    this.syncWatchers()
  }

  /** Stops all folder watchers (called on app quit). */
  close(): void {
    this.watching = false
    if (this.watchTimer) {
      clearTimeout(this.watchTimer)
      this.watchTimer = null
    }
    for (const w of this.watchers.values()) {
      try { w.close() } catch { /* ignore */ }
    }
    this.watchers.clear()
  }

  private syncWatchers(): void {
    if (!this.watching) return
    const wanted = new Set(this.folders)
    for (const [folder, w] of this.watchers) {
      if (!wanted.has(folder)) {
        try { w.close() } catch { /* ignore */ }
        this.watchers.delete(folder)
      }
    }
    for (const folder of this.folders) {
      if (this.watchers.has(folder)) continue
      try {
        const w = watch(folder, { recursive: true }, () => this.scheduleWatchScan())
        w.on('error', (err) => {
          console.warn('[library] watcher error for', folder, err)
          try { w.close() } catch { /* ignore */ }
          this.watchers.delete(folder)
        })
        this.watchers.set(folder, w)
      } catch (err) {
        console.warn('[library] could not watch', folder, err)
      }
    }
  }

  private scheduleWatchScan(): void {
    if (this.watchTimer) clearTimeout(this.watchTimer)
    // Coalesce bursts (e.g. deleting or copying a whole album folder).
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null
      void this.scan()
    }, 1200)
  }

  private prunePlays(removedPaths: string[]): void {
    if (removedPaths.length === 0) return
    let touched = false
    for (const p of removedPaths) {
      if (p in this.plays) {
        delete this.plays[p]
        touched = true
      }
    }
    if (touched) {
      this.save('plays.json', () => this.plays, 400)
      this.emit('plays', this.plays)
    }
  }

  private inFolders(path: string): boolean {
    return this.folders.some((f) => path.startsWith(f.endsWith(sep) ? f : f + sep))
  }

  /** Rescans every folder. A scan requested while one runs starts again after it. */
  async scan(): Promise<void> {
    if (this.progress.running) {
      this.scanQueued = true
      return
    }
    this.setProgress({ running: true, done: 0, total: 0, current: null })
    try {
      const files: Array<{ path: string; size: number; mtime: number }> = []
      for (const folder of this.folders) await this.walk(folder, files)

      const seen = new Set(files.map((f) => f.path))
      const removed: string[] = []
      for (const path of [...this.indexed.keys()]) {
        if (!seen.has(path)) {
          this.indexed.delete(path)
          removed.push(path)
        }
      }
      // Also purge any stale entries in plays.json whose file is no longer in the library.
      for (const path of Object.keys(this.plays)) {
        if (!seen.has(path) && !isRemotePath(path)) removed.push(path)
      }
      this.prunePlays(removed)

      const todo = files.filter((f) => {
        const old = this.indexed.get(f.path)
        return !old || old.size !== f.size || old.mtime !== f.mtime ||
          (isFrameAudio(f.path) && old.audioScanVersion !== 1)
      })
      const hadChanges = removed.length > 0 || todo.length > 0 || this.scannedAt === null
      this.setProgress({ running: true, done: 0, total: todo.length, current: null })

      let done = 0
      let lastEmit = 0
      const worker = async (): Promise<void> => {
        for (let f = todo.shift(); f; f = todo.shift()) {
          this.indexed.set(f.path, await readTrack(f.path, f.size, f.mtime))
          done++
          const now = Date.now()
          if (now - lastEmit > 150) {
            lastEmit = now
            this.setProgress({ running: true, done, total: this.progress.total, current: f.path })
          }
        }
      }
      await Promise.all(Array.from({ length: PARSE_CONCURRENCY }, worker))

      this.scannedAt = Date.now()
      if (hadChanges) {
        this.rebuild()
        this.saveIndex()
        this.changed()
      }
    } catch (err) {
      console.warn('[library] scan failed', err)
    } finally {
      this.setProgress({ running: false, done: this.progress.total, total: this.progress.total, current: null })
    }
    if (this.scanQueued) {
      this.scanQueued = false
      await this.scan()
    }
  }

  private async walk(dir: string, out: Array<{ path: string; size: number; mtime: number }>): Promise<void> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    this.setProgress({ ...this.progress, current: dir })
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        await this.walk(full, out)
      } else if (e.isFile() && AUDIO.has(extname(e.name).toLowerCase())) {
        try {
          const s = await stat(full)
          out.push({ path: full, size: s.size, mtime: Math.round(s.mtimeMs) })
        } catch {
          // vanished while scanning
        }
      }
    }
  }

  private setProgress(p: ScanProgress): void {
    this.progress = p
    this.emit('progress', { ...p })
  }

  // ---- grouping ----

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
    this.albums = this.remote.length ? sortAlbums(albums) : albums
  }

  /** Replaces the library servers' tracks. */
  setRemote(remote: Array<{ scope: string; tracks: IndexedTrack[] }>): void {
    this.remote = remote
    this.rebuild()
    this.changed()
  }

  // ---- plays ----

  /** Tagger can move an existing single into its album. The file watcher may
   * already have pruned its old play count by the time the import returns. */
  relocateTracks(moved: Record<string, string>, previous: Record<string, PlayStat>): void {
    if (!Object.keys(moved).length) return
    for (const [from, to] of Object.entries(moved)) {
      const stat = this.plays[from] ?? previous[from]
      if (stat) {
        this.plays[to] = stat
        delete this.plays[from]
      }
    }
    this.save('plays.json', () => this.plays, 400)
    this.emit('plays', this.plays)
    for (const list of this.playlists) {
      if (list.paths.some(path => Object.hasOwn(moved, path))) {
        list.paths = list.paths.map(path => Object.hasOwn(moved, path) ? moved[path] : path)
      }
    }
    this.savePlaylists()
  }

  recordPlay(path: string): void {
    const s = this.plays[path] ?? { count: 0, last: 0 }
    this.plays[path] = { count: s.count + 1, last: Date.now() }
    this.save('plays.json', () => this.plays, 2000)
    this.emit('plays', this.plays)
  }

  // ---- playlists ----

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

  /** For "date added" sorting of folders shown relative to a library root. */
  relativeToRoot(path: string): string {
    const root = this.folders.find((f) => path.startsWith(f))
    return root ? relative(root, path) : path
  }
}

async function readTrack(path: string, size: number, mtime: number): Promise<IndexedTrack> {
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
    size
  }
  if (size === 0) return { ...base, scanIssue: emptyAudio, audioScanVersion: 1 }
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
      duration, bitrateKbps, scanIssue: issue, audioScanVersion: 1
    }
  } catch {
    return base
  }
}

// The library as the UI sees it: albums, tracks, play counts and playlists,
// kept in step with the main process, plus helpers to play things.

import { EMPTY_LIBRARY, normalise, type LibAlbum, type LibrarySnapshot, type LibTrack, type PlayStat, type Playlist, type ScanProgress } from '@shared/library'
import { bridge } from '../engine/bridge'
import { player } from './player.svelte'

class Library {
  snap = $state.raw<LibrarySnapshot>(EMPTY_LIBRARY)
  plays = $state.raw<Record<string, PlayStat>>({})
  playlists = $state.raw<Playlist[]>([])
  progress = $state<ScanProgress>({ running: false, done: 0, total: 0, current: null })
  loaded = $state(false)

  trackById = $derived(new Map(this.snap.tracks.map((t) => [t.id, t])))
  trackByPath = $derived(new Map(this.snap.tracks.map((t) => [t.path, t])))
  albumById = $derived(new Map(this.snap.albums.map((a) => [a.id, a])))
  /** Search text per album: title, artist and every track title. */
  albumSearch = $derived(
    new Map(
      this.snap.albums.map((a) => [
        a.id,
        normalise([a.title, a.artist, ...a.trackIds.map((id) => this.trackById.get(id)?.title ?? '')].join(' '))
      ])
    )
  )
  /** Per album: total plays and the last time any of its tracks played. */
  albumStats = $derived.by(() => {
    const out = new Map<string, PlayStat>()
    for (const a of this.snap.albums) {
      let count = 0
      let last = 0
      for (const id of a.trackIds) {
        const t = this.trackById.get(id)
        const s = t ? this.plays[t.path] : undefined
        if (s) {
          count += s.count
          last = Math.max(last, s.last)
        }
      }
      out.set(a.id, { count, last })
    }
    return out
  })

  start(): void {
    const apply = (s: LibrarySnapshot): void => {
      this.snap = s
      this.plays = s.plays
      this.playlists = s.playlists
      this.loaded = true
    }
    void bridge.library.get().then(apply)
    void bridge.library.progress().then((p) => (this.progress = p))
    bridge.library.onChanged(apply)
    bridge.library.onProgress((p) => (this.progress = p))
    bridge.library.onPlays((p) => (this.plays = p))
    bridge.library.onPlaylists((p) => (this.playlists = p))
  }

  albumTracks(a: LibAlbum): LibTrack[] {
    return a.trackIds.map((id) => this.trackById.get(id)).filter((t): t is LibTrack => !!t)
  }

  /** A playlist's tracks; paths no longer in the library are skipped. */
  playlistTracks(p: Playlist): LibTrack[] {
    return p.paths.map((path) => this.trackByPath.get(path)).filter((t): t is LibTrack => !!t)
  }

  playlistStats(p: Playlist): PlayStat {
    let count = 0
    let last = 0
    for (const path of p.paths) {
      const s = this.plays[path]
      if (s) {
        count += s.count
        last = Math.max(last, s.last)
      }
    }
    return { count, last }
  }

  /** Up to four distinct album covers for a playlist's mosaic. */
  playlistAlbums(p: Playlist): string[] {
    const ids: string[] = []
    for (const path of p.paths) {
      const t = this.trackByPath.get(path)
      if (t && !ids.includes(t.albumId)) ids.push(t.albumId)
      if (ids.length === 4) break
    }
    return ids
  }

  coverUrl(albumId: string, size = 320): string {
    return bridge.library.coverUrl(albumId, size)
  }

  trackCoverUrl(trackId: string, size = 320): string {
    return bridge.library.trackCoverUrl(trackId, size)
  }

  // ---- playing ----

  playAlbum(a: LibAlbum, start = 0): void {
    player.playPaths(this.albumTracks(a).map((t) => t.path), start, false, true, { kind: 'album', id: a.id })
  }

  playPlaylist(p: Playlist, start = 0): void {
    player.playPaths(this.playlistTracks(p).map((t) => t.path), start, true, true, { kind: 'playlist', id: p.id })
  }

  playRandomAlbum(): void {
    const list = this.snap.albums
    if (list.length) this.playAlbum(list[Math.floor(Math.random() * list.length)])
  }

  /** Plays one random song from the library (Play with nothing loaded). */
  playRandomSong(): void {
    const list = this.snap.tracks
    if (list.length) player.playPaths([list[Math.floor(Math.random() * list.length)].path], 0, false)
  }

  playRandomPlaylist(): void {
    const list = this.playlists.filter((p) => this.playlistTracks(p).length > 0)
    if (list.length) this.playPlaylist(list[Math.floor(Math.random() * list.length)])
  }

  // ---- folders and playlists ----

  addFolder(): Promise<boolean> { return bridge.library.addFolder() }
  removeFolder(f: string): Promise<void> { return bridge.library.removeFolder(f) }
  rescan(): Promise<void> { return bridge.library.rescan() }

  createPlaylist(name: string, paths: string[] = []): Promise<Playlist> { return bridge.playlists.create(name, paths) }
  renamePlaylist(id: string, name: string): Promise<void> { return bridge.playlists.rename(id, name) }
  setPlaylistPaths(id: string, paths: string[]): Promise<void> { return bridge.playlists.setPaths(id, paths) }
  addToPlaylist(id: string, paths: string[]): Promise<void> { return bridge.playlists.add(id, paths) }
  deletePlaylist(id: string): Promise<void> { return bridge.playlists.remove(id) }
}

export const library = new Library()

export function duration(secs: number): string {
  const m = Math.round(secs / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

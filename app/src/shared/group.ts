// Groups scanned tracks into albums. Shared so the desktop library, the
// phone and remote libraries all group the same way.

import { normalise, type LibAlbum, type LibTrack } from './library'
import { sha1Hex } from './sha1'

/** A track as a scanner read it, before grouping. */
export interface IndexedTrack extends Omit<LibTrack, 'albumId'> {
  size: number
  audioScanVersion?: number
  scanIssue?: string
}

/** Stable id for a path or key (first 16 hex digits of its SHA-1). */
export function idFor(text: string): string {
  return sha1Hex(text).slice(0, 16)
}

/** The folder part of a path, for either kind of slash. */
export function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return i <= 0 ? (i === 0 ? path.slice(0, 1) : '.') : path.slice(0, i)
}

/** The last part of a path, for either kind of slash. */
export function baseOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(i + 1)
}

/**
 * Groups tracks into albums:
 * - by album tag and the album artist most of its tracks share (discs in
 *   separate folders join up);
 * - a folder that is mostly one album absorbs tracks with a stray album tag;
 * - a folder whose files carry many different album tags with one or two
 *   tracks each (a mixtape or genre folder) becomes one album named after
 *   the folder;
 * - files without an album tag group by folder.
 *
 * `scope` keeps libraries apart: albums from different sources never merge,
 * and their ids differ. The local library's scope is empty.
 */
export function groupAlbums(indexed: IndexedTrack[], scope = ''): { tracks: LibTrack[]; albums: LibAlbum[] } {
  const byDir = new Map<string, IndexedTrack[]>()
  for (const t of indexed) {
    const d = dirOf(t.path)
    let list = byDir.get(d)
    if (!list) byDir.set(d, (list = []))
    list.push(t)
  }

  const groups = new Map<string, { title: string; tracks: IndexedTrack[]; folderAlbum: boolean }>()
  const add = (key: string, title: string, t: IndexedTrack, folderAlbum: boolean): void => {
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { title, tracks: [], folderAlbum }))
    g.tracks.push(t)
  }

  for (const [dir, list] of byDir) {
    const folderTitle = baseOf(dir) || dir
    // This folder's tracks by album tag.
    const byTag = new Map<string, IndexedTrack[]>()
    const untagged: IndexedTrack[] = []
    for (const t of list) {
      if (!t.album) {
        untagged.push(t)
        continue
      }
      const k = normalise(t.album)
      let g = byTag.get(k)
      if (!g) byTag.set(k, (g = []))
      g.push(t)
    }

    const mixed = byTag.size >= 3 && list.length / byTag.size < 2.5
    if (mixed) {
      for (const t of list) add('dir:' + dir, folderTitle, t, true)
      continue
    }

    // A folder that is mostly one album keeps its stray one- or two-track
    // tags (a soundtrack song tagged with its own release) in that album.
    const ranked = [...byTag.values()].sort((x, y) => y.length - x.length)
    const main = ranked[0]
    const kept = main && main.length >= list.length * 0.6
      ? [[...main, ...ranked.slice(1).filter((g) => g.length <= 2).flat()], ...ranked.slice(1).filter((g) => g.length > 2)]
      : ranked
    for (const g of kept) {
      // Keyed by the album artist most of the tracks agree on, so one track
      // missing the tag doesn't split the album, and discs kept in separate
      // folders still join up.
      const title = g[0].album ?? folderTitle
      const who = majority(g.map((t) => t.albumArtist ?? t.artist ?? ''))
      for (const t of g) add('tag:' + normalise(who) + '|' + normalise(title), title, t, false)
    }
    for (const t of untagged) add('dir:' + dir, folderTitle, t, true)
  }

  const tracks: LibTrack[] = []
  const albums: LibAlbum[] = []
  for (const [key, g] of groups) {
    const albumId = idFor(scope + key)
    g.tracks.sort(
      (a, b) =>
        (a.discNo ?? 1) - (b.discNo ?? 1) ||
        (g.folderAlbum ? 0 : (a.trackNo ?? 9999) - (b.trackNo ?? 9999)) ||
        a.path.localeCompare(b.path, undefined, { numeric: true })
    )
    const artists = new Map<string, number>()
    for (const t of g.tracks) {
      const a = t.albumArtist ?? t.artist
      if (a) artists.set(a, (artists.get(a) ?? 0) + 1)
    }
    const ranked = [...artists.entries()].sort((a, b) => b[1] - a[1])
    const artist =
      ranked.length === 0 ? 'Unknown artist'
        : ranked.length > 2 && ranked[0][1] < g.tracks.length * 0.6 ? 'Various artists'
          : ranked[0][0]
    const years = g.tracks.map((t) => t.year).filter((y): y is number => y !== null)
    let duration = 0
    let addedAt = 0
    const ids: string[] = []
    for (const t of g.tracks) {
      const { size: _size, ...rest } = t
      tracks.push({ ...rest, albumId })
      ids.push(t.id)
      duration += t.duration
      addedAt = Math.max(addedAt, t.mtime)
    }
    albums.push({
      id: albumId,
      title: g.title,
      artist,
      year: years.length ? Math.min(...years) : null,
      trackIds: ids,
      duration,
      addedAt
    })
  }
  sortAlbums(albums)
  return { tracks, albums }
}

export function sortAlbums(albums: LibAlbum[]): LibAlbum[] {
  return albums.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }))
}

/** The most common non-empty value, or '' if there is none. */
function majority(values: string[]): string {
  const counts = new Map<string, number>()
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best = ''
  let n = 0
  for (const [v, c] of counts) {
    if (c > n) {
      best = v
      n = c
    }
  }
  return best
}

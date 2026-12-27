import { normalise, type LibAlbum, type LibTrack } from './library'
import { sha1Hex } from './sha1'

export interface IndexedTrack extends Omit<LibTrack, 'albumId'> {
  size: number
  audioScanVersion?: number
  scanIssue?: string
}

export const byText = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare
const byPath = new Intl.Collator(undefined, { numeric: true }).compare

export function idFor(text: string): string {
  return sha1Hex(text).slice(0, 16)
}

export function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return i <= 0 ? (i === 0 ? path.slice(0, 1) : '.') : path.slice(0, i)
}

export function baseOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(i + 1)
}

export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

function ranked(values: Array<string | null>): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])
}

export function groupAlbums(indexed: IndexedTrack[], scope = ''): { tracks: LibTrack[]; albums: LibAlbum[] } {
  const byDir = new Map<string, IndexedTrack[]>()
  for (const t of indexed) pushTo(byDir, dirOf(t.path), t)

  const groups = new Map<string, { title: string; tracks: IndexedTrack[]; folderAlbum: boolean }>()
  const add = (key: string, title: string, list: IndexedTrack[], folderAlbum: boolean): void => {
    if (!groups.has(key) && list.length) groups.set(key, { title, tracks: [], folderAlbum })
    for (const t of list) groups.get(key)!.tracks.push(t)
  }

  for (const [dir, list] of byDir) {
    const addFolder = (tracks: IndexedTrack[]): void => add('dir:' + dir, baseOf(dir) || dir, tracks, true)
    const byTag = new Map<string, IndexedTrack[]>()
    for (const t of list) if (t.album) pushTo(byTag, normalise(t.album), t)
    if (byTag.size >= 3 && list.length / byTag.size < 2.5) {
      addFolder(list)
      continue
    }

    let kept = [...byTag.values()].sort((x, y) => y.length - x.length)
    if (kept[0]?.length >= list.length * 0.6) {
      const [main, ...rest] = kept
      kept = [[...main, ...rest.filter((g) => g.length <= 2).flat()], ...rest.filter((g) => g.length > 2)]
    }
    for (const g of kept) {
      const title = g[0].album!
      const who = ranked(g.map((t) => t.albumArtist ?? t.artist))[0]?.[0] ?? ''
      add('tag:' + normalise(who) + '|' + normalise(title), title, g, false)
    }
    addFolder(list.filter((t) => !t.album))
  }

  const tracks: LibTrack[] = []
  const albums: LibAlbum[] = []
  for (const [key, g] of groups) {
    const albumId = idFor(scope + key)
    g.tracks.sort(
      (a, b) =>
        (a.discNo ?? 1) - (b.discNo ?? 1) ||
        (g.folderAlbum ? 0 : (a.trackNo ?? 9999) - (b.trackNo ?? 9999)) ||
        byPath(a.path, b.path)
    )
    for (const { size: _size, ...rest } of g.tracks) tracks.push({ ...rest, albumId })
    const artists = ranked(g.tracks.map((t) => t.albumArtist ?? t.artist))
    const years = g.tracks.flatMap((t) => t.year ?? [])
    albums.push({
      id: albumId,
      title: g.title,
      artist: artists.length > 2 && artists[0][1] < g.tracks.length * 0.6 ? 'Various artists' : artists[0]?.[0] ?? 'Unknown artist',
      year: years.length ? Math.min(...years) : null,
      trackIds: g.tracks.map((t) => t.id),
      duration: g.tracks.reduce((sum, t) => sum + t.duration, 0),
      addedAt: g.tracks.reduce((latest, t) => Math.max(latest, t.mtime), 0)
    })
  }
  return { tracks, albums: sortAlbums(albums) }
}

export function sortAlbums(albums: LibAlbum[]): LibAlbum[] {
  return albums.sort((a, b) => byText(a.title, b.title))
}

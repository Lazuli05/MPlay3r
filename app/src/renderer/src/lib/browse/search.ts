import { pushTo } from '@shared/group'
import { normalise, type LibAlbum, type LibTrack, type PlayStat } from '@shared/library'

export type SectionKind = 'songs' | 'albums' | 'artists'

export interface ArtistHit {
  name: string
  albums: LibAlbum[]
}

export interface SearchResults {
  order: SectionKind[]
  songs: LibTrack[]
  albums: LibAlbum[]
  artists: ArtistHit[]
}

const MAX_ALBUMS = 12
const MAX_ARTISTS = 8
const STRONG = 0.75
const CARRY = 3
const CARRIED = 0.6

const byName = new Intl.Collator().compare
const titleKeys = new WeakMap<object, string>()

function titleKey(x: { title: string }): string {
  let key = titleKeys.get(x)
  if (key === undefined) titleKeys.set(x, (key = normalise(x.title)))
  return key
}

const compact = (s: string): string => s.replace(/ /g, '')

export function matchScore(text: string, q: string): number {
  if (!text || !q) return 0
  if (text === q) return 1
  const tight = 0.05 * (q.length / text.length)
  if (text.startsWith(q)) return 0.9 + tight
  const ct = compact(text)
  const cq = compact(q)
  if (cq.length > 1 && ct.startsWith(cq)) return 0.85 + tight
  const words = text.split(' ')
  if (words.some((w) => w.startsWith(q))) return 0.75 + tight
  const qWords = q.split(' ')
  if (qWords.length > 1 && qWords.every((qw) => words.some((w) => w.startsWith(qw)))) return 0.65 + tight
  if (text.includes(q)) return 0.5 + tight
  if (cq.length > 2 && ct.includes(cq)) return 0.45
  return 0
}

export function search(
  query: string,
  tracks: LibTrack[],
  albums: LibAlbum[],
  albumById: Map<string, LibAlbum>,
  plays: Record<string, PlayStat>
): SearchResults {
  const q = normalise(query)
  if (!q) return { order: [], songs: [], albums: [], artists: [] }

  const songHits = tracks
    .map((t) => ({ t, s: matchScore(titleKey(t), q) }))
    .filter((h) => h.s > 0)
    .sort((a, b) => b.s - a.s || (plays[b.t.path]?.count ?? 0) - (plays[a.t.path]?.count ?? 0) || byName(a.t.title, b.t.title))

  const albumScore = new Map<LibAlbum, number>()
  const artistScore = new Map<string, number>()
  const raise = <K>(m: Map<K, number>, k: K, s: number): void => {
    if (s > (m.get(k) ?? 0)) m.set(k, s)
  }

  const byArtist = new Map<string, LibAlbum[]>()
  for (const a of albums) {
    raise(albumScore, a, matchScore(titleKey(a), q))
    pushTo(byArtist, a.artist, a)
  }
  for (const name of byArtist.keys()) raise(artistScore, name, matchScore(normalise(name), q))

  for (const { t, s } of songHits.slice(0, CARRY)) {
    const a = albumById.get(t.albumId)
    if (s < STRONG || !a) continue
    raise(albumScore, a, s * CARRIED)
    raise(artistScore, a.artist, s * CARRIED)
  }
  for (const [a, s] of albumScore) if (s >= STRONG) raise(artistScore, a.artist, s * CARRIED)

  const albumHits = [...albumScore].sort(([a, x], [b, y]) => y - x || byName(a.title, b.title)).slice(0, MAX_ALBUMS)
  const artistHits = [...artistScore].sort(([a, x], [b, y]) => y - x || byName(a, b)).slice(0, MAX_ARTISTS)
  const best: Array<[SectionKind, number | undefined]> = [
    ['artists', artistHits[0]?.[1]],
    ['albums', albumHits[0]?.[1]],
    ['songs', songHits[0]?.s]
  ]

  return {
    order: best.filter(([, s]) => s !== undefined).sort((a, b) => b[1]! - a[1]!).map(([kind]) => kind),
    songs: songHits.map((h) => h.t),
    albums: albumHits.map(([a]) => a),
    artists: artistHits.map(([name]) => ({
      name,
      albums: [...(byArtist.get(name) ?? [])].sort((x, y) => (y.year ?? 0) - (x.year ?? 0))
    }))
  }
}

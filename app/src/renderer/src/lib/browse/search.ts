// Library search: songs, albums and artists, each scored by how well its name
// matches. The best-matching kind comes first. A strong song match also
// brings its album and artist along (searching "365" shows the song, its
// album and its artist), ranked below direct matches.

import { normalise, type LibAlbum, type LibTrack, type PlayStat } from '@shared/library'

export type SectionKind = 'songs' | 'albums' | 'artists'

export interface ArtistHit {
  name: string
  /** Newest first. */
  albums: LibAlbum[]
}

export interface SearchResults {
  /** Kinds with results, best match first. */
  order: SectionKind[]
  songs: LibTrack[]
  albums: LibAlbum[]
  artists: ArtistHit[]
}

const MAX_ALBUMS = 12
const MAX_ARTISTS = 8
/** Song matches this strong bring their album and artist along. */
const STRONG = 0.75
/** How many of the best songs may bring their album and artist. */
const CARRY = 3
/** Albums and artists brought along by a song rank below direct matches. */
const CARRIED = 0.6

const compact = (s: string): string => s.replace(/ /g, '')

/** 0..1: exact > starts with > a word starts with > contains. */
export function matchScore(text: string, q: string): number {
  if (!text || !q) return 0
  if (text === q) return 1
  // Longer names score a little lower, so "Legion" beats "Legions of the Night".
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
  const empty: SearchResults = { order: [], songs: [], albums: [], artists: [] }
  if (!q) return empty

  // Songs match on their title only: searching an artist shouldn't list all their songs.
  const songHits = tracks
    .map((t) => ({ t, s: matchScore(normalise(t.title), q) }))
    .filter((h) => h.s > 0)
    .sort((a, b) => b.s - a.s || (plays[b.t.path]?.count ?? 0) - (plays[a.t.path]?.count ?? 0) || a.t.title.localeCompare(b.t.title))

  const albumScore = new Map<string, number>()
  const raise = (m: Map<string, number>, k: string, s: number): void => {
    if (s > (m.get(k) ?? 0)) m.set(k, s)
  }
  for (const a of albums) {
    const s = matchScore(normalise(a.title), q)
    if (s > 0) raise(albumScore, a.id, s)
  }

  // Artists, as album artists with their albums.
  const byArtist = new Map<string, LibAlbum[]>()
  for (const a of albums) {
    let list = byArtist.get(a.artist)
    if (!list) byArtist.set(a.artist, (list = []))
    list.push(a)
  }
  const artistScore = new Map<string, number>()
  for (const name of byArtist.keys()) {
    const s = matchScore(normalise(name), q)
    if (s > 0) raise(artistScore, name, s)
  }

  // The best songs bring their album and artist; strong album matches bring their artist.
  for (const h of songHits.slice(0, CARRY)) {
    if (h.s < STRONG) break
    const a = albumById.get(h.t.albumId)
    if (!a) continue
    raise(albumScore, a.id, h.s * CARRIED)
    raise(artistScore, a.artist, h.s * CARRIED)
  }
  for (const [id, s] of [...albumScore]) {
    const a = albumById.get(id)
    if (a && s >= STRONG) raise(artistScore, a.artist, s * CARRIED)
  }

  const albumHits = [...albumScore]
    .map(([id, s]) => ({ a: albumById.get(id), s }))
    .filter((h): h is { a: LibAlbum; s: number } => !!h.a)
    .sort((x, y) => y.s - x.s || x.a.title.localeCompare(y.a.title))
    .slice(0, MAX_ALBUMS)
  const artistHits = [...artistScore]
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
    .slice(0, MAX_ARTISTS)

  const best: Array<[SectionKind, number]> = []
  if (songHits.length) best.push(['songs', songHits[0].s])
  if (albumHits.length) best.push(['albums', albumHits[0].s])
  if (artistHits.length) best.push(['artists', artistHits[0][1]])
  // Ties go to artists, then albums: the broader thing first.
  const rank: Record<SectionKind, number> = { artists: 0, albums: 1, songs: 2 }
  best.sort((a, b) => b[1] - a[1] || rank[a[0]] - rank[b[0]])

  return {
    order: best.map((b) => b[0]),
    songs: songHits.map((h) => h.t),
    albums: albumHits.map((h) => h.a),
    artists: artistHits.map(([name]) => ({
      name,
      albums: [...(byArtist.get(name) ?? [])].sort((x, y) => (y.year ?? 0) - (x.year ?? 0))
    }))
  }
}

import { untrack } from 'svelte'
import { normalise, type LibAlbum, type Playlist } from '@shared/library'
import { library } from './library.svelte'
import { search } from '../browse/search'

export type BrowseTab = 'albums' | 'playlists' | 'all'
export type SortKey = 'last' | 'most' | 'added' | 'released' | 'album' | 'artist'

export const SORTS: Array<{ id: SortKey; label: string }> = [
  { id: 'last', label: 'Last listened' },
  { id: 'most', label: 'Most listened' },
  { id: 'added', label: 'Recently added' },
  { id: 'released', label: 'Release date' },
  { id: 'album', label: 'Album' },
  { id: 'artist', label: 'Artist' }
]

export type Detail = { kind: 'album' | 'playlist' | 'daylist'; id: string } | null

export type Item =
  | { kind: 'album'; album: LibAlbum }
  | { kind: 'playlist'; playlist: Playlist }
  | { kind: 'artist'; name: string; albums: LibAlbum[] }

interface Saved {
  sort: SortKey
  panelOpen: boolean
  panelWidth: number
  cardSize: number
}

const KEY = 'muq.browse.v1'
export const PANEL_MIN = 300

function load(): Saved {
  const d: Saved = { sort: 'last', panelOpen: false, panelWidth: 360, cardSize: 168 }
  try {
    return { ...d, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>) }
  } catch {
    return d
  }
}

const byText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
const sortName = (s: string): string => s.replace(/^(the|a|an)\s+/i, '')

class Browse {
  tab = $state<BrowseTab>('albums')
  query = $state('')
  sort = $state<SortKey>('last')
  detail = $state<Detail>(null)
  artist = $state<string | null>(null)
  searchReturn = $state<string | null>(null)
  panelOpen = $state(false)
  panelWidth = $state(360)
  cardSize = $state(168)
  live = $state(true)
  private sortStats = $state.raw(new Map<string, { count: number; last: number }>())

  constructor() {
    this.reload()
    $effect.root(() => {
      $effect(() => {
        if (!this.live && untrack(() => this.sortStats.size) > 0 && Object.keys(library.plays).length > 0) return
        const m = new Map<string, { count: number; last: number }>()
        for (const [id, s] of library.albumStats) m.set('a:' + id, s)
        for (const p of library.playlists) m.set('p:' + p.id, library.stats(p.paths))
        this.sortStats = m
      })
      $effect(() => {
        const data: Saved = { sort: this.sort, panelOpen: this.panelOpen, panelWidth: this.panelWidth, cardSize: this.cardSize }
        localStorage.setItem(KEY, JSON.stringify(data))
      })
    })
  }

  reload(): void {
    const { sort, panelOpen, panelWidth, cardSize } = load()
    Object.assign(this, { sort, panelOpen, panelWidth, cardSize })
  }

  show(tab: BrowseTab): void {
    this.query = ''
    this.searchReturn = null
    this.tab = tab
    this.detail = null
    this.artist = null
  }

  open(detail: Detail): void {
    this.detail = detail
  }

  openArtist(name: string): void {
    this.searchReturn = this.query.trim() ? this.query : null
    this.query = ''
    this.detail = null
    this.artist = name
  }

  closeArtist(): void {
    this.artist = null
    if (this.searchReturn) this.query = this.searchReturn
    this.searchReturn = null
  }

  results = $derived(search(this.query, library.snap.tracks, library.snap.albums, library.albumById, library.plays))

  items = $derived.by((): Item[] => {
    const q = normalise(this.query)
    const words = q ? q.split(' ') : []
    const matches = (text: string): boolean => words.every((w) => text.includes(w))

    let albums = this.tab === 'playlists' ? [] : library.snap.albums
    let playlists = this.tab === 'albums' ? [] : library.playlists
    if (words.length) {
      albums = albums.filter((a) => matches(library.albumSearch.get(a.id) ?? ''))
      playlists = playlists.filter((p) => matches(normalise(p.name)))
    }
    if (this.artist) albums = albums.filter((a) => a.artist === this.artist)

    const stat = (it: Item): { count: number; last: number } =>
      (it.kind === 'album' ? this.sortStats.get('a:' + it.album.id)
        : it.kind === 'playlist' ? this.sortStats.get('p:' + it.playlist.id)
          : undefined) ?? { count: 0, last: 0 }
    const name = (it: Item): string => (it.kind === 'album' ? it.album.title : it.kind === 'playlist' ? it.playlist.name : it.name)
    const added = (it: Item): number => (it.kind === 'album' ? it.album.addedAt : it.kind === 'playlist' ? it.playlist.createdAt : 0)

    let items: Item[] = [
      ...albums.map((album): Item => ({ kind: 'album', album })),
      ...playlists.map((playlist): Item => ({ kind: 'playlist', playlist }))
    ]

    switch (this.sort) {
      case 'last':
        items.sort((a, b) => stat(b).last - stat(a).last || byText(name(a), name(b)))
        break
      case 'most':
        items.sort((a, b) => stat(b).count - stat(a).count || byText(name(a), name(b)))
        break
      case 'added':
        items.sort((a, b) => added(b) - added(a) || byText(name(a), name(b)))
        break
      case 'released': {
        const year = (it: Item): number => (it.kind === 'album' && it.album.year ? it.album.year : -Infinity)
        const rank = (it: Item): number => (it.kind === 'playlist' ? 2 : year(it) === -Infinity ? 1 : 0)
        const artist = (it: Item): string => (it.kind === 'album' ? sortName(it.album.artist) : '')
        items.sort((a, b) =>
          rank(a) - rank(b) || (rank(a) === 0 ? year(b) - year(a) : 0) ||
          byText(artist(a), artist(b)) || byText(name(a), name(b)))
        break
      }
      case 'album':
        items.sort((a, b) => byText(sortName(name(a)), sortName(name(b))))
        break
      case 'artist': {
        if (this.artist) {
          items.sort((a, b) =>
            a.kind === 'album' && b.kind === 'album'
              ? (a.album.year ?? 0) - (b.album.year ?? 0) || byText(a.album.title, b.album.title)
              : 0
          )
          break
        }
        const groups = new Map<string, LibAlbum[]>()
        for (const a of albums) {
          let g = groups.get(a.artist)
          if (!g) groups.set(a.artist, (g = []))
          g.push(a)
        }
        const stacks: Item[] = [...groups.entries()]
          .sort((a, b) => byText(sortName(a[0]), sortName(b[0])))
          .map(([artist, list]): Item =>
            list.length === 1
              ? { kind: 'album', album: list[0] }
              : { kind: 'artist', name: artist, albums: list.sort((x, y) => (y.year ?? 0) - (x.year ?? 0)) }
          )
        items = [
          ...stacks,
          ...[...playlists].sort((a, b) => byText(a.name, b.name)).map((playlist): Item => ({ kind: 'playlist', playlist }))
        ]
        break
      }
    }
    return items
  })
}

export const browse = new Browse()

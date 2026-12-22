export interface LibTrack {
  bitrateKbps?: number
  id: string
  path: string
  title: string
  artist: string | null
  album: string | null
  albumArtist: string | null
  trackNo: number | null
  discNo: number | null
  year: number | null
  genre: string | null
  duration: number
  albumId: string
  mtime: number
}

export interface LibAlbum {
  id: string
  title: string
  artist: string
  year: number | null
  trackIds: string[]
  duration: number
  addedAt: number
}

export interface PlayStat {
  count: number
  last: number
}

export interface Playlist {
  id: string
  name: string
  paths: string[]
  createdAt: number
  updatedAt: number
}

export interface ScanProgress {
  running: boolean
  done: number
  total: number
  changes: number
  current: string | null
}

export interface LibrarySnapshot {
  skipped?: Array<{ path: string; reason: string }>
  folders: string[]
  tracks: LibTrack[]
  albums: LibAlbum[]
  plays: Record<string, PlayStat>
  playlists: Playlist[]
  scannedAt: number | null
}

export const EMPTY_LIBRARY: LibrarySnapshot = {
  folders: [],
  tracks: [],
  albums: [],
  plays: {},
  playlists: [],
  scannedAt: null
}

export const AUDIO_EXTENSIONS = ['flac', 'mp3', 'm4a', 'aac', 'alac', 'ogg', 'oga', 'wav', 'aif', 'aiff', 'opus', 'wv', 'ape', 'mka']

export function normalise(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

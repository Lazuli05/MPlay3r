// The music library: what the scanner found, how it's grouped into albums,
// play statistics and playlists. Built in the main process, sent to the UI.

export interface LibTrack {
  bitrateKbps?: number
  /** Stable id: hash of the path. */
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
  /** Seconds, 0 when unknown. */
  duration: number
  albumId: string
  /** File modification time (ms), used to skip unchanged files and as "date added". */
  mtime: number
}

export interface LibAlbum {
  id: string
  title: string
  artist: string
  year: number | null
  /** Track ids in play order (disc, track number, file name). */
  trackIds: string[]
  duration: number
  /** Newest file time in the album. */
  addedAt: number
}

export interface PlayStat {
  count: number
  /** ms since epoch */
  last: number
}

export interface Playlist {
  id: string
  name: string
  /** Paths, so a playlist survives rescans. */
  paths: string[]
  createdAt: number
  updatedAt: number
}

export interface ScanProgress {
  running: boolean
  done: number
  total: number
  /** Folder or file being read, for display. */
  current: string | null
}

export interface LibrarySnapshot {
  skipped?: Array<{ path: string; reason: string }>
  folders: string[]
  tracks: LibTrack[]
  albums: LibAlbum[]
  /** Keyed by track path. */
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

/** Lower-case, accent- and punctuation-free text for matching and grouping. */
export function normalise(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

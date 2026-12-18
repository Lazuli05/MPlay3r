// State carried across an Electron <-> browser handoff so settings, queue and
// view stay identical without interrupting playback.

export type PlayOrigin =
  | { kind: 'album'; id: string }
  | { kind: 'playlist'; id: string }
  | { kind: 'daylist'; id: string }
  | { kind: 'artist'; name: string }

export interface HandoffState {
  queue: string[]
  source: string[]
  origin?: PlayOrigin | null
  view?: 'now-playing' | 'albums' | 'playlists' | 'settings'
  detail?: { kind: 'album'; id: string } | { kind: 'playlist'; id: string } | { kind: 'daylist'; id: string } | null
  storage?: Record<string, string | null>
}

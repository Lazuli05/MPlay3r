// Menu entries shared by album and playlist track lists, and by cards.

import type { PlayOrigin } from '@shared/handoff'
import { browse } from '../state/browse.svelte'
import { dj } from '../state/dj.svelte'
import { library } from '../state/library.svelte'
import { player } from '../state/player.svelte'
import { settings } from '../state/settings.svelte'
import { openMenu, type MenuItem } from './Menu.svelte'

/** Play next / add to queue / Start DJ / add to playlist for a set of tracks. */
export function queueItems(
  paths: string[],
  newPlaylistName: string,
  exceptPlaylist?: string,
  kind?: 'track' | 'album' | 'playlist',
  origin?: PlayOrigin | null
): MenuItem[] {
  // Most recently changed first, as the ones you're building are usually there.
  const lists = library.playlists
    .filter((p) => p.id !== exceptPlaylist)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  /** "Added" when the playlist already has every one of these songs. */
  const noteFor = (p: (typeof lists)[number]): string | undefined => {
    if (paths.length === 0) return undefined
    const have = new Set(p.paths)
    return paths.every((x) => have.has(x)) ? 'Added' : undefined
  }
  const items: MenuItem[] = [
    { label: 'Play next', action: () => player.playNext(paths) },
    { label: 'Add to queue', action: () => player.enqueue(paths) }
  ]
  if (paths.length === 1 && (kind === undefined || kind === 'track')) {
    items.push({ label: 'Start DJ here', action: () => void dj.startFrom(paths[0]) })
  } else if (paths.length > 0 && kind === 'album') {
    items.push({ label: 'Start DJ from this album', action: () => dj.startFromCollection(paths, origin ?? null) })
  } else if (paths.length > 0 && kind === 'playlist') {
    items.push({ label: 'Start DJ from this playlist', action: () => dj.startFromCollection(paths, origin ?? null) })
  }
  items.push({
    label: 'Add to playlist',
    items: [
      {
        label: '+ New playlist',
        action: async () => {
          const p = await library.createPlaylist(newPlaylistName, paths)
          browse.open({ kind: 'playlist', id: p.id })
          if (settings.view !== 'albums' && settings.view !== 'playlists') settings.view = 'playlists'
        }
      },
      ...lists.map((p, i) => ({
        label: p.name,
        note: noteFor(p),
        divide: i === 0,
        action: () => void library.addToPlaylist(p.id, paths)
      }))
    ]
  })
  return items
}

/** Context menu for the currently playing track (player cover art & console). */
export function openCurrentTrackMenu(e: MouseEvent): void {
  const path = player.status.path
  if (!path) return
  const track = library.trackByPath.get(path)
  const title =
    track?.title ??
    player.meta?.title ??
    (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, '')
  const items: MenuItem[] = []
  if (track?.albumId && library.albumById.has(track.albumId)) {
    const albumId = track.albumId
    items.push({
      label: 'Go to album',
      action: () => {
        browse.show('albums')
        browse.open({ kind: 'album', id: albumId })
        settings.view = 'albums'
      }
    })
  }
  items.push(...queueItems([path], title, undefined, 'track'))
  openMenu(e, items)
}

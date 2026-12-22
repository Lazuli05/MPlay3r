import type { PlayOrigin } from '@shared/handoff'
import type { Playlist } from '@shared/library'
import { titleFromPath } from '@shared/meta'
import { browse } from '../state/browse.svelte'
import { dj } from '../state/dj.svelte'
import { library } from '../state/library.svelte'
import { player } from '../state/player.svelte'
import { settings } from '../state/settings.svelte'
import { ask } from '../ui/Confirm.svelte'
import { openMenu, type MenuItem } from './Menu.svelte'

export async function confirmDelete(p: Playlist): Promise<boolean> {
  const ok = await ask({ title: `Delete "${p.name}"?`, message: 'The songs stay in your library.', confirm: 'Delete', danger: true })
  if (ok) void library.deletePlaylist(p.id)
  return ok
}

export function albumItems(id: string | null | undefined): MenuItem[] {
  if (!id || !library.albumById.has(id)) return []
  const action = (): void => {
    browse.show('albums')
    browse.open({ kind: 'album', id })
    settings.view = 'albums'
  }
  return [{ label: 'Go to album', action }]
}

export function queueItems(
  paths: string[],
  newPlaylistName: string,
  exceptPlaylist?: string,
  kind: 'track' | 'album' | 'playlist' = 'track',
  origin?: PlayOrigin | null
): MenuItem[] {
  const lists = library.playlists
    .filter((p) => p.id !== exceptPlaylist)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const noteFor = (p: (typeof lists)[number]): string | undefined => {
    if (paths.length === 0) return undefined
    const have = new Set(p.paths)
    return paths.every((x) => have.has(x)) ? 'Added' : undefined
  }
  const items: MenuItem[] = [
    { label: 'Play next', action: () => player.playNext(paths) },
    { label: 'Add to queue', action: () => player.enqueue(paths) }
  ]
  if (kind !== 'track') {
    if (paths.length > 0) items.push({ label: `Start DJ from this ${kind}`, action: () => dj.startFromCollection(paths, origin ?? null) })
  } else if (paths.length === 1) items.push({ label: 'Start DJ here', action: () => void dj.startFrom(paths[0]) })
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

export function openCurrentTrackMenu(e: MouseEvent): void {
  const path = player.status.path
  if (!path) return
  const track = library.trackByPath.get(path)
  const title = track?.title ?? player.meta?.title ?? titleFromPath(path)
  openMenu(e, [...albumItems(track?.albumId), ...queueItems([path], title)])
}

// Menu entries shared by album and playlist track lists, and by cards.

import { browse } from '../state/browse.svelte'
import { library } from '../state/library.svelte'
import { player } from '../state/player.svelte'
import type { MenuItem } from './Menu.svelte'

/** Play next / add to queue / add to playlist for a set of tracks. */
export function queueItems(paths: string[], newPlaylistName: string, exceptPlaylist?: string): MenuItem[] {
  const lists = library.playlists.filter((p) => p.id !== exceptPlaylist)
  return [
    { label: 'Play next', action: () => player.playNext(paths) },
    { label: 'Add to queue', action: () => player.enqueue(paths) },
    {
      label: 'Add to playlist',
      items: [
        ...lists.map((p) => ({ label: p.name, action: () => void library.addToPlaylist(p.id, paths) })),
        {
          label: '+ New playlist',
          action: async () => {
            const p = await library.createPlaylist(newPlaylistName, paths)
            browse.open({ kind: 'playlist', id: p.id })
          }
        }
      ]
    }
  ]
}

import type { LibAlbum } from '@shared/library'
import { dj } from './dj.svelte'
import { library } from './library.svelte'
import { player } from './player.svelte'

const currentOrigin = () => (dj.reasons[player.status.path ?? ''] ? null : player.origin)

export function albumsLive(albums: LibAlbum[], artist: string): boolean {
  const playing = library.trackByPath.get(player.status.path ?? '')?.albumId
  const origin = currentOrigin()
  return albums.some((a) => a.id === playing) &&
    (origin === null ||
      (origin.kind === 'artist' && origin.name === artist) ||
      (origin.kind === 'album' && albums.some((a) => a.id === origin.id)))
}

export function listLive(kind: 'playlist' | 'daylist', list: { id: string; paths: string[] }): boolean {
  const origin = currentOrigin()
  return origin?.kind === kind && origin.id === list.id && list.paths.includes(player.status.path ?? '')
}

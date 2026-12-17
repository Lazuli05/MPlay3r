<script lang="ts">
  // One tile on the album wall: an album, a playlist, a daylist, or an
  // artist's stack of albums. Clicking opens it; the round button plays it
  // straight away.
  import type { Item } from '../state/browse.svelte'
  import { daylists, type Daylist } from '../state/daylists.svelte'
  import { browse } from '../state/browse.svelte'
  import { library } from '../state/library.svelte'
  import { player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'
  import Cover from './Cover.svelte'
  import { tilt } from '../ui/tilt'
  import { downloads } from '../state/downloads.svelte'
  import DownloadBadge from './DownloadBadge.svelte'

  let { item }: { item: Item | { kind: 'daylist'; daylist: Daylist } } = $props()

  // Tagger is adding songs to this album right now.
  const fetching = $derived(item.kind === 'album' ? downloads.forLibraryAlbum(item.album.id) : undefined)

  const playingAlbum = $derived(player.status.path ? library.trackByPath.get(player.status.path)?.albumId ?? null : null)

  const info = $derived.by(() => {
    switch (item.kind) {
      case 'album':
        return {
          title: item.album.title,
          sub: [item.album.artist, item.album.year].filter(Boolean).join(' · '),
          ids: [item.album.id],
          live: playingAlbum === item.album.id
        }
      case 'playlist': {
        const n = library.playlistTracks(item.playlist).length
        return { title: item.playlist.name, sub: `Playlist · ${n} song${n === 1 ? '' : 's'}`, ids: library.playlistAlbums(item.playlist), live: false }
      }
      case 'daylist': {
        const tracks = daylists.tracks(item.daylist)
        const ids: string[] = []
        for (const t of tracks) {
          if (!ids.includes(t.albumId)) ids.push(t.albumId)
          if (ids.length === 4) break
        }
        return { title: item.daylist.name, sub: `Daylist · ${tracks.length} songs`, ids, live: false }
      }
      case 'artist':
        return {
          title: item.name,
          sub: `${item.albums.length} album${item.albums.length === 1 ? '' : 's'}`,
          ids: item.albums.map((a) => a.id),
          live: item.albums.some((a) => a.id === playingAlbum)
        }
    }
  })

  function open(): void {
    if (item.kind === 'album') browse.open({ kind: 'album', id: item.album.id })
    else if (item.kind === 'playlist') browse.open({ kind: 'playlist', id: item.playlist.id })
    else if (item.kind === 'daylist') browse.open({ kind: 'daylist', id: item.daylist.id })
    else browse.openArtist(item.name)
  }

  function play(): void {
    if (item.kind === 'album') library.playAlbum(item.album)
    else if (item.kind === 'playlist') library.playPlaylist(item.playlist)
    else if (item.kind === 'daylist') player.playPaths(daylists.tracks(item.daylist).map((t) => t.path), 0)
    else {
      const paths = item.albums.flatMap((a) => library.albumTracks(a).map((t) => t.path))
      player.playPaths(paths, 0)
    }
  }
</script>

<div class="card card-{item.kind}" class:live={info.live}>
  <button class="card-main" onclick={open} title={info.title}>
    <div class="card-art" use:tilt>
      {#if item.kind === 'artist'}
        <div class="stack">
          {#each info.ids.slice(0, 3).reverse() as id, i (id)}
            <div class="stack-layer" style:--depth={Math.min(info.ids.length, 3) - 1 - i}>
              <Cover ids={[id]} />
            </div>
          {/each}
        </div>
      {:else}
        <Cover ids={info.ids} />
      {/if}
      {#if fetching}<DownloadBadge id={fetching.id} />{/if}
    </div>
    <span class="card-title">{info.title}</span>
    <span class="card-sub">{info.sub}</span>
  </button>
  <button class="card-play" onclick={play} aria-label="Play {info.title}" title="Play">
    <Icon name="play" size={20} />
  </button>
</div>

<style>
  .card {
    position: relative;
    min-width: 0;
    container-type: inline-size;
  }
  .card-main {
    display: flex;
    flex-direction: column;
    gap: 3px;
    width: 100%;
    text-align: left;
    cursor: pointer;
    padding: 0;
  }
  .card-art {
    position: relative;
    margin-bottom: 8px;
  }
  .card-title,
  .card-sub {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .card-play {
    position: absolute;
    /* Bottom-right corner of the art (the art is square and as wide as the card). */
    right: 10px;
    top: calc(100cqw - 54px);
    display: grid;
    place-items: center;
    cursor: pointer;
    opacity: 0;
    translate: 0 6px;
    transition: opacity 0.18s ease, translate 0.18s var(--ease-out);
  }
  .card:hover .card-play {
    opacity: 1;
    translate: 0 0;
  }
  .stack {
    position: relative;
    aspect-ratio: 1;
  }
  .stack-layer {
    position: absolute;
    inset: 0;
    translate: calc(var(--depth) * 7px) calc(var(--depth) * -7px);
    scale: calc(1 - var(--depth) * 0.06);
    transform-origin: top right;
    filter: brightness(calc(1 - var(--depth) * 0.22));
  }
</style>

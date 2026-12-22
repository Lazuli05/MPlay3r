<script lang="ts">
  import type { Item } from '../state/browse.svelte'
  import { daylists, type Daylist } from '../state/daylists.svelte'
  import { browse } from '../state/browse.svelte'
  import { albumsLive, listLive } from '../state/live'
  import { library } from '../state/library.svelte'
  import { player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'
  import Cover from './Cover.svelte'
  import SwirlCover from './SwirlCover.svelte'
  import { eqBars } from '../ui/eqBars'
  import { tilt } from '../ui/tilt'
  import { downloads } from '../state/downloads.svelte'
  import DownloadBadge from './DownloadBadge.svelte'

  let { item }: { item: Item | { kind: 'daylist'; daylist: Daylist } } = $props()

  const fetching = $derived(item.kind === 'album' ? downloads.forLibraryAlbum(item.album.id) : undefined)

  const info = $derived.by(() => {
    switch (item.kind) {
      case 'album':
        return {
          title: item.album.title,
          sub: [item.album.artist, item.album.year].filter(Boolean).join(' · '),
          ids: [item.album.id],
          live: albumsLive([item.album], item.album.artist)
        }
      case 'playlist': {
        const n = library.playlistTracks(item.playlist).length
        return {
          title: item.playlist.name,
          sub: `Playlist · ${n} song${n === 1 ? '' : 's'}`,
          ids: [],
          live: listLive('playlist', item.playlist)
        }
      }
      case 'daylist': {
        const tracks = daylists.tracks(item.daylist)

        return {
          title: item.daylist.name,
          sub: `Daylist · ${tracks.length} songs`,
          ids: [],
          live: listLive('daylist', item.daylist)
        }
      }
      case 'artist':
        return {
          title: item.name,
          sub: `${item.albums.length} album${item.albums.length === 1 ? '' : 's'}`,
          ids: item.albums.map((a) => a.id),
          live: albumsLive(item.albums, item.name)
        }
    }
  })

  const isPlaying = $derived(info.live && player.playing)

  function open(): void {
    if (item.kind === 'album') browse.open({ kind: 'album', id: item.album.id })
    else if (item.kind === 'playlist') browse.open({ kind: 'playlist', id: item.playlist.id })
    else if (item.kind === 'daylist') browse.open({ kind: 'daylist', id: item.daylist.id })
    else browse.openArtist(item.name)
  }

  function play(): void {
    if (info.live) player.toggle()
    else if (item.kind === 'album') library.playAlbum(item.album)
    else if (item.kind === 'playlist') library.playPlaylist(item.playlist)
    else if (item.kind === 'daylist') daylists.play(item.daylist)
    else {
      const paths = item.albums.flatMap((a) => library.albumTracks(a).map((t) => t.path))
      player.playPaths(paths, undefined, true, true, { kind: 'artist', name: item.name })
    }
  }
</script>

<div class="card card-{item.kind}" class:live={info.live} class:playing={isPlaying}>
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
      {:else if item.kind === 'playlist'}
        <SwirlCover id={item.playlist.id} tracks={library.playlistTracks(item.playlist)} />
      {:else if item.kind === 'daylist'}
        <SwirlCover id={item.daylist.id} tracks={daylists.tracks(item.daylist)} />
      {:else}
        <Cover ids={info.ids} />
      {/if}
      {#if fetching}<DownloadBadge id={fetching.id} />{/if}
    </div>
    <span class="card-title">{info.title}</span>
    <span class="card-sub">{info.sub}</span>
  </button>
  <button
    class="card-play"
    class:playing={isPlaying}
    onclick={play}
    aria-label={isPlaying ? `Pause ${info.title}` : `Play ${info.title}`}
    title={isPlaying ? 'Pause' : 'Play'}
  >
    {#if isPlaying}
      <span class="eq" aria-hidden="true" use:eqBars><i></i><i></i><i></i></span>
      <span class="pause-icon" aria-hidden="true"><Icon name="pause" size={20} /></span>
    {:else}
      <Icon name="play" size={20} />
    {/if}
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
    right: 10px;
    top: calc(100cqw - 54px);
    display: grid;
    place-items: center;
    cursor: pointer;
    opacity: 0;
    translate: 0 6px;
    transition: opacity 0.18s ease, translate 0.18s var(--ease-out);
  }
  .card:hover .card-play,
  .card.playing .card-play {
    opacity: 1;
    translate: 0 0;
  }
  .card-play .eq,
  .card-play .pause-icon {
    grid-area: 1 / 1;
    transition: opacity 0.15s ease;
  }
  .card-play .pause-icon {
    opacity: 0;
    display: grid;
    place-items: center;
  }
  @media (hover: hover) {
    .card-play.playing:hover .eq {
      opacity: 0;
    }
    .card-play.playing:hover .pause-icon {
      opacity: 1;
    }
  }
  .eq {
    display: inline-flex;
    gap: 3px;
    align-items: flex-end;
    height: 15px;
  }
  .eq i {
    width: 3px;
    height: 15px;
    border-radius: 1.5px;
    transform-origin: bottom;
    background: currentColor;
    transform: scaleY(0.25);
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

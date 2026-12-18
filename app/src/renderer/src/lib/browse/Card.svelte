<script lang="ts">
  // One tile on the album wall: an album, a playlist, a daylist, or an
  // artist's stack of albums. Clicking opens it; the round button plays it
  // straight away.
  import type { Item } from '../state/browse.svelte'
  import { daylists, type Daylist } from '../state/daylists.svelte'
  import { browse } from '../state/browse.svelte'
  import { dj } from '../state/dj.svelte'
  import { library } from '../state/library.svelte'
  import { player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'
  import Cover from './Cover.svelte'
  import { eqBars } from '../ui/eqBars'
  import { tilt } from '../ui/tilt'
  import { downloads } from '../state/downloads.svelte'
  import DownloadBadge from './DownloadBadge.svelte'

  let { item }: { item: Item | { kind: 'daylist'; daylist: Daylist } } = $props()

  // Tagger is adding songs to this album right now.
  const fetching = $derived(item.kind === 'album' ? downloads.forLibraryAlbum(item.album.id) : undefined)

  // Derived once so ~10 Hz status ticks don't re-evaluate cards unless path/origin/playing change.
  const curPath = $derived(player.status.path)
  const playingAlbum = $derived(curPath ? library.trackByPath.get(curPath)?.albumId ?? null : null)
  // Once DJ starts picking tracks after a collection ends, that collection is no longer playing.
  const origin = $derived(curPath !== null && dj.reasons[curPath] ? null : player.origin)

  const info = $derived.by(() => {
    switch (item.kind) {
      case 'album':
        return {
          title: item.album.title,
          sub: [item.album.artist, item.album.year].filter(Boolean).join(' · '),
          ids: [item.album.id],
          live:
            playingAlbum === item.album.id &&
            (origin === null ||
              (origin.kind === 'album' && origin.id === item.album.id) ||
              (origin.kind === 'artist' && origin.name === item.album.artist))
        }
      case 'playlist': {
        const n = library.playlistTracks(item.playlist).length
        return {
          title: item.playlist.name,
          sub: `Playlist · ${n} song${n === 1 ? '' : 's'}`,
          ids: library.playlistAlbums(item.playlist),
          live:
            curPath !== null &&
            origin?.kind === 'playlist' &&
            origin.id === item.playlist.id &&
            item.playlist.paths.includes(curPath)
        }
      }
      case 'daylist': {
        const tracks = daylists.tracks(item.daylist)
        const ids: string[] = []
        for (const t of tracks) {
          if (!ids.includes(t.albumId)) ids.push(t.albumId)
          if (ids.length === 4) break
        }
        return {
          title: item.daylist.name,
          sub: `Daylist · ${tracks.length} songs`,
          ids,
          live:
            curPath !== null &&
            origin?.kind === 'daylist' &&
            origin.id === item.daylist.id &&
            item.daylist.paths.includes(curPath)
        }
      }
      case 'artist':
        return {
          title: item.name,
          sub: `${item.albums.length} album${item.albums.length === 1 ? '' : 's'}`,
          ids: item.albums.map((a) => a.id),
          live:
            item.albums.some((a) => a.id === playingAlbum) &&
            (origin === null ||
              (origin.kind === 'artist' && origin.name === item.name) ||
              (origin.kind === 'album' && item.albums.some((a) => a.id === origin.id)))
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
    if (info.live) {
      player.toggle()
      return
    }
    if (item.kind === 'album') library.playAlbum(item.album)
    else if (item.kind === 'playlist') library.playPlaylist(item.playlist)
    else if (item.kind === 'daylist') daylists.play(item.daylist)
    else {
      const paths = item.albums.flatMap((a) => library.albumTracks(a).map((t) => t.path))
      player.playPaths(paths, 0, true, true, { kind: 'artist', name: item.name })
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
    /* Moved by the eqBars action on the shared frame clock (see ui/eqBars.ts). */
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

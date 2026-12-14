<script lang="ts">
  // Search results in three parts, best match first: songs as a compact list,
  // albums as cards, artists as their stack of albums. Each part has its name
  // above a thin line.
  import type { LibTrack } from '@shared/library'
  import { browse } from '../state/browse.svelte'
  import { library } from '../state/library.svelte'
  import { clock, player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'
  import Card from './Card.svelte'
  import OnlineResults from './OnlineResults.svelte'
  import Cover from './Cover.svelte'
  import { openMenu } from './Menu.svelte'
  import { queueItems } from './trackMenu'

  const SONGS_FIRST = 8
  const SONGS_MORE = 40

  const res = $derived(browse.results)
  let songLimit = $state(SONGS_FIRST)
  // A new search starts with the short list again.
  $effect(() => {
    void browse.query
    songLimit = SONGS_FIRST
  })

  const LABELS = { songs: 'Songs', albums: 'Albums', artists: 'Artists' } as const

  function playSong(t: LibTrack): void {
    const album = library.albumById.get(t.albumId)
    if (!album) return player.playPaths([t.path], 0, false)
    library.playAlbum(album, Math.max(0, album.trackIds.indexOf(t.id)))
  }

  function songMenu(e: MouseEvent, t: LibTrack): void {
    const album = library.albumById.get(t.albumId)
    openMenu(e, [
      { label: 'Play', action: () => playSong(t) },
      ...(album ? [{ label: 'Go to album', action: () => browse.open({ kind: 'album', id: album.id }) }] : []),
      ...queueItems([t.path], t.title)
    ])
  }
</script>

{#if res.order.length === 0}
  <p class="muted">No local matches for "{browse.query}".</p>
{/if}

{#each res.order as kind (kind)}
  <section class="s-part s-{kind}">
    <h2 class="s-head">{LABELS[kind]}</h2>

    {#if kind === 'songs'}
      <div class="s-songs">
        {#each res.songs.slice(0, songLimit) as t (t.id)}
          {@const album = library.albumById.get(t.albumId)}
          <button
            class="s-song"
            class:live={player.status.path === t.path}
            onclick={() => playSong(t)}
            oncontextmenu={(e) => songMenu(e, t)}
            title={t.path}
          >
            <span class="s-art">
              <Cover ids={album ? [album.id] : []} trackId={t.id} size={96} />
            </span>
            <span class="s-name">{t.title}</span>
            <span class="s-meta">{[t.artist ?? album?.artist, album?.title].filter(Boolean).join(' · ')}</span>
            <span class="s-time">{t.duration ? clock(t.duration) : ''}</span>
          </button>
        {/each}
      </div>
      {#if res.songs.length > songLimit}
        <button class="s-more" onclick={() => (songLimit += SONGS_MORE)}>
          Show more ({res.songs.length - songLimit} left)
        </button>
      {/if}
    {:else if kind === 'albums'}
      <div class="wall" style:--card-min="{browse.cardSize}px">
        {#each res.albums as album (album.id)}
          <div class="wall-cell"><Card item={{ kind: 'album', album }} /></div>
        {/each}
      </div>
    {:else}
      <div class="wall" style:--card-min="{browse.cardSize}px">
        {#each res.artists as a (a.name)}
          <div class="wall-cell"><Card item={{ kind: 'artist', name: a.name, albums: a.albums }} /></div>
        {/each}
      </div>
    {/if}
  </section>
{/each}

{#if window.muq?.online}
  <section class="s-part">
    <h2 class="s-head">Online Results</h2>
    <OnlineResults api={window.muq.online} query={browse.query.trim()} />
  </section>
{/if}

<style>
  .s-part {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .s-part + .s-part {
    margin-top: 18px;
  }
  /* The part's name sits above a thin line across the page. */
  .s-head {
    margin: 0;
    padding: 0 2px 7px;
    font-family: var(--font-display);
    font-size: var(--fs-small, 13px);
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-2);
    border-bottom: 1px solid color-mix(in srgb, var(--ink) 16%, transparent);
  }
  .s-songs {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
  }
  .s-song {
    display: grid;
    grid-template-columns: 34px minmax(0, 1.15fr) minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 12px;
    padding: 5px 8px 5px 4px;
    border: none;
    border-radius: 8px;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  @container (max-width: 520px) {
    .s-song {
      grid-template-columns: 34px minmax(0, 1fr) auto;
      grid-template-rows: auto auto;
      row-gap: 1px;
    }
    .s-art {
      grid-row: 1 / 3;
    }
    .s-name {
      grid-column: 2;
      grid-row: 1;
    }
    .s-meta {
      grid-column: 2;
      grid-row: 2;
    }
    .s-time {
      grid-column: 3;
      grid-row: 1 / 3;
    }
  }
  .s-song:hover {
    background: color-mix(in srgb, var(--ink) 8%, transparent);
  }
  .s-art {
    width: 34px;
    height: 34px;
    border-radius: 5px;
    overflow: hidden;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--ink) 8%, transparent);
  }
  .s-name,
  .s-meta {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .s-name {
    font-weight: 700;
  }
  .s-song.live .s-name {
    color: var(--accent);
  }
  .s-meta {
    color: var(--ink-2);
    font-size: var(--fs-small, 13px);
  }
  .s-time {
    color: var(--ink-2);
    font-size: var(--fs-small, 13px);
    font-variant-numeric: tabular-nums;
  }
  .s-more {
    align-self: flex-start;
    margin-left: 50px;
    padding: 2px 0;
    border: none;
    background: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--fs-small, 13px);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .s-more:hover {
    color: var(--ink);
  }
  .wall {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(var(--card-min, 168px), 100%), 1fr));
    gap: 26px 20px;
    align-content: start;
  }
  .wall-cell {
    min-width: 0;
  }
</style>

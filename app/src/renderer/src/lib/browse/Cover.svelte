<script lang="ts">
  // An album cover from the library, loaded lazily, with a placeholder when
  // the album has no art. `ids` with several albums draws a 2×2 mosaic
  // (playlists).
  import { library } from '../state/library.svelte'
  import Icon from '../ui/Icon.svelte'

  let { ids, trackId = null, size = 320, class: className = '' }: { ids: string[]; trackId?: string | null; size?: number; class?: string } = $props()

  let failed = $state<Record<string, boolean>>({})
  const shown = $derived(trackId ? [`t:${trackId}`] : ids.length >= 4 ? ids.slice(0, 4) : ids.slice(0, 1))
  const mosaic = $derived(!trackId && shown.length === 4)
  const urlFor = (key: string): string =>
    key.startsWith('t:') ? library.trackCoverUrl(key.slice(2), size) : library.coverUrl(key, mosaic ? size / 2 : size)
</script>

<!-- No art: a faint CD outline with the note in its middle. -->
{#snippet none(small: boolean)}
  <div class="cover-none">
    <svg class="cover-cd" viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="38" />
      <circle cx="50" cy="50" r="31" class="cd-groove" />
      <circle cx="50" cy="50" r="14" />
    </svg>
    <span class="cover-note"><Icon name="note" size={small ? 14 : 26} /></span>
  </div>
{/snippet}

<div class="cover {className}" class:mosaic>
  <div class="cover-inner">
    {#if shown.length === 0}
      {@render none(size <= 160)}
    {:else}
      {#each shown as id (id)}
        {#if failed[id]}
          {@render none(mosaic || size <= 160)}
        {:else}
          <img
            src={urlFor(id)}
            alt=""
            loading="lazy"
            decoding="async"
            draggable="false"
            onerror={() => (failed = { ...failed, [id]: true })}
          />
        {/if}
      {/each}
    {/if}
  </div>
</div>

<style>
  .cover {
    position: relative;
    aspect-ratio: 1;
    width: 100%;
    overflow: hidden;
  }
  /* Isolated from flow so an image's natural aspect ratio can never resize
     the square frame as it loads or swaps between albums. */
  .cover-inner {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }
  .cover.mosaic .cover-inner {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    min-width: 0;
    min-height: 0;
  }
  .cover-none {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
  }
  .cover-cd,
  .cover-note {
    grid-area: 1 / 1;
  }
  .cover-cd {
    width: 78%;
    height: 78%;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    opacity: 0.45;
  }
  .cover-cd .cd-groove {
    stroke-width: 0.8;
    stroke-dasharray: 2 3;
    opacity: 0.5;
  }
  /* The note sits inside the hub ring. */
  .cover-note {
    display: grid;
    place-items: center;
  }
</style>

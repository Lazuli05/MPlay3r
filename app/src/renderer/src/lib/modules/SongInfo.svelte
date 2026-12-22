<script lang="ts">
  import { player } from '../state/player.svelte'

  const meta = $derived(player.meta)
  let { showQuality = true }: { showQuality?: boolean } = $props()
  const quality = $derived(showQuality ? player.quality : '')
</script>

<div class="m-info">
  {#if meta}
    <div class="title" title={meta.title}>{meta.title}</div>
    {#if meta.album}<div class="album" title={meta.album}>{meta.album}</div>{/if}
    {#if meta.artist}<div class="artist" title={meta.artist}>{meta.artist}</div>{/if}
    {#if quality}<div class="quality">{quality}</div>{/if}
  {:else}
    <div class="title idle">Nothing playing</div>
    <div class="artist">Open some music to begin</div>
  {/if}
</div>

<style>
  .m-info {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    min-width: 0;
  }
  .m-info > div:not(.quality) {
    padding-inline: 16px;
    margin-inline: -16px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .m-info > .quality {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .m-info > div.title {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
</style>

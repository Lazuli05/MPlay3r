<script lang="ts">
  import type { LibTrack } from '@shared/library'
  import { untrack } from 'svelte'
  import { swirlCover } from '../swirl'
  import Cover from './Cover.svelte'

  let { id, tracks, size = 320 }: { id: string; tracks: LibTrack[]; size?: number } = $props()

  const cached = untrack(() => swirlCover(id, tracks).ready) ?? null
  let src = $state<string | null>(cached)
  let failed = $state(false)

  const songs = $derived(tracks.map((t) => t.id).join('\n'))
  const albumIds = $derived([...new Set(tracks.map((t) => t.albumId))])

  $effect(() => {
    void songs
    let current = true
    void swirlCover(id, untrack(() => tracks)).url.then((url) => {
      if (!current) return
      src = url
      failed = !url
    })
    return () => (current = false)
  })
</script>

{#if failed}
  <Cover ids={albumIds.slice(0, 4)} {size} />
{:else}
  <div class="cover">
    {#if src}<img {src} class:fresh={src !== cached} alt="" decoding="async" draggable="false" />{/if}
  </div>
{/if}

<style>
  .cover {
    position: relative;
    aspect-ratio: 1;
    width: 100%;
    overflow: hidden;
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .fresh {
    animation: swirl-in 0.3s ease;
  }
  @keyframes swirl-in {
    from { opacity: 0; }
  }
</style>

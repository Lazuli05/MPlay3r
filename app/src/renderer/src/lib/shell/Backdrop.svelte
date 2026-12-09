<script lang="ts">
  // Behind everything. Themes decide what shows: glass uses the blurred
  // cover, tuner hides it and paints its own faceplate.
  import { fade } from 'svelte/transition'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { decoded } from '../ui/decoded.svelte'

  // A chosen background colour shows instead of the cover.
  // It changes once the next cover has loaded, so the fade never shows a blank.
  const next = decoded(() => (settings.bgColor ? null : (player.meta?.cover ?? null)))
  const cover = $derived(next.current)
</script>

<div class="backdrop" aria-hidden="true">
  {#key cover}
    {#if cover}
      <img class="backdrop-art" src={cover} alt="" transition:fade={{ duration: 600 }} />
    {/if}
  {/key}
  <div class="backdrop-tint"></div>
  <div class="backdrop-detail"></div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .backdrop > * {
    position: absolute;
    inset: 0;
  }
  .backdrop-art {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>

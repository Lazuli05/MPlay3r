<script lang="ts">
  // Behind everything. Themes decide what shows: glass uses the blurred
  // cover, tuner hides it and paints its own faceplate.
  import { fade } from 'svelte/transition'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'

  // A chosen background colour shows instead of the cover.
  const cover = $derived(settings.bgColor ? null : (player.meta?.cover ?? null))
</script>

<div class="backdrop" aria-hidden="true">
  {#key cover}
    {#if cover}
      <img class="backdrop-art" src={cover} alt="" transition:fade={{ duration: 900 }} />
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

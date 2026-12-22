<script lang="ts">
  import { fade } from 'svelte/transition'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { shrunk } from '../ui/decoded.svelte'

  const next = shrunk(
    () => (settings.bgColor ? null : (player.meta?.cover ?? null)),
    () => (settings.backdropBlur >= 60 ? 96 : settings.backdropBlur >= 30 ? 192 : 384)
  )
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

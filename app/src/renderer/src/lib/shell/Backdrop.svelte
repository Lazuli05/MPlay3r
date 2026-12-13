<script lang="ts">
  // Behind everything: blurred cover art (or a fixed solid colour from Settings).
  import { fade } from 'svelte/transition'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { shrunk } from '../ui/decoded.svelte'

  // A chosen background colour shows instead of the cover.
  // It changes once the next cover has loaded, so the fade never shows a blank.
  // It is blurred far past any detail, so a small copy looks the same and keeps
  // a full-size picture out of GPU memory. Less blur needs a bigger copy; three
  // steps, so dragging the blur slider doesn't redo it on every tick.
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

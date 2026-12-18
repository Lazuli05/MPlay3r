<script lang="ts">
  import { fade } from 'svelte/transition'
  import { browse } from '../state/browse.svelte'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { openCurrentTrackMenu } from '../browse/trackMenu'
  import Icon from '../ui/Icon.svelte'
  import { tilt } from '../ui/tilt'

  /** Show a faint mirror image under the cover (Now Playing only). */
  let { reflect = false }: { reflect?: boolean } = $props()
  const mirrored = $derived(reflect && settings.reflection > 0)

  import { decoded } from '../ui/decoded.svelte'

  // Swaps only once the next cover has loaded, then cross-fades quickly.
  const next = decoded(() => player.meta?.cover ?? null)
  const src = $derived(next.current)
  const alt = $derived(player.meta ? `${player.meta.album ?? player.meta.title} cover` : '')

  let reflectionEl = $state<HTMLDivElement>()
  function syncReflection(rx: number, ry: number, active: boolean): void {
    if (!reflectionEl) return
    reflectionEl.style.transition = active
      ? 'transform 0.12s ease-out'
      : 'transform 0.5s cubic-bezier(0.2, 0.9, 0.2, 1)'
    reflectionEl.style.transform = active
      ? `perspective(700px) rotateY(${ry.toFixed(2)}deg) rotateX(${(48 - rx).toFixed(2)}deg)`
      : ''
  }
</script>

<div class="m-cover">
  <div class="cover-stack">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="cover-frame" use:tilt={{ max: 5, onTilt: syncReflection }} oncontextmenu={openCurrentTrackMenu}>
    {#if !player.hasTrack}
      <!-- Nothing playing: the cover is the way into the library. -->
      <button class="cover-empty" onclick={() => { browse.show('albums'); settings.view = 'albums' }}>
        <Icon name="albums" size={38} />
        <span>Go to library</span>
      </button>
    {:else}
      {#key src}
        <div class="cover-layer" transition:fade={{ duration: 300 }}>
          {#if src}
            <img {src} {alt} draggable="false" />
          {:else}
            <div class="cover-placeholder"><Icon name="note" size={64} /></div>
          {/if}
        </div>
      {/key}
    {/if}
  </div>
  {#if mirrored}
    <!-- The cover, upside down and fading out, as if standing on glass. -->
    <div class="cover-reflection" bind:this={reflectionEl} aria-hidden="true">
      {#key src}
        <div class="reflection-layer" transition:fade={{ duration: 300 }}>
          {#if src && player.hasTrack}<img {src} alt="" draggable="false" />{/if}
        </div>
      {/key}
    </div>
  {/if}
  </div>
</div>

<style>
  .m-cover {
    width: 100%;
    height: 100%;
    container-type: size;
    display: grid;
    place-items: center;
  }
  .cover-stack {
    position: relative;
    width: min(100cqw, 100cqh);
    display: flex;
    flex-direction: column;
  }
  /* The reflection lies flat in front of the cover, like the cover standing on
     a glossy table: mirrored, tipped back in perspective so it widens toward
     you, and fading out. It takes no room in the layout. */
  .cover-reflection {
    position: absolute;
    top: calc(100% + 10px);
    left: 0;
    right: 0;
    aspect-ratio: 1;
    display: grid;
    pointer-events: none;
    /* Tipping it back thins it out, so it gets a little more strength. */
    opacity: min(1, calc(var(--reflection, 0.25) * 1.7));
    transform-origin: 50% 0;
    transform: perspective(700px) rotateX(48deg);
    transition: transform 0.5s cubic-bezier(0.2, 0.9, 0.2, 1);
    mask-image: linear-gradient(180deg, #000, rgba(0, 0, 0, 0.5) 30%, transparent 80%);
    overflow: hidden;
  }
  /* Layers are pinned to the frame, so a cover that isn't square (or two
     overlapping mid-fade) can never stretch it. */
  .reflection-layer {
    position: absolute;
    inset: 0;
  }
  .cover-reflection img {
    transform: scaleY(-1);
    filter: blur(2px) saturate(1.2);
  }
  .cover-frame {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    overflow: hidden;
    display: grid;
  }
  .cover-layer {
    position: absolute;
    inset: 0;
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    user-select: none;
  }
  .cover-placeholder,
  .cover-empty {
    grid-area: 1 / 1;
    width: 100%;
    height: 100%;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 10px;
  }
</style>

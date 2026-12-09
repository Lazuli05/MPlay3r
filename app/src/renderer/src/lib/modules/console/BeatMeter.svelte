<script lang="ts">
  // Kick and snare levels as rising segments. Updated straight on the element
  // every frame through CSS variables, so it costs no re-renders.
  import { onMount } from 'svelte'
  import { player } from '../../state/player.svelte'
  import { settings, BEAT_PLACES } from '../../state/settings.svelte'

  /** left: kick, right: snare; both: one bar, kick growing left from the
   *  middle and snare growing right. `segments` per meter. */
  let { side, segments = 12 }: { side: 'left' | 'right' | 'both'; segments?: number } = $props()

  let el: HTMLDivElement

  /** Clicking a meter moves it on: control bar, under the cover, centred. */
  function cycle(): void {
    settings.beatPlace = BEAT_PLACES[(BEAT_PLACES.indexOf(settings.beatPlace) + 1) % BEAT_PLACES.length]
  }

  onMount(() => {
    let raf = 0
    let kick = 0
    let snare = 0
    const ease = (shown: number, target: number): number => shown + (target - shown) * (target > shown ? 0.6 : 0.18)
    const tick = (): void => {
      raf = requestAnimationFrame(tick)
      kick = ease(kick, player.playing ? player.kick : 0)
      snare = ease(snare, player.playing ? player.snare : 0)
      el.style.setProperty('--level-l', kick.toFixed(3))
      el.style.setProperty('--level-r', snare.toFixed(3))
      el.style.setProperty('--level', (side === 'left' ? kick : snare).toFixed(3))
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  })
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="beat beat-{side} beat-segments"
  bind:this={el}
  aria-hidden="true"
  title="{side === 'both' ? 'Kick · Snare' : side === 'left' ? 'Kick' : 'Snare'} · click to move"
  onclick={cycle}
>
  {#if side === 'both'}
    {#if settings.beatKick}<span class="beat-half beat-left" style="--level: var(--level-l)">{@render meter(segments)}</span>{/if}
    {#if settings.beatSnare}<span class="beat-half beat-right" style="--level: var(--level-r)">{@render meter(segments)}</span>{/if}
  {:else}
    {@render meter(segments)}
  {/if}
</div>

{#snippet meter(n: number)}
  {#each Array.from({ length: n }, (_, i) => i) as i (i)}
    <span class="beat-seg" class:hot={i >= n * 0.75} style:--i={i} style:--n={n}></span>
  {/each}
{/snippet}

<style>
  .beat {
    position: relative;
    align-self: center;
    width: 100%;
    cursor: pointer;
    display: flex;
    align-items: center;
  }
  /* Each meter fills outward from the middle of the console. */
  .beat-left { flex-direction: row-reverse; }
  .beat-half {
    flex: 1;
    height: 100%;
    display: flex;
    align-items: center;
    gap: inherit;
  }
</style>

<script lang="ts">
  // Kick and snare levels as rising segments.
  import { onMount } from 'svelte'
  import { player, useSpectrum } from '../../state/player.svelte'
  import { onFrame } from '../../ui/frameClock'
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
    // Avoid invalidating every segment via a shared inherited CSS variable.
    // Only the segments crossed by the moving edge need a new opacity.
    const levels = new WeakMap<Element, number>()
    function paint(meter: Element | null, value: number): void {
      if (!meter) return
      const level = Math.round(value * segments * 4) / 4
      const old = levels.get(meter) ?? 0
      if (level === old) return
      levels.set(meter, level)
      const end = Math.ceil(Math.max(old, level))
      for (let i = Math.floor(Math.min(old, level)); i < end; i++) {
        const segment = meter.children[i] as HTMLElement
        segment.style.setProperty('--lit', String(Math.max(0, Math.min(1, level - i))))
      }
    }
    let last = 0
    let kick = 0
    let snare = 0
    let onScreen = true
    let release: (() => void) | null = null
    /** Fast attack, slower release; rates are per 60 Hz frame, scaled to the real step. */
    const ease = (shown: number, target: number, frames: number): number => {
      const rate = target > shown ? 0.6 : 0.18
      return shown + (target - shown) * (1 - Math.pow(1 - rate, frames))
    }
    let unsub: (() => void) | null = null
    const schedule = (): void => {
      unsub ??= onFrame((now) => {
        if (tick(now)) return true
        unsub = null
        return false
      })
    }
    const stop = (): void => {
      unsub?.()
      unsub = null
    }
    const tick = (now: number): boolean => {
      const frames = last ? Math.min(4, (now - last) / (1000 / 60)) : 1
      last = now
      const live = player.playing
      kick = ease(kick, live ? player.kick : 0, frames)
      snare = ease(snare, live ? player.snare : 0, frames)
      if (!live && kick < 0.002 && snare < 0.002) kick = snare = 0
      if (side === 'both') {
        paint(el.querySelector('.beat-left'), kick)
        paint(el.querySelector('.beat-right'), snare)
      } else paint(el, side === 'left' ? kick : snare)
      // Stop once silent and settled; sync() restarts on playback.
      if (live || kick || snare) return true
      last = 0
      return false
    }
    /** Runs only while playing (or settling) and on screen. */
    const sync = (): void => {
      const show = onScreen && !document.hidden
      const live = show && player.playing
      if (live && !release) release = useSpectrum()
      else if (!live && release) {
        release()
        release = null
      }
      if (show && (player.playing || kick || snare)) schedule()
      else if (!show) {
        stop()
        last = 0
      }
    }
    wake = sync
    const io = new IntersectionObserver((e) => {
      onScreen = e[e.length - 1].isIntersecting
      sync()
    })
    io.observe(el)
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      wake = () => {}
      stop()
      io.disconnect()
      document.removeEventListener('visibilitychange', sync)
      release?.()
    }
  })

  let wake: () => void = () => {}
  $effect(() => {
    void player.playing
    wake()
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
    {#if settings.beatKick}<span class="beat-half beat-left">{@render meter(segments)}</span>{/if}
    {#if settings.beatSnare}<span class="beat-half beat-right">{@render meter(segments)}</span>{/if}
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

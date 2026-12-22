<script lang="ts">
  import { onMount } from 'svelte'
  import { player } from '../../state/player.svelte'
  import { spectrumLoop, type SpectrumLoop } from '../../ui/spectrumLoop'
  import { settings, BEAT_PLACES } from '../../state/settings.svelte'

  let { side, segments = 12 }: { side: 'left' | 'right' | 'both'; segments?: number } = $props()

  let el: HTMLDivElement

  function cycle(): void {
    settings.beatPlace = BEAT_PLACES[(BEAT_PLACES.indexOf(settings.beatPlace) + 1) % BEAT_PLACES.length]
  }

  onMount(() => {
    const levels = new WeakMap<Element, number>()
    const tones = new WeakMap<Element, number>()
    function paint(meter: Element | null, value: number, tone: number): void {
      if (!meter) return
      const t = Math.round(tone * 12) / 12
      if (tones.get(meter) !== t) {
        tones.set(meter, t)
        ;(meter as HTMLElement).style.setProperty('--tone', String(t))
      }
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
    let kick = 0
    let snare = 0
    const ease = (shown: number, target: number, frames: number): number => {
      const rate = target > shown ? 0.6 : 0.18
      return shown + (target - shown) * (1 - Math.pow(1 - rate, frames))
    }
    const tick = (_now: number, elapsed: number): boolean => {
      const frames = elapsed ? Math.min(4, elapsed / (1000 / 60)) : 1
      const live = player.playing
      kick = ease(kick, live ? player.kick : 0, frames)
      snare = ease(snare, live ? player.snare : 0, frames)
      if (!live && kick < 0.002 && snare < 0.002) kick = snare = 0
      if (side === 'both') {
        paint(el.querySelector('.beat-left'), kick, player.kickTone)
        paint(el.querySelector('.beat-right'), snare, player.snareTone)
      } else paint(el, side === 'left' ? kick : snare, side === 'left' ? player.kickTone : player.snareTone)
      return live || kick > 0 || snare > 0
    }
    loop = spectrumLoop(el, tick, () => kick > 0 || snare > 0)
    return loop.destroy
  })

  function step(i: number, n: number): number {
    return 14 + (86 * i) / Math.max(1, n - 1)
  }

  let loop: SpectrumLoop | undefined
  $effect(() => {
    void player.playing
    loop?.sync()
  })
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="beat beat-{side} beat-segments"
  bind:this={el}
  aria-hidden="true"
  title="{side === 'both' ? 'Low beats · High beats' : side === 'left' ? 'Low beats' : 'High beats'} · click to move"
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
    <span class="beat-seg" class:hot={i >= n * 0.75} style:--i={i} style:--n={n} style:--h="{step(i, n)}%"></span>
  {/each}
{/snippet}

<style>
  .beat {
    position: relative;
    align-self: center;
    width: 100%;
    cursor: pointer;
    display: flex;
    align-items: flex-end;
  }
  .beat-left { flex-direction: row-reverse; }
  .beat-half {
    flex: 1;
    height: 100%;
    display: flex;
    align-items: flex-end;
    gap: inherit;
  }
</style>

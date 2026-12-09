<script lang="ts">
  // Rotary volume: drag up/down (or around), scroll, or use the arrow keys.
  import { player } from '../../state/player.svelte'
  import { settings } from '../../state/settings.svelte'

  const TICKS = 11
  let start = $state<{ y: number; x: number; v: number } | null>(null)

  const v = $derived(settings.volume)

  function down(e: PointerEvent): void {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    start = { y: e.clientY, x: e.clientX, v }
  }
  function move(e: PointerEvent): void {
    if (!start) return
    const d = (start.y - e.clientY + (e.clientX - start.x) * 0.5) / 180
    player.setVolume(start.v + d)
  }
  function up(): void {
    start = null
  }
  function wheel(e: WheelEvent): void {
    e.preventDefault()
    player.setVolume(v - Math.sign(e.deltaY) * 0.04)
  }
  function key(e: KeyboardEvent): void {
    const step = e.shiftKey ? 0.1 : 0.02
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') player.setVolume(v + step)
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') player.setVolume(v - step)
    else if (e.key === 'Home') player.setVolume(0)
    else if (e.key === 'End') player.setVolume(1)
    else return
    e.preventDefault()
  }
</script>

<div class="knob-wrap">
  <div
    class="knob"
    class:turning={start !== null}
    role="slider"
    tabindex="0"
    aria-label="Volume"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(v * 100)}
    title="Volume {Math.round(v * 100)}%"
    style:--v={v}
    style:--angle="{-135 + v * 270}deg"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onwheel={wheel}
    onkeydown={key}
  >
    <div class="knob-ring"></div>
    {#each Array.from({ length: TICKS }, (_, i) => i) as i (i)}
      <span class="knob-tick" class:lit={i / (TICKS - 1) <= v + 0.001} style:--a="{-135 + (i / (TICKS - 1)) * 270}deg"></span>
    {/each}
    <div class="knob-body"><div class="knob-mark"></div></div>
  </div>
</div>

<style>
  .knob-wrap {
    display: grid;
    place-items: center;
    height: 100%;
  }
  .knob {
    position: relative;
    width: var(--knob-size, 58px);
    aspect-ratio: 1;
    border-radius: 50%;
    cursor: grab;
    touch-action: none;
  }
  .knob.turning { cursor: grabbing; }
  /* !important: theme materials set position: relative on surfaces. */
  .knob-ring,
  .knob-body {
    position: absolute !important;
    border-radius: 50%;
  }
  .knob-ring { inset: 0; }
  .knob-body {
    inset: var(--knob-inset, 9px);
    rotate: var(--angle);
  }
  .knob-mark {
    position: absolute;
    left: 50%;
    top: 12%;
    translate: -50% 0;
  }
  .knob-tick {
    position: absolute;
    left: 50%;
    top: 50%;
    rotate: var(--a);
    transform-origin: 0 0;
  }
</style>

<script lang="ts">
  import { clock, player } from '../../state/player.svelte'

  let track: HTMLDivElement
  let dragging = $state<number | null>(null)

  const duration = $derived(player.status.durationSecs)
  const position = $derived(dragging ?? player.status.positionSecs)
  let trackWidth = $state(0)
  // Snapped to whole device pixels: the fill only changes (and the window only
  // redraws) when the bar visibly moves, a few times a second, not on every
  // status update.
  const ratio = $derived.by(() => {
    const r = duration > 0 ? Math.min(1, position / duration) : 0
    const px = trackWidth * (window.devicePixelRatio || 1)
    return px > 0 && dragging === null ? Math.round(r * px) / px : r
  })

  function at(e: PointerEvent): number {
    const r = track.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration
  }

  function down(e: PointerEvent): void {
    if (!duration) return
    track.setPointerCapture(e.pointerId)
    dragging = at(e)
  }
  function move(e: PointerEvent): void {
    if (dragging !== null) dragging = at(e)
  }
  function up(): void {
    if (dragging !== null) player.seek(dragging)
    dragging = null
  }
  function key(e: KeyboardEvent): void {
    if (e.key === 'ArrowLeft') player.seek(Math.max(0, position - 5))
    else if (e.key === 'ArrowRight') player.seek(Math.min(duration, position + 5))
    else return
    e.preventDefault()
  }
</script>

<div class="progress" class:dragging={dragging !== null}>
  <span class="time time-pos">{clock(position)}</span>
  <div
    class="progress-track"
    bind:this={track}
    bind:clientWidth={trackWidth}
    role="slider"
    tabindex="0"
    aria-label="Seek"
    aria-valuemin={0}
    aria-valuemax={Math.round(duration)}
    aria-valuenow={Math.round(position)}
    aria-valuetext={`${clock(position)} of ${clock(duration)}`}
    style:--p={ratio}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onkeydown={key}
  >
    <div class="progress-fill"></div>
    <div class="progress-thumb"></div>
  </div>
  <span class="time time-dur">{clock(duration)}</span>
</div>

<style>
  .progress {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 10px;
    width: 100%;
  }
  .time {
    font-variant-numeric: tabular-nums;
    min-width: 3.2em;
  }
  .time-dur { text-align: right; }
  .progress-track {
    position: relative;
    cursor: pointer;
    touch-action: none;
  }
  .progress-fill {
    position: absolute;
    inset: 0 auto 0 0;
    width: calc(var(--p) * 100%);
  }
  .progress-thumb {
    position: absolute;
    top: 50%;
    left: calc(var(--p) * 100%);
    translate: -50% -50%;
  }
</style>

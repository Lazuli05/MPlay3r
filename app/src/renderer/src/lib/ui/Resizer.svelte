<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { settings } from '../state/settings.svelte'

  let { part }: { part: 'cover' | 'queue' | 'lyrics' } = $props()
  const heightOnly = $derived(part !== 'cover')

  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

  const target = (s: HTMLElement): HTMLElement => (part === 'cover' ? (s.querySelector<HTMLElement>('.cover-frame') ?? s) : s)

  let handle = $state<HTMLDivElement>()
  let corner = $state({ side: -6, bottom: -6, left: false })
  $effect(() => {
    const s = handle?.parentElement
    if (!s) return
    const place = (): void => {
      const p = s.getBoundingClientRect()
      const t = target(s).getBoundingClientRect()
      const left = untrack(() => (start ? corner.left : t.left + t.width / 2 > window.innerWidth / 2 + 8))
      corner = { side: left ? t.left - p.left - 6 : p.right - t.right - 6, bottom: p.bottom - t.bottom - 6, left }
    }
    const ro = new ResizeObserver(place)
    ro.observe(s)
    ro.observe(target(s))
    s.addEventListener('pointerenter', place)
    window.addEventListener('resize', place)
    place()
    return () => {
      ro.disconnect()
      s.removeEventListener('pointerenter', place)
      window.removeEventListener('resize', place)
    }
  })

  const key = $derived(part === 'cover' ? 'npCover' : part === 'queue' ? 'npQueueH' : 'npLyricsH')

  let start = $state<{ x: number; y: number; h: number; v: number } | null>(null)
  let slot: HTMLElement | null = null
  let shown = { v: 0, size: 0 }
  let most = Infinity
  let step = 0

  const measure = (box: DOMRect): number => (part === 'cover' ? box.width : box.height)

  function down(e: PointerEvent): void {
    const el = e.currentTarget as HTMLElement
    slot = el.parentElement ? target(el.parentElement) : null
    const box = slot?.getBoundingClientRect()
    if (!box) return
    el.setPointerCapture(e.pointerId)
    const v = settings[key]
    start = { x: e.clientX, y: e.clientY, h: box.height, v }
    shown = { v, size: measure(box) }
    most = Infinity
    e.preventDefault()
  }
  async function move(e: PointerEvent): Promise<void> {
    if (!start || !slot) return
    const dx = (e.clientX - start.x) * (corner.left ? -1 : 1)
    const dy = e.clientY - start.y
    const wanted =
      part === 'cover' ? clamp(start.v * (1 + (dx + dy) / start.h), 0.5, 3) : clamp(start.v * (1 + (2 * dy) / start.h), 0.4, 2.2)
    const v = Math.round(Math.min(wanted, most) * 100) / 100
    settings[key] = v
    const mine = ++step
    await tick()
    if (mine !== step || !start) return
    const size = measure(slot.getBoundingClientRect())
    if (v > shown.v && size <= shown.size + 0.5) most = settings[key] = shown.v
    else shown = { v, size }
  }
  function up(): void {
    start = null
  }
</script>

{#if start && part !== 'cover'}<div class="np-outline" aria-hidden="true"></div>{/if}
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={handle}
  style:right={heightOnly || corner.left ? null : `${corner.side}px`}
  style:left={heightOnly ? '50%' : corner.left ? `${corner.side}px` : null}
  style:bottom="{corner.bottom}px"
  class="np-resize"
  class:dragging={start}
  class:on-left={!heightOnly && corner.left}
  class:height-only={heightOnly}
  title={heightOnly ? 'Drag to resize height · double-click to reset' : 'Drag to resize · double-click to reset'}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  ondblclick={() => (settings[key] = 1)}
>
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d={heightOnly ? 'M8 2.5v11M5 5.5 8 2.5l3 3M5 10.5l3 3 3-3' : 'M4 12 12 4M4 12V8M4 12h4M12 4H8M12 4v4'} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</div>

<style>
  .np-outline {
    position: absolute;
    inset: 0;
    z-index: 4;
    border: 1px solid rgba(255, 255, 255, 0.35);
    border-radius: 18px;
    background: rgba(255, 255, 255, 0.04);
    pointer-events: none;
  }
  .np-resize {
    position: absolute;
    z-index: 5;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--ink);
    background: rgba(0, 0, 0, 0.28);
    backdrop-filter: blur(8px);
    cursor: nwse-resize;
    opacity: 0;
    transition: opacity 0.2s ease;
    touch-action: none;
  }
  .np-resize.on-left {
    cursor: nesw-resize;
  }
  .np-resize.on-left svg {
    transform: scaleX(-1);
  }
  .np-resize.height-only {
    translate: -50% 0;
    cursor: ns-resize;
  }
  :global(:hover) > .np-resize,
  .np-resize.dragging {
    opacity: 1;
  }
</style>

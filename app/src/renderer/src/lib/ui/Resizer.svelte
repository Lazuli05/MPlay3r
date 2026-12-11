<script lang="ts">
  // Resize handle for Now Playing parts, shown on hover. The cover scales
  // squarely from its inner bottom corner; queue and lyrics resize height only
  // from a vertical handle centred along their bottom edge. Double-click resets.
  import { tick, untrack } from 'svelte'
  import { settings } from '../state/settings.svelte'

  let { part }: { part: 'cover' | 'queue' | 'lyrics' } = $props()
  const heightOnly = $derived(part !== 'cover')

  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

  // What is actually seen: for the cover that is the art, which stops growing
  // once it fills its row's height even though its slot can keep widening.
  const target = (s: HTMLElement): HTMLElement => (part === 'cover' ? (s.querySelector<HTMLElement>('.cover-frame') ?? s) : s)

  let handle = $state<HTMLDivElement>()
  // For the cover: sits on the inner bottom corner (bottom-left when the cover
  // is on the right half of the window, clear of the right-edge dock).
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

  let start = $state<{ x: number; y: number; w: number; h: number; a: number; b: number } | null>(null)

  function get(): [number, number] {
    if (part === 'cover') return [settings.npCover, settings.npCover]
    if (part === 'queue') return [1, settings.npQueueH]
    return [1, settings.npLyricsH]
  }
  function set(w: number, h: number): void {
    if (part === 'cover') settings.npCover = w
    else if (part === 'queue') settings.npQueueH = h
    else settings.npLyricsH = h
  }

  // The layout keeps parts inside the stage, so past some point a bigger value
  // changes nothing. Each step is checked: once growing a value stops growing
  // the part, that value becomes the most it can go to for this drag.
  let slot: HTMLElement | null = null
  let shown = { a: 0, b: 0, w: 0, h: 0 }
  let most = { a: Infinity, b: Infinity }
  let step = 0

  function down(e: PointerEvent): void {
    const el = e.currentTarget as HTMLElement
    slot = el.parentElement ? target(el.parentElement) : null
    const box = slot?.getBoundingClientRect()
    if (!box) return
    el.setPointerCapture(e.pointerId)
    const [a, b] = get()
    start = { x: e.clientX, y: e.clientY, w: box.width, h: box.height, a, b }
    shown = { a, b, w: box.width, h: box.height }
    most = { a: Infinity, b: Infinity }
    e.preventDefault()
  }
  async function move(e: PointerEvent): Promise<void> {
    if (!start || !slot) return
    // Dragging outward grows it, whichever corner the handle is on.
    const dx = (e.clientX - start.x) * (corner.left ? -1 : 1)
    const dy = e.clientY - start.y
    let a: number
    let b: number
    if (part === 'cover') {
      // Centred both ways, so the corner moves half as far as the size grows.
      a = b = clamp(start.a * (1 + (dx + dy) / start.h), 0.5, 3)
    } else {
      // Centred vertically: dragging the bottom edge moves half the height change.
      a = 1
      b = clamp(start.b * (1 + (2 * dy) / start.h), 0.4, 2.2)
    }
    a = round(Math.min(a, most.a))
    b = round(Math.min(b, most.b))
    set(a, b)
    const mine = ++step
    await tick()
    if (mine !== step || !start) return
    const box = slot.getBoundingClientRect()
    // Grew the value but not the part: hold it at the last value that did.
    const stuckA = part === 'cover' && a > shown.a && box.width <= shown.w + 0.5
    const stuckB = part !== 'cover' && b > shown.b && box.height <= shown.h + 0.5
    if (stuckA) most.a = shown.a
    if (stuckB) most.b = shown.b
    if (stuckA || stuckB) set(stuckA ? shown.a : a, stuckB ? shown.b : b)
    shown = { a: stuckA ? shown.a : a, b: stuckB ? shown.b : b, w: stuckA ? shown.w : box.width, h: stuckB ? shown.h : box.height }
  }
  function up(): void {
    start = null
  }
  const round = (v: number): number => Math.round(v * 100) / 100
</script>

<!-- While dragging the queue or lyrics, the box being set (the list inside
     may fill it or not). -->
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
  ondblclick={() => set(1, 1)}
>
  {#if heightOnly}
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 2.5v11M5 5.5 8 2.5l3 3M5 10.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  {:else}
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4 12 12 4M4 12V8M4 12h4M12 4H8M12 4v4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  {/if}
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
  :global(:hover) > .np-resize,
  .np-resize.dragging {
    opacity: 1;
  }
</style>

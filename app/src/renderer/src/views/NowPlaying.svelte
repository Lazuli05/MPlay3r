<script lang="ts">
  import { theme } from '../lib/themes/theme.svelte'
  import { settings } from '../lib/state/settings.svelte'
  import { player } from '../lib/state/player.svelte'
  import Layout from '../lib/ui/Layout.svelte'
  import CoverArt from '../lib/modules/CoverArt.svelte'
  import SongInfo from '../lib/modules/SongInfo.svelte'
  import Lyrics from '../lib/modules/Lyrics.svelte'
  import Visualizer from '../lib/modules/Visualizer.svelte'
  import Console from '../lib/modules/Console.svelte'
  import Queue from '../lib/modules/Queue.svelte'
  import BeatMeter from '../lib/modules/console/BeatMeter.svelte'
  import Resizer from '../lib/ui/Resizer.svelte'
  import SwipeStrip from '../lib/ui/SwipeStrip.svelte'

  // On the phone the same modules are arranged by the theme's phone layout:
  // nothing to drag or resize, and lyrics, queue and visualizer share a strip.
  const phone = theme.phone

  type Part = 'queue' | 'cover' | 'lyrics'
  const PARTS: Part[] = ['queue', 'cover', 'lyrics']

  // Drag a part (queue, cover or lyrics) and drop it on another's place to
  // swap them. A short move still counts as a click.
  let drag: { slot: HTMLElement; part: Part; x: number; y: number; moved: boolean } | null = null

  function down(e: PointerEvent): void {
    if (phone || e.button !== 0) return
    const target = e.target as Element
    if (target.closest('.np-resize, input, [role="slider"]')) return
    const slot = target.closest<HTMLElement>('.view-now-playing:not(.narrow) > .slot')
    const part = PARTS.find((p) => slot?.classList.contains(`slot-${p}`))
    if (!slot || !part) return
    drag = { slot, part, x: e.clientX, y: e.clientY, moved: false }
  }

  function move(e: PointerEvent): void {
    if (!drag) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 10) return
    drag.moved = true
    drag.slot.classList.add('np-dragging')
    drag.slot.style.translate = `${dx}px ${dy}px`
  }

  function up(): void {
    if (!drag) return
    const { slot, part, moved } = drag
    drag = null
    if (!moved) return
    // Which line is it nearest now?
    const layout = slot.parentElement!.getBoundingClientRect()
    const r = slot.getBoundingClientRect()
    slot.style.translate = ''
    slot.classList.remove('np-dragging')
    const shown = settings.npOrder.filter((p) => theme.parts[p])
    const at = (r.left + r.width / 2 - layout.left) / layout.width
    const i = Math.max(0, Math.min(shown.length - 1, Math.round(at * (shown.length + 1)) - 1))
    const other = shown[i]
    if (other !== part) {
      const order = [...settings.npOrder]
      const a = order.indexOf(part)
      const b = order.indexOf(other)
      ;[order[a], order[b]] = [order[b], order[a]]
      settings.npOrder = order
    }
    // The drag ends with a click on whatever is under the pointer: swallow it.
    // That click comes straight after; if none does, stop waiting for it.
    const swallow = (ev: MouseEvent): void => ev.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
  }
</script>

<svelte:window onpointerdown={down} onpointermove={move} onpointerup={up} />

{#snippet cover()}{#if phone}<CoverArt />{:else}<CoverArt reflect /><Resizer part="cover" />{/if}{/snippet}
<!-- Liquid Glass shows the song in the console; Tuner still uses this. -->
{#snippet info()}<SongInfo />{/snippet}
{#snippet lyrics()}<Lyrics />{#if !phone}<Resizer part="lyrics" />{/if}{/snippet}
{#snippet visualizer()}<Visualizer />{/snippet}
{#snippet console()}<Console />{/snippet}
{#snippet queue()}<Queue compact={phone} />{#if !phone}<Resizer part="queue" />{/if}{/snippet}
{#snippet strip()}
  <SwipeStrip
    index={settings.phonePanel}
    onChange={(i) => (settings.phonePanel = i)}
    panels={[
      { id: 'lyrics', label: 'Lyrics', note: player.meta && !theme.hasLyrics ? 'none' : undefined, body: lyrics },
      { id: 'queue', label: 'Queue', body: queue },
      { id: 'visualizer', label: 'Visualizer', body: visualizer, lazy: true }
    ]}
  />
{/snippet}
{#snippet beat()}<BeatMeter side="both" segments={14} />{/snippet}

<Layout
  class="view view-now-playing{phone ? ' np-phone' : ''}"
  grid={theme.playerGrid}
  slots={{ queue, cover, info, lyrics, visualizer, console, beat, strip }}
/>

<style>
  :global(.np-dragging) {
    z-index: 20;
    cursor: grabbing;
    user-select: none;
    opacity: 0.85;
  }
</style>

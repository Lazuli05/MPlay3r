<script lang="ts">
  // The player beside the album browser. Like the menu on the left it peeks
  // out when the mouse nears the right edge; the edge bar pins it, which makes
  // room for it beside the albums. Drag its left edge to resize it.
  import { browse, PANEL_MIN } from '../state/browse.svelte'
  import { player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'
  import CoverArt from '../modules/CoverArt.svelte'
  import SongInfo from '../modules/SongInfo.svelte'
  import Console from '../modules/Console.svelte'
  import Lyrics from '../modules/Lyrics.svelte'
  import Queue from '../modules/Queue.svelte'
  import { theme } from '../themes/theme.svelte'
  import { EdgePeek } from './edge.svelte'
  import EdgeHint from './EdgeHint.svelte'

  let { maxWidth }: { maxWidth: number } = $props()

  let dragging = $state(false)
  // A narrow zone and a short wait, so reaching for the album scrollbar or
  // passing the edge doesn't open it by accident.
  const peek = new EdgePeek('right', 22, 400)
  let aside = $state<HTMLElement>()
  $effect(() => {
    peek.el = aside
  })
  const pinned = $derived(browse.panelOpen)
  const open = $derived(pinned || peek.open || dragging)

  function togglePin(): void {
    browse.panelOpen = !browse.panelOpen
    if (!browse.panelOpen) peek.hideNow()
  }

  let live = $state<number | null>(null)
  const width = $derived(Math.min(maxWidth, Math.max(PANEL_MIN, live ?? browse.panelWidth)))

  let winW = $state(innerWidth)
  $effect(() => {
    const onResize = (): void => { winW = innerWidth }
    addEventListener('resize', onResize)
    return () => removeEventListener('resize', onResize)
  })

  // While it pops out over the page, the console at the bottom moves left
  // just far enough to clear it (base.css reads --panel-peek).
  $effect(() => {
    const vw = winW
    const root = document.documentElement.style
    let next = 0
    if (open && !pinned) {
      const layout = document.querySelector<HTMLElement>('.layout:not(.view-now-playing):has(> .slot-console)')
      if (layout) {
        // Where the bar's right end rests (content edge less its usual
        // margin), and how much it must give up to end clear of the panel.
        const box = layout.getBoundingClientRect()
        const content = box.width - parseFloat(getComputedStyle(layout).paddingLeft) - parseFloat(getComputedStyle(layout).paddingRight)
        const right = box.right - parseFloat(getComputedStyle(layout).paddingRight) - Math.min(content * 0.03, 56)
        next = Math.max(0, right - (vw - width - 32))
      }
    }
    root.setProperty('--panel-peek', `${next}px`)
    // The album size slider and sort button at the top move the same way,
    // without ever sliding on top of the search box or tabs beside them.
    let head = 0
    const tools = open && !pinned ? document.querySelector<HTMLElement>('.head-tools') : null
    if (tools) {
      const now = parseFloat(getComputedStyle(tools).translate) || 0
      const box = tools.getBoundingClientRect()
      const right = box.right - now
      const left = box.left - now
      const wanted = Math.max(0, right - (vw - width - 24))
      let room = wanted
      const prev = tools.previousElementSibling as HTMLElement | null
      if (prev) {
        const pr = prev.getBoundingClientRect()
        // Only cap when the neighbour sits on the same wrapped row.
        if (Math.abs(pr.top - box.top) < box.height) {
          room = Math.max(0, left - pr.right - 10)
        }
      }
      head = Math.min(wanted, room)
    }
    root.setProperty('--panel-peek-head', `${head}px`)
    return () => {
      root.setProperty('--panel-peek', '0px')
      root.setProperty('--panel-peek-head', '0px')
    }
  })

  function down(e: PointerEvent): void {
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    dragging = true
    const right = (handle.parentElement as HTMLElement).getBoundingClientRect().right
    const move = (ev: PointerEvent): void => {
      live = right - ev.clientX
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      dragging = false
      if (live !== null) browse.panelWidth = Math.min(maxWidth, Math.max(PANEL_MIN, live))
      live = null
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }

  function nudge(e: KeyboardEvent): void {
    if (e.key === 'ArrowLeft') browse.panelWidth = Math.min(maxWidth, width + 24)
    else if (e.key === 'ArrowRight') browse.panelWidth = Math.max(PANEL_MIN, width - 24)
    else return
    e.preventDefault()
  }

  /** Lyrics or the queue fill the space under the song; lyrics when there are any. */
  let tab = $state<'lyrics' | 'queue' | null>(null)
  const shown = $derived(tab ?? (theme.hasLyrics ? 'lyrics' : 'queue'))
  const hasQueue = $derived(player.queue.length > 0)
</script>

<svelte:document onmouseleave={() => !pinned && !dragging && peek.leave()} />
<svelte:window
  onpointermove={(e) => !pinned && !dragging && peek.track(e)}
  onmouseout={(e) => !pinned && !dragging && !e.relatedTarget && peek.leave()}
  onblur={() => !pinned && !dragging && peek.leave()}
/>

<EdgeHint side="right" hidden={open} />

<aside
  bind:this={aside}
  class="player-panel surface"
  class:dragging
  class:pinned
  class:open
  style:width="{width}px"
  onmouseenter={() => !pinned && peek.show()}
  onmouseleave={() => !dragging && peek.hideSoon()}
>
  <!-- A focusable separator is a resize control (ARIA window splitter). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="panel-handle"
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize player panel"
    aria-valuenow={Math.round(width)}
    aria-valuemin={PANEL_MIN}
    aria-valuemax={Math.round(maxWidth)}
    tabindex="0"
    onpointerdown={down}
    onkeydown={nudge}
  ></div>

  <button
    class="sidebar-edge panel-edge"
    onclick={togglePin}
    aria-label={pinned ? 'Hide player' : 'Keep player open'}
    title={pinned ? 'Hide' : 'Keep open'}
  >
    <Icon name={pinned ? 'chevronRight' : 'chevronLeft'} size={16} />
  </button>

  <div class="panel-cover"><CoverArt /></div>
  <div class="panel-info"><SongInfo showQuality={false} /></div>

  {#if player.hasTrack}
    <div class="panel-tabs" role="tablist">
      <button class="pill" class:on={shown === 'lyrics'} role="tab" aria-selected={shown === 'lyrics'} onclick={() => (tab = 'lyrics')}>Lyrics</button>
      <button class="pill" class:on={shown === 'queue'} role="tab" aria-selected={shown === 'queue'} onclick={() => (tab = 'queue')} disabled={!hasQueue}>Up next</button>
      {#if player.quality}<span class="quality">{player.quality}</span>{/if}
    </div>
    <div class="panel-body">
      {#if shown === 'lyrics'}<Lyrics />{:else}<Queue compact />{/if}
    </div>
  {:else}
    <div class="panel-spacer"></div>
  {/if}

  <!-- While it only peeks, the console at the bottom of the page is still there;
       the panel gets its own once it is pinned. -->
  {#if pinned}
    <div class="panel-console"><Console grid={theme.def.layouts.panelConsole} /></div>
  {/if}
</aside>

<style>
  .player-panel {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px 16px 16px 40px;
    min-height: 0;
    opacity: 0;
    /* Hidden once faded out: a closed panel sits off screen, but its glass
       (backdrop-filter) layer would still widen every frame's damage rect to
       cover the whole window while anything animates. */
    visibility: hidden;
    transition: translate 0.42s cubic-bezier(0.2, 0.9, 0.2, 1), opacity 0.3s ease, visibility 0s 0.42s;
  }
  /* Not pinned: it floats over the albums and slides off the right edge. */
  .player-panel:not(.pinned) {
    position: absolute !important;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    translate: calc(100% + 40px) 0;
  }
  .player-panel.open {
    opacity: 1;
    visibility: visible;
    transition: translate 0.42s cubic-bezier(0.2, 0.9, 0.2, 1), opacity 0.3s ease;
    translate: 0 0;
  }
  .player-panel.pinned {
    position: relative;
  }
  /* The pin bar runs the panel's full height, like the sidebars' edge bar. */
  .panel-edge {
    position: absolute !important;
    left: 8px;
    top: 16px;
    bottom: 16px;
  }
  .panel-handle {
    position: absolute;
    left: -6px;
    top: 0;
    bottom: 0;
    width: 12px;
    cursor: ew-resize;
    z-index: 2;
    touch-action: none;
  }
  .panel-handle::after {
    content: '';
    position: absolute;
    left: 4px;
    top: 50%;
    width: 4px;
    height: 44px;
    translate: 0 -50%;
    border-radius: 4px;
    background: currentColor;
    opacity: 0;
    transition: opacity 0.15s ease;
  }
  .panel-handle:hover::after,
  .dragging .panel-handle::after {
    opacity: 0.5;
  }
  .panel-cover {
    flex: 0 1 auto;
    aspect-ratio: 1;
    min-height: 120px;
    max-height: 40%;
    display: flex;
  }
  .panel-cover > :global(*) {
    flex: 1;
  }
  .panel-spacer {
    flex: 1;
  }
  .panel-tabs {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  /* The format badge sits right-aligned on the tab row. */
  .panel-tabs .quality {
    margin: 0 0 0 auto !important;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .panel-tabs .pill {
    padding: 6px 14px;
    font-size: 12px;
  }
  .panel-body {
    flex: 1 1 0;
    min-height: 90px;
    display: flex;
  }
  .panel-body > :global(*) {
    flex: 1;
    min-width: 0;
  }
  /* Lyrics in the panel are smaller than on Now Playing. */
  .panel-body :global(.m-lyrics) {
    font-size: 16px;
  }
  .panel-console {
    display: flex;
  }
</style>

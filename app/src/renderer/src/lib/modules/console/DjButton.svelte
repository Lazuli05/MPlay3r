<script lang="ts">
  // DJ toggle button with hover/focus slide-out pill for quick DJ actions.
  // Positioned left of Previous; the pill overlays whatever sits to its left
  // (or flips upward in narrow bars) so transport buttons never shift.
  import { dj } from '../../state/dj.svelte'
  import { player } from '../../state/player.svelte'
  import { settings } from '../../state/settings.svelte'
  import Icon from '../../ui/Icon.svelte'

  let wrapEl = $state<HTMLDivElement>()
  let pillEl = $state<HTMLDivElement>()
  let open = $state(false)
  let upward = $state(false)
  let upShift = $state(0)

  let closeTimer: ReturnType<typeof setTimeout> | null = null
  let pressTimer: ReturnType<typeof setTimeout> | null = null
  let longPressed = false

  function showPill(): void {
    if (closeTimer) {
      clearTimeout(closeTimer)
      closeTimer = null
    }
    if (wrapEl) {
      const rect = wrapEl.getBoundingClientRect()
      const pillW = pillEl?.offsetWidth || 120
      const pinnedLeft = document.querySelector<HTMLElement>('.sidebar.dock-left.pinned')
      const minLeft = (pinnedLeft ? pinnedLeft.getBoundingClientRect().right : 0) + 12
      upward = rect.left - pillW - 6 < minLeft
      if (upward) {
        const center = rect.left + rect.width / 2
        const rawLeft = center - pillW / 2
        const clamped = Math.max(minLeft, Math.min(rawLeft, window.innerWidth - pillW - 12))
        upShift = Math.round(clamped - rawLeft)
      } else {
        upShift = 0
      }
    }
    open = true
  }

  function scheduleClose(): void {
    if (closeTimer) clearTimeout(closeTimer)
    closeTimer = setTimeout(() => {
      open = false
      closeTimer = null
    }, 350)
  }

  function handleFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Node | null
    if (wrapEl && next && wrapEl.contains(next)) return
    scheduleClose()
  }

  function handlePointerDown(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return
    longPressed = false
    pressTimer = setTimeout(() => {
      longPressed = true
      showPill()
    }, 400)
  }

  function cancelTouchPress(): void {
    if (pressTimer) {
      clearTimeout(pressTimer)
      pressTimer = null
    }
  }

  function handleToggleClick(): void {
    if (longPressed) {
      longPressed = false
      return
    }
    dj.toggle()
  }

  async function act(fn: () => Promise<void>): Promise<void> {
    open = false
    await fn()
  }
</script>

<div
  class="dj-wrap"
  role="group"
  aria-label="DJ controls"
  bind:this={wrapEl}
  onpointerenter={(e) => { if (e.pointerType !== 'touch') showPill() }}
  onpointerleave={(e) => { if (e.pointerType !== 'touch') scheduleClose() }}
  onfocusin={showPill}
  onfocusout={handleFocusOut}
>
  <div
    class="dj-pill"
    class:open
    class:upward
    bind:this={pillEl}
    style:--up-shift="{upShift}px"
    role="toolbar"
    aria-label="DJ actions"
  >
    <!-- Always shown, so the slide-out keeps the same three buttons; it only
         works once the DJ is playing its own picks. -->
    <button
      class="dj-act"
      onclick={() => void act(() => dj.changeGenre())}
      disabled={!dj.picking || dj.busy}
      aria-label="Change genre"
      title={dj.picking ? 'Change genre' : 'Change genre (once the DJ is playing)'}
    >
      <Icon name="changeGenre" size={15} />
    </button>
    <button
      class="dj-act"
      onclick={() => void act(() => dj.startRandom())}
      disabled={dj.busy}
      aria-label="Start DJ from a random song"
      title="Start DJ from a random song"
    >
      <Icon name="shuffle" size={15} />
    </button>
    <button
      class="dj-act"
      onclick={() => void act(() => dj.startFromCurrent())}
      disabled={!player.hasTrack || dj.busy}
      aria-label="Start DJ from this song"
      title="Start DJ from this song"
    >
      <Icon name="playRing" size={16} />
    </button>
  </div>

  <button
    class="key key-toggle key-dj"
    class:on={settings.dj}
    class:picking={dj.picking}
    class:busy={dj.busy}
    onclick={handleToggleClick}
    onpointerdown={handlePointerDown}
    onpointerup={cancelTouchPress}
    onpointercancel={cancelTouchPress}
    aria-pressed={settings.dj}
    aria-label="DJ: keep playing similar songs"
    title={dj.picking && dj.seed ? `DJ picking · from ${dj.seed.label}` : 'DJ: keep playing similar songs'}
  >
    <Icon name="dj" size={18} />
  </button>
</div>

<style>
  .dj-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }

  .dj-pill {
    position: absolute;
    right: calc(100% + 6px);
    top: 50%;
    translate: 8px -50%;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border-radius: 99px;
    opacity: 0;
    pointer-events: none;
    transform-origin: right center;
    scale: 0.92 1;
    transition:
      opacity 180ms ease-out,
      translate 180ms ease-out,
      scale 180ms ease-out;
    z-index: 25;
  }

  .dj-pill.open {
    opacity: 1;
    pointer-events: auto;
    translate: 0 -50%;
    scale: 1 1;
  }

  /* In narrow control bars when close to the left edge, open upward instead. */
  .dj-pill.upward {
    right: auto;
    left: 50%;
    top: auto;
    bottom: calc(100% + 8px);
    translate: calc(-50% + var(--up-shift, 0px)) 6px;
    transform-origin: bottom center;
  }
  .dj-pill.upward.open {
    translate: calc(-50% + var(--up-shift, 0px)) 0;
  }

  /* Invisible hover bridge between the DJ button and the pill so moving the
     mouse across the 6 px gap never drops hover. */
  .dj-pill::after {
    content: '';
    position: absolute;
    inset: -6px -10px -6px -6px;
    z-index: -1;
  }

  .dj-act {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    cursor: pointer;
    color: var(--ink-2);
    transition: background 0.15s ease, color 0.15s ease, scale 0.15s ease;
  }
  .dj-act:hover:not(:disabled) {
    color: var(--ink);
    background: rgba(255, 255, 255, 0.14);
  }
  .dj-act:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .dj-act:active:not(:disabled) {
    scale: 0.92;
  }

  /* The other keys get this from Transport's styles, which don't reach here. */
  .key-dj {
    flex: none;
    display: grid;
    place-items: center;
    padding: 0;
    cursor: pointer;
    font: inherit;
  }

  /* A DJ session is running: a thin ring in the accent colour. */
  .key-dj.picking {
    outline: 1.5px solid color-mix(in srgb, var(--accent) 75%, transparent);
    outline-offset: 2px;
  }

  /* Only while songs are being fetched does the record turn. */
  .key-dj.busy :global(.icon) {
    animation: dj-spin 1.2s linear infinite;
  }
  @keyframes dj-spin {
    to {
      rotate: 360deg;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .key-dj.busy :global(.icon) {
      animation: none;
    }
  }
</style>

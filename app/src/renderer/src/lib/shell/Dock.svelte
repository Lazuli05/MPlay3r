<script lang="ts">
  // A pill on the left or right edge of the window. Pinned, it stays out;
  // unpinned, it slides away and peeks back when the mouse nears that edge.
  // The edge bar inside the pill pins and unpins it. Themes style it through
  // .sidebar, .sidebar-pill and .sidebar-edge, whichever side it is on.
  import type { Snippet } from 'svelte'
  import Icon from '../ui/Icon.svelte'
  import { EdgePeek } from './edge.svelte'
  import EdgeHint from './EdgeHint.svelte'

  let {
    side,
    pinned = $bindable(false),
    pinnable = true,
    forceFloat = false,
    label,
    children
  }: { side: 'left' | 'right'; pinned?: boolean; pinnable?: boolean; forceFloat?: boolean; label: string; children: Snippet } = $props()

  // svelte-ignore state_referenced_locally
  const peek = new EdgePeek(side)
  let nav = $state<HTMLElement>()
  $effect(() => {
    peek.el = nav
  })

  const isPinned = $derived(pinned && !forceFloat)
  const open = $derived(isPinned || peek.open)
  const inward = $derived(side === 'left' ? 'chevronLeft' : 'chevronRight')
  const outward = $derived(side === 'left' ? 'chevronRight' : 'chevronLeft')

  function toggle(): void {
    pinned = !pinned
    if (!pinned || forceFloat) peek.hideNow()
  }
</script>

<svelte:document onmouseleave={() => !isPinned && peek.leave()} />
<svelte:window
  onpointermove={(e) => !isPinned && peek.track(e)}
  onmouseout={(e) => !isPinned && !e.relatedTarget && peek.leave()}
  onblur={() => !isPinned && peek.leave()}
/>

<EdgeHint {side} hidden={open} />

<nav
  bind:this={nav}
  class="sidebar dock-{side}"
  class:open
  class:pinned={isPinned}
  onmouseenter={() => !isPinned && peek.show()}
  onmouseleave={() => !isPinned && peek.hideSoon()}
  aria-label={label}
>
  <div class="sidebar-pill">
    {#if side === 'right' && pinnable && !forceFloat}
      <button class="sidebar-edge" onclick={toggle} aria-label={pinned ? `Hide ${label}` : `Keep ${label} open`} title={pinned ? 'Hide' : 'Keep open'}>
        <Icon name={pinned ? inward : outward} size={16} />
      </button>
    {/if}
    <div class="sidebar-items">{@render children()}</div>
    {#if side === 'left' && pinnable && !forceFloat}
      <button class="sidebar-edge" onclick={toggle} aria-label={pinned ? `Hide ${label}` : `Keep ${label} open`} title={pinned ? 'Hide' : 'Keep open'}>
        <Icon name={pinned ? inward : outward} size={16} />
      </button>
    {/if}
  </div>
</nav>

<style>
  .sidebar {
    position: fixed;
    top: 50%;
    z-index: 50;
    display: flex;
    align-items: stretch;
    transition: translate 0.42s cubic-bezier(0.2, 0.9, 0.2, 1);
  }
  /* The pill's outer edge stays off screen, so its buttons sit right at
     the edge where the mouse already is when it pops out. */
  .sidebar {
    --tuck: 26px;
  }
  .dock-left {
    left: calc(var(--tuck) * -1);
    translate: calc(-100% - 20px) -50%;
  }
  .dock-right {
    right: calc(var(--tuck) * -1);
    translate: calc(100% + 20px) -50%;
  }
  .dock-left .sidebar-pill {
    padding-left: calc(var(--tuck) + 8px) !important;
  }
  .dock-right .sidebar-pill {
    padding-right: calc(var(--tuck) + 8px) !important;
  }
  .sidebar.open {
    translate: 0 -50%;
  }
  /* The fade is on the pill itself, not the moving wrapper: a fading parent
     stops the glass blur from seeing what is behind it until the fade ends,
     which made the blur pop in. */
  .sidebar-pill {
    display: flex;
    align-items: stretch;
    max-height: calc(100vh - 16px);
    opacity: 0;
    /* Hidden once faded out: a closed dock sits off screen but its glass
       (backdrop-filter) layer still widens every frame's damage rect to
       cover the whole window while anything animates. */
    visibility: hidden;
    transition:
      opacity 0.3s ease,
      visibility 0s 0.3s;
  }
  .sidebar.open .sidebar-pill {
    opacity: 1;
    visibility: visible;
    transition: opacity 0.3s ease;
  }
  .sidebar-items {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    scrollbar-width: none;
  }
  .sidebar-items::-webkit-scrollbar {
    display: none;
  }
  /* Compact buttons on short windows so even a 5-button dock fits at 360px height. */
  @media (max-height: 460px) {
    .sidebar-items {
      gap: 3px !important;
    }
    .sidebar-items :global(.nav-item) {
      height: 54px !important;
      width: 68px !important;
      gap: 2px !important;
    }
    .sidebar-items :global(.nav-item .icon) {
      scale: 0.88;
    }
    .sidebar-items :global(.nav-label) {
      font-size: 10px !important;
    }
  }
  .sidebar-edge {
    display: grid;
    place-items: center;
    cursor: pointer;
    color: inherit;
  }
  .sidebar-items :global(.nav-item) {
    display: grid;
    justify-items: center;
    align-content: center;
    cursor: pointer;
    font: inherit;
    color: inherit;
  }
</style>

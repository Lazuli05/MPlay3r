<script lang="ts" module>
  // A small pop-up menu, opened at a point (right-click or a "…" button).
  // One menu is open at a time; call openMenu() from anywhere.
  export interface MenuItem {
    label: string
    action?: () => void
    /** A submenu, shown inline as an indented group. */
    items?: MenuItem[]
    danger?: boolean
    disabled?: boolean
  }

  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null)

  export function openMenu(e: MouseEvent, items: MenuItem[]): void {
    e.preventDefault()
    e.stopPropagation()
    menu = { x: e.clientX, y: e.clientY, items }
  }

  export function closeMenu(): void {
    menu = null
  }
</script>

<script lang="ts">
  let el = $state<HTMLDivElement>()
  let pos = $state<{ x: number; y: number } | null>(null)

  // Keep the menu strictly inside the viewport with zero frame-1 jump.
  $effect(() => {
    const m = menu
    if (!m || !el) {
      pos = null
      return
    }
    const r = el.getBoundingClientRect()
    pos = {
      x: Math.max(8, Math.min(m.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(m.y, window.innerHeight - r.height - 8))
    }
  })

  function run(item: MenuItem): void {
    if (item.disabled || !item.action) return
    closeMenu()
    item.action()
  }
</script>

<svelte:window
  onkeydown={(e) => e.key === 'Escape' && closeMenu()}
  onblur={closeMenu}
  onresize={closeMenu}
/>

{#if menu}
  <div class="menu-scrim" role="presentation" onpointerdown={closeMenu} oncontextmenu={(e) => { e.preventDefault(); closeMenu() }}></div>
  <div
    class="menu surface"
    role="menu"
    bind:this={el}
    style:left="{pos ? pos.x : menu.x}px"
    style:top="{pos ? pos.y : menu.y}px"
    style:visibility={pos ? 'visible' : 'hidden'}
  >
    {#each menu.items as item, i (i)}
      {#if item.items}
        <div class="menu-group-label">{item.label}</div>
        {#each item.items as sub, j (j)}
          <button class="menu-item sub" role="menuitem" disabled={sub.disabled} class:danger={sub.danger} onclick={() => run(sub)}>{sub.label}</button>
        {/each}
      {:else}
        <button class="menu-item" role="menuitem" disabled={item.disabled} class:danger={item.danger} onclick={() => run(item)}>{item.label}</button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .menu-scrim {
    position: fixed;
    inset: 0;
    z-index: 90;
  }
  .menu {
    /* Themes give .surface position: relative; a menu must float. */
    position: fixed !important;
    z-index: 91;
    min-width: 190px;
    max-height: min(70vh, 480px);
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
  }
  .menu-item {
    text-align: left;
    padding: 8px 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .menu-item.sub {
    padding-left: 22px;
  }
  .menu-group-label {
    padding: 8px 12px 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    opacity: 0.6;
  }
</style>

<script lang="ts" module>
  // A small pop-up menu, opened at a point (right-click or a "…" button).
  // One menu is open at a time; call openMenu() from anywhere.
  export interface MenuItem {
    label: string
    action?: () => void
    /** A submenu, opened beside its row (hover or click), like "Add to playlist ›". */
    items?: MenuItem[]
    /** Dim text on the right, e.g. "Added" for a playlist that has the song. */
    note?: string
    /** Draws a line above this item. */
    divide?: boolean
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

  /** A submenu this long gets a box to find an entry by name. */
  const FILTER_FROM = 7
</script>

<script lang="ts">
  import { normalise } from '@shared/library'

  let el = $state<HTMLDivElement>()
  let pos = $state<{ x: number; y: number } | null>(null)

  /** The open submenu: which row it belongs to and where that row is. */
  let sub = $state<{ index: number; row: DOMRect } | null>(null)
  let subEl = $state<HTMLDivElement>()
  let subPos = $state<{ x: number; y: number } | null>(null)
  let filter = $state('')
  let hoverTimer: ReturnType<typeof setTimeout> | null = null

  // Keep the menu strictly inside the viewport with zero frame-1 jump.
  $effect(() => {
    const m = menu
    sub = null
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

  // The submenu opens to the right of its row, or to the left when there's
  // no room; on a narrow screen it covers the menu instead.
  $effect(() => {
    const s = sub
    if (!s || !subEl || !el) {
      subPos = null
      return
    }
    const box = el.getBoundingClientRect()
    const r = subEl.getBoundingClientRect()
    let x = box.right - 4
    if (x + r.width > window.innerWidth - 8) x = box.left - r.width + 4
    if (x < 8) x = Math.max(8, Math.min(box.left, window.innerWidth - r.width - 8))
    const y = Math.max(8, Math.min(s.row.top - 6, window.innerHeight - r.height - 8))
    subPos = { x, y }
  })

  const subItems = $derived(sub && menu ? (menu.items[sub.index]?.items ?? []) : [])
  const filtering = $derived(subItems.length >= FILTER_FROM)
  const shownSub = $derived.by(() => {
    const q = normalise(filter)
    if (!q) return subItems
    const words = q.split(' ')
    return subItems.filter((it) => {
      const text = normalise(it.label)
      return words.every((w) => text.includes(w))
    })
  })

  function run(item: MenuItem): void {
    if (item.disabled || !item.action) return
    closeMenu()
    item.action()
  }

  function openSub(index: number, row: HTMLElement): void {
    if (sub?.index === index) return
    filter = ''
    sub = { index, row: row.getBoundingClientRect() }
  }

  function hover(index: number, row: HTMLElement, hasSub: boolean): void {
    if (hoverTimer) clearTimeout(hoverTimer)
    // A short wait, so passing over a row on the way to the submenu doesn't close it.
    hoverTimer = setTimeout(() => {
      if (hasSub) openSub(index, row)
      else sub = null
    }, hasSub ? 80 : 220)
  }

  function keepSub(): void {
    if (hoverTimer) clearTimeout(hoverTimer)
    hoverTimer = null
  }

  function subKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && shownSub.length > 0) run(shownSub.find((i) => !i.disabled) ?? shownSub[0])
    else if (e.key === 'Escape') {
      e.stopPropagation()
      if (filter) filter = ''
      else sub = null
    }
  }
</script>

<svelte:window
  onkeydown={(e) => e.key === 'Escape' && (sub ? (sub = null) : closeMenu())}
  onblur={closeMenu}
  onresize={closeMenu}
/>

{#snippet row(item: MenuItem, enter?: (e: PointerEvent) => void)}
  {#if item.divide}<div class="menu-divide" role="separator"></div>{/if}
  <button
    class="menu-item"
    role="menuitem"
    disabled={item.disabled}
    class:danger={item.danger}
    onclick={() => run(item)}
    onpointerenter={enter}
  >
    <span class="menu-label">{item.label}</span>
    {#if item.note}<span class="menu-note">{item.note}</span>{/if}
  </button>
{/snippet}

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
        {#if item.divide}<div class="menu-divide" role="separator"></div>{/if}
        <button
          class="menu-item has-sub"
          class:open={sub?.index === i}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={sub?.index === i}
          disabled={item.disabled}
          onpointerenter={(e) => e.pointerType === 'mouse' && hover(i, e.currentTarget, true)}
          onclick={(e) => openSub(i, e.currentTarget)}
        >
          <span class="menu-label">{item.label}</span>
          <svg class="menu-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
        </button>
      {:else}
        {@render row(item, (e) => e.pointerType === 'mouse' && hover(i, e.currentTarget as HTMLElement, false))}
      {/if}
    {/each}
  </div>

  {#if sub}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="menu menu-sub surface"
      role="menu"
      tabindex="-1"
      bind:this={subEl}
      style:left="{subPos ? subPos.x : -9999}px"
      style:top="{subPos ? subPos.y : 0}px"
      style:visibility={subPos ? 'visible' : 'hidden'}
      onpointerenter={keepSub}
    >
      {#if filtering}
        <!-- svelte-ignore a11y_autofocus -->
        <input
          class="menu-filter"
          type="search"
          placeholder="Find a playlist"
          spellcheck="false"
          bind:value={filter}
          onkeydown={subKey}
          autofocus
        />
      {/if}
      <div class="menu-sub-list">
        {#each shownSub as item, j (j)}
          {@render row(item)}
        {:else}
          <div class="menu-empty">No matches</div>
        {/each}
      </div>
    </div>
  {/if}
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
  .menu-sub {
    z-index: 92;
    min-width: 210px;
    max-width: min(320px, calc(100vw - 16px));
    overflow: hidden;
  }
  .menu-sub-list {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    min-height: 0;
  }
  .menu-item {
    display: flex;
    align-items: center;
    gap: 14px;
    text-align: left;
    padding: 8px 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .menu-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .menu-note {
    font-size: 11px;
    opacity: 0.55;
  }
  .menu-chevron {
    width: 14px;
    height: 14px;
    margin-right: -4px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.7;
  }
  .menu-item.open {
    background: color-mix(in srgb, var(--ink) 10%, transparent);
  }
  .menu-divide {
    height: 1px;
    margin: 4px 8px;
    background: color-mix(in srgb, var(--ink) 16%, transparent);
  }
  .menu-filter {
    font: inherit;
    font-size: 13px;
    color: inherit;
    margin: 2px 2px 6px;
    padding: 7px 10px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--ink) 22%, transparent);
    background: color-mix(in srgb, var(--ink) 8%, transparent);
    outline: none;
  }
  .menu-filter:focus {
    border-color: color-mix(in srgb, var(--ink) 45%, transparent);
  }
  .menu-empty {
    padding: 8px 12px;
    opacity: 0.55;
    font-size: 13px;
  }
</style>

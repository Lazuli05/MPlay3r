<script lang="ts">
  // Places named slots on a CSS grid described by the theme. A slot whose
  // name is not in the grid's areas is simply not rendered, so a theme hides
  // a module by leaving it out.
  import type { Snippet } from 'svelte'
  import type { GridSpec, ResponsiveGrid } from '../themes/types'

  let {
    grid,
    slots,
    class: className = ''
  }: { grid: ResponsiveGrid; slots: Record<string, Snippet | undefined>; class?: string } = $props()

  let width = $state(0)

  const spec: GridSpec = $derived(
    grid.narrow && width > 0 && width < (grid.breakpoint ?? 900)
      ? grid.narrow
      : grid.medium && width > 0 && width < (grid.mediumBreakpoint ?? 900)
        ? grid.medium
        : grid.wide
  )
  const names = $derived([
    ...new Set(spec.areas.join(' ').split(/\s+/).filter((n) => n.length > 0 && n !== '.'))
  ])
  const narrow = $derived(spec !== grid.wide)
  const split = $derived(spec === grid.medium)
  const stacked = $derived(spec === grid.narrow)
  const vars = $derived(Object.entries(spec.vars ?? {}).map(([k, v]) => `${k}: ${v}`).join('; '))
</script>

<div
  class="layout {className}"
  class:narrow
  class:split
  class:stacked
  bind:clientWidth={width}
  style={vars}
  style:grid-template-columns={spec.columns}
  style:grid-template-rows={spec.rows}
  style:grid-template-areas={spec.areas.map((a) => `"${a}"`).join(' ')}
  style:gap={spec.gap}
  style:padding={spec.padding}
>
  {#each names as name (name)}
    {@const slot = slots[name]}
    {#if slot}
      <div class="slot slot-{name}" style:grid-area={name}>{@render slot()}</div>
    {/if}
  {/each}
</div>

<style>
  .layout {
    display: grid;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
  .slot {
    min-width: 0;
    min-height: 0;
    display: flex;
  }
  /* The transport sits above its neighbours, so the DJ button's slide-out
     covers the beat meter and song info instead of showing under them. */
  .layout > :global(.slot-transport) {
    position: relative;
    z-index: 3;
  }
  .slot > :global(*) {
    flex: 1 1 auto;
    min-width: 0;
  }
</style>

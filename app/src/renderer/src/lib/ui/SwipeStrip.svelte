<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export interface StripPanel {
    id: string
    label: string
    /** Small grey text after the label (for example "none"). */
    note?: string
    body: Snippet
    /** Only render the body while it is the one shown (the visualizer). */
    lazy?: boolean
  }
</script>

<script lang="ts">
  // Several modules side by side in one box, one shown at a time: picked from
  // the tabs above it or swiped between. The phone's Now Playing puts lyrics,
  // queue and visualizer in one ("strip" in its layout).
  import { pager } from '../phone/swipe'

  let { panels, index, onChange }: { panels: StripPanel[]; index: number; onChange: (i: number) => void } = $props()
</script>

<div class="m-strip">
  <div class="strip-tabs" role="tablist">
    {#each panels as p, i (p.id)}
      <button role="tab" class="strip-tab" class:on={index === i} aria-selected={index === i} onclick={() => onChange(i)}>
        {p.label}{#if p.note}<span class="strip-note"> · {p.note}</span>{/if}
      </button>
    {/each}
  </div>

  <div class="strip-box surface" data-own-swipe="strip" use:pager={{ name: 'strip', count: panels.length, index, onChange }}>
    <div class="strip-track">
      {#each panels as p, i (p.id)}
        <section class="strip-panel strip-{p.id}" aria-label={p.label}>
          {#if !p.lazy || index === i}{@render p.body()}{/if}
        </section>
      {/each}
    </div>
  </div>
</div>

<style>
  .m-strip {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
  }
  .strip-tabs {
    flex: none;
    display: flex;
    justify-content: center;
    gap: 4px;
  }
  .strip-tab {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    color: inherit;
    opacity: 0.55;
    background: none;
    border: none;
    padding: 6px 12px;
    border-radius: 99px;
    transition: opacity 0.2s, background 0.2s;
  }
  .strip-tab.on {
    opacity: 1;
    background: color-mix(in srgb, var(--ink) 16%, transparent);
  }
  .strip-note {
    font-weight: 400;
    opacity: 0.7;
  }
  .strip-box {
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden;
    border-radius: 18px;
    touch-action: pan-y;
  }
  .strip-track {
    display: flex;
    height: 100%;
  }
  /* Promoted to its own layer only while a finger is dragging it. */
  :global(.swiping) .strip-track {
    will-change: transform;
  }
  .strip-panel {
    flex: 0 0 100%;
    height: 100%;
    min-width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .strip-panel > :global(*) {
    flex: 1 1 auto;
    min-height: 0;
  }
</style>

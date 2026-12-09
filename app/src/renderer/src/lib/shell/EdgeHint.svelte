<script lang="ts">
  // A faint chevron at the middle of a screen edge, pointing in: there is
  // something to pop out here. Fades away while that pop-out is open.
  let { side, hidden = false }: { side: 'left' | 'right'; hidden?: boolean } = $props()
</script>

<div class="edge-hint edge-hint-{side}" class:hidden aria-hidden="true">
  <svg viewBox="0 0 8 16" width="8" height="16">
    <path d={side === 'left' ? 'M2 3l4 5-4 5' : 'M6 3L2 8l4 5'} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</div>

<style>
  .edge-hint {
    position: fixed;
    top: 50%;
    z-index: 30;
    translate: 0 -50%;
    color: var(--ink, #fff);
    opacity: 0.28;
    pointer-events: none;
    transition: opacity 0.25s ease;
  }
  .edge-hint-left {
    left: 4px;
  }
  .edge-hint-right {
    right: 4px;
  }
  .hidden {
    opacity: 0;
  }
</style>

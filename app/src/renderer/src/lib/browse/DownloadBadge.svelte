<script lang="ts">
  // Laid over an album's art while Tagger downloads and tags it: overall
  // percent, a bar, and what's happening right now.
  import { summary } from '@shared/online'
  import { downloads } from '../state/downloads.svelte'

  let { id }: { id: string } = $props()

  const job = $derived(downloads.forRelease(id)[0])
  const pct = $derived(downloads.percent(id))
  const line = $derived(job?.progress ? summary(job.progress) : 'Starting…')
</script>

{#if job}
  <div class="badge" role="status" aria-label={line}>
    <span class="pct">{pct}%</span>
    <span class="line">{line}</span>
    <span class="bar"><i style:width="{pct}%"></i></span>
  </div>
{/if}

<style>
  .badge {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 4px;
    padding: 12px;
    border-radius: var(--cover-radius, inherit);
    background: linear-gradient(to top, rgb(0 0 0 / 78%), rgb(0 0 0 / 25%) 60%, rgb(0 0 0 / 10%));
    color: white;
    pointer-events: none;
    font-variant-numeric: tabular-nums;
  }
  .pct {
    font-size: clamp(18px, 14cqw, 34px);
    font-weight: 700;
    line-height: 1;
  }
  .line {
    font-size: 12px;
    opacity: 0.9;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar {
    height: 4px;
    border-radius: 2px;
    background: rgb(255 255 255 / 25%);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.4s ease;
  }
</style>

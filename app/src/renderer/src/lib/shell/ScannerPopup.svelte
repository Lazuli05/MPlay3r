<script lang="ts">
  import { fly } from 'svelte/transition'
  import { baseOf } from '@shared/group'
  import { dj } from '../state/dj.svelte'
  import { library } from '../state/library.svelte'
  import Icon from '../ui/Icon.svelte'

  type Kind = 'scan' | 'dj'

  const scanning = $derived(library.progress.running && library.progress.changes > 0)
  const activeKind = $derived<Kind | null>(
    scanning || library.updated ? 'scan' : dj.status?.running ? 'dj' : null
  )

  let dismissed = $state<Kind | null>(null)
  $effect(() => {
    if (activeKind === null) dismissed = null
  })

  const info = $derived.by(() => {
    if (activeKind === null || dismissed === activeKind) return null
    const n = (value: number): string => value.toLocaleString()
    if (activeKind === 'dj') {
      const { analysed, total, paused, current } = dj.status!
      const pct = total > 0 ? Math.min(100, Math.round((analysed / total) * 100)) : 0
      return {
        title: paused ? 'Audio analysis paused' : 'Analysing audio for DJ',
        count: `${n(analysed)} / ${n(total)} · ${pct}%`,
        detail: paused ? 'Paused' : baseOf(current ?? ''),
        pct,
        paused
      }
    }
    const { done, total, changes, current } = library.progress
    return {
      title: scanning ? 'Scanning library' : 'Library updated',
      count: scanning ? `${n(done)} / ${n(total)}` : `${n(changes)} ${changes === 1 ? 'song' : 'songs'} changed`,
      detail: baseOf(current ?? ''),
      pct: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100,
      paused: false
    }
  })

  function toggleDjPause(): void {
    if (dj.status?.paused) dj.resumeAnalysis()
    else dj.pauseAnalysis()
  }
</script>

{#if info}
  <aside
    class="scanner-popup surface"
    class:paused={info.paused}
    role="status"
    aria-live="polite"
    transition:fly={{ y: 12, duration: 200 }}
  >
    <div class="sp-head">
      <span class="sp-dot" aria-hidden="true"></span>
      <span class="sp-title">{info.title}</span>
      <div class="sp-actions">
        {#if activeKind === 'dj'}
          <button
            class="sp-btn"
            onclick={toggleDjPause}
            aria-label={info.paused ? 'Resume audio analysis' : 'Pause audio analysis'}
            title={info.paused ? 'Resume' : 'Pause'}
          >
            <Icon name={info.paused ? 'play' : 'pause'} size={13} />
          </button>
        {/if}
        <button
          class="sp-btn"
          onclick={() => (dismissed = activeKind)}
          aria-label="Hide scanner popup"
          title="Hide"
        >
          <Icon name="close" size={13} />
        </button>
      </div>
    </div>

    <div class="sp-meta">
      <span class="sp-count">{info.count}</span>
      {#if info.detail}
        <span class="sp-file" title={info.detail}>{info.detail}</span>
      {/if}
    </div>

    <div
      class="sp-bar"
      role="progressbar"
      aria-valuenow={info.pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div class="sp-fill" style:width="{info.pct}%"></div>
    </div>
  </aside>
{/if}

<style>
  .scanner-popup {
    position: fixed !important;
    right: calc(20px + var(--panel-peek, 0px));
    bottom: clamp(104px, 15vh, 134px);
    z-index: 55;
    width: min(300px, calc(100vw - 36px));
    padding: 11px 14px 12px;
    border-radius: 18px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    transition: right 0.32s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  :global(.phone-root) .scanner-popup {
    left: 14px;
    right: 14px;
    width: auto;
    bottom: calc(92px + env(safe-area-inset-bottom));
  }
  :global(.phone-root:has(.page-now:not([inert]))) .scanner-popup {
    top: calc(max(env(safe-area-inset-top), var(--safe-area-inset-top, 0px), 8px) + 48px);
    bottom: auto;
  }
  .sp-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .sp-dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--accent);
    animation: sp-pulse 1.2s ease-in-out infinite;
  }
  .scanner-popup.paused .sp-dot {
    animation: none;
    opacity: 0.45;
  }
  @keyframes sp-pulse {
    50% { opacity: 0.25; }
  }
  .sp-title {
    font-size: 12.5px;
    font-weight: 700;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .sp-actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }
  .sp-btn {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--ink-2);
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }
  .sp-btn:hover {
    color: var(--ink);
    background: color-mix(in srgb, var(--ink) 16%, transparent);
  }
  .sp-meta {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 11.5px;
    color: var(--ink-2);
    min-width: 0;
  }
  .sp-count {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .sp-file {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    opacity: 0.72;
  }
  .sp-bar {
    height: 4px;
    border-radius: 99px;
    background: color-mix(in srgb, var(--ink) 16%, transparent);
    overflow: hidden;
  }
  .sp-fill {
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 0.25s ease;
  }

</style>

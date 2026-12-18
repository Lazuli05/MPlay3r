<script lang="ts">
  // Floating status popup while the library scanner or background DJ audio
  // analyser is working, so users always know why disk/CPU is active.
  import { fly } from 'svelte/transition'
  import { dj } from '../state/dj.svelte'
  import { library } from '../state/library.svelte'
  import Icon from '../ui/Icon.svelte'

  type Kind = 'scan' | 'dj'

  const activeKind = $derived<Kind | null>(
    library.progress.running ? 'scan' : dj.status?.running ? 'dj' : null
  )

  let dismissed = $state<Kind | null>(null)
  $effect(() => {
    if (activeKind === null) dismissed = null
  })

  const visible = $derived(activeKind !== null && dismissed !== activeKind)

  const info = $derived.by(() => {
    if (activeKind === 'scan') {
      const { done, total, current } = library.progress
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null
      return {
        kind: 'scan' as const,
        title: 'Scanning library',
        count: total > 0 ? `${done.toLocaleString()} / ${total.toLocaleString()}` : 'Looking for music…',
        detail: fileLabel(current),
        pct,
        paused: false
      }
    }
    if (activeKind === 'dj' && dj.status) {
      const { analysed, total, paused, current } = dj.status
      const pct = total > 0 ? Math.min(100, Math.round((analysed / total) * 100)) : 0
      return {
        kind: 'dj' as const,
        title: paused ? 'Audio analysis paused' : 'Analysing audio for DJ',
        count: `${analysed.toLocaleString()} / ${total.toLocaleString()} · ${pct}%`,
        detail: paused ? 'Paused' : fileLabel(current),
        pct,
        paused
      }
    }
    return null
  })

  function fileLabel(path: string | null): string {
    if (!path) return ''
    const parts = path.split(/[\\/]/).filter(Boolean)
    return parts.at(-1) ?? ''
  }

  function toggleDjPause(): void {
    if (dj.status?.paused) dj.resumeAnalysis()
    else dj.pauseAnalysis()
  }
</script>

{#if visible && info}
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
        {#if info.kind === 'dj'}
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
          onclick={() => (dismissed = info.kind)}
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
      class:indeterminate={info.pct === null}
      role="progressbar"
      aria-valuenow={info.pct ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div class="sp-fill" style:width={info.pct === null ? '38%' : `${info.pct}%`}></div>
    </div>
  </aside>
{/if}

<style>
  .scanner-popup {
    /* Themes give .surface position: relative; this popup floats over every view. */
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
  .sp-bar.indeterminate .sp-fill {
    animation: sp-slide 1.2s ease-in-out infinite;
  }
  @keyframes sp-slide {
    0% { translate: -100% 0; }
    100% { translate: 270% 0; }
  }
</style>

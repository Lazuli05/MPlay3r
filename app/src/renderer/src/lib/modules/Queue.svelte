<script lang="ts">
  // The play queue on Now Playing: the song playing, then what's next.
  // Click a song to jump to it; songs already played are folded away.
  import { library } from '../state/library.svelte'
  import { clock, player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'

  /** Compact: in the side player, under a tab that already says what it is. */
  let { compact = false }: { compact?: boolean } = $props()

  let showPlayed = $state(false)
  let scroller = $state<HTMLDivElement>()

  const index = $derived(player.status.index)
  const from = $derived(showPlayed ? 0 : Math.max(0, index))
  const rows = $derived(
    player.queue.slice(from, from + 200).map((path, k) => {
      const t = library.trackByPath.get(path)
      return {
        i: from + k,
        path,
        title: t?.title ?? (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, ''),
        artist: t?.artist ?? null,
        albumId: t?.albumId ?? null,
        duration: t?.duration ?? 0
      }
    })
  )
  const remaining = $derived(Math.max(0, player.queue.length - index - 1))

  // When the song changes, the playing song moves to the top of the list.
  $effect(() => {
    void index
    // Scroll only the list: scrollIntoView would also scroll every container
    // above it, sliding the whole window when the queue is in the hidden panel.
    const row = scroller?.querySelector<HTMLElement>('.q-row.current')
    if (!scroller || !row) return
    const top = scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    scroller.scrollTo({ top: Math.max(0, top - 14), behavior: 'smooth' })
  })
</script>

<div class="m-queue" class:compact>
  <header class="q-head">
    {#if !compact}<span class="q-title">Queue</span>{/if}
    <span class="q-count">{remaining} up next</span>
    {#if index > 0}
      <button class="q-played" onclick={() => (showPlayed = !showPlayed)}>{showPlayed ? 'Hide played' : `Show ${index} played`}</button>
    {/if}
  </header>
  {#if rows.length === 0}
    <p class="q-empty">Nothing queued.</p>
  {:else}
    <div class="q-list" bind:this={scroller}>
      {#each rows as r (r.i + ':' + r.path)}
        <button class="q-row" class:current={r.i === index} class:played={r.i < index} onclick={() => player.jump(r.i)} title={r.path}>
          <span class="q-art">
            {#if r.albumId}<img src={library.coverUrl(r.albumId, 160)} alt="" loading="lazy" draggable="false" />{:else}<Icon name="note" size={16} />{/if}
          </span>
          <span class="q-text">
            <span class="q-name">{r.title}</span>
            {#if r.artist}<span class="q-artist">{r.artist}</span>{/if}
          </span>
          <span class="q-time">{r.duration ? clock(r.duration) : ''}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .m-queue {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    gap: 8px;
  }
  .q-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    flex-wrap: wrap;
    padding: 0 6px;
  }
  .q-title {
    font-family: var(--font-display);
    font-weight: 800;
    font-size: var(--fs-body);
  }
  .q-count {
    font-size: var(--fs-small);
    opacity: 0.65;
  }
  /* Only shows when the mouse is over the queue. */
  .q-played {
    opacity: 0;
    transition: opacity 0.2s ease;
  }
  .m-queue:hover .q-played {
    opacity: 0.75;
  }
  .q-played {
    margin-left: auto;
    font-size: var(--fs-small);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .q-empty {
    margin: 0;
    padding: 0 6px;
    opacity: 0.6;
  }
  /* The scrollbar only shows while the mouse is over the queue. */
  .q-list:not(:hover)::-webkit-scrollbar-thumb {
    background-color: transparent;
  }
  /* On Now Playing a short queue sits in the middle of its box; a long one
     fills it and scrolls. The side player keeps it at the top. */
  .m-queue:not(.compact) {
    justify-content: center;
  }
  .m-queue:not(.compact) .q-list {
    flex: 0 1 auto;
  }
  .q-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    /* Rows fade in and out at both ends instead of being cut off. */
    mask-image: linear-gradient(180deg, transparent, #000 22px, #000 calc(100% - 30px), transparent);
    padding: 14px 0 22px;
  }
  .q-row {
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    padding: 6px;
    text-align: left;
    cursor: pointer;
  }
  .q-row.played {
    opacity: 0.45;
  }
  .q-art {
    width: 38px;
    height: 38px;
    overflow: hidden;
    display: grid;
    place-items: center;
  }
  .q-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .q-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .q-name {
    font-size: var(--fs-body);
  }
  /* The song playing now stands out. */
  .q-row.current .q-name {
    font-weight: 800;
  }
  .q-name,
  .q-artist {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .q-artist {
    font-size: var(--fs-small);
    opacity: 0.65;
  }
  .q-time {
    font-size: var(--fs-small);
    opacity: 0.55;
    font-variant-numeric: tabular-nums;
  }
</style>

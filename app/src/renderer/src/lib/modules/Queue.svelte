<script lang="ts">
  // The play queue on Now Playing: the song playing, then what's next.
  // Click a song to jump to it; songs already played are folded away.
  import { browse } from '../state/browse.svelte'
  import { dj } from '../state/dj.svelte'
  import { library } from '../state/library.svelte'
  import { clock, player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { openMenu, type MenuItem } from '../browse/Menu.svelte'
  import { queueItems } from '../browse/trackMenu'
  import Icon from '../ui/Icon.svelte'
  import Cover from '../browse/Cover.svelte'
  import { flip } from 'svelte/animate'
  import { fade, slide } from 'svelte/transition'

  /** Compact: in the side player, under a tab that already says what it is. */
  let { compact = false }: { compact?: boolean } = $props()

  let showPlayed = $state(false)
  let scroller = $state<HTMLDivElement>()

  const index = $derived(player.status.index)
  const from = $derived(showPlayed ? 0 : Math.max(0, index))
  const rows = $derived.by(() => {
    const seen = new Map<string, number>()
    return player.queue.slice(from, from + 200).map((path, k) => {
      const occ = seen.get(path) ?? 0
      seen.set(path, occ + 1)
      const t = library.trackByPath.get(path)
      const isDj = dj.picks.has(path)
      const reasons = dj.reasons[path]
      return {
        i: from + k,
        key: `${path}#${occ}`,
        path,
        trackId: t?.id ?? null,
        title: t?.title ?? (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, ''),
        artist: t?.artist ?? null,
        albumId: t?.albumId ?? null,
        duration: t?.duration ?? 0,
        isDj,
        tooltip: reasons?.length ? reasons.join(' · ') : path
      }
    })
  })
  const firstDjIndex = $derived(rows.find((r) => r.isDj && r.i > index)?.i ?? -1)
  const remaining = $derived(Math.max(0, player.queue.length - index - 1))

  // Skipping or adding songs animates: a finished song slides away and the
  // rest glide up. A whole new queue (another album) swaps at once instead,
  // so dozens of rows don't all move together.
  let calm = true
  let lastQueue: string[] = []
  $effect.pre(() => {
    const q = player.queue
    const singleRemoval =
      q.length === lastQueue.length - 1 &&
      (() => {
        let j = 0
        for (let k = 0; k < lastQueue.length && j < q.length; k++) if (lastQueue[k] === q[j]) j++
        return j === q.length
      })()
    calm = q === lastQueue || singleRemoval || (q.length >= lastQueue.length && lastQueue.every((p, k) => q[k] === p))
    lastQueue = q
  })
  const rowIn = (node: Element) => (calm ? fade(node, { duration: 220 }) : { duration: 0 })
  const rowOut = (node: Element) => (calm ? slide(node, { duration: 240 }) : { duration: 0 })
  const rowMove = (node: Element, move: { from: DOMRect; to: DOMRect }) =>
    flip(node, move, { duration: calm ? 260 : 0 })

  function rowMenu(e: MouseEvent, r: (typeof rows)[number]): void {
    const items: MenuItem[] = []
    if (r.albumId && library.albumById.has(r.albumId)) {
      const albumId = r.albumId
      items.push({
        label: 'Go to album',
        action: () => {
          browse.show('albums')
          browse.open({ kind: 'album', id: albumId })
          settings.view = 'albums'
        }
      })
    }
    items.push(...queueItems([r.path], r.title, undefined, 'track'))
    items.push({ label: 'Remove from queue', danger: true, action: () => player.removeAt(r.i) })
    openMenu(e, items)
  }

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
      {#each rows as r (r.key)}
        <div class="q-item" in:rowIn out:rowOut animate:rowMove>
        {#if r.i === firstDjIndex && dj.seed}
          <div class="dj-divider" aria-label="DJ picks from {dj.seed.label}">
            <span>DJ · from {dj.seed.label}</span>
          </div>
        {/if}
        <button
          class="q-row"
          class:current={r.i === index}
          class:played={r.i < index}
          class:dj-pick={r.isDj}
          onclick={() => player.jump(r.i)}
          oncontextmenu={(e) => rowMenu(e, r)}
          title={r.tooltip}
        >
          {#if r.i === index}
            <span class="q-now" aria-hidden="true">
              <svg viewBox="0 0 8 16" width="8" height="16">
                <path d="M2 3l4 5-4 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
          {/if}
          <span class="q-art">
            <Cover ids={r.albumId ? [r.albumId] : []} trackId={r.trackId} size={160} />
          </span>
          <span class="q-text">
            <span class="q-name">{r.title}</span>
            {#if r.artist}<span class="q-artist">{r.artist}</span>{/if}
          </span>
          <span class="q-meta">
            {#if r.isDj}<span class="dj-chip">DJ</span>{/if}
            <span class="q-time">{r.duration ? clock(r.duration) : ''}</span>
          </span>
        </button>
        </div>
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
    padding: 0 6px 0 20px;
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
  /* Only shows when the mouse is over the queue (always visible on touch). */
  .q-played {
    opacity: 0;
    transition: opacity 0.2s ease;
  }
  .m-queue:hover .q-played,
  .q-played:focus-visible {
    opacity: 0.75;
  }
  @media (hover: none) {
    .q-played {
      opacity: 0.75;
    }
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
    padding: 0 6px 0 20px;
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
  .q-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .q-row {
    position: relative;
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    padding: 6px 6px 6px 20px;
    text-align: left;
    cursor: pointer;
  }
  .q-now {
    position: absolute;
    left: 4px;
    top: 50%;
    translate: 0 -50%;
    display: grid;
    place-items: center;
    color: var(--ink, #fff);
    opacity: 0.72;
    pointer-events: none;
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
  .q-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .q-name {
    font-size: var(--fs-body);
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
  .q-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .q-time {
    /* Same shade as the artist line: one secondary colour. */
    font-size: var(--fs-small);
    opacity: 0.65;
    font-variant-numeric: tabular-nums;
  }
  .dj-divider {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 6px 4px 20px;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.04em;
    color: var(--accent);
  }
  .dj-divider::before,
  .dj-divider::after {
    content: '';
    height: 1px;
    flex: 1;
    background: currentColor;
    opacity: 0.28;
  }
  .dj-divider span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    max-width: 80%;
  }
  .dj-chip {
    font-size: 10px;
    font-weight: 750;
    letter-spacing: 0.06em;
    padding: 1px 6px;
    border-radius: 99px;
    color: var(--accent);
    border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
</style>

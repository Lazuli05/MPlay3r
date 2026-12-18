<script lang="ts">
  // The album browser: Albums / Playlists / All, search, sort, the album wall
  // (or an open album or playlist), and the resizable player panel.
  import { browse, SORTS, PANEL_MIN, type BrowseTab, type SortKey } from '../lib/state/browse.svelte'
  import { library } from '../lib/state/library.svelte'
  import { settings } from '../lib/state/settings.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Card from '../lib/browse/Card.svelte'
  import DownloadCard from '../lib/browse/DownloadCard.svelte'
  import { downloads } from '../lib/state/downloads.svelte'
  import { daylists, type Daylist } from '../lib/state/daylists.svelte'
  import { player } from '../lib/state/player.svelte'
  import { ask } from '../lib/ui/Confirm.svelte'
  import Dice from '../lib/browse/Dice.svelte'
  import Detail from '../lib/browse/Detail.svelte'
  import SearchResults from '../lib/browse/SearchResults.svelte'
  import { openMenu } from '../lib/browse/Menu.svelte'
  import { queueItems } from '../lib/browse/trackMenu'
  import PlayerPanel from '../lib/shell/PlayerPanel.svelte'
  import Page from './Page.svelte'

  const TABS: Array<{ id: BrowseTab; label: string }> = [
    { id: 'albums', label: 'Albums' },
    { id: 'playlists', label: 'Playlists' },
    { id: 'all', label: 'All' }
  ]

  let splitWidth = $state(0)
  /** The panel may take up to a third of the space; too narrow a window hides it. */
  const maxPanel = $derived(Math.floor(splitWidth / 3))
  const panelFits = $derived(maxPanel >= PANEL_MIN)
  /** Pinned open beside the albums (it can also peek over them). */
  const panelShown = $derived(browse.panelOpen && panelFits)

  const sortLabel = $derived(SORTS.find((s) => s.id === browse.sort)?.label ?? '')
  const randomLabel = $derived(browse.tab === 'albums' ? 'Random album' : browse.tab === 'playlists' ? 'Random playlist' : 'Surprise me')
  const playablePlaylists = $derived(library.playlists.filter((p) => library.playlistTracks(p).length > 0))
  /** Song lists Random playlist picks from: your playlists and the daylists. */
  const playableLists = $derived([
    ...playablePlaylists.map((p) => ({
      paths: library.playlistTracks(p).map((t) => t.path),
      origin: { kind: 'playlist', id: p.id } as const
    })),
    ...daylists.lists
      .map((d) => ({
        paths: daylists.tracks(d).map((t) => t.path),
        origin: { kind: 'daylist', id: d.id } as const
      }))
      .filter((l) => l.paths.length > 0)
  ])
  const canRandom = $derived(
    browse.tab === 'albums' ? library.snap.albums.length > 0
      : browse.tab === 'playlists' ? playableLists.length > 0
        : library.snap.albums.length + playableLists.length > 0
  )
  const empty = $derived(library.loaded && library.snap.folders.length === 0)

  function sortMenu(e: MouseEvent): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const fake = new MouseEvent('click', { clientX: r.left, clientY: r.bottom + 6 })
    openMenu(fake, SORTS.map((s) => ({ label: (s.id === browse.sort ? '✓ ' : '') + s.label, action: () => setSort(s.id) })))
  }

  function setSort(id: SortKey): void {
    browse.sort = id
    browse.artist = null
  }

  function random(): void {
    if (!canRandom) return
    if (browse.tab === 'albums') library.playRandomAlbum()
    else if (browse.tab === 'playlists') playRandomList()
    else {
      const albums = library.snap.albums.length
      const lists = playableLists.length
      if (albums + lists === 0) return
      if (Math.random() * (albums + lists) < albums) library.playRandomAlbum()
      else playRandomList()
    }
  }

  function playRandomList(): void {
    const lists = playableLists
    if (!lists.length) return
    const pick = lists[Math.floor(Math.random() * lists.length)]
    player.playPaths(pick.paths, 0, true, true, pick.origin)
  }

  async function newPlaylist(): Promise<void> {
    const p = await library.createPlaylist('New playlist')
    browse.open({ kind: 'playlist', id: p.id })
  }

  function cardMenu(e: MouseEvent, item: (typeof browse.items)[number]): void {
    if (item.kind === 'album') {
      const paths = library.albumTracks(item.album).map((t) => t.path)
      openMenu(e, [
        { label: 'Play', action: () => library.playAlbum(item.album) },
        ...queueItems(paths, item.album.title, undefined, 'album', { kind: 'album', id: item.album.id })
      ])
    } else if (item.kind === 'playlist') {
      const p = item.playlist
      const paths = library.playlistTracks(p).map((t) => t.path)
      openMenu(e, [
        { label: 'Play', action: () => library.playPlaylist(p) },
        ...queueItems(paths, p.name, p.id, 'playlist', { kind: 'playlist', id: p.id }),
        {
          label: 'Delete playlist',
          danger: true,
          action: async () => {
            const ok = await ask({ title: `Delete "${p.name}"?`, message: 'The songs stay in your library.', confirm: 'Delete', danger: true })
            if (ok) void library.deletePlaylist(p.id)
          }
        }
      ])
    } else {
      const paths = item.albums.flatMap((a) => library.albumTracks(a).map((t) => t.path))
      openMenu(e, queueItems(paths, item.name))
    }
  }

  function daylistMenu(e: MouseEvent, d: Daylist): void {
    const paths = daylists.tracks(d).map((t) => t.path)
    openMenu(e, [
      { label: 'Play', action: () => daylists.play(d) },
      ...queueItems(paths, d.name, undefined, 'playlist', { kind: 'daylist', id: d.id }),
      { label: 'Save as playlist', divide: true, action: () => void daylists.save(d) }
    ])
  }

  function key(item: (typeof browse.items)[number]): string {
    return item.kind === 'album' ? 'a' + item.album.id : item.kind === 'playlist' ? 'p' + item.playlist.id : 'r' + item.name
  }

  let searchEl = $state<HTMLInputElement>()
  let dice = $state<Dice>()
  let pageEl = $state<HTMLElement>()
  let wallScroll = 0
  let prevDetailKey: string | null = null

  // Reset scroll to the top whenever an album/playlist opens or changes, and
  // restore the wall's scroll position when returning to the list.
  $effect.pre(() => {
    const detailKey = browse.detail ? `${browse.detail.kind}:${browse.detail.id}` : null
    if (prevDetailKey === null && detailKey !== null && pageEl) {
      wallScroll = pageEl.scrollTop
    }
  })
  $effect(() => {
    const detailKey = browse.detail ? `${browse.detail.kind}:${browse.detail.id}` : null
    if (detailKey === prevDetailKey) return
    prevDetailKey = detailKey
    if (!pageEl) return
    pageEl.scrollTop = detailKey !== null ? 0 : wallScroll
  })

  // Album size: the slider, or the small and big icons beside it in steps.
  const SIZE_MIN = 110
  const SIZE_MAX = 340
  function sizeStep(dir: 1 | -1): void {
    browse.cardSize = Math.max(SIZE_MIN, Math.min(SIZE_MAX, browse.cardSize + dir * 30))
  }
  function keydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      browse.detail = null
      searchEl?.focus()
      searchEl?.select()
    } else if (e.key === 'Escape' && !(e.target as HTMLElement)?.closest('input')) {
      if (browse.detail) browse.detail = null
      else if (browse.artist) browse.closeArtist()
    }
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="browser-split" bind:clientWidth={splitWidth}>
  <div class="browser-main">
    <Page id="browser" showConsole={!panelShown} bind:scroller={pageEl}>
      {#if browse.detail}
        <Detail />
      {:else}
        <header class="browse-head">
          <div class="tabs" role="tablist">
            {#each TABS as t (t.id)}
              <button
                class="pill tab"
                class:on={browse.tab === t.id}
                role="tab"
                aria-selected={browse.tab === t.id}
                onclick={() => browse.show(t.id)}>{t.label}</button
              >
            {/each}
          </div>
          <label class="search pill">
            <Icon name="search" size={16} />
            <input
              bind:this={searchEl}
              bind:value={browse.query}
              type="search"
              placeholder="Search albums, artists, songs"
              spellcheck="false"
              onkeydown={(e) => e.key === 'Escape' && (browse.query = '')}
            />
            {#if browse.query}
              <button
                class="search-clear"
                onclick={(e) => {
                  e.preventDefault()
                  browse.query = ''
                  searchEl?.focus()
                }}
                aria-label="Clear search"
                title="Clear search"
              >
                <Icon name="close" size={12} />
              </button>
            {/if}
          </label>
          <div class="head-tools">
          <!-- Album size: smaller shows more at once, larger shows the covers big. -->
          <div class="card-size">
            <button class="size-step" onclick={() => sizeStep(-1)} aria-label="Smaller albums" title="Smaller"><Icon name="albums" size={13} /></button>
            <input type="range" min={SIZE_MIN} max={SIZE_MAX} step="2" bind:value={browse.cardSize} aria-label="Album size" title="Album size" />
            <button class="size-step" onclick={() => sizeStep(1)} aria-label="Bigger albums" title="Bigger"><Icon name="albums" size={19} /></button>
          </div>
          <button class="pill sort-button" onclick={sortMenu} aria-haspopup="menu"><Icon name="sort" size={16} /> {sortLabel}</button>
          </div>
          {#if library.progress.running}
            <div class="scan-float" role="status">
              <span class="pill scan">
                <span class="scan-dot"></span>
                Scanning your music{library.progress.total ? ` · ${library.progress.done.toLocaleString()} of ${library.progress.total.toLocaleString()}` : '…'}
              </span>
            </div>
          {/if}
        </header>

        {#if browse.artist}
          <div class="artist-head">
            <button class="pill" onclick={() => browse.closeArtist()}><Icon name="chevronLeft" size={16} /> {browse.searchReturn ? 'Back to search' : 'All artists'}</button>
            <h1>{browse.artist}</h1>
          </div>
        {/if}

        {#if empty && !(browse.query.trim() && window.muq?.online)}
          <section class="surface panel welcome">
            <h2>No music folder yet</h2>
            <p class="muted">Pick the folders your music lives in under Settings → Library. They're scanned straight away and checked for changes each time the app opens.</p>
            <button class="pill on" onclick={() => (settings.view = 'settings')}><Icon name="settings" size={16} /> Open settings</button>
          </section>
        {:else if browse.query.trim() && !browse.artist}
          <SearchResults />
        {:else}
          <div class="wall" style:--card-min="{browse.cardSize}px">
            {#if !browse.query && !browse.artist}
              <button
                class="card special"
                onclick={random}
                onpointermove={(e) => dice?.push(e.movementX, e.movementY)}
                disabled={!canRandom}
                title={randomLabel}
              >
                <span class="special-art"><Dice bind:this={dice} /></span>
                <span class="card-title">{randomLabel}</span>
              </button>
              {#if browse.tab !== 'albums'}
                <button class="card special" onclick={newPlaylist}>
                  <span class="special-art"><Icon name="plus" size={48} /></span>
                  <span class="card-title">New playlist</span>
                </button>
                {#each daylists.lists as d (d.id)}
                  <div class="wall-cell" oncontextmenu={(e) => daylistMenu(e, d)} role="presentation">
                    <Card item={{ kind: 'daylist', daylist: d }} />
                  </div>
                {/each}
              {/if}
              {#if browse.tab !== 'playlists'}
                {#each downloads.placeholders as release (release.id)}
                  <div class="wall-cell"><DownloadCard {release} /></div>
                {/each}
              {/if}
            {/if}
            {#each browse.items as item (key(item))}
              <div class="wall-cell" oncontextmenu={(e) => cardMenu(e, item)} role="presentation">
                <Card {item} />
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </Page>
  </div>
  {#if panelFits}
    <PlayerPanel maxWidth={maxPanel} />
  {/if}
</div>


<style>
  .browser-split {
    position: relative;
    display: flex;
    height: 100%;
    min-width: 0;
  }
  .browser-main {
    flex: 1;
    min-width: 0;
    height: 100%;
  }
  .browser-split > :global(.player-panel) {
    margin: 12px 14px 12px 0;
  }
  /* The controls float over the albums as they scroll by, just below the
     faded top of the scroll area. */
  .browse-head {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .tabs {
    display: flex;
    gap: 6px;
  }
  .search {
    flex: 1 1 220px;
    min-width: 160px;
    max-width: 460px;
    cursor: text;
  }
  .search input {
    flex: 1;
    min-width: 0;
    font: inherit;
    color: inherit;
    background: none;
    border: none;
    outline: none;
  }
  /* Our own round clear button replaces the browser's tiny one. */
  .search input::-webkit-search-cancel-button {
    display: none;
  }
  .search-clear {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin: -4px -6px -4px 0;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: color-mix(in srgb, var(--ink) 16%, transparent);
    color: var(--ink);
    cursor: pointer;
    transition: background 0.15s ease;
  }
  /* A bigger invisible target around the circle. */
  .search-clear::before {
    content: '';
    position: absolute;
    inset: -7px;
  }
  .search-clear:hover {
    background: color-mix(in srgb, var(--ink) 28%, transparent);
  }
  /* The size slider and sort button sit at the right end of the bar. */
  /* Slides left out of the side player's way while it pops out (--panel-peek-head). */
  .head-tools {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 14px;
    translate: calc(var(--panel-peek-head, 0px) * -1) 0;
    transition: translate 0.32s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .card-size {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--ink-2);
  }
  .size-step {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: none;
    color: inherit;
    cursor: pointer;
  }
  .size-step:hover {
    color: var(--ink);
    background: rgba(255, 255, 255, 0.1);
  }
  .card-size input {
    width: 110px;
    accent-color: var(--ink);
    cursor: pointer;
  }
  .artist-head {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  /* Floats just under the sticky controls so the albums never move while a
     scan runs. The wrapper does the positioning: themes give .pill their own. */
  .scan-float {
    position: absolute;
    top: calc(100% + 10px);
    right: 0;
    z-index: 6;
    pointer-events: none;
  }
  .scan {
    cursor: default;
    font-size: 12px;
    padding: 6px 12px;
  }
  .scan-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    animation: scan-pulse 1.2s ease-in-out infinite;
  }
  @keyframes scan-pulse {
    50% { opacity: 0.25; }
  }
  .welcome {
    max-width: 520px;
    align-items: flex-start;
  }
  .wall {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(var(--card-min, 168px), 100%), 1fr));
    gap: 26px 20px;
    align-content: start;
  }
  .wall-cell {
    min-width: 0;
  }
  .special {
    display: flex;
    flex-direction: column;
    gap: 3px;
    text-align: left;
    cursor: pointer;
    min-width: 0;
  }
  .special-art {
    container-type: inline-size;
    aspect-ratio: 1;
    display: grid;
    place-items: center;
    margin-bottom: 8px;
  }
</style>

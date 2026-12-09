<script lang="ts">
  import { computeFolderStats, mediaCoverUrl, store, type HealthFilter } from '../state.svelte'

  const filters = $derived<{ id: HealthFilter; label: string; count: number }[]>([
    { id: 'all', label: 'All', count: store.globalCounts.folders },
    { id: 'unapplied', label: 'New', count: store.globalCounts.unapplied },
    { id: 'pending', label: 'Changes', count: store.globalCounts.pendingFolders },
    { id: 'pending_covers', label: 'Covers', count: store.globalCounts.pendingCovers },
    { id: 'missing_genre', label: 'No Genre', count: store.globalCounts.missingGenre },
    { id: 'missing_cover', label: 'No Art', count: store.globalCounts.missingCover },
    { id: 'remaster', label: 'Remaster', count: store.globalCounts.remaster }
  ])
</script>

<aside class="sidebar glass">
  <div class="sidebar-top">
    <input
      type="search"
      class="search"
      placeholder="Search albums, artists, genres…"
      bind:value={store.searchQuery}
    />

    <div class="filter-pills">
      {#each filters as f (f.id)}
        <button
          class="pill"
          class:active={store.healthFilter === f.id}
          onclick={() => (store.healthFilter = f.id)}
        >
          {f.label}
          <span class="pill-count">{f.count}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="list">
    {#if store.filteredFolders.length === 0}
      <div class="empty">
        {#if store.folders.length === 0}
          Drop music folders anywhere, or click <strong>Scan Library</strong>.
        {:else}
          No albums match this filter.
        {/if}
      </div>
    {:else}
      {#each store.filteredFolders as fp (fp.id)}
        {@const st = computeFolderStats(fp)}
        {@const firstTrack = fp.tracks[0]}
        {@const proposedCov = fp.tracks.find((t) => t.useCover && t.proposedCover)?.proposedCover}
        {@const active = store.selectedFolder?.id === fp.id}
        {@const queued = store.isFolderQueued(fp.id)}
        <button class="album-row" class:active class:queued onclick={() => store.selectFolder(fp.id)}>
          <div class="thumb">
            {#if proposedCov}
              <img src={proposedCov.url} alt="" loading="lazy" />
              <span class="cov-dot" title="Staged cover pending"></span>
            {:else if firstTrack?.hasCover}
              <img src={mediaCoverUrl(firstTrack.path, store.coverRevision)} alt="" loading="lazy" />
            {:else}
              <span class="thumb-empty">♪</span>
            {/if}
          </div>

          <div class="meta">
            <div class="row-top">
              <span class="alb-title" title={fp.album || fp.folderName}>
                {fp.album || fp.folderName}
              </span>
              <span class="right-meta">
                {#if queued}
                  <span class="q-dot" title="Writing in queue…"></span>
                {:else if st.appliedInDb && st.totalWork === 0}
                  <span class="db-ok" title="Saved & applied in tagging.db">✓</span>
                {/if}
                <span class="track-cnt">{fp.tracks.length}</span>
              </span>
            </div>

            <div class="alb-sub">
              {fp.artist || (fp.mixed ? 'Mixed / Loose Tracks' : 'Unknown Artist')}
              {#if fp.year}· {fp.year}{/if}
            </div>

            {#if st.totalWork > 0 || st.stagedCoversTotal > 0 || st.remasterCount > 0}
              <div class="badges">
                {#if st.tagFields > 0}
                  <span class="badge" class:badge-amber={st.overwrites > 0} class:badge-emerald={st.overwrites === 0}>
                    {st.tagFields} tag{st.tagFields === 1 ? '' : 's'}
                  </span>
                {/if}
                {#if st.covers > 0}
                  <span class="badge badge-cyan">{st.covers} cov</span>
                {:else if st.stagedCoversTotal > 0}
                  <span class="badge badge-muted">{st.stagedCoversTotal} cov (off)</span>
                {/if}
                {#if st.lyrics > 0}
                  <span class="badge badge-violet">{st.lyrics} lrc</span>
                {/if}
                {#if st.remasterCount > 0}
                  <span class="badge badge-rose">remaster</span>
                {/if}
              </div>
            {/if}
          </div>
        </button>
      {/each}
    {/if}
  </div>
</aside>

<style>
  .sidebar {
    width: 280px;
    min-width: 245px;
    max-width: 320px;
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
  }

  .sidebar-top {
    padding: 10px 10px 9px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .search {
    width: 100%;
    font-size: 12px;
    padding: 7px 10px;
  }

  .filter-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .pill-count {
    opacity: 0.65;
    font-size: 10px;
  }

  .list {
    flex: 1;
    overflow-y: auto;
    padding: 7px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .empty {
    padding: 28px 14px;
    text-align: center;
    color: var(--ink-3);
    font-size: 12px;
    line-height: 1.5;
  }

  .album-row {
    width: 100%;
    text-align: left;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 8px;
    border-radius: 12px;
    border: 1px solid transparent;
    transition: background 0.12s ease, border-color 0.12s ease;
  }

  .album-row:hover {
    background: rgba(255, 255, 255, 0.06);
  }

  .album-row.active {
    background: linear-gradient(135deg, rgba(103, 232, 249, 0.15), rgba(255, 255, 255, 0.06));
    border-color: rgba(103, 232, 249, 0.34);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
  }

  .album-row.queued {
    border-color: rgba(103, 232, 249, 0.28);
  }

  .thumb {
    width: 42px;
    height: 42px;
    border-radius: 9px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    position: relative;
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .thumb-empty {
    font-size: 15px;
    color: var(--ink-3);
  }

  .cov-dot {
    position: absolute;
    right: 3px;
    bottom: 3px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 8px var(--accent);
  }

  .meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .row-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .alb-title {
    font-weight: 700;
    font-size: 12.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .right-meta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }

  .db-ok {
    font-size: 11px;
    font-weight: 800;
    color: var(--emerald);
  }

  .q-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1s ease-in-out infinite;
  }

  @keyframes pulse {
    0%, 100% { opacity: 0.4; }
    50% { opacity: 1; }
  }

  .track-cnt {
    font-size: 10.5px;
    color: var(--ink-3);
    font-family: var(--mono);
  }

  .alb-sub {
    font-size: 11px;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .badges {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 2px;
  }
</style>

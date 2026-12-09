<script lang="ts">
  import { store } from '../state.svelte'

  let showAddMenu = $state(false)
  let showMatchMenu = $state(false)

  const activeBackups = $derived(store.backups.filter((b) => !b.rolledBack).length)
  const g = $derived(store.globalApplyStats)
  const progressPct = $derived(
    store.progress.total > 0
      ? Math.min(100, Math.round((store.progress.done / store.progress.total) * 100))
      : 0
  )

  function closePopovers(): void {
    showAddMenu = false
    showMatchMenu = false
    store.showGlobalMenu = false
    store.showQueuePopover = false
  }
</script>

<svelte:window onclick={closePopovers} />

<header class="topbar glass">
  <!-- Brand + Library Counter -->
  <div class="brand">
    <div class="logo-dot"></div>
    <div class="brand-copy">
      <div class="brand-title">MuQ Tagger</div>
      <div class="brand-sub">
        {#if store.folders.length}
          {store.globalCounts.folders} albums · {store.globalCounts.tracks.toLocaleString()} tracks
        {:else if store.engineInfo.available}
          Rust Engine v{store.engineInfo.version}
        {:else}
          Engine offline
        {/if}
      </div>
    </div>
  </div>

  <!-- Primary Workflow Actions -->
  <div class="center-actions">
    <button
      class="btn btn-primary"
      disabled={store.scanning || store.progress.active}
      onclick={() => store.scanLibrary()}
      title="Scan library folders and load tagging.db history"
    >
      {store.scanning ? 'Scanning…' : 'Scan Library'}
    </button>

    <!-- Compact + Add Menu -->
    <div class="pop-wrap" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
      <button
        class="btn"
        disabled={store.scanning}
        onclick={() => {
          const next = !showAddMenu
          closePopovers()
          showAddMenu = next
        }}
      >
        + Add ▾
      </button>
      {#if showAddMenu}
        <div class="popover glass-strong sm-pop">
          <button class="pop-row" onclick={() => { showAddMenu = false; void store.addFolders() }}>
            <span>Add Folders…</span>
            <span class="pop-hint">Recursive</span>
          </button>
          <button class="pop-row" onclick={() => { showAddMenu = false; void store.addFiles() }}>
            <span>Add Audio Files…</span>
            <span class="pop-hint">Singles</span>
          </button>
        </div>
      {/if}
    </div>

    <div class="sep"></div>

    {#if store.progress.active}
      <div class="progress-pill">
        <span class="spinner"></span>
        <div class="prog-col">
          <div class="prog-top">
            <span class="prog-pct">{progressPct}%</span>
            <span class="prog-text">
              {store.progress.message || `Working ${store.progress.done}/${store.progress.total}…`}
            </span>
          </div>
          <div class="prog-bar">
            <div class="prog-fill" style="width: {progressPct}%"></div>
          </div>
        </div>
        {#if !store.scanning}
          <button class="btn btn-sm btn-rose" onclick={() => store.cancelMatch()}>Stop</button>
        {/if}
      </div>
    {:else}
      <!-- Split Match Button: Incremental (tagging.db) vs Force Deep Scan -->
      <div class="split-btn pop-wrap" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
        <button
          class="btn btn-emerald split-main"
          disabled={!store.filteredFolders.length}
          onclick={() => store.matchVisibleFolders(false)}
          title="Smart online match: skips albums already tracked in tagging.db"
        >
          Match New ({store.filteredFolders.length})
        </button>
        <button
          class="btn btn-emerald split-caret"
          disabled={!store.filteredFolders.length}
          onclick={() => {
            const next = !showMatchMenu
            closePopovers()
            showMatchMenu = next
          }}
          title="More match options (Force Deep Scan)"
        >
          ▾
        </button>
        {#if showMatchMenu}
          <div class="popover glass-strong md-pop">
            <button
              class="pop-row"
              onclick={() => {
                showMatchMenu = false
                void store.matchVisibleFolders(false)
              }}
            >
              <div>
                <div class="pop-title">Match New / Unapplied</div>
                <div class="pop-desc">Uses tagging.db — skips already fetched &amp; applied tracks</div>
              </div>
              <span class="badge badge-emerald">Fast</span>
            </button>
            <button
              class="pop-row"
              onclick={() => {
                showMatchMenu = false
                void store.matchVisibleFolders(true)
              }}
            >
              <div>
                <div class="pop-title">Force Deep Scan All ({store.filteredFolders.length})</div>
                <div class="pop-desc">Ignores tagging.db cache and re-queries all online sources</div>
              </div>
              <span class="badge badge-amber">Deep</span>
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Right Utility Controls: Global Batch Apply Popover, Write Queue, History, Settings -->
  <div class="right-actions">
    {#if store.playingPath}
      <button class="btn btn-sm btn-violet" onclick={() => store.stopPreview()} title="Stop audio preview">
        ■ Stop
      </button>
    {/if}

    <!-- Live Write Queue Indicator -->
    {#if store.queueActiveCount > 0 || store.queue.items.length > 0}
      <div class="pop-wrap" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
        <button
          class="btn btn-sm queue-pill"
          class:btn-primary={store.queueActiveCount > 0}
          class:btn-rose={store.queueActiveCount === 0 && store.queue.failed > 0}
          onclick={() => {
            const next = !store.showQueuePopover
            closePopovers()
            store.showQueuePopover = next
          }}
          title="View background write queue"
        >
          {#if store.queueActiveCount > 0}
            <span class="spinner sm"></span>
            Writing ({store.queueActiveCount} left)
          {:else}
            ✓ Queue ({store.queue.completed})
          {/if}
        </button>

        {#if store.showQueuePopover}
          <div class="popover popover-right glass-strong queue-pop">
            <div class="pop-head">
              <div>
                <div class="pop-title">Background Write Queue</div>
                <div class="pop-desc">
                  {store.queue.running} writing · {store.queue.pending} queued · {store.queue.completed} done
                  {#if store.queue.failed > 0}· {store.queue.failed} failed{/if}
                </div>
              </div>
              <div class="pop-head-btns">
                {#if store.queue.pending > 0}
                  <button class="btn btn-sm btn-rose" onclick={() => store.cancelQueue()}>Cancel Pending</button>
                {/if}
                {#if store.queueActiveCount === 0 && store.queue.items.length > 0}
                  <button class="btn btn-sm" onclick={() => store.clearQueueHistory()}>Clear</button>
                {/if}
              </div>
            </div>
            <div class="queue-list">
              {#each store.queue.items as item (item.id)}
                <div class="q-item q-{item.status}">
                  <div class="q-main">
                    <div class="q-label" title={item.label}>{item.label}</div>
                    <div class="q-sub">
                      {item.trackCount} track{item.trackCount === 1 ? '' : 's'}
                      {#if item.error}· <span class="q-err">{item.error}</span>{/if}
                    </div>
                  </div>
                  <span
                    class="badge"
                    class:badge-cyan={item.status === 'running'}
                    class:badge-muted={item.status === 'pending'}
                    class:badge-emerald={item.status === 'done'}
                    class:badge-rose={item.status === 'error'}
                  >
                    {item.status === 'running' ? 'Writing…' : item.status === 'pending' ? 'Queued' : item.status === 'done' ? 'Done' : 'Error'}
                  </span>
                </div>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Global Batch Apply Popover (replaces permanent stacked bar!) -->
    <div class="pop-wrap" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
      <button
        class="btn btn-sm"
        class:btn-emerald={g.totalActions > 0}
        disabled={store.folders.length === 0}
        onclick={() => {
          const next = !store.showGlobalMenu
          closePopovers()
          store.showGlobalMenu = next
        }}
        title="Batch-queue changes across all loaded albums by category"
      >
        Global Apply {g.totalActions > 0 ? `(${g.totalActions})` : ''} ▾
      </button>

      {#if store.showGlobalMenu}
        <div class="popover popover-right glass-strong global-pop">
          <div class="pop-head">
            <div>
              <div class="pop-title">Global Batch Queue</div>
              <div class="pop-desc">Queues changes across all loaded albums without blocking the UI</div>
            </div>
          </div>

          <div class="pop-sec-label">Safe Additions (Zero Overwrites)</div>
          <button
            class="pop-row"
            disabled={g.newTagFields === 0}
            onclick={() => store.applyGlobal('tags_new')}
          >
            <div>
              <div class="pop-title">New Tags Only</div>
              <div class="pop-desc">Fill empty fields across {g.newTagAlbums} album(s)</div>
            </div>
            <span class="badge badge-emerald">{g.newTagFields}</span>
          </button>

          <button
            class="pop-row"
            disabled={g.newLyrics === 0}
            onclick={() => store.applyGlobal('lyrics_new')}
          >
            <div>
              <div class="pop-title">New / Synced Lyrics</div>
              <div class="pop-desc">Add missing lyrics or upgrade plain → synced .lrc</div>
            </div>
            <span class="badge badge-emerald">{g.newLyrics}</span>
          </button>

          <button
            class="pop-row"
            disabled={g.localCovers === 0}
            onclick={() => store.applyGlobal('cover_local')}
          >
            <div>
              <div class="pop-title">Embed Local Folder Covers</div>
              <div class="pop-desc">Embed cover.jpg / folder.jpeg already sitting in folders</div>
            </div>
            <span class="badge badge-emerald">{g.localCovers}</span>
          </button>

          <div class="pop-sec-label">Replacements &amp; Online Covers</div>
          <button
            class="pop-row"
            disabled={g.replaceTagFields === 0}
            onclick={() => store.applyGlobal('tags_replace')}
          >
            <div>
              <div class="pop-title">Tag Replacements</div>
              <div class="pop-desc">Overwrite existing tags across {g.replaceTagAlbums} album(s)</div>
            </div>
            <span class="badge badge-amber">{g.replaceTagFields}</span>
          </button>

          <button
            class="pop-row"
            disabled={g.replaceLyrics === 0}
            onclick={() => store.applyGlobal('lyrics_replace')}
          >
            <div>
              <div class="pop-title">Replaced Lyrics</div>
              <div class="pop-desc">Replace existing synced lyrics</div>
            </div>
            <span class="badge badge-amber">{g.replaceLyrics}</span>
          </button>

          <button
            class="pop-row"
            disabled={g.onlineCovers === 0}
            onclick={() => store.applyGlobal('cover_online')}
          >
            <div>
              <div class="pop-title">Embed Online Covers</div>
              <div class="pop-desc">Apply staged CAA / Deezer / iTunes artwork</div>
            </div>
            <span class="badge badge-cyan">{g.onlineCovers}</span>
          </button>

          {#if g.fileRenames > 0 || g.folderRenames > 0}
            <button class="pop-row" onclick={() => store.applyGlobal('rename')}>
              <div>
                <div class="pop-title">File &amp; Folder Renames</div>
                <div class="pop-desc">{g.fileRenames} files · {g.folderRenames} folders</div>
              </div>
              <span class="badge badge-amber">{g.fileRenames + g.folderRenames}</span>
            </button>
          {/if}

          <div class="pop-foot">
            <label class="live-toggle">
              <input
                type="checkbox"
                checked={store.settings.replaceCover}
                onchange={() => store.toggleReplaceCoverLive()}
              />
              <span>Overwrite existing covers (live)</span>
            </label>
            <button
              class="btn btn-sm btn-emerald"
              disabled={g.totalActions === 0}
              onclick={() => store.applyGlobal('all')}
            >
              Queue All ({g.totalActions})
            </button>
          </div>
        </div>
      {/if}
    </div>

    <button class="btn btn-sm btn-ghost" onclick={() => store.openHistory()} title="Undo & Backup History">
      History
      {#if activeBackups > 0}
        <span class="badge badge-cyan">{activeBackups}</span>
      {/if}
    </button>

    <button class="btn btn-sm btn-ghost" onclick={() => (store.showSettings = true)}>Settings</button>

    <button
      class="btn btn-sm btn-ghost"
      onclick={() => (store.inspectorOpen = !store.inspectorOpen)}
      title="Toggle right inspector panel"
    >
      {store.inspectorOpen ? 'Hide Panel' : 'Inspector'}
    </button>
  </div>
</header>

<style>
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 10px 10px 0;
    padding: 7px 14px;
    border-radius: var(--radius-lg);
    flex-shrink: 0;
    position: relative;
    z-index: 30;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 155px;
  }

  .logo-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: radial-gradient(circle at 35% 35%, #e0f9ff, #38bdf8 60%, #0284c7);
    box-shadow: 0 0 14px rgba(103, 232, 249, 0.8);
    flex-shrink: 0;
  }

  .brand-title {
    font-size: 13.5px;
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.15;
  }

  .brand-sub {
    font-size: 10.5px;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .center-actions,
  .right-actions {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .sep {
    width: 1px;
    height: 18px;
    background: rgba(255, 255, 255, 0.11);
    margin: 0 2px;
  }

  .split-btn {
    display: inline-flex;
    align-items: stretch;
  }

  .split-main {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
    border-right: none;
  }

  .split-caret {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
    padding: 6px 8px;
  }

  .pop-wrap {
    position: relative;
  }

  .popover {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 60;
    border-radius: 16px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .popover-right {
    left: auto;
    right: 0;
  }

  .sm-pop {
    width: 210px;
  }

  .md-pop {
    width: 310px;
  }

  .global-pop {
    width: 360px;
    padding: 10px;
  }

  .queue-pop {
    width: 380px;
    padding: 10px;
  }

  .pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 6px 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    margin-bottom: 4px;
  }

  .pop-head-btns {
    display: flex;
    gap: 5px;
  }

  .pop-sec-label {
    font-size: 10px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--ink-3);
    padding: 6px 8px 2px;
  }

  .pop-row {
    width: 100%;
    text-align: left;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 9px;
    border-radius: 10px;
    transition: background 0.12s ease;
  }

  .pop-row:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
  }

  .pop-title {
    font-size: 12px;
    font-weight: 700;
  }

  .pop-desc {
    font-size: 10.5px;
    color: var(--ink-3);
  }

  .pop-hint {
    font-size: 10.5px;
    color: var(--ink-3);
  }

  .pop-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
    padding: 8px 6px 2px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
  }

  .live-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--ink-2);
    cursor: pointer;
  }

  .queue-list {
    max-height: 280px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .q-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.06);
  }

  .q-item.q-running {
    border-color: rgba(103, 232, 249, 0.35);
    background: rgba(103, 232, 249, 0.08);
  }

  .q-main {
    min-width: 0;
    flex: 1;
  }

  .q-label {
    font-size: 11.5px;
    font-weight: 650;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .q-sub {
    font-size: 10.5px;
    color: var(--ink-3);
  }

  .q-err {
    color: #fda4af;
  }

  .progress-pill {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 10px;
    border-radius: 11px;
    background: rgba(103, 232, 249, 0.1);
    border: 1px solid rgba(103, 232, 249, 0.3);
    min-width: 240px;
    max-width: 390px;
  }

  .prog-col {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .prog-top {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }

  .prog-pct {
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 800;
    color: var(--accent);
    flex-shrink: 0;
  }

  .prog-text {
    font-size: 11px;
    color: #cffafe;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .prog-bar {
    height: 3.5px;
    border-radius: 99px;
    background: rgba(255, 255, 255, 0.14);
    overflow: hidden;
  }

  .prog-fill {
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, #38bdf8, #67e8f9);
    transition: width 0.16s ease-out;
  }

  .spinner {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid rgba(103, 232, 249, 0.25);
    border-top-color: var(--accent);
    animation: spin 0.75s linear infinite;
    flex-shrink: 0;
  }

  .spinner.sm {
    width: 10px;
    height: 10px;
    border-width: 1.8px;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>

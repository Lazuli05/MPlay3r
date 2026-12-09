<script lang="ts">
  import type { TagFieldKey, TrackPlan } from '@shared/types'
  import {
    computeFolderStats,
    formatDuration,
    mediaCoverUrl,
    store,
    trackChangedFields,
    trackEffectiveTag
  } from '../state.svelte'

  let newGenreChip = $state('')
  let applySelectedOnly = $state(false)
  let showAllGenresPop = $state(false)
  let showCoverStrip = $state(true)

  const fp = $derived(store.selectedFolder)
  const stats = $derived(fp ? computeFolderStats(fp) : null)
  const isQueued = $derived(fp ? store.isFolderQueued(fp.id) : false)

  // Distinct staged cover suggestions in the current folder (deduplicated by cover.id — zero base64!)
  const stagedCoverTracks = $derived.by(() => {
    if (!fp) return []
    return fp.tracks.filter((t) => !t.error && Boolean(t.proposedCover))
  })
  const distinctStagedCovers = $derived.by(() => {
    if (!stagedCoverTracks.length) return []
    if (!fp?.mixed) {
      const byImg = new Map<string, { sample: TrackPlan; count: number; enabledCount: number }>()
      for (const t of stagedCoverTracks) {
        const key = `${t.proposedCover!.source}:${t.proposedCover!.id}`
        const existing = byImg.get(key)
        if (existing) {
          existing.count++
          if (t.useCover) existing.enabledCount++
        } else {
          byImg.set(key, { sample: t, count: 1, enabledCount: t.useCover ? 1 : 0 })
        }
      }
      return Array.from(byImg.values())
    }
    return stagedCoverTracks.map((t) => ({ sample: t, count: 1, enabledCount: t.useCover ? 1 : 0 }))
  })

  // Compute unique genre chips across the album (using effective tags)
  const albumGenres = $derived.by(() => {
    if (!fp) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const t of fp.tracks) {
      const g = trackEffectiveTag(t, 'genre')
      for (const part of g.split(';')) {
        const clean = part.trim()
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase())
          out.push(clean)
        }
      }
    }
    return out
  })

  const MAX_INLINE_GENRES = 5
  const visibleGenres = $derived(albumGenres.slice(0, MAX_INLINE_GENRES))
  const overflowGenreCount = $derived(Math.max(0, albumGenres.length - MAX_INLINE_GENRES))
  const isManyGenres = $derived(Boolean(fp?.mixed && albumGenres.length > 4))

  function addAlbumGenre(): void {
    const clean = newGenreChip.trim()
    if (!clean || !fp) return
    if (!albumGenres.some((g) => g.toLowerCase() === clean.toLowerCase())) {
      store.setAlbumGenreChips([...albumGenres, clean])
    }
    newGenreChip = ''
  }

  function removeAlbumGenre(chip: string): void {
    store.setAlbumGenreChips(albumGenres.filter((g) => g !== chip))
  }

  function columnHasPending(field: TagFieldKey): { total: number; accepted: number } {
    if (!fp) return { total: 0, accepted: 0 }
    let total = 0
    let accepted = 0
    for (const t of fp.tracks) {
      if ((t.proposed[field] || '') !== (t.current[field] || '')) {
        total++
        if (t.acceptedFields.includes(field)) accepted++
      }
    }
    return { total, accepted }
  }

  function openInspectorOn(trackId: string, tab: 'edit' | 'match' | 'cover' | 'lyrics'): void {
    store.selectTrack(trackId)
    store.inspectorTab = tab
    store.inspectorOpen = true
  }

  function diffKind(t: TrackPlan, field: TagFieldKey): 'none' | 'fill' | 'overwrite' | 'edited' | 'rejected' {
    const oldVal = (t.current[field] || '').trim()
    const newVal = (t.proposed[field] || '').trim()
    if (oldVal === newVal) return 'none'
    if (!t.acceptedFields.includes(field)) return 'rejected'
    if (t.editedFields.includes(field)) return 'edited'
    return oldVal ? 'overwrite' : 'fill'
  }

  function trackHasPendingWork(t: TrackPlan): boolean {
    if (t.error || !t.include) return false
    return (
      trackChangedFields(t).length > 0 ||
      Boolean(t.useCover && t.proposedCover) ||
      Boolean(t.useLyrics && t.proposedLyrics?.text) ||
      Boolean(t.newFileName && t.newFileName !== t.fileName)
    )
  }

  function toggleAllInclude(): void {
    if (!fp) return
    const allIncluded = fp.tracks.every((t) => t.include || Boolean(t.error))
    for (const t of fp.tracks) {
      if (!t.error) t.include = !allIncluded
    }
    void store.refreshRenames(fp)
  }
</script>

<svelte:window onclick={() => (showAllGenresPop = false)} />

<main class="workspace glass">
  {#if !fp || !stats}
    <div class="welcome">
      <div class="welcome-card glass">
        <h1>MuQ Tagger</h1>
        <p>
          Native Rust metadata engine with <strong>MusicBrainz, Deezer, iTunes, Cover Art Archive &amp; LRCLIB</strong>,
          persistent <code>tagging.db</code> tracking, non-blocking background write queue, and full atomic undo.
        </p>
        <div class="welcome-actions">
          <button class="btn btn-primary" onclick={() => store.scanLibrary()}>Scan My Library</button>
          <button class="btn" onclick={() => store.addFolders()}>Choose Folders…</button>
          <button class="btn" onclick={() => store.addFiles()}>Choose Files…</button>
        </div>
        <div class="drop-hint">Tip: Drag and drop folders or audio files anywhere onto this window.</div>
      </div>
    </div>
  {:else}
    {@const activeTrack = store.selectedTracks[0] ?? fp.tracks[0]}
    {@const proposedCover = activeTrack?.proposedCover ?? (fp.mixed ? null : fp.tracks.find((t) => t.proposedCover)?.proposedCover)}
    {@const usingCover = activeTrack?.proposedCover ? activeTrack.useCover : fp.tracks.some((t) => t.useCover && t.proposedCover)}

    <!-- Compact Single-Row Album Header -->
    <section class="album-head">
      <div class="cover-compare">
        <button
          class="cover-box"
          onclick={() => {
            store.inspectorTab = 'cover'
            store.inspectorOpen = true
          }}
          title="Inspect or change cover art"
        >
          {#if activeTrack?.hasCover}
            {#key `${activeTrack.path}:${store.coverRevision}`}
              <img src={mediaCoverUrl(activeTrack.path, store.coverRevision)} alt="Current cover" />
            {/key}
            <span class="cover-cap">{activeTrack.coverWidth}×{activeTrack.coverHeight}</span>
          {:else}
            <div class="cover-missing">No Art</div>
          {/if}
        </button>

        {#if proposedCover}
          <span class="cover-arrow">→</span>
          <button
            class="cover-box proposed"
            class:dim={!usingCover}
            onclick={() => {
              store.inspectorTab = 'cover'
              store.inspectorOpen = true
            }}
            title="Staged cover · Click to inspect or swap"
          >
            <img src={proposedCover.url} alt="Proposed cover" />
            <span class="cover-cap">{proposedCover.width}×{proposedCover.height}</span>
          </button>
        {/if}
      </div>

      <div class="album-info">
        <div class="album-title-row">
          <h2 title={fp.album || fp.folderName}>{fp.album || fp.folderName}</h2>
          {#if isQueued}
            <span class="badge badge-cyan">⚡ Queued</span>
          {:else if stats.appliedInDb && stats.totalWork === 0}
            <span class="badge badge-emerald" title="Tracked in tagging.db">✓ Tagged</span>
          {/if}
          {#if fp.matchedSource}
            <span class="badge badge-cyan">{fp.matchedSource} {Math.round(fp.matchedConfidence * 100)}%</span>
          {/if}
          {#if fp.mixed}
            <span class="badge badge-violet">Mixed / Compilation</span>
          {/if}
          {#if stats.remasterCount > 0}
            <span class="badge badge-rose">Remaster</span>
          {/if}
        </div>

        <div class="album-sub">
          <span class="sub-strong">{fp.artist || 'Various / Unknown'}</span>
          {#if fp.year}<span>· {fp.year}</span>{/if}
          <span>· {fp.tracks.length} tracks</span>
          {#if stats.folderRename}
            <span class="rename-arrow">→ <strong>{fp.newFolderName}</strong></span>
          {/if}
        </div>

        <!-- Strictly Single-Line Capped Genre Bar (Zero Compilation Overflow!) -->
        <div class="genre-line">
          {#if isManyGenres}
            <div class="genre-pop-wrap" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
              <button class="genre-summary-btn" onclick={() => (showAllGenresPop = !showAllGenresPop)}>
                {albumGenres.length} genres across tracks · View ▾
              </button>
              {#if showAllGenresPop}
                <div class="genre-popover glass-strong">
                  <div class="gp-head">
                    <span>Genres in this folder ({albumGenres.length})</span>
                    <span class="gp-hint">Edit per track in Inspector</span>
                  </div>
                  <div class="gp-chips">
                    {#each albumGenres as chip (chip)}
                      <span class="genre-chip">
                        {chip}
                        <button class="chip-x" onclick={() => removeAlbumGenre(chip)} title="Remove from all tracks">×</button>
                      </span>
                    {/each}
                  </div>
                </div>
              {/if}
            </div>
          {:else}
            <div class="genre-chips-row">
              {#each visibleGenres as chip (chip)}
                <span class="genre-chip">
                  {chip}
                  <button class="chip-x" onclick={() => removeAlbumGenre(chip)} title="Remove from album">×</button>
                </span>
              {/each}

              {#if overflowGenreCount > 0}
                <div class="genre-pop-wrap" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
                  <button class="genre-more-btn" onclick={() => (showAllGenresPop = !showAllGenresPop)}>
                    +{overflowGenreCount} more
                  </button>
                  {#if showAllGenresPop}
                    <div class="genre-popover glass-strong">
                      <div class="gp-head">
                        <span>All Genres ({albumGenres.length})</span>
                      </div>
                      <div class="gp-chips">
                        {#each albumGenres as chip (chip)}
                          <span class="genre-chip">
                            {chip}
                            <button class="chip-x" onclick={() => removeAlbumGenre(chip)} title="Remove from album">×</button>
                          </span>
                        {/each}
                      </div>
                    </div>
                  {/if}
                </div>
              {/if}
            </div>

            <form
              class="genre-add"
              onsubmit={(e) => {
                e.preventDefault()
                addAlbumGenre()
              }}
            >
              <input
                type="text"
                placeholder="+ genre…"
                bind:value={newGenreChip}
                class="genre-input"
              />
            </form>
          {/if}
        </div>
      </div>

      <div class="album-tools">
        <button
          class="btn btn-primary btn-sm"
          disabled={store.progress.active}
          onclick={() => store.matchFolder(fp, false)}
          title="Smart match using tagging.db cache"
        >
          Match
        </button>
        <button
          class="btn btn-sm"
          disabled={store.progress.active}
          onclick={() => store.matchFolder(fp, true)}
          title="Force fresh online lookup ignoring tagging.db"
        >
          Deep
        </button>
        <button
          class="btn btn-sm"
          onclick={() => {
            store.inspectorTab = 'match'
            store.inspectorOpen = true
          }}
        >
          Pick…
        </button>
      </div>
    </section>

    <!-- Streamlined Contextual Apply Bar (Only shows non-zero actions!) -->
    <section class="apply-bar">
      <div class="apply-group">
        {#if stats.newTagFields > 0}
          <button
            class="btn btn-sm btn-emerald"
            onclick={() => store.applyScope('tags_new', applySelectedOnly)}
            title="Queue ONLY new/empty tag fields"
          >
            New Tags ({stats.newTagFields})
          </button>
        {/if}

        {#if stats.replaceTagFields > 0}
          <button
            class="btn btn-sm btn-amber"
            onclick={() => store.applyScope('tags_replace', applySelectedOnly)}
            title="Queue ONLY tag replacements"
          >
            Replace Tags ({stats.replaceTagFields})
          </button>
        {/if}

        {#if stats.localCovers > 0}
          <button
            class="btn btn-sm btn-emerald"
            onclick={() => store.applyScope('cover_local', applySelectedOnly)}
            title="Queue embedding local folder cover"
          >
            Local Cover ({stats.localCovers})
          </button>
        {/if}

        {#if stats.onlineCovers > 0}
          <button
            class="btn btn-sm btn-primary"
            onclick={() => store.applyScope('cover_online', applySelectedOnly)}
            title="Queue embedding online cover art"
          >
            Online Cover ({stats.onlineCovers})
          </button>
        {/if}

        {#if stats.newLyrics > 0}
          <button
            class="btn btn-sm btn-emerald"
            onclick={() => store.applyScope('lyrics_new', applySelectedOnly)}
            title="Queue new / synced upgrade lyrics"
          >
            New Lyrics ({stats.newLyrics})
          </button>
        {/if}

        {#if stats.replaceLyrics > 0}
          <button
            class="btn btn-sm btn-amber"
            onclick={() => store.applyScope('lyrics_replace', applySelectedOnly)}
            title="Queue replacing existing synced lyrics"
          >
            Replace Lyrics ({stats.replaceLyrics})
          </button>
        {/if}

        {#if stats.fileRenames > 0 || stats.folderRename}
          <button
            class="btn btn-sm btn-amber"
            onclick={() => store.applyScope('rename', applySelectedOnly)}
            title="Queue file & folder renames"
          >
            Rename ({stats.fileRenames}{stats.folderRename ? '+dir' : ''})
          </button>
        {/if}

        {#if stats.totalWork === 0 && stats.stagedCoversTotal === 0}
          <span class="clean-state">
            {stats.appliedInDb ? '✓ Everything up to date (saved in tagging.db)' : 'No pending changes — click Match or edit any track'}
          </span>
        {/if}

        <!-- Live Cover Overwrite Toggle whenever staged covers exist! -->
        {#if stats.stagedCoversTotal > 0}
          <button
            class="pill live-pill"
            class:active={store.settings.replaceCover}
            onclick={() => store.toggleReplaceCoverLive()}
            title="Live toggle: immediately activates/deactivates overwriting existing covers across all loaded albums"
          >
            Overwrite Covers: {store.settings.replaceCover ? 'ON' : 'OFF'}
          </button>

          <button
            class="btn btn-sm btn-ghost"
            onclick={() => (showCoverStrip = !showCoverStrip)}
          >
            {showCoverStrip ? 'Hide' : 'Show'} Art ({distinctStagedCovers.length}) {showCoverStrip ? '▴' : '▾'}
          </button>
        {/if}
      </div>

      <div class="apply-right">
        {#if store.selectedTrackIds.length > 1}
          <label class="sel-only-toggle">
            <input type="checkbox" bind:checked={applySelectedOnly} />
            Selected ({store.selectedTrackIds.length})
          </label>
        {/if}

        {#if stats.totalWork > 0}
          <button
            class="btn btn-sm btn-ghost"
            onclick={() => store.revertTracks(fp.tracks.map((t) => t.id))}
            title="Discard unapplied edits for this album"
          >
            Reset
          </button>
        {/if}

        <button
          class="btn btn-emerald"
          disabled={stats.totalWork === 0}
          onclick={() => store.applyScope('all', applySelectedOnly)}
          title="Add all pending changes for this album to the background write queue"
        >
          Queue Apply ({stats.totalWork})
        </button>
      </div>
    </section>

    <!-- Compact Single-Row Collapsible Suggested Cover Strip -->
    {#if showCoverStrip && distinctStagedCovers.length > 0}
      <section class="cover-review-strip">
        <div class="strip-left">
          <span class="strip-label">Staged Art</span>
          <div class="strip-bulk">
            <button class="mini-pill on" onclick={() => store.setAllStagedCovers(true)}>Use All</button>
            <button class="mini-pill" onclick={() => store.setAllStagedCovers(false)}>Skip All</button>
          </div>
        </div>
        <div class="strip-cards">
          {#each distinctStagedCovers as item (item.sample.id)}
            {@const t = item.sample}
            <div
              class="cov-review-card"
              class:off={item.enabledCount === 0}
              role="button"
              tabindex="0"
              onclick={() => openInspectorOn(t.id, 'cover')}
              onkeydown={(e) => e.key === 'Enter' && openInspectorOn(t.id, 'cover')}
            >
              <div class="crc-imgs">
                <div class="crc-box">
                  {#if t.hasCover}
                    {#key `${t.path}:${store.coverRevision}`}
                      <img src={mediaCoverUrl(t.path, store.coverRevision)} alt="Current" loading="lazy" />
                    {/key}
                  {:else}
                    <span>–</span>
                  {/if}
                </div>
                <span class="crc-arrow">→</span>
                <div class="crc-box new">
                  <img src={t.proposedCover!.url} alt="Suggested" loading="lazy" />
                </div>
              </div>
              <div class="crc-meta">
                <div class="crc-title" title={t.current.title || t.fileName}>
                  {item.count > 1 ? `${item.count} tracks` : t.current.title || t.fileName}
                </div>
                <div class="crc-sub">
                  {t.proposedCover!.source} · {t.proposedCover!.width}px
                </div>
                <div class="crc-actions" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
                  <button
                    class="mini-pill"
                    class:on={item.enabledCount > 0}
                    onclick={() => {
                      const nextOn = item.enabledCount === 0
                      if (item.count > 1 && fp) {
                        for (const tr of fp.tracks) {
                          if (tr.proposedCover?.id === t.proposedCover?.id) tr.useCover = nextOn
                        }
                      } else {
                        t.useCover = nextOn
                      }
                    }}
                  >
                    {item.enabledCount > 0 ? '✓ Embed' : t.coverBlockedDowngrade ? 'Kept hi-res' : 'Off'}
                  </button>
                  <button class="mini-pill" onclick={() => openInspectorOn(t.id, 'cover')}>Swap</button>
                </div>
              </div>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    <!-- Spacious Hero Track-by-Track Diff Table -->
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th class="col-chk">
              <input
                type="checkbox"
                checked={fp.tracks.every((t) => t.include || Boolean(t.error))}
                onchange={toggleAllInclude}
                title="Include/exclude all tracks"
              />
            </th>
            <th class="col-play"></th>
            <th class="col-art"></th>
            <th class="col-num">
              <button class="th-btn" onclick={() => store.toggleColumnForAlbum('track')}>
                #
                {#if columnHasPending('track').total > 0}
                  <span class="th-dot">{columnHasPending('track').accepted}/{columnHasPending('track').total}</span>
                {/if}
              </button>
            </th>
            <th>
              <button class="th-btn" onclick={() => store.toggleColumnForAlbum('title')}>
                Title
                {#if columnHasPending('title').total > 0}
                  <span class="th-dot">{columnHasPending('title').accepted}/{columnHasPending('title').total}</span>
                {/if}
              </button>
            </th>
            <th>
              <button class="th-btn" onclick={() => store.toggleColumnForAlbum('artist')}>
                Artist
                {#if columnHasPending('artist').total > 0}
                  <span class="th-dot">{columnHasPending('artist').accepted}/{columnHasPending('artist').total}</span>
                {/if}
              </button>
            </th>
            <th class="col-yr">
              <button class="th-btn" onclick={() => store.toggleColumnForAlbum('year')}>
                Year
                {#if columnHasPending('year').total > 0}
                  <span class="th-dot">{columnHasPending('year').accepted}/{columnHasPending('year').total}</span>
                {/if}
              </button>
            </th>
            <th>
              <button class="th-btn" onclick={() => store.toggleColumnForAlbum('genre')}>
                Genres
                {#if columnHasPending('genre').total > 0}
                  <span class="th-dot">{columnHasPending('genre').accepted}/{columnHasPending('genre').total}</span>
                {/if}
              </button>
            </th>
            <th class="col-extras">Art / LRC</th>
            <th class="col-status">Action</th>
          </tr>
        </thead>
        <tbody>
          {#each fp.tracks as t (t.id)}
            {@const isSel = store.selectedTrackIds.includes(t.id)}
            {@const changed = trackChangedFields(t)}
            {@const playingThis = store.playingPath === t.path && store.isPlaying}
            {@const hasWork = trackHasPendingWork(t)}
            {@const dkTrack = diffKind(t, 'track')}
            {@const dkTitle = diffKind(t, 'title')}
            {@const dkArtist = diffKind(t, 'artist')}
            {@const dkYear = diffKind(t, 'year')}
            {@const dkGenre = diffKind(t, 'genre')}
            <tr
              class:selected={isSel}
              class:excluded={!t.include}
              class:has-err={Boolean(t.error)}
              onclick={(e) => store.selectTrack(t.id, { multi: e.ctrlKey || e.metaKey, range: e.shiftKey })}
            >
              <td class="col-chk" onclick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={t.include}
                  disabled={Boolean(t.error)}
                  onchange={() => {
                    t.include = !t.include
                    void store.refreshRenames(fp)
                  }}
                />
              </td>
              <td class="col-play" onclick={(e) => e.stopPropagation()}>
                <button
                  class="play-btn"
                  class:playing={playingThis}
                  onclick={() => store.togglePreview(t.path)}
                  title="Preview audio"
                >
                  {playingThis ? '❚❚' : '▶'}
                </button>
              </td>
              <td class="col-art" onclick={(e) => { e.stopPropagation(); openInspectorOn(t.id, 'cover') }}>
                <div class="row-art" class:staged={t.useCover && Boolean(t.proposedCover)} title={t.coverNote}>
                  {#if t.useCover && t.proposedCover}
                    <img src={t.proposedCover.url} alt="" loading="lazy" />
                  {:else if t.hasCover}
                    {#key `${t.path}:${store.coverRevision}`}
                      <img src={mediaCoverUrl(t.path, store.coverRevision)} alt="" loading="lazy" />
                    {/key}
                  {:else}
                    <span>♪</span>
                  {/if}
                </div>
              </td>
              <td class="col-num mono">
                {#if dkTrack !== 'none'}
                  <button
                    class="diff-chip diff-{dkTrack}"
                    onclick={(e) => {
                      e.stopPropagation()
                      store.toggleFieldAccept(t.id, 'track')
                    }}
                  >
                    {#if t.current.track}<span class="old">{t.current.track}</span>→{/if}
                    <span class="new">{t.proposed.track}</span>
                  </button>
                {:else}
                  <span class="dim-val">{t.current.track || '–'}</span>
                {/if}
              </td>

              <!-- Title Cell -->
              <td class="cell-wide">
                {#if t.error}
                  <span class="badge badge-rose">{t.error}</span>
                {:else if dkTitle !== 'none'}
                  <button
                    class="diff-chip diff-{dkTitle}"
                    onclick={(e) => {
                      e.stopPropagation()
                      store.toggleFieldAccept(t.id, 'title')
                    }}
                  >
                    {#if t.current.title}<span class="old">{t.current.title}</span> →{/if}
                    <span class="new">{t.proposed.title}</span>
                  </button>
                {:else}
                  <span class="val">{t.current.title || t.fileName}</span>
                {/if}
                {#if t.newFileName && t.newFileName !== t.fileName}
                  <div class="sub-rename" title="Pending file rename">↳ {t.newFileName}</div>
                {:else if t.lastResult}
                  <div class="sub-result">{t.lastResult}</div>
                {/if}
              </td>

              <!-- Artist Cell -->
              <td class="cell-med">
                {#if dkArtist !== 'none'}
                  <button
                    class="diff-chip diff-{dkArtist}"
                    onclick={(e) => {
                      e.stopPropagation()
                      store.toggleFieldAccept(t.id, 'artist')
                    }}
                  >
                    {#if t.current.artist}<span class="old">{t.current.artist}</span> →{/if}
                    <span class="new">{t.proposed.artist}</span>
                  </button>
                {:else}
                  <span class="val-2">{t.current.artist || '—'}</span>
                {/if}
              </td>

              <!-- Year Cell -->
              <td class="col-yr mono">
                {#if dkYear !== 'none'}
                  <button
                    class="diff-chip diff-{dkYear}"
                    onclick={(e) => {
                      e.stopPropagation()
                      store.toggleFieldAccept(t.id, 'year')
                    }}
                  >
                    {#if t.current.year}<span class="old">{t.current.year}</span>→{/if}
                    <span class="new">{t.proposed.year}</span>
                  </button>
                {:else}
                  <span class="dim-val">{t.current.year || '—'}</span>
                {/if}
              </td>

              <!-- Genres Cell -->
              <td class="cell-med">
                {#if dkGenre !== 'none'}
                  <button
                    class="diff-chip diff-{dkGenre}"
                    onclick={(e) => {
                      e.stopPropagation()
                      store.toggleFieldAccept(t.id, 'genre')
                    }}
                  >
                    {#if t.current.genre}<span class="old">{t.current.genre}</span> →{/if}
                    <span class="new">{t.proposed.genre}</span>
                  </button>
                {:else if t.current.genre}
                  <span class="val-2 genre-ellipsis" title={t.current.genre}>{t.current.genre}</span>
                {:else}
                  <span class="badge badge-muted">empty</span>
                {/if}
              </td>

              <!-- Art & Lyrics Pills -->
              <td class="col-extras" onclick={(e) => e.stopPropagation()}>
                <div class="extras-row">
                  <button
                    class="mini-pill"
                    class:on={t.useCover && Boolean(t.proposedCover)}
                    class:ok={t.hasCover && !(t.useCover && t.proposedCover)}
                    onclick={() => {
                      if (t.proposedCover) t.useCover = !t.useCover
                      else openInspectorOn(t.id, 'cover')
                    }}
                    title={t.coverNote}
                  >
                    {t.useCover && t.proposedCover ? '+Art' : t.hasCover ? 'Art ✓' : 'No Art'}
                  </button>

                  <button
                    class="mini-pill"
                    class:on={t.useLyrics && Boolean(t.proposedLyrics?.text)}
                    class:ok={(t.lrcSynced || t.embeddedLyricsSynced) && !t.useLyrics}
                    onclick={() => {
                      if (t.proposedLyrics?.text) t.useLyrics = !t.useLyrics
                      else openInspectorOn(t.id, 'lyrics')
                    }}
                  >
                    {#if t.useLyrics && t.proposedLyrics?.text}
                      {t.proposedLyrics.synced ? '+LRC' : '+Txt'}
                    {:else if t.lrcSynced || t.embeddedLyricsSynced}
                      LRC ✓
                    {:else if t.proposedLyrics?.instrumental}
                      Inst
                    {:else}
                      LRC
                    {/if}
                  </button>
                </div>
              </td>

              <!-- Status & Instant Single-Track Queue Button -->
              <td class="col-status" onclick={(e) => e.stopPropagation()}>
                <div class="status-cell">
                  {#if hasWork}
                    <button
                      class="mini-pill on"
                      onclick={() => store.applyScope('all', false, [t.path])}
                      title="Immediately queue pending changes for this track only"
                    >
                      Queue
                    </button>
                  {:else if t.tagging?.tagsAppliedAt || t.tagging?.coverAppliedAt}
                    <span class="badge badge-emerald">✓</span>
                  {:else if t.confidence > 0}
                    <span
                      class="badge"
                      class:badge-emerald={t.confidence >= 0.85}
                      class:badge-amber={t.confidence >= 0.65 && t.confidence < 0.85}
                      class:badge-rose={t.confidence < 0.65}
                    >
                      {Math.round(t.confidence * 100)}%
                    </span>
                  {:else if changed.length > 0}
                    <span class="badge badge-cyan">{changed.length}</span>
                  {:else}
                    <span class="dim-val mono">{formatDuration(t.duration)}</span>
                  {/if}
                  <button
                    class="fix-link"
                    onclick={() => openInspectorOn(t.id, 'match')}
                    title="Pick match or edit track"
                  >
                    Fix
                  </button>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</main>

<style>
  .workspace {
    flex: 1;
    min-width: 0;
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .welcome {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px;
  }

  .welcome-card {
    max-width: 520px;
    padding: 32px;
    border-radius: 22px;
    text-align: center;
  }

  .welcome-card h1 {
    margin: 0 0 10px;
    font-size: 25px;
    font-weight: 800;
    letter-spacing: -0.02em;
  }

  .welcome-card p {
    margin: 0 0 22px;
    color: var(--ink-2);
    line-height: 1.55;
  }

  .welcome-card code {
    font-family: var(--mono);
    font-size: 11.5px;
    background: rgba(255, 255, 255, 0.08);
    padding: 1px 5px;
    border-radius: 5px;
  }

  .welcome-actions {
    display: flex;
    justify-content: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .drop-hint {
    margin-top: 16px;
    font-size: 11.5px;
    color: var(--ink-3);
  }

  /* Compact Album Header */
  .album-head {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 11px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    flex-shrink: 0;
  }

  .cover-compare {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .cover-box {
    width: 72px;
    height: 72px;
    border-radius: 11px;
    overflow: hidden;
    position: relative;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.14);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .cover-box.proposed {
    border-color: rgba(103, 232, 249, 0.55);
    box-shadow: 0 0 16px rgba(103, 232, 249, 0.16);
  }

  .cover-box.dim {
    opacity: 0.45;
  }

  .cover-box img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .cover-missing {
    font-size: 10.5px;
    color: var(--ink-3);
  }

  .cover-cap {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 2px 4px;
    font-size: 9px;
    text-align: center;
    background: linear-gradient(transparent, rgba(0, 0, 0, 0.84));
    color: rgba(255, 255, 255, 0.9);
  }

  .cover-arrow {
    font-size: 13px;
    color: var(--accent);
    font-weight: 800;
  }

  .album-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .album-title-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }

  .album-title-row h2 {
    margin: 0;
    font-size: 16.5px;
    font-weight: 800;
    letter-spacing: -0.02em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .album-sub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .sub-strong {
    color: var(--ink);
    font-weight: 600;
  }

  .rename-arrow {
    color: #fde68a;
  }

  /* Strictly 1-Line Genre Bar */
  .genre-line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 24px;
    flex-wrap: nowrap;
  }

  .genre-chips-row {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: nowrap;
    min-width: 0;
  }

  .genre-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 99px;
    font-size: 11px;
    font-weight: 600;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.12);
    white-space: nowrap;
  }

  .chip-x {
    font-size: 12px;
    line-height: 1;
    color: var(--ink-3);
  }

  .chip-x:hover {
    color: var(--rose);
  }

  .genre-pop-wrap {
    position: relative;
  }

  .genre-more-btn,
  .genre-summary-btn {
    padding: 2px 8px;
    border-radius: 99px;
    font-size: 11px;
    font-weight: 650;
    background: rgba(167, 139, 250, 0.14);
    border: 1px solid rgba(167, 139, 250, 0.32);
    color: #ddd6fe;
    white-space: nowrap;
  }

  .genre-more-btn:hover,
  .genre-summary-btn:hover {
    background: rgba(167, 139, 250, 0.24);
  }

  .genre-popover {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 45;
    width: 340px;
    max-height: 240px;
    overflow-y: auto;
    border-radius: 14px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .gp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 700;
    color: var(--ink-2);
  }

  .gp-hint {
    font-weight: 500;
    color: var(--ink-3);
    font-size: 10px;
  }

  .gp-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .genre-input {
    width: 104px;
    padding: 2px 8px;
    font-size: 11px;
    border-radius: 99px;
    background: rgba(255, 255, 255, 0.04);
  }

  .album-tools {
    display: flex;
    gap: 5px;
    flex-shrink: 0;
  }

  /* Contextual Apply Bar */
  .apply-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 14px;
    background: rgba(255, 255, 255, 0.025);
    border-bottom: 1px solid rgba(255, 255, 255, 0.075);
    flex-shrink: 0;
    flex-wrap: wrap;
  }

  .apply-group,
  .apply-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .clean-state {
    font-size: 11.5px;
    color: var(--ink-3);
  }

  .live-pill {
    cursor: pointer;
    font-size: 10.5px;
    padding: 3px 9px;
  }

  .sel-only-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    color: var(--ink-2);
    cursor: pointer;
  }

  /* Compact Single-Row Suggested Covers Strip */
  .cover-review-strip {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 14px;
    background: rgba(103, 232, 249, 0.04);
    border-bottom: 1px solid rgba(103, 232, 249, 0.14);
    flex-shrink: 0;
    overflow: hidden;
  }

  .strip-left {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex-shrink: 0;
  }

  .strip-label {
    font-size: 10px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--accent);
  }

  .strip-bulk {
    display: flex;
    gap: 4px;
  }

  .strip-cards {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding-bottom: 2px;
    flex: 1;
    min-width: 0;
  }

  .cov-review-card {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 8px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(103, 232, 249, 0.24);
    flex-shrink: 0;
    cursor: pointer;
    transition: background 0.12s ease, opacity 0.12s ease;
  }

  .cov-review-card:hover {
    background: rgba(255, 255, 255, 0.095);
  }

  .cov-review-card.off {
    opacity: 0.52;
    border-color: rgba(255, 255, 255, 0.1);
  }

  .crc-imgs {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .crc-box {
    width: 40px;
    height: 40px;
    border-radius: 6px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.12);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    color: var(--ink-3);
  }

  .crc-box.new {
    border-color: rgba(103, 232, 249, 0.5);
  }

  .crc-box img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .crc-arrow {
    font-size: 10px;
    color: var(--accent);
    font-weight: 800;
  }

  .crc-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-width: 150px;
  }

  .crc-title {
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .crc-sub {
    font-size: 10px;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .crc-actions {
    display: flex;
    gap: 4px;
  }

  /* Hero Track Table */
  .table-wrap {
    flex: 1;
    overflow: auto;
    min-height: 0;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }

  thead th {
    position: sticky;
    top: 0;
    z-index: 5;
    background: rgba(11, 14, 22, 0.94);
    backdrop-filter: blur(14px);
    text-align: left;
    padding: 7px 8px;
    font-size: 10.5px;
    font-weight: 750;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ink-3);
    border-bottom: 1px solid rgba(255, 255, 255, 0.09);
  }

  .th-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: inherit;
    font: inherit;
    text-transform: inherit;
    letter-spacing: inherit;
  }

  .th-btn:hover {
    color: var(--ink);
  }

  .th-dot {
    padding: 0 5px;
    border-radius: 99px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 9.5px;
  }

  tbody tr {
    border-bottom: 1px solid rgba(255, 255, 255, 0.045);
    transition: background 0.1s ease;
    cursor: pointer;
  }

  tbody tr:hover {
    background: rgba(255, 255, 255, 0.05);
  }

  tbody tr.selected {
    background: rgba(103, 232, 249, 0.12);
  }

  tbody tr.excluded {
    opacity: 0.42;
  }

  tbody td {
    padding: 6px 8px;
    vertical-align: middle;
  }

  .col-chk { width: 28px; text-align: center; }
  .col-play { width: 28px; text-align: center; }
  .col-art { width: 42px; padding-left: 2px; padding-right: 4px; }
  .col-num { width: 44px; }
  .col-yr { width: 68px; }
  .col-extras { width: 112px; }
  .col-status { width: 92px; }
  .cell-wide { max-width: 280px; }
  .cell-med { max-width: 195px; }

  .row-art {
    width: 32px;
    height: 32px;
    border-radius: 7px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    color: var(--ink-3);
  }

  .row-art.staged {
    border-color: rgba(103, 232, 249, 0.65);
    box-shadow: 0 0 8px rgba(103, 232, 249, 0.25);
  }

  .row-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .mono {
    font-family: var(--mono);
    font-size: 11.5px;
  }

  .play-btn {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 9px;
    color: var(--ink-3);
    background: rgba(255, 255, 255, 0.05);
  }

  .play-btn:hover,
  .play-btn.playing {
    color: #071018;
    background: var(--accent);
  }

  .val {
    font-weight: 600;
    color: var(--ink);
  }

  .val-2 {
    color: var(--ink-2);
  }

  .genre-ellipsis {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dim-val {
    color: var(--ink-3);
  }

  .sub-rename {
    font-size: 10.5px;
    color: #fde68a;
    font-family: var(--mono);
    margin-top: 1px;
  }

  .sub-result {
    font-size: 10.5px;
    color: #6ee7b7;
    margin-top: 1px;
  }

  .diff-chip {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    text-align: left;
    padding: 2px 6px;
    border-radius: 7px;
    font-size: 12px;
    line-height: 1.25;
    border: 1px solid transparent;
  }

  .diff-fill {
    background: rgba(52, 211, 153, 0.14);
    border-color: rgba(52, 211, 153, 0.34);
    color: #a7f3d0;
  }

  .diff-overwrite {
    background: rgba(251, 191, 36, 0.14);
    border-color: rgba(251, 191, 36, 0.36);
    color: #fde68a;
  }

  .diff-edited {
    background: rgba(103, 232, 249, 0.16);
    border-color: rgba(103, 232, 249, 0.42);
    color: #cffafe;
  }

  .diff-rejected {
    background: rgba(255, 255, 255, 0.04);
    border-color: rgba(255, 255, 255, 0.1);
    color: var(--ink-3);
    text-decoration: line-through;
  }

  .diff-chip .old {
    opacity: 0.58;
    text-decoration: line-through;
  }

  .diff-chip .new {
    font-weight: 700;
  }

  .extras-row {
    display: flex;
    gap: 4px;
  }

  .mini-pill {
    padding: 2px 6px;
    border-radius: 6px;
    font-size: 10px;
    font-weight: 700;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    color: var(--ink-3);
    white-space: nowrap;
  }

  .mini-pill:hover {
    background: rgba(255, 255, 255, 0.13);
    color: var(--ink);
  }

  .mini-pill.on {
    background: rgba(103, 232, 249, 0.18);
    border-color: rgba(103, 232, 249, 0.44);
    color: #cffafe;
  }

  .mini-pill.ok {
    background: rgba(52, 211, 153, 0.12);
    border-color: rgba(52, 211, 153, 0.26);
    color: #6ee7b7;
  }

  .status-cell {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

  .fix-link {
    font-size: 11px;
    font-weight: 700;
    color: var(--accent);
    opacity: 0.72;
  }

  .fix-link:hover {
    opacity: 1;
    text-decoration: underline;
  }
</style>

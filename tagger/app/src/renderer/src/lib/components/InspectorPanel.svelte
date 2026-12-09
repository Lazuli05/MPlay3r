<script lang="ts">
  import type {
    AlbumCandidate,
    CoverCandidate,
    LyricsCandidate,
    SongCandidate,
    TagFieldKey
  } from '@shared/types'
  import { formatDuration, mediaCoverUrl, store, trackEffectiveTag } from '../state.svelte'

  const fp = $derived(store.selectedFolder)
  const selTracks = $derived(store.selectedTracks)
  const primary = $derived(selTracks[0] ?? fp?.tracks[0] ?? null)
  const isBulk = $derived(selTracks.length > 1)
  const primaryIdx = $derived(fp && primary ? fp.tracks.findIndex((t) => t.id === primary.id) : -1)

  // Match tab state
  let matchMode = $state<'album' | 'track'>('album')
  let qArtist = $state('')
  let qAlbum = $state('')
  let qTitle = $state('')
  let forceOverwrite = $state(true)
  let searchingMatch = $state(false)
  let albumResults = $state<AlbumCandidate[]>([])
  let songResults = $state<SongCandidate[]>([])

  // Cover tab state
  let searchingCovers = $state(false)
  let coverResults = $state<CoverCandidate[]>([])
  let coverScope = $state<'album' | 'track'>('album')

  // Lyrics tab state
  let searchingLyrics = $state(false)
  let lyricsResults = $state<LyricsCandidate[]>([])
  let existingLrcText = $state('')
  let lyricsDraft = $state('')

  // Track selection transitions so Inspector ALWAYS updates immediately on every click!
  let lastFolderId = ''
  let lastTrackId = ''

  $effect(() => {
    const f = fp
    const t = primary
    if (!f || !t) return

    const folderChanged = f.id !== lastFolderId
    const trackChanged = t.id !== lastTrackId

    if (folderChanged) {
      lastFolderId = f.id
      albumResults = []
      coverResults = []
      songResults = []
      lyricsResults = []
      matchMode = f.mixed ? 'track' : 'album'
      coverScope = f.mixed ? 'track' : 'album'
    }

    if (trackChanged || folderChanged) {
      lastTrackId = t.id
      songResults = []
      lyricsResults = []
      if (coverScope === 'track' || f.mixed) {
        coverResults = []
      }
      qArtist =
        (f.mixed
          ? trackEffectiveTag(t, 'artist') || t.fileHints.artist
          : trackEffectiveTag(t, 'albumArtist') || trackEffectiveTag(t, 'artist') || f.artist) || ''
      qAlbum = (f.mixed ? trackEffectiveTag(t, 'album') : trackEffectiveTag(t, 'album') || f.album) || ''
      qTitle = trackEffectiveTag(t, 'title') || t.fileHints.title || ''
    }
  })

  // Load existing .lrc file when viewing Lyrics tab
  $effect(() => {
    const t = primary
    if (!t || store.inspectorTab !== 'lyrics') return
    if (t.proposedLyrics?.text) {
      lyricsDraft = t.proposedLyrics.text
    } else if (t.embeddedLyrics) {
      lyricsDraft = t.embeddedLyrics
    } else {
      lyricsDraft = ''
    }
    if (t.hasLrc && t.lrcPath) {
      void window.tagger.readLrc(t.lrcPath).then((txt) => {
        existingLrcText = txt
        if (!lyricsDraft && txt) lyricsDraft = txt
      })
    } else {
      existingLrcText = ''
    }
  })

  function sharedValue(field: TagFieldKey): string {
    if (!selTracks.length) return ''
    const first = trackEffectiveTag(selTracks[0], field)
    return selTracks.every((t) => trackEffectiveTag(t, field) === first) ? first : ''
  }

  function isMixed(field: TagFieldKey): boolean {
    if (selTracks.length <= 1) return false
    const first = trackEffectiveTag(selTracks[0], field)
    return !selTracks.every((t) => trackEffectiveTag(t, field) === first)
  }

  function setField(field: TagFieldKey, value: string): void {
    const ids = selTracks.length ? selTracks.map((t) => t.id) : primary ? [primary.id] : []
    if (ids.length) store.editTracksField(ids, field, value)
  }

  async function runMatchSearch(): Promise<void> {
    if (!fp) return
    searchingMatch = true
    try {
      if (matchMode === 'album') {
        albumResults = await window.tagger.searchAlbums(qArtist, qAlbum, fp.tracks.length)
      } else if (primary) {
        songResults = await window.tagger.searchSongs(qTitle, qArtist, qAlbum, primary.duration)
      }
    } finally {
      searchingMatch = false
    }
  }

  async function runCoverSearch(): Promise<void> {
    if (!fp || !primary) return
    searchingCovers = true
    coverResults = []
    try {
      const searchArtist = qArtist || trackEffectiveTag(primary, 'artist') || fp.artist
      const searchAlbum = coverScope === 'track' ? qAlbum : (qAlbum || fp.album)
      const searchTrack = coverScope === 'track' ? (qTitle || trackEffectiveTag(primary, 'title')) : ''
      coverResults = await window.tagger.searchCovers(
        searchArtist,
        searchAlbum,
        coverScope === 'track' ? primary.current.mbAlbumId : (fp.matchedReleaseId || primary.current.mbAlbumId || ''),
        coverScope === 'track' ? primary.current.mbReleaseGroupId : (fp.matchedReleaseGroupId || primary.current.mbReleaseGroupId || ''),
        fp.mixed ? null : fp.localCoverPath,
        searchTrack
      )
    } finally {
      searchingCovers = false
    }
  }

  async function pickLocalCover(): Promise<void> {
    if (!fp) return
    const cov = await window.tagger.pickImage()
    if (!cov) return
    const ids = coverScope === 'album' ? fp.tracks.map((t) => t.id) : primary ? [primary.id] : []
    store.setCoverForTracks(cov, ids)
    store.notify(`Loaded custom cover (${cov.width}×${cov.height})`, 'ok')
  }

  function applyCoverCandidate(c: CoverCandidate): void {
    if (!fp) return
    const ids = coverScope === 'album' ? fp.tracks.map((t) => t.id) : primary ? [primary.id] : []
    store.setCoverForTracks(
      {
        id: c.coverId,
        url: c.url,
        filePath: c.filePath,
        fullResPath: c.fullResPath,
        mime: c.mime,
        width: c.width,
        height: c.height,
        origWidth: c.origWidth,
        origHeight: c.origHeight,
        source: c.source
      },
      ids
    )
    store.notify(`Selected ${c.source} cover for ${coverScope === 'album' ? 'whole album' : 'track'}`, 'ok')
  }

  async function runLyricsSearch(): Promise<void> {
    searchingLyrics = true
    try {
      lyricsResults = await window.tagger.searchLyrics(qTitle, qArtist)
    } finally {
      searchingLyrics = false
    }
  }

  function pickLyricsCandidate(c: LyricsCandidate): void {
    if (!primary) return
    lyricsDraft = c.text
    store.setLyricsForTrack(
      primary.id,
      {
        text: c.text,
        synced: c.synced,
        instrumental: c.instrumental,
        source: c.source,
        note: c.synced ? 'Synced .lrc' : 'Plain lyrics'
      },
      true
    )
    store.notify(`Staged ${c.synced ? 'synced' : 'plain'} lyrics`, 'ok')
  }

  function saveLyricsDraft(): void {
    if (!primary) return
    const synced = /\[\d{2}:\d{2}/.test(lyricsDraft)
    store.setLyricsForTrack(
      primary.id,
      {
        text: lyricsDraft.trim() || null,
        synced,
        instrumental: false,
        source: 'Manual',
        note: lyricsDraft.trim() ? (synced ? 'Edited .lrc' : 'Edited plain') : 'Cleared'
      },
      Boolean(lyricsDraft.trim())
    )
    store.notify('Updated staged lyrics', 'ok')
  }
</script>

<aside class="inspector glass">
  <!-- Fast Track Stepper & Audio Preview Strip -->
  {#if fp && primary}
    {@const playingThis = store.playingPath === primary.path && store.isPlaying}
    <div class="track-nav">
      <button
        class="nav-play"
        class:playing={playingThis}
        onclick={() => store.togglePreview(primary.path)}
        title="Preview audio"
      >
        {playingThis ? '❚❚' : '▶'}
      </button>
      <div class="nav-info">
        <div class="nav-title" title={primary.fileName}>
          {isBulk ? `${selTracks.length} Tracks Selected` : trackEffectiveTag(primary, 'title') || primary.fileName}
        </div>
        <div class="nav-sub">
          {#if isBulk}
            Bulk editing selection
          {:else}
            {primary.format} · {primary.bitrateKbps}k · {formatDuration(primary.duration)} · {primaryIdx + 1}/{fp.tracks.length}
          {/if}
        </div>
      </div>
      <div class="nav-step">
        <button
          class="step-btn"
          disabled={primaryIdx <= 0}
          onclick={() => store.stepTrack(-1)}
          title="Previous track (↑)"
        >
          ↑
        </button>
        <button
          class="step-btn"
          disabled={primaryIdx < 0 || primaryIdx >= fp.tracks.length - 1}
          onclick={() => store.stepTrack(1)}
          title="Next track (↓)"
        >
          ↓
        </button>
      </div>
    </div>
  {/if}

  <!-- Clean 4-Tab Bar -->
  <div class="tabs">
    <button class:active={store.inspectorTab === 'edit'} onclick={() => (store.inspectorTab = 'edit')}>
      {isBulk ? `Edit (${selTracks.length})` : 'Edit'}
    </button>
    <button class:active={store.inspectorTab === 'match'} onclick={() => (store.inspectorTab = 'match')}>
      Match
    </button>
    <button class:active={store.inspectorTab === 'cover'} onclick={() => (store.inspectorTab = 'cover')}>
      Cover
      {#if primary?.proposedCover}
        <span class="tab-dot" class:on={primary.useCover}></span>
      {/if}
    </button>
    <button class:active={store.inspectorTab === 'lyrics'} onclick={() => (store.inspectorTab = 'lyrics')}>
      Lyrics
      {#if primary?.useLyrics && primary?.proposedLyrics?.text}
        <span class="tab-dot on"></span>
      {/if}
    </button>
  </div>

  <div class="body">
    {#if !fp || !primary}
      <div class="empty">Select an album or track to edit tags, swap artwork, or fix matches.</div>
    {:else if store.inspectorTab === 'edit'}
      <!-- Inline Cover Preview right inside Edit tab -->
      {#if !isBulk && (primary.proposedCover || primary.hasCover)}
        <div class="edit-cover-bar">
          <div class="ec-thumb">
            {#if primary.hasCover}
              {#key `${primary.path}:${store.coverRevision}`}
                <img src={mediaCoverUrl(primary.path, store.coverRevision)} alt="Current" />
              {/key}
            {:else}
              <span>None</span>
            {/if}
          </div>
          {#if primary.proposedCover}
            <span class="slot-arrow">→</span>
            <div class="ec-thumb staged" class:dim={!primary.useCover}>
              <img src={primary.proposedCover.url} alt="Suggested" />
            </div>
            <div class="ec-meta">
              <div class="ec-title">{primary.proposedCover.source}</div>
              <div class="ec-sub">{primary.proposedCover.width}×{primary.proposedCover.height}</div>
              <div class="ec-btns">
                <button
                  class="btn btn-sm"
                  class:btn-emerald={primary.useCover}
                  onclick={() => (primary.useCover = !primary.useCover)}
                >
                  {primary.useCover ? '✓ Use' : 'Off'}
                </button>
                <button class="btn btn-sm" onclick={() => (store.inspectorTab = 'cover')}>Swap</button>
              </div>
            </div>
          {:else}
            <div class="ec-meta">
              <div class="ec-title">Embedded Cover</div>
              <div class="ec-sub">{primary.coverWidth}×{primary.coverHeight} · {primary.coverMime.replace('image/', '').toUpperCase()}</div>
              <div class="ec-btns">
                <button class="btn btn-sm" onclick={() => (store.inspectorTab = 'cover')}>Change…</button>
              </div>
            </div>
          {/if}
        </div>
      {/if}

      <div class="quick-tools">
        <button class="btn btn-sm" onclick={() => store.selectAllTracksInFolder()}>All Tracks</button>
        <button
          class="btn btn-sm"
          onclick={() => store.parseFromFilename(selTracks.length ? selTracks.map((t) => t.id) : [primary.id])}
        >
          Filename
        </button>
        <button
          class="btn btn-sm"
          onclick={() => store.stripRemasterLabels(selTracks.length ? selTracks.map((t) => t.id) : [primary.id])}
        >
          Clean Remaster
        </button>
        <button
          class="btn btn-sm"
          onclick={() => store.swapArtistTitle(selTracks.length ? selTracks.map((t) => t.id) : [primary.id])}
        >
          Swap A↔T
        </button>
        <button
          class="btn btn-sm btn-emerald"
          onclick={() => store.applyScope('all', true)}
          title="Queue pending edits for selected track(s) right now"
        >
          Queue Track
        </button>
      </div>

      <div class="form-grid">
        {#if !isBulk}
          <label class="field full">
            <span>Title</span>
            <input
              type="text"
              value={sharedValue('title')}
              oninput={(e) => setField('title', e.currentTarget.value)}
            />
          </label>
        {/if}

        <label class="field full">
          <span>Artist</span>
          <input
            type="text"
            placeholder={isMixed('artist') ? '<multiple values>' : ''}
            value={sharedValue('artist')}
            oninput={(e) => setField('artist', e.currentTarget.value)}
          />
        </label>

        <label class="field full">
          <span>Album</span>
          <input
            type="text"
            placeholder={isMixed('album') ? '<multiple values>' : ''}
            value={sharedValue('album')}
            oninput={(e) => setField('album', e.currentTarget.value)}
          />
        </label>

        <label class="field full">
          <span>Album Artist</span>
          <input
            type="text"
            placeholder={isMixed('albumArtist') ? '<multiple values>' : ''}
            value={sharedValue('albumArtist')}
            oninput={(e) => setField('albumArtist', e.currentTarget.value)}
          />
        </label>

        <label class="field full">
          <span>Genres (semicolon-separated)</span>
          <input
            type="text"
            placeholder={isMixed('genre') ? '<multiple values>' : 'e.g. Trance; Progressive Trance'}
            value={sharedValue('genre')}
            oninput={(e) => setField('genre', e.currentTarget.value)}
          />
        </label>

        <label class="field">
          <span>Year</span>
          <input
            type="text"
            placeholder={isMixed('year') ? '<mixed>' : '1999'}
            value={sharedValue('year')}
            oninput={(e) => setField('year', e.currentTarget.value)}
          />
        </label>

        <label class="field">
          <span>Original Year</span>
          <input
            type="text"
            placeholder={isMixed('originalYear') ? '<mixed>' : '1999'}
            value={sharedValue('originalYear')}
            oninput={(e) => setField('originalYear', e.currentTarget.value)}
          />
        </label>

        {#if !isBulk}
          <label class="field">
            <span>Track #</span>
            <input type="text" value={sharedValue('track')} oninput={(e) => setField('track', e.currentTarget.value)} />
          </label>
          <label class="field">
            <span>Track Total</span>
            <input type="text" value={sharedValue('trackTotal')} oninput={(e) => setField('trackTotal', e.currentTarget.value)} />
          </label>
          <label class="field">
            <span>Disc #</span>
            <input type="text" value={sharedValue('disc')} oninput={(e) => setField('disc', e.currentTarget.value)} />
          </label>
          <label class="field">
            <span>BPM</span>
            <input type="text" value={sharedValue('bpm')} oninput={(e) => setField('bpm', e.currentTarget.value)} />
          </label>
        {/if}

        <label class="field">
          <span>Label</span>
          <input type="text" placeholder={isMixed('label') ? '<mixed>' : ''} value={sharedValue('label')} oninput={(e) => setField('label', e.currentTarget.value)} />
        </label>

        <label class="field">
          <span>Mood</span>
          <input type="text" placeholder={isMixed('mood') ? '<mixed>' : ''} value={sharedValue('mood')} oninput={(e) => setField('mood', e.currentTarget.value)} />
        </label>

        <label class="field full">
          <span>Comment</span>
          <input type="text" placeholder={isMixed('comment') ? '<mixed>' : ''} value={sharedValue('comment')} oninput={(e) => setField('comment', e.currentTarget.value)} />
        </label>
      </div>
    {:else if store.inspectorTab === 'match'}
      <div class="mode-switch">
        <button class="pill" class:active={matchMode === 'album'} onclick={() => (matchMode = 'album')}>
          Album
        </button>
        <button class="pill" class:active={matchMode === 'track'} onclick={() => (matchMode = 'track')}>
          Single Track
        </button>
        <label class="force-chk">
          <input type="checkbox" bind:checked={forceOverwrite} />
          Overwrite
        </label>
      </div>

      <form
        class="search-form"
        onsubmit={(e) => {
          e.preventDefault()
          void runMatchSearch()
        }}
      >
        <input type="text" placeholder="Artist" bind:value={qArtist} />
        {#if matchMode === 'album'}
          <input type="text" placeholder="Album title" bind:value={qAlbum} />
        {:else}
          <input type="text" placeholder="Track title" bind:value={qTitle} />
          <input type="text" placeholder="Album (optional)" bind:value={qAlbum} />
        {/if}
        <button type="submit" class="btn btn-primary" disabled={searchingMatch}>
          {searchingMatch ? 'Searching MB + Deezer + iTunes…' : 'Search All Sources'}
        </button>
      </form>

      <div class="results-list">
        {#if matchMode === 'album'}
          {#each albumResults as c (c.id)}
            <div class="cand-card">
              <div class="cand-thumb">
                {#if c.coverUrl}<img src={c.coverUrl} alt="" loading="lazy" />{:else}<span>♪</span>{/if}
              </div>
              <div class="cand-body">
                <div class="cand-title">{c.title}</div>
                <div class="cand-sub">
                  {c.artist}
                  {#if c.originalYear || c.year}· {c.originalYear || c.year}{/if}
                  {#if c.trackCount}· {c.trackCount} trk{/if}
                </div>
                <div class="cand-tags">
                  <span class="badge badge-cyan">{c.source}</span>
                  <span class="badge badge-emerald">{Math.round(c.score * 100)}%</span>
                </div>
              </div>
              <button class="btn btn-sm btn-primary" onclick={() => store.useAlbumCandidate(c.id, forceOverwrite)}>
                Use
              </button>
            </div>
          {/each}
          {#if !searchingMatch && albumResults.length === 0}
            <div class="hint">
              Search <strong>MusicBrainz, Deezer &amp; iTunes</strong> to pick the exact release. Nothing writes until you click Queue Apply.
            </div>
          {/if}
        {:else}
          {#each songResults as s (s.id)}
            <div class="cand-card">
              <div class="cand-thumb">
                {#if s.coverUrl}<img src={s.coverUrl} alt="" loading="lazy" />{:else}<span>♪</span>{/if}
              </div>
              <div class="cand-body">
                <div class="cand-title">{s.title}</div>
                <div class="cand-sub">
                  {s.artist} · {s.album || 'Single'} · {formatDuration(s.duration)}
                </div>
                <div class="cand-tags">
                  <span class="badge badge-cyan">{s.source}</span>
                  <span class="badge badge-emerald">{Math.round(s.score * 100)}%</span>
                  {#if s.bpm}<span class="badge badge-violet">{s.bpm} BPM</span>{/if}
                </div>
              </div>
              <button class="btn btn-sm btn-primary" onclick={() => store.useSongCandidate(primary.id, s, forceOverwrite)}>
                Use
              </button>
            </div>
          {/each}
          {#if !searchingMatch && songResults.length === 0}
            <div class="hint">Search <strong>Deezer, iTunes &amp; MusicBrainz</strong> to match an individual song.</div>
          {/if}
        {/if}
      </div>
    {:else if store.inspectorTab === 'cover'}
      <!-- Large Live Current -> Staged Cover Comparison -->
      <div class="cover-stage">
        <div class="cover-slot">
          <div class="slot-label">Current</div>
          <div class="slot-frame">
            {#if primary.hasCover}
              {#key `${primary.path}:${store.coverRevision}`}
                <img src={mediaCoverUrl(primary.path, store.coverRevision)} alt="Current embedded" />
              {/key}
            {:else}
              <span class="slot-empty">No Art</span>
            {/if}
          </div>
          <div class="slot-meta">
            {#if primary.hasCover}
              {primary.coverWidth}×{primary.coverHeight}
            {:else}
              Missing
            {/if}
          </div>
        </div>

        <div class="slot-arrow">→</div>

        <div class="cover-slot">
          <div class="slot-label">Staged</div>
          <div class="slot-frame" class:staged={primary.useCover && Boolean(primary.proposedCover)} class:dim={Boolean(primary.proposedCover) && !primary.useCover}>
            {#if primary.proposedCover}
              <img src={primary.proposedCover.url} alt="Staged cover" />
            {:else}
              <span class="slot-empty">None</span>
            {/if}
          </div>
          <div class="slot-meta">
            {#if primary.proposedCover}
              {primary.proposedCover.width}×{primary.proposedCover.height}
              {#if primary.proposedCover.origWidth && primary.proposedCover.origWidth > primary.proposedCover.width}
                ({primary.proposedCover.origWidth}px raw)
              {/if}
              · {primary.proposedCover.source}
            {:else}
              Pick below
            {/if}
          </div>
        </div>
      </div>

      {#if primary.coverBlockedDowngrade && primary.proposedCover}
        <div class="sim-guard-note">
          Same artwork ({Math.round((primary.coverSimilarity ?? 0.95) * 100)}% match) — existing cover is already higher/equal resolution, so auto-apply was skipped.
        </div>
      {/if}

      <!-- Instant Non-Blocking Queue Embed + Live Overwrite Toggle -->
      {#if primary.proposedCover}
        <div class="cover-apply-row">
          {#if !primary.useCover}
            <button class="btn btn-sm btn-primary" onclick={() => (primary.useCover = true)}>
              Enable This Cover
            </button>
          {:else}
            <button
              class="btn btn-sm btn-emerald"
              onclick={() => store.applyScope('cover', coverScope === 'track')}
            >
              {coverScope === 'track' ? 'Queue Embed Track' : 'Queue Embed Album'}
            </button>
          {/if}
          <button
            class="btn btn-sm"
            onclick={() =>
              store.setCoverForTracks(null, coverScope === 'album' ? fp.tracks.map((t) => t.id) : [primary.id])}
          >
            Clear
          </button>
        </div>
      {/if}

      <label class="live-cov-toggle">
        <input
          type="checkbox"
          checked={store.settings.replaceCover}
          onchange={() => store.toggleReplaceCoverLive()}
        />
        <span>Overwrite existing covers (applies live to all albums)</span>
      </label>

      {#if fp.localCoverPath && !fp.mixed}
        <div class="folder-cov-note">
          Folder art: <code>{fp.localCoverPath.split(/[\\/]/).pop()}</code> ·
          {store.settings.folderCoverAction === 'sync'
            ? 'will sync & back up on album cover replace'
            : store.settings.folderCoverAction === 'remove'
              ? 'will back up & remove on album cover replace'
              : 'kept untouched'}
        </div>
      {/if}

      <div class="mode-switch">
        <button class="pill" class:active={coverScope === 'track'} onclick={() => (coverScope = 'track')}>
          This Track Only
        </button>
        <button class="pill" class:active={coverScope === 'album'} onclick={() => (coverScope = 'album')}>
          Whole Album{fp.mixed ? ' (Mixed)' : ''}
        </button>
      </div>

      <form
        class="search-form"
        onsubmit={(e) => {
          e.preventDefault()
          void runCoverSearch()
        }}
      >
        <input type="text" placeholder="Artist" bind:value={qArtist} />
        {#if coverScope === 'track'}
          <input type="text" placeholder="Song title" bind:value={qTitle} />
        {:else}
          <input type="text" placeholder="Album title" bind:value={qAlbum} />
        {/if}
        <div class="cover-actions">
          <button type="submit" class="btn btn-primary btn-sm" disabled={searchingCovers}>
            {searchingCovers ? 'Searching…' : 'Search Covers'}
          </button>
          <button type="button" class="btn btn-sm" onclick={() => pickLocalCover()}>Local File…</button>
        </div>
      </form>

      <div class="cover-grid">
        {#each coverResults as c (c.id)}
          <button class="cover-pick" onclick={() => applyCoverCandidate(c)}>
            <img src={c.url} alt={c.source} loading="lazy" />
            <div class="cover-pick-meta">
              <div class="cov-src">{c.source}</div>
              <div class="cov-dim">{c.width}×{c.height}</div>
            </div>
          </button>
        {/each}
      </div>
    {:else if store.inspectorTab === 'lyrics'}
      <div class="section-head">
        <div>
          <div class="sec-title">{trackEffectiveTag(primary, 'title') || primary.fileName}</div>
          <div class="sec-sub">
            {primary.lrcSynced ? 'Synced .lrc' : primary.hasLrc ? 'Plain .lrc' : 'No .lrc'}
            · {primary.embeddedLyrics ? 'Embedded' : 'Not embedded'}
          </div>
        </div>
        <button class="btn btn-sm btn-primary" disabled={searchingLyrics} onclick={() => runLyricsSearch()}>
          {searchingLyrics ? 'Searching…' : 'Search LRCLIB'}
        </button>
      </div>

      {#if lyricsResults.length > 0}
        <div class="lyrics-cands">
          {#each lyricsResults as c (c.id)}
            <button class="lrc-row" onclick={() => pickLyricsCandidate(c)}>
              <div>
                <div class="cand-title">{c.title} — {c.artist}</div>
                <div class="cand-sub">{c.album} · {formatDuration(c.duration)}</div>
              </div>
              <span class="badge" class:badge-emerald={c.synced} class:badge-amber={!c.synced}>
                {c.instrumental ? 'Inst' : c.synced ? 'Synced' : 'Plain'}
              </span>
            </button>
          {/each}
        </div>
      {/if}

      <textarea
        class="lyrics-editor"
        rows="15"
        placeholder="[00:12.34] Paste or edit synced .lrc lyrics here…"
        bind:value={lyricsDraft}
      ></textarea>

      <div class="lyrics-footer">
        <button class="btn btn-sm btn-emerald" onclick={saveLyricsDraft}>Stage Edit</button>
        {#if primary.useLyrics}
          <button class="btn btn-sm btn-primary" onclick={() => store.applyScope('lyrics', true)}>Queue Lyrics</button>
          <button class="btn btn-sm" onclick={() => store.setLyricsForTrack(primary.id, primary.proposedLyrics, false)}>
            Unstage
          </button>
        {/if}
        {#if existingLrcText}
          <span class="sec-sub">.lrc loaded</span>
        {/if}
      </div>
    {/if}
  </div>
</aside>

<style>
  .inspector {
    width: 350px;
    min-width: 310px;
    max-width: 400px;
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
  }

  .track-nav {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 9px 11px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.02);
  }

  .nav-play {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.14);
    flex-shrink: 0;
  }

  .nav-play:hover,
  .nav-play.playing {
    background: var(--accent);
    color: #071018;
    border-color: var(--accent);
  }

  .nav-info {
    flex: 1;
    min-width: 0;
  }

  .nav-title {
    font-size: 12px;
    font-weight: 750;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .nav-sub {
    font-size: 10.5px;
    color: var(--ink-3);
    font-family: var(--mono);
  }

  .nav-step {
    display: flex;
    gap: 3px;
    flex-shrink: 0;
  }

  .step-btn {
    width: 24px;
    height: 24px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.11);
    font-size: 11px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .step-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.14);
  }

  .tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    padding: 7px 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .tabs button {
    padding: 6px 4px;
    border-radius: 9px;
    font-size: 11.5px;
    font-weight: 700;
    color: var(--ink-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .tabs button:hover {
    background: rgba(255, 255, 255, 0.07);
    color: var(--ink);
  }

  .tabs button.active {
    background: rgba(255, 255, 255, 0.13);
    color: var(--ink);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
  }

  .tab-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
  }

  .tab-dot.on {
    background: var(--accent);
    box-shadow: 0 0 6px var(--accent);
  }

  .body {
    flex: 1;
    overflow-y: auto;
    padding: 11px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .empty {
    padding: 36px 14px;
    text-align: center;
    color: var(--ink-3);
    font-size: 12px;
  }

  .section-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .sec-title {
    font-weight: 750;
    font-size: 12.5px;
    word-break: break-word;
  }

  .sec-sub {
    font-size: 10.5px;
    color: var(--ink-3);
    margin-top: 2px;
  }

  .edit-cover-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.1);
  }

  .ec-thumb {
    width: 54px;
    height: 54px;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.12);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    color: var(--ink-3);
    flex-shrink: 0;
  }

  .ec-thumb.staged {
    border-color: rgba(103, 232, 249, 0.55);
  }

  .ec-thumb.dim {
    opacity: 0.45;
  }

  .ec-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .ec-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .ec-title {
    font-size: 11.5px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ec-sub {
    font-size: 10px;
    color: var(--ink-3);
  }

  .ec-btns {
    display: flex;
    gap: 4px;
    margin-top: 2px;
  }

  .quick-tools {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .form-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .field.full {
    grid-column: 1 / -1;
  }

  .field span {
    font-size: 10.5px;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .field input {
    width: 100%;
    font-size: 12px;
    padding: 6px 8px;
  }

  .mode-switch {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .force-chk {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--ink-2);
    cursor: pointer;
  }

  .search-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .cover-actions {
    display: flex;
    gap: 6px;
  }

  .cover-actions .btn {
    flex: 1;
  }

  .results-list {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .cand-card {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px;
    border-radius: 11px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.09);
  }

  .cand-thumb {
    width: 44px;
    height: 44px;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.06);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .cand-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .cand-body {
    flex: 1;
    min-width: 0;
  }

  .cand-title {
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cand-sub {
    font-size: 10.5px;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cand-tags {
    display: flex;
    gap: 4px;
    margin-top: 3px;
  }

  .hint {
    font-size: 11.5px;
    color: var(--ink-3);
    line-height: 1.5;
    padding: 8px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.03);
  }

  .cover-stage {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.09);
  }

  .cover-slot {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
  }

  .slot-label {
    font-size: 10px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ink-3);
  }

  .slot-frame {
    width: 124px;
    height: 124px;
    border-radius: 11px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.14);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .slot-frame.staged {
    border-color: rgba(103, 232, 249, 0.65);
    box-shadow: 0 0 18px rgba(103, 232, 249, 0.18);
  }

  .slot-frame.dim {
    opacity: 0.45;
  }

  .slot-frame img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .slot-empty {
    font-size: 11px;
    color: var(--ink-3);
  }

  .slot-meta {
    font-size: 10px;
    color: var(--ink-2);
    text-align: center;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .slot-arrow {
    font-size: 15px;
    font-weight: 800;
    color: var(--accent);
    flex-shrink: 0;
  }

  .cover-apply-row {
    display: flex;
    gap: 6px;
  }

  .cover-apply-row .btn:first-child {
    flex: 1;
  }

  .live-cov-toggle {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 11px;
    color: var(--ink-2);
    cursor: pointer;
    padding: 5px 8px;
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.035);
    border: 1px solid rgba(255, 255, 255, 0.07);
  }

  .folder-cov-note {
    font-size: 10.5px;
    color: var(--ink-2);
    padding: 6px 8px;
    border-radius: 9px;
    background: rgba(251, 191, 36, 0.07);
    border: 1px solid rgba(251, 191, 36, 0.22);
    line-height: 1.4;
  }

  .sim-guard-note {
    font-size: 10.5px;
    color: #a7f3d0;
    padding: 6px 8px;
    border-radius: 9px;
    background: rgba(52, 211, 153, 0.1);
    border: 1px solid rgba(52, 211, 153, 0.28);
    line-height: 1.4;
  }

  .folder-cov-note code {
    font-family: var(--mono);
    font-size: 10px;
    color: #fde68a;
  }

  .cover-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .cover-pick {
    display: flex;
    flex-direction: column;
    border-radius: 11px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.1);
    text-align: left;
    transition: border-color 0.12s ease, transform 0.1s ease;
  }

  .cover-pick:hover {
    border-color: rgba(103, 232, 249, 0.55);
    transform: translateY(-1px);
  }

  .cover-pick img {
    width: 100%;
    aspect-ratio: 1;
    object-fit: cover;
  }

  .cover-pick-meta {
    padding: 5px 7px;
  }

  .cov-src {
    font-size: 10.5px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cov-dim {
    font-size: 10px;
    color: var(--ink-3);
    font-family: var(--mono);
  }

  .lyrics-cands {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .lrc-row {
    width: 100%;
    text-align: left;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 8px;
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.09);
  }

  .lrc-row:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .lyrics-editor {
    width: 100%;
    font-family: var(--mono);
    font-size: 11.5px;
    line-height: 1.5;
    resize: vertical;
  }

  .lyrics-footer {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
</style>

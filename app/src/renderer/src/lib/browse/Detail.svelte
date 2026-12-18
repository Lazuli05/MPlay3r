<script lang="ts">
  // An open album, playlist or daylist: header with art and actions, then its
  // tracks. Double-click (or Enter) plays from a track; right-click for more.
  // Playlist tracks can be dragged to reorder, with suggestions underneath.
  import { displayTag } from '@shared/dj/genres'
  import type { PlayOrigin } from '@shared/handoff'
  import type { LibTrack } from '@shared/library'
  import { bridge } from '../engine/bridge'
  import { browse } from '../state/browse.svelte'
  import { duration, library } from '../state/library.svelte'
  import { clock, player } from '../state/player.svelte'
  import Icon from '../ui/Icon.svelte'
  import Cover from './Cover.svelte'
  import { tilt } from '../ui/tilt'
  import { eqBars } from '../ui/eqBars'
  import { openMenu, type MenuItem } from './Menu.svelte'
  import { queueItems } from './trackMenu'
  import Suggestions from './Suggestions.svelte'
  import { ask } from '../ui/Confirm.svelte'
  import { daylists, untilLabel } from '../state/daylists.svelte'

  const album = $derived(browse.detail?.kind === 'album' ? library.albumById.get(browse.detail.id) ?? null : null)
  const playlist = $derived(browse.detail?.kind === 'playlist' ? library.playlists.find((p) => p.id === browse.detail?.id) ?? null : null)

  const daylist = $derived(browse.detail?.kind === 'daylist' ? daylists.byId(browse.detail.id) ?? null : null)

  const tracks: LibTrack[] = $derived(
    album ? library.albumTracks(album) : playlist ? library.playlistTracks(playlist) : daylist ? daylists.tracks(daylist) : []
  )
  const paths = $derived(tracks.map((t) => t.path))
  const total = $derived(tracks.reduce((s, t) => s + t.duration, 0))
  const missing = $derived(playlist ? playlist.paths.length - tracks.length : 0)
  const discs = $derived(new Set(tracks.map((t) => t.discNo ?? 1)).size > 1)
  const title = $derived(album?.title ?? playlist?.name ?? daylist?.name ?? '')
  const coverIds = $derived.by(() => {
    if (album) return [album.id]
    if (playlist) return library.playlistAlbums(playlist)
    const ids: string[] = []
    for (const t of tracks) {
      if (!ids.includes(t.albumId)) ids.push(t.albumId)
      if (ids.length === 4) break
    }
    return ids
  })

  let renaming = $state(false)
  let nameDraft = $state('')

  function back(): void {
    browse.detail = null
  }

  const origin: PlayOrigin | null = $derived(
    album ? { kind: 'album', id: album.id }
      : playlist ? { kind: 'playlist', id: playlist.id }
        : daylist ? { kind: 'daylist', id: daylist.id }
          : null
  )

  function playFrom(i: number): void {
    if (album) library.playAlbum(album, i)
    else if (playlist) library.playPlaylist(playlist, i)
    else if (daylist) daylists.play(daylist, i)
  }

  function shuffleAll(): void {
    if (paths.length === 0) return
    const start = Math.floor(Math.random() * paths.length)
    // Shuffle just this once, whatever the shuffle setting says.
    const rest = paths.filter((_, i) => i !== start)
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[rest[i], rest[j]] = [rest[j], rest[i]]
    }
    player.playPaths([paths[start], ...rest], 0, false, true, origin)
  }

  function rowMenu(e: MouseEvent, t: LibTrack, i: number): void {
    const items: MenuItem[] = [
      { label: 'Play from here', action: () => playFrom(i) },
      ...queueItems([t.path], t.title, playlist?.id)
    ]
    if (playlist) items.push({ label: 'Remove from playlist', danger: true, action: () => removeAt(i) })
    if (playlist || daylist) {
      const a = library.albumById.get(t.albumId)
      if (a) items.splice(1, 0, { label: 'Go to album', action: () => browse.open({ kind: 'album', id: a.id }) })
    }
    openMenu(e, items)
  }

  function headerMenu(e: MouseEvent): void {
    const items: MenuItem[] = queueItems(paths, title, playlist?.id, album ? 'album' : 'playlist', origin)
    if (playlist) {
      items.push(
        { label: 'Rename', action: startRename },
        { label: 'Delete playlist', danger: true, action: () => void deletePlaylist() }
      )
    }
    if (daylist) items.push({ label: 'Save as playlist', divide: true, action: () => void daylists.save(daylist) })
    openMenu(e, items)
  }

  function startRename(): void {
    if (!playlist) return
    nameDraft = playlist.name
    renaming = true
  }

  function finishRename(save: boolean): void {
    if (save && playlist && nameDraft.trim() && nameDraft.trim() !== playlist.name) {
      void library.renamePlaylist(playlist.id, nameDraft.trim())
    }
    renaming = false
  }

  async function deletePlaylist(): Promise<void> {
    const p = playlist
    if (!p) return
    const ok = await ask({ title: `Delete "${p.name}"?`, message: 'The songs stay in your library.', confirm: 'Delete', danger: true })
    if (!ok) return
    void library.deletePlaylist(p.id)
    if (browse.detail?.kind === 'playlist' && browse.detail.id === p.id) back()
  }

  /** Index into playlist.paths for the i-th shown track (missing files are skipped in the list). */
  function rawIndex(i: number): number {
    if (!playlist) return -1
    const path = tracks[i].path
    let seen = -1
    for (let k = 0; k < playlist.paths.length; k++) {
      if (library.trackByPath.has(playlist.paths[k])) seen++
      if (seen === i && playlist.paths[k] === path) return k
    }
    return -1
  }

  function removeAt(i: number): void {
    if (!playlist) return
    const k = rawIndex(i)
    if (k < 0) return
    void library.setPlaylistPaths(playlist.id, playlist.paths.filter((_, x) => x !== k))
  }

  function removeMissing(): void {
    if (!playlist) return
    void library.setPlaylistPaths(playlist.id, playlist.paths.filter((p) => library.trackByPath.has(p)))
  }

  // ---- drag to reorder (playlists) ----
  let dragFrom = $state<number | null>(null)
  let dragOver = $state<number | null>(null)

  function drop(i: number): void {
    if (!playlist || dragFrom === null || dragFrom === i) {
      dragFrom = dragOver = null
      return
    }
    const from = rawIndex(dragFrom)
    const to = rawIndex(i)
    const list = [...playlist.paths]
    const [moved] = list.splice(from, 1)
    list.splice(to, 0, moved)
    void library.setPlaylistPaths(playlist.id, list)
    dragFrom = dragOver = null
  }

  const meta = $derived.by(() => {
    const parts: string[] = []
    if (album) {
      parts.push(album.artist)
      if (album.year) parts.push(String(album.year))
    } else if (playlist) {
      parts.push('Playlist')
    }
    parts.push(`${tracks.length} song${tracks.length === 1 ? '' : 's'}`)
    if (total > 0) parts.push(duration(total))
    return parts.join(' · ')
  })

  const phone = bridge.platform === 'phone'
  // Derived once: status is replaced ~10x/s while playing, but these only
  // notify when the path / playing flag actually change, so rows stay idle.
  const curPath = $derived(player.status.path)
  const isPlaying = $derived(player.playing)

  function keyRow(e: KeyboardEvent, i: number): void {
    if (e.key === 'Enter') playFrom(i)
  }
</script>

{#if album || playlist || daylist}
  <div class="detail">
    <button class="pill detail-back" onclick={back}><Icon name="chevronLeft" size={16} /> {browse.artist ?? 'Back'}</button>

    <header class="detail-head">
      <div class="detail-art" use:tilt={6}><Cover ids={coverIds} size={512} /></div>
      <div class="detail-info">
        <span class="detail-kind">{album ? 'Album' : daylist ? 'Daylist · made for you' : 'Playlist'}</span>
        {#if renaming}
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="detail-rename"
            bind:value={nameDraft}
            autofocus
            onkeydown={(e) => { if (e.key === 'Enter') finishRename(true); else if (e.key === 'Escape') finishRename(false) }}
            onblur={() => finishRename(true)}
          />
        {:else}
          <h1 class="detail-title" ondblclick={startRename}>{title}</h1>
        {/if}
        <span class="detail-meta">{meta}</span>
        <div class="detail-actions">
          <button class="pill on" onclick={() => playFrom(0)} disabled={tracks.length === 0}><Icon name="play" size={16} /> Play</button>
          <button class="pill" onclick={shuffleAll} disabled={tracks.length < 2}><Icon name="shuffle" size={16} /> Shuffle</button>
          {#if playlist}
            <button class="pill" onclick={startRename}><Icon name="edit" size={16} /> Rename</button>
          {/if}
          {#if daylist}
            <button class="pill" onclick={() => void daylists.save(daylist)}><Icon name="plus" size={16} /> Save as playlist</button>
          {/if}
          <button class="pill icon-pill" onclick={headerMenu} aria-label="More"><Icon name="more" size={18} /></button>
        </div>
      </div>
    </header>

    {#if daylist}
      <p class="muted detail-note">
        Your {daylists.when} mix{daylist.genres.length ? `, around ${daylist.genres.map(displayTag).join(', ')}` : ''}. New daylists {untilLabel(daylists.nextAt)}.
      </p>
    {/if}

    {#if missing > 0}
      <p class="muted detail-note">
        {missing} song{missing === 1 ? ' is' : 's are'} no longer in your library.
        <button class="link-button" onclick={removeMissing}>Remove them</button>
      </p>
    {/if}

    {#if tracks.length === 0}
      <p class="muted detail-note">
        {playlist ? 'This playlist is empty. Right-click songs or albums and choose "Add to playlist".' : 'No songs.'}
      </p>
    {:else}
      <ol class="tracks">
        {#each tracks as t, i (t.id + ':' + i)}
          {@const current = curPath === t.path}
          {@const showDisc = discs && album && (i === 0 || (tracks[i - 1].discNo ?? 1) !== (t.discNo ?? 1))}
          {#if showDisc}<li class="disc">Disc {t.discNo ?? 1}</li>{/if}
          <li
            class="track-row"
            class:current
            class:drag-over={dragOver === i && dragFrom !== i}
            draggable={playlist ? 'true' : undefined}
            ondragstart={() => (dragFrom = i)}
            ondragover={(e) => { if (playlist) { e.preventDefault(); dragOver = i } }}
            ondragend={() => (dragFrom = dragOver = null)}
            ondrop={() => drop(i)}
          >
            <button
              class="track-main"
              onclick={phone ? () => playFrom(i) : undefined}
              ondblclick={phone ? undefined : () => playFrom(i)}
              onkeydown={(e) => keyRow(e, i)}
              oncontextmenu={(e) => rowMenu(e, t, i)}
            >
              <span class="track-no">
                {#if current && isPlaying}<span class="eq" aria-label="Playing" use:eqBars><i></i><i></i><i></i></span>
                {:else}{album ? (t.trackNo ?? i + 1) : i + 1}{/if}
              </span>
              <span class="track-title">
                <span class="track-name">{t.title}</span>
                {#if playlist || daylist || (t.artist && album && t.artist !== album.artist)}
                  <span class="track-artist">{t.artist ?? ''}{(playlist || daylist) && t.album ? ` · ${t.album}` : ''}</span>
                {/if}
              </span>
              <span class="track-plays" title="Plays">{library.plays[t.path]?.count ?? ''}</span>
              <span class="track-time">{t.duration ? clock(t.duration) : ''}</span>
            </button>
            <button class="track-more" onclick={(e) => rowMenu(e, t, i)} aria-label="More for {t.title}"><Icon name="more" size={18} /></button>
          </li>
        {/each}
      </ol>
    {/if}

    {#if playlist}
      <Suggestions {playlist} />
    {/if}
  </div>
{:else}
  <div class="detail">
    <button class="pill detail-back" onclick={back}><Icon name="chevronLeft" size={16} /> Back</button>
    <p class="muted">This {browse.detail?.kind ?? 'item'} isn't in the library any more.</p>
  </div>
{/if}

<style>
  .detail {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-height: 0;
  }
  .detail-back {
    align-self: flex-start;
  }
  .detail-head {
    display: flex;
    gap: clamp(14px, 3cqw, 28px);
    align-items: flex-end;
    flex-wrap: wrap;
  }
  .detail-art {
    width: clamp(112px, 26cqw, 250px);
    flex: none;
  }
  .detail-info {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: min(220px, 100%);
    flex: 1;
  }
  .detail-kind {
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    opacity: 0.7;
  }
  .detail-title {
    font-size: clamp(22px, 4.8cqw, 46px);
    line-height: 1.08;
    overflow-wrap: anywhere;
  }
  .detail-rename {
    font: inherit;
    font-family: var(--font-display);
    font-size: clamp(20px, 4cqw, 38px);
    font-weight: 700;
    color: inherit;
    background: color-mix(in srgb, var(--ink) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--ink) 32%, transparent);
    border-radius: 10px;
    padding: 4px 10px;
    width: 100%;
  }
  .detail-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .icon-pill {
    padding: 8px 10px;
  }
  .detail-note {
    margin: 0;
  }
  .tracks {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .disc {
    padding: 14px 12px 6px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    opacity: 0.6;
  }
  .track-row {
    display: flex;
    align-items: center;
    /* Off-screen rows of long albums/playlists skip style, layout and paint. */
    content-visibility: auto;
    contain-intrinsic-size: auto 40px;
  }
  .track-row.drag-over {
    box-shadow: inset 0 2px 0 var(--accent);
  }
  .track-main {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 2.4em minmax(0, 1fr) 3em 3.6em;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    text-align: left;
    cursor: default;
  }
  .track-no {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    height: 1.25em;
  }
  .track-no,
  .track-plays,
  .track-time {
    font-variant-numeric: tabular-nums;
    opacity: 0.6;
    text-align: right;
  }
  .track-plays {
    font-size: 12px;
  }
  .track-title {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .track-name,
  .track-artist {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .track-artist {
    font-size: 12px;
    opacity: 0.6;
  }
  .track-row.current .track-name {
    color: var(--accent);
    font-weight: 700;
  }
  .track-more {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    cursor: pointer;
    opacity: 0;
    flex: none;
  }
  .track-row:hover .track-more,
  .track-row:focus-within .track-more {
    opacity: 0.8;
  }
  @media (hover: none) {
    .track-more {
      opacity: 0.6;
    }
  }
  @container (max-width: 480px) {
    .track-main {
      grid-template-columns: 2em minmax(0, 1fr) 3.4em;
      gap: 8px;
      padding: 9px 6px;
    }
    .track-plays {
      display: none;
    }
  }
  .eq {
    display: inline-flex;
    gap: 2px;
    align-items: flex-end;
    height: 12px;
  }
  .eq i {
    width: 3px;
    height: 12px;
    transform-origin: bottom;
    background: var(--accent);
    transform: scaleY(0.25);
    /* Moved by the eqBars action on the shared frame clock (see ui/eqBars.ts). */
  }
</style>

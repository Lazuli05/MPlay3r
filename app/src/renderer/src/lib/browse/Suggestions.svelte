<script lang="ts">
  // "Recommended songs" under a playlist: songs that would fit, from the DJ's
  // recommender seeded with the playlist (the newest additions count most).
  // Adding one swaps in a fresh pick; Refresh replaces the lot.
  import { untrack } from 'svelte'
  import type { LibTrack, Playlist } from '@shared/library'
  import { bridge } from '../engine/bridge'
  import { library } from '../state/library.svelte'
  import { player, clock } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import Icon from '../ui/Icon.svelte'
  import Cover from './Cover.svelte'
  import { openMenu } from './Menu.svelte'
  import { queueItems } from './trackMenu'

  let { playlist }: { playlist: Playlist } = $props()

  const SHOWN = 8
  /** The newest songs this many deep seed the picks. */
  const SEED_DEPTH = 12

  interface Suggestion {
    track: LibTrack
    reason: string
  }

  let list = $state<Suggestion[]>([])
  let loading = $state(false)
  /** Songs passed over by Refresh, so the next batch shows others. */
  let passed = new Set<string>()
  /** Bumped whenever an older request's answer should be ignored. */
  let generation = 0

  async function fetchPicks(count: number, extraExclude: string[] = []): Promise<Suggestion[]> {
    const paths = playlist.paths.filter((p) => library.trackByPath.has(p))
    if (paths.length === 0 || count <= 0) return []
    const res = await bridge.dj.recommend({
      seed: { kind: 'queue', paths: paths.slice(-SEED_DEPTH), label: playlist.name },
      recent: [],
      skipped: [],
      exclude: [...playlist.paths, ...list.map((s) => s.track.path), ...passed, ...extraExclude],
      count,
      options: {
        variety: 0.5,
        tuning: $state.snapshot(settings.djTuning),
        noRepeatHours: 1,
        genre: 'normal'
      }
    })
    return res.picks
      .map((p) => {
        const track = library.trackByPath.get(p.path)
        return track ? { track, reason: p.reasons[0] ?? '' } : null
      })
      .filter((s): s is Suggestion => !!s)
  }

  async function refresh(keepPassed = true): Promise<void> {
    const gen = ++generation
    if (keepPassed) for (const s of list) passed.add(s.track.path)
    else passed = new Set()
    loading = true
    list = []
    try {
      const picks = await fetchPicks(SHOWN)
      if (gen === generation) list = picks
    } catch {
      if (gen === generation) list = []
    } finally {
      if (gen === generation) loading = false
    }
  }

  async function add(s: Suggestion): Promise<void> {
    list = list.filter((x) => x !== s)
    await library.addToPlaylist(playlist.id, [s.track.path])
  }

  // A new playlist opened: start over. Songs added from anywhere else top the
  // list up instead of replacing it, so the rest stay where they are.
  let shownFor: string | null = null
  let lastCount = -1
  $effect(() => {
    const id = playlist.id
    const count = playlist.paths.length
    // Only the playlist drives this; the list it rewrites must not re-run it
    // (that would cancel the pending top-up).
    return untrack(() => follow(id, count))
  })

  function follow(id: string, count: number): (() => void) | undefined {
    if (id !== shownFor) {
      shownFor = id
      lastCount = count
      void refresh(false)
      return
    }
    if (count === lastCount) return
    const grew = count > lastCount
    lastCount = count
    if (list.length === 0 && !loading) {
      void refresh()
      return
    }
    if (!grew) return
    // Drop picks the playlist now has, and fill back up after a short pause
    // (adding several in a row fetches once).
    const have = new Set(playlist.paths)
    list = list.filter((s) => !have.has(s.track.path))
    const gen = generation
    const t = setTimeout(async () => {
      if (gen !== generation) return
      const more = await fetchPicks(SHOWN - list.length).catch(() => [])
      if (gen !== generation) return
      const seen = new Set(list.map((s) => s.track.path))
      list = [...list, ...more.filter((s) => !seen.has(s.track.path) && !have.has(s.track.path))].slice(0, SHOWN)
    }, 450)
    return () => clearTimeout(t)
  }

  function rowMenu(e: MouseEvent, s: Suggestion): void {
    openMenu(e, [
      { label: 'Add to this playlist', action: () => void add(s) },
      { label: 'Play', action: () => player.playPaths([s.track.path], 0, false) },
      ...queueItems([s.track.path], s.track.title, playlist.id, 'track'),
      {
        label: 'Not this one',
        action: () => {
          passed.add(s.track.path)
          list = list.filter((x) => x !== s)
        }
      }
    ])
  }

  const phone = bridge.platform === 'phone'
</script>

{#if playlist.paths.length > 0}
  <section class="suggest">
    <header class="suggest-head">
      <div>
        <h2>Recommended songs</h2>
        <p class="muted">Based on what's in this playlist</p>
      </div>
      <button class="pill" onclick={() => void refresh()} disabled={loading}><Icon name="refresh" size={15} /> Refresh</button>
    </header>

    {#if loading && list.length === 0}
      <p class="muted suggest-note">Finding songs…</p>
    {:else if list.length === 0}
      <p class="muted suggest-note">No more suggestions right now.</p>
    {:else}
      <ol class="suggest-list">
        {#each list as s (s.track.id)}
          <li class="suggest-row">
            <button
              class="suggest-main"
              onclick={phone ? () => player.playPaths([s.track.path], 0, false) : undefined}
              ondblclick={phone ? undefined : () => player.playPaths([s.track.path], 0, false)}
              oncontextmenu={(e) => rowMenu(e, s)}
              title={s.reason}
            >
              <span class="suggest-art"><Cover ids={[s.track.albumId]} size={96} /></span>
              <span class="suggest-title">
                <span class="suggest-name">{s.track.title}</span>
                <span class="suggest-sub">{[s.track.artist, s.track.album].filter(Boolean).join(' · ')}</span>
              </span>
              <span class="suggest-reason">{s.reason}</span>
              <span class="suggest-time">{s.track.duration ? clock(s.track.duration) : ''}</span>
            </button>
            <button class="pill suggest-add" onclick={() => void add(s)} aria-label="Add {s.track.title} to the playlist">Add</button>
          </li>
        {/each}
      </ol>
    {/if}
  </section>
{/if}

<style>
  .suggest {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 18px;
  }
  .suggest-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .suggest-head h2 {
    margin: 0;
    font-size: 20px;
  }
  .suggest-head p {
    margin: 2px 0 0;
    font-size: 13px;
  }
  .suggest-note {
    margin: 0;
  }
  .suggest-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .suggest-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .suggest-main {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr) minmax(0, 0.6fr) 3.6em;
    align-items: center;
    gap: 12px;
    padding: 6px 10px;
    text-align: left;
    cursor: default;
  }
  .suggest-art {
    width: 40px;
    height: 40px;
    border-radius: 6px;
    overflow: hidden;
  }
  .suggest-title {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .suggest-name,
  .suggest-sub,
  .suggest-reason {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .suggest-sub,
  .suggest-reason {
    font-size: 12px;
    opacity: 0.6;
  }
  .suggest-time {
    font-variant-numeric: tabular-nums;
    opacity: 0.6;
    text-align: right;
  }
  .suggest-add {
    flex: none;
    padding: 6px 14px;
  }
  @container (max-width: 560px) {
    .suggest-main {
      grid-template-columns: 40px minmax(0, 1fr) 3.4em;
      gap: 10px;
      padding: 6px 4px;
    }
    .suggest-reason {
      display: none;
    }
  }
</style>

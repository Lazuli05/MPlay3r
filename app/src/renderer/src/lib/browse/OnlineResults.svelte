<script lang="ts">
  import { online } from 'svelte/reactivity/window'
  import { browse } from '../state/browse.svelte'
  import { clock } from '../state/player.svelte'
  import { downloads } from '../state/downloads.svelte'
  import { trackLabel } from '@shared/online'
  import Icon from '../ui/Icon.svelte'
  import { tilt } from '../ui/tilt'

  type Api = NonNullable<typeof window.muq.online>
  type Album = Awaited<ReturnType<Api['search']>>[number]
  let { api, query }: { api: Api; query: string } = $props()
  let results = $state<Album[]>([])
  let selected = $state<Album>()
  let tracks = $state<Awaited<ReturnType<Api['tracks']>>>([])
  let message = $state('')
  let trackMessage = $state('')
  let retry = $state(0)
  let failed = $state(false)

  function errorText(error: unknown): string {
    return String(error).split('Error: ').at(-1) || 'Tagger unavailable.'
  }

  $effect(() => {
    const term = query
    void retry
    selected = undefined
    results = []
    failed = false
    if (!online.current) {
      message = 'You’re offline. Reconnect to see online releases.'
      return
    }
    message = 'Searching for releases…'
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const albums = await api.search(term)
        if (stale) return
        results = albums
        message = albums.length ? '' : 'No online releases found.'
      } catch (error) {
        if (stale) return
        failed = true
        message = errorText(error)
      }
    }, 500)
    return () => { stale = true; clearTimeout(timer) }
  })

  async function open(album: Album): Promise<void> {
    selected = album
    tracks = []
    trackMessage = 'Loading tracks…'
    try {
      const list = await api.tracks(album.id)
      if (selected?.id !== album.id) return
      tracks = list
      album.owned = list.filter(t => t.owned).length
      trackMessage = ''
    } catch (error) {
      if (selected?.id === album.id) trackMessage = errorText(error)
    }
  }

  async function download(album: Album, index?: number): Promise<void> {
    if (!await downloads.start(api, album, index)) return
    if (index == null) album.owned = album.track_count
    else album.owned++
    if (selected?.id === album.id) {
      tracks.forEach((t, i) => { if (index == null || index === i) t.owned = true })
    }
  }

  /** The album's status line: its own job, or a song download running inside it. */
  function albumStatus(album: Album): string | undefined {
    const job = downloads.get(album) ?? downloads.forRelease(album.id)[0]
    return downloads.label(job)
  }
</script>

{#snippet action(album: Album, index?: number)}
  {@const owned = index == null ? selected?.id === album.id && tracks.length > 0 && tracks.every(t => t.owned) : tracks[index].owned}
  {@const status = owned ? 'In library' : downloads.label(downloads.get(album, index))}
  {@const label = index == null ? 'Download album ' + album.title : 'Download ' + tracks[index].title}
  <button class="card-play" aria-label={label} title={status || label}
    disabled={owned || downloads.busy(album, index)} onclick={() => download(album, index)}>
    <Icon name="download" size={20} />
  </button>
{/snippet}

{#if message}
  <div class="muted" role="status">{message}
    {#if failed}<button class="pill" onclick={() => retry++}>Retry</button>{/if}
  </div>
{:else if selected}
  {@const album = selected}
  <div class="heading">
    <button class="pill" onclick={() => selected = undefined}><Icon name="chevronLeft" size={16} /> Releases</button>
    <strong>{album.title} · {album.artist}</strong>
    <span class="status" role="status">{albumStatus(album) ?? (album.owned ? album.owned + ' in library' : 'Full album')}</span>
    {@render action(album)}
  </div>
  {#if trackMessage}<div class="muted" role="status">{trackMessage}</div>{/if}
  <div>
    {#each tracks as track, index}
      {@const live = track.owned ? undefined : downloads.track(album.id, index)}
      {@const job = downloads.get(album, index)}
      <div class="track-row" class:live>
        <span class="muted">{track.disc > 1 ? track.disc + '.' : ''}{track.number}</span>
        <span>{track.title}</span>
        <span class="status" role="status">{track.owned ? 'In library' : live ? trackLabel(live.progress, live.phase) : job?.state === 'error' ? job.error : clock(track.duration)}</span>
        {@render action(album, index)}
        {#if live}
          <span class="track-bar {live.progress.state}" style:--pct="{live.progress.state === 'downloading' ? live.progress.pct : ['queued', 'failed'].includes(live.progress.state) ? 0 : 100}%"></span>
        {/if}
      </div>
    {/each}
  </div>
{:else}
  <div class="releases" style:--size="{browse.cardSize}px">
    {#each results as album (album.id)}
      <div class="card">
        <button class="card-main" onclick={() => open(album)} title={'View tracks on ' + album.title}>
          <div class="card-art" use:tilt>
            <Icon name="albums" size={42} />
            {#if album.cover_url}
              <img class="cover" alt="" src={album.cover_url} loading="lazy" referrerpolicy="no-referrer"
                onerror={(event) => (event.currentTarget as HTMLImageElement).hidden = true} />
            {/if}
          </div>
          <span class="card-title">{album.title}</span>
          <span class="card-sub">{[album.artist, album.year, album.track_count && album.track_count + ' tracks'].filter(Boolean).join(' · ')}</span>
        </button>
        {@render action(album)}
        {#if album.owned || albumStatus(album)}
          <div class="status" role="status" title={albumStatus(album)}>{albumStatus(album) ?? album.owned + ' in library'}</div>
        {/if}
        {#if downloads.forRelease(album.id).length}
          <div class="card-bar" style:--pct="{downloads.percent(album.id)}%"></div>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .releases {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(var(--size), 100%), 1fr));
    gap: 26px 20px;
  }
  .card { position: relative; min-width: 0; container-type: inline-size; }
  .card-main { display: grid; grid-template-columns: 100%; text-align: left; width: 100%; gap: 3px; cursor: pointer; padding: 0; }
  .card-art {
    display: grid; position: relative; place-items: center; aspect-ratio: 1; margin-bottom: 8px;
    background: color-mix(in srgb, var(--ink) 8%, transparent); border-radius: 12px; color: var(--ink-2);
  }
  img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
  .card-title, .card-sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card-play { display: grid; place-items: center; cursor: pointer; flex: none; border-radius: 50%; background: var(--accent); color: var(--bg); }
  .card .card-play { position: absolute; top: calc(100cqw - 54px); right: 10px; }
  .card-play:disabled { opacity: .6; cursor: default; }
  .track-row, .heading { display: flex; align-items: center; gap: 12px; padding: 5px 8px; border-radius: 8px; }
  .track-row { position: relative; overflow: hidden; }
  /* A song's progress fills its row from the left: accent while downloading, softer while tagging. */
  .track-bar {
    position: absolute; left: 0; bottom: 0; height: 2px; width: var(--pct);
    background: var(--accent); transition: width .4s ease; pointer-events: none;
  }
  .track-bar.downloaded, .track-bar.tagging { background: color-mix(in srgb, var(--accent) 45%, transparent); animation: pulse 1.2s ease-in-out infinite alternate; }
  .track-bar.tagged { opacity: .5; }
  .track-row.live .status { color: var(--ink); font-variant-numeric: tabular-nums; }
  .card-bar {
    position: absolute; left: 0; right: 0; top: calc(100cqw + 1px); height: 3px; border-radius: 2px;
    background: color-mix(in srgb, var(--ink) 12%, transparent); overflow: hidden;
  }
  .card-bar::after { content: ''; display: block; height: 100%; width: var(--pct); background: var(--accent); transition: width .4s ease; }
  @keyframes pulse { from { opacity: .5 } to { opacity: 1 } }
  .track-row .card-play { width: 32px; height: 32px; }
  .track-row .muted { width: 32px; text-align: right; }
  .status { color: var(--ink-2); margin-left: auto; font-size: 12px; overflow-wrap: anywhere; }
  .card .status {
    position: absolute; top: 8px; left: 8px; max-width: calc(100% - 16px);
    max-height: calc(100cqw - 68px); overflow: auto; padding: 4px 8px;
    border-radius: 8px; background: rgb(0 0 0 / 76%); color: white;
  }
</style>

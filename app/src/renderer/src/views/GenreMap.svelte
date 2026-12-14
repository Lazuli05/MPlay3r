<script lang="ts">
  import { onMount } from 'svelte'
  import { musicMap, type Entry, type Layer, type MapTrack } from '@shared/dj/map'
  import { displayTag } from '@shared/dj/genres'
  import { bridge } from '../lib/engine/bridge'
  import { library } from '../lib/state/library.svelte'
  import { player } from '../lib/state/player.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Page from './Page.svelte'
  import Cover from '../lib/browse/Cover.svelte'
  import SoundChart from './SoundChart.svelte'

  let { back }: { back: () => void } = $props()
  const layers: Layer[] = ['Albums', 'Songs', 'Genres']
  let rows = $state.raw<MapTrack[]>([])
  let data = $derived(musicMap(rows))
  let layer = $state<Layer>('Albums')
  let selected = $state.raw<Entry | null>(null)
  let current = $state.raw<Entry | null>(null)
  let expanded = $state(false)
  let loading = $state(true)
  let error = $state('')
  let labels = $state(true)
  let limit = $state(100)
  let chart = $state<SoundChart>()
  let list = $state<HTMLDivElement>()
  let mapped = $derived(data.Songs.filter(e => e.point).length)
  let byGenre = $derived(new Map(data.Genres.map(e => [e.id, e])))
  let byAlbum = $derived(new Map(data.Albums.map(e => [e.id, e])))
  let bySong = $derived(new Map(data.Songs.map(e => [e.id, e])))
  const track = (t: MapTrack) => library.trackByPath.get(t.path)
  const album = (t: MapTrack) => library.albumById.get(t.albumId)
  const count = (n: number) => n.toLocaleString() + (n === 1 ? ' song' : ' songs')
  function name(e: Entry) {
    if (e.layer === 'Genres') return displayTag(e.id)
    const row = e.tracks[0]
    return e.layer === 'Albums' ? album(row)?.title ?? 'Unknown album' : track(row)?.title ?? row.path
  }
  function artist(e: Entry) {
    if (e.layer === 'Genres') return ''
    return (e.layer === 'Albums' ? album(e.tracks[0])?.artist : track(e.tracks[0])?.artist) || 'Unknown artist'
  }
  function summary(e: Entry) {
    if (e.layer === 'Genres') return count(e.tracks.length) + ' · ' + e.mapped + ' mapped'
    return artist(e) + ' · ' + (e.layer === 'Albums' ? count(e.tracks.length) : album(e.tracks[0])?.title ?? '')
  }
  function genres(e: Entry) {
    const counts = new Map<string, number>()
    for (const row of e.tracks) for (const tag of row.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    return [...counts.keys()].sort((a,b) => counts.get(b)! - counts.get(a)!)
  }
  let details = $derived.by(() => {
    if (!selected) return []
    if (selected.layer !== 'Albums') return selected.tracks
    const order = album(selected.tracks[0])?.trackIds ?? []
    return [...selected.tracks].sort((a,b) => order.indexOf(track(a)?.id ?? '') - order.indexOf(track(b)?.id ?? ''))
  })
  function resetList() {
    limit = 100
    if (list) list.scrollTop = 0
  }
  function select(e: Entry | null, locate = false) {
    selected = e
    current = null
    expanded = false
    resetList()
    if (locate && e?.point) chart?.reveal(e.point)
  }
  function change(next: Layer) {
    if (next === 'Genres') selected = null
    layer = next
    current = null
    expanded = false
    resetList()
  }
  async function load() {
    loading = true
    error = ''
    try {
      rows = await bridge.dj.genreMap()
      select(null)
      chart?.reset()
    } catch { error = 'Could not read DJ analysis. Try refreshing.' }
    finally { loading = false }
  }
  onMount(() => { void load() })
</script>

<Page id="genre-map">
  <div class="atlas">
    <header>
      <button class="pill" onclick={back}><Icon name="chevronLeft" size={16}/> Settings</button>
      <div class="tabs" role="tablist" aria-label="Music visualizer">
        {#each layers as option}
          <button class="pill tab" class:on={layer === option} role="tab" aria-selected={layer === option}
            onclick={() => change(option)}>{option === 'Genres' ? 'Songs per genre' : option}</button>
        {/each}
      </div>
      <div class="tools">
        {#if layer !== 'Genres'}
          <button class="pill" class:on={labels} aria-pressed={labels} onclick={() => labels = !labels}>Genre labels</button>
        {/if}
        <button class="pill" disabled={loading} onclick={load} title="Refresh analysis" aria-label="Refresh analysis"><Icon name="refresh" size={16}/></button>
      </div>
    </header>
    {#if error || !rows.length}
      <div class="empty">{error || (loading ? 'Reading DJ analysis…' : 'Add music in Settings to map your library.')}</div>
    {:else}
      {#if layer === 'Genres'}
        <div class="counts">
          {#if selected}
            <button class="pill" onclick={() => select(null)}><Icon name="chevronLeft" size={16}/> All genres</button>
            <h2>{name(selected)} <small>{count(details.length)}</small></h2>
            {@render songs()}
          {:else}
            <h2>{data.Genres.length} genres <small>{count(rows.filter(t => t.tags.length).length)} tagged</small></h2>
            {#each data.Genres as e}
              <button class="bar" onclick={() => select(e)}>
                <span>{name(e)}</span>
                <span class="rail"><i style:width={100 * e.tracks.length/data.Genres[0].tracks.length + '%'}></i></span>
                <b>{e.tracks.length.toLocaleString()}</b><Icon name="chevronRight" size={14}/>
              </button>
            {/each}
          {/if}
        </div>
      {:else if !mapped}
        <div class="empty">Run DJ analysis in Settings to place songs on the map.</div>
      {:else}
        <SoundChart bind:this={chart} {data} {layer} {labels} {current} {name} {summary} {selected} {select} hover={e => current = e}/>
        {#if selected}
          <div class="selection">
            <div class="surface panel">
              <div class="identity">
                {#if selected.layer !== 'Genres'}
                  <div class="art"><Cover ids={[selected.tracks[0].albumId]} size={160}/></div>
                {/if}
                <button class="title" onclick={() => expanded = !expanded} aria-expanded={expanded}>
                  <strong>{name(selected)}</strong><small>{summary(selected)}</small>
                </button>
                {#if selected.layer === 'Songs'}
                  <button class="pill" title="Play" onclick={() => player.playPaths([selected!.id])}><Icon name="play" size={15}/></button>
                {/if}
                <button class="dismiss" aria-label="Clear selection" onclick={() => select(null)}><Icon name="close" size={17}/></button>
              </div>
              <div class="actions">
                {#if selected.layer === 'Songs'}
                  <button class="pill" onclick={() => { const a=byAlbum.get(selected!.tracks[0].albumId)!; change('Albums'); select(a,true) }}>Show album</button>
                {:else}
                  <button class="pill" onclick={() => expanded = !expanded}>{expanded ? 'Hide songs' : 'Show songs'}</button>
                {/if}
                {#each genres(selected).slice(0,selected.layer === 'Genres' ? 0 : 3) as tag}
                  <button class="pill" onclick={() => select(byGenre.get(tag)!,true)}>{displayTag(tag)}</button>
                {/each}
              </div>
              {#if expanded}{@render songs()}{/if}
            </div>
          </div>
        {/if}
      {/if}
    {/if}
  </div>
</Page>

{#snippet songs()}
  <div class="songs" bind:this={list}>
    {#each details.slice(0,limit) as t}
      <div class="song">
        <button class="play" title={'Play ' + track(t)?.title} onclick={() => player.playPaths([t.path])}><Icon name="play" size={14}/></button>
        <button class="title" onclick={() => { change('Songs'); select(bySong.get(t.path)!,true) }}>
          {track(t)?.title ?? t.path}<small>{track(t)?.artist ?? 'Unknown artist'}{!t.sound ? ' · Unmapped' : ''}</small>
        </button>
      </div>
    {/each}
    {#if details.length > limit}<button class="pill" onclick={() => limit += 100}>Show more</button>{/if}
  </div>
{/snippet}

<style>
  :global(.page.page-genre-map) { overflow:hidden; scrollbar-gutter:auto; user-select:none }
  .atlas { position:relative; flex:1; min-height:0; display:flex; flex-direction:column; container-type:inline-size }
  header,.tabs,.tools,.identity,.actions,.song { display:flex; align-items:center; gap:6px }
  header { flex-wrap:wrap; gap:10px; z-index:3 }
  .tools { margin-left:auto }
  .empty { margin:auto; color:var(--ink-2) }
  button { cursor:pointer }
  button:focus-visible { outline:2px solid var(--accent) }
  .counts { width:min(100%,980px); margin:20px auto 0; overflow:auto; scrollbar-width:thin; padding-inline:6px 16px }
  h2 { margin:16px 0 }
  h2 small { margin-left:8px }
  .bar { display:grid; grid-template-columns:minmax(110px,26%) 1fr 54px 18px; align-items:center; gap:12px; width:100%; text-align:left; padding:12px; border-radius:12px; font-weight:650 }
  .bar b { text-align:right; font-variant-numeric:tabular-nums }
  .rail { border-radius:8px; background:color-mix(in srgb,var(--ink) 10%,transparent) }
  i { display:block; height:10px; border-radius:inherit; min-width:2px; background:var(--accent) }
  .bar:hover,.song:hover,.dismiss:hover { background:color-mix(in srgb,var(--ink) 10%,transparent) }
  .selection { position:absolute; bottom:0; left:0; width:min(430px,100%); z-index:2; max-height:76%; display:flex }
  .panel { width:100%; min-height:0; padding:15px }
  .identity { gap:10px }
  .art { width:44px; flex:none; overflow:hidden; border-radius:8px }
  .actions { overflow:auto; scrollbar-width:thin }
  .actions .pill { padding:6px 10px; font-size:12px }
  .dismiss,.play { border-radius:50%; display:grid; place-items:center; width:32px; height:32px; flex:none }
  .songs { overflow:auto; scrollbar-width:thin }
  .song { border-radius:12px; padding:6px }
  .title { min-width:0; flex:1; text-align:left; font-weight:600 }
  .title, .title>* { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
  small { color:var(--ink-2); font-size:13px; font-weight:500 }
  @container (max-width:660px) {
    header { gap:6px }
    header .pill { font-size:12px; padding:7px 10px }
    .tabs { flex-wrap:wrap }
  }
</style>

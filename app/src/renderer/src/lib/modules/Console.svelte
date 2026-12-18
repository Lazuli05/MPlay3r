<script lang="ts">
  // The control bar. Its inner arrangement comes from the theme too.
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { theme } from '../themes/theme.svelte'
  import type { ResponsiveGrid } from '../themes/types'
  import Layout from '../ui/Layout.svelte'
  import Icon from '../ui/Icon.svelte'
  import Progress from './console/Progress.svelte'
  import Transport from './console/Transport.svelte'
  import VolumeKnob from './console/VolumeKnob.svelte'
  import BeatMeter from './console/BeatMeter.svelte'
  import { library } from '../state/library.svelte'
  import { browse } from '../state/browse.svelte'
  import { openCurrentTrackMenu } from '../browse/trackMenu'

  /** Another arrangement than the theme's main console (the side panel uses this). */
  let { grid }: { grid?: ResponsiveGrid } = $props()

  const cover = $derived(player.meta?.cover ?? null)

  // The last known format, kept while the next song is still opening.
  let shownQuality = $state('')
  $effect(() => {
    if (player.quality) shownQuality = player.quality
    else if (!player.hasTrack) shownQuality = ''
  })

  const inBrowser = $derived(settings.view === 'albums' || settings.view === 'playlists')
  const artLabel = $derived(
    settings.view === 'now-playing'
      ? 'Open the album'
      : inBrowser && browse.detail
        ? 'Show all albums'
        : 'Show Now Playing'
  )

  /** Cycles: Now Playing → current track's album → album list → Now Playing. */
  function artClick(): void {
    if (settings.view === 'now-playing') {
      const albumId = player.status.path ? library.trackByPath.get(player.status.path)?.albumId : undefined
      browse.show('albums')
      if (albumId) browse.open({ kind: 'album', id: albumId })
      settings.view = 'albums'
      return
    }
    if (inBrowser && browse.detail) {
      browse.show('albums')
      settings.view = 'albums'
      return
    }
    settings.view = 'now-playing'
  }
  /** Meters in the bar (they can show above the visualizer instead). */
  const showBeat = $derived(settings.showBeat && theme.beatInBar)
</script>

{#snippet art()}
  <button
    class="console-art"
    onclick={artClick}
    oncontextmenu={openCurrentTrackMenu}
    aria-label={artLabel}
    title={player.meta ? `${player.meta.title}${player.meta.artist ? ' — ' + player.meta.artist : ''}` : 'Now Playing'}
  >
    {#if cover}<img src={cover} alt="" draggable="false" />{:else}<Icon name="note" size={24} />{/if}
  </button>
{/snippet}
{#snippet progress()}<Progress />{/snippet}
{#snippet transport()}<Transport />{/snippet}
{#snippet volume()}<VolumeKnob />{/snippet}
{#snippet beatL()}<BeatMeter side="left" />{/snippet}
{#snippet beatR()}<BeatMeter side="right" />{/snippet}
{#snippet beatBoth()}<BeatMeter side="both" />{/snippet}
{#snippet info()}
  <button type="button" class="console-info" onclick={artClick} oncontextmenu={openCurrentTrackMenu} aria-label={artLabel}>
    {#if player.meta}
      <span class="ci-title" title={player.meta.title}>{player.meta.title}</span>
      {#if player.meta.artist}<span class="ci-line" title={player.meta.artist}>{player.meta.artist}</span>{/if}
      {#if player.meta.album}<span class="ci-line ci-album" title={player.meta.album}>{player.meta.album}</span>{/if}
    {:else}
      <span class="ci-title">Nothing playing</span>
    {/if}
  </button>
{/snippet}

<!-- Grouped sides, so the middle (time bar and buttons) stays centred. -->
{#snippet left()}
  <div class="c-side c-left">
    <div class="c-art">{@render art()}</div>
    {@render info()}
  </div>
{/snippet}
{#snippet right()}
  <div class="c-side c-right">
    <div class="c-vol">
      {@render volume()}
      <!-- Always takes its space: between songs the format is briefly unknown, and
           the badge dropping out would make the whole bar shrink for a moment. -->
      <span class="quality" class:quality-idle={!player.hasTrack || !shownQuality}>{shownQuality || 'FLAC'}</span>
    </div>
  </div>
{/snippet}

<div class="m-console">
  <Layout
    grid={grid ?? theme.consoleGrid}
    slots={{
      art,
      info,
      left,
      right,
      progress,
      transport,
      volume,
      'beat-l': showBeat && settings.beatKick ? beatL : undefined,
      'beat-r': showBeat && settings.beatSnare ? beatR : undefined,
      beat: showBeat ? beatBoth : undefined
    }}
  />
</div>

<style>
  .m-console {
    width: 100%;
    align-self: end;
  }
  .console-art {
    padding: 0;
    width: 100%;
    aspect-ratio: 1;
    overflow: hidden;
    display: grid;
    place-items: center;
    cursor: pointer;
    align-self: center;
  }
  .c-side {
    display: flex;
    align-items: center;
    gap: 16px;
    min-width: 0;
    height: 100%;
  }
  .c-art {
    flex: 0 0 76px;
    display: flex;
  }
  .c-right {
    justify-content: flex-end;
  }
  /* The knob with the audio format under it. */
  .c-vol {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .c-vol > :global(.quality) {
    margin: 0 !important;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .console-info {
    flex: 1 1 auto;
    min-width: 0;
    align-self: center;
    display: flex;
    flex-direction: column;
    gap: 2px;
    line-height: 1.25;
    text-align: left;
    cursor: pointer;
  }
  .console-info > span {
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ci-title {
    font-weight: 700;
    font-size: var(--fs-body);
    color: var(--ink);
  }
  .ci-line {
    font-size: var(--fs-body);
    color: var(--ink-2);
  }
  .ci-album {
    color: var(--ink-3);
  }
  .console-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .quality-idle {
    visibility: hidden;
  }
</style>

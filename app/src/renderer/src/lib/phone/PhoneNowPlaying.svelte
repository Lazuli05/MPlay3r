<script lang="ts">
  // Now Playing on a phone: the cover on top, the song and its controls under
  // it, then lyrics, queue and visualizer side by side in a strip swiped on
  // its own (swiping anywhere else changes page).
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { library } from '../state/library.svelte'
  import { browse } from '../state/browse.svelte'
  import CoverArt from '../modules/CoverArt.svelte'
  import Lyrics from '../modules/Lyrics.svelte'
  import Queue from '../modules/Queue.svelte'
  import Visualizer from '../modules/Visualizer.svelte'
  import Progress from '../modules/console/Progress.svelte'
  import Transport from '../modules/console/Transport.svelte'
  import BeatMeter from '../modules/console/BeatMeter.svelte'
  import { pager } from './swipe'

  const PANELS = [
    { id: 'lyrics', label: 'Lyrics' },
    { id: 'queue', label: 'Queue' },
    { id: 'visualizer', label: 'Visualizer' }
  ] as const

  const meta = $derived(player.meta)
  const quality = $derived(player.quality)
  const hasLyrics = $derived(!!(meta?.syncedLyrics || meta?.plainLyrics))

  function setPanel(i: number): void {
    settings.phonePanel = i
  }

  /** The title opens the album. */
  function openAlbum(): void {
    const albumId = player.status.path ? library.trackByPath.get(player.status.path)?.albumId : undefined
    if (!albumId) return
    settings.view = 'albums'
    setTimeout(() => browse.open({ kind: 'album', id: albumId }))
  }
</script>

<div class="phone-np">
  <div class="np-cover"><CoverArt /></div>

  <div class="np-song">
    {#if meta}
      <button class="np-title" onclick={openAlbum}>{meta.title}</button>
      <div class="np-artist">{[meta.artist, meta.album].filter(Boolean).join(' — ')}</div>
    {:else}
      <div class="np-title idle">Nothing playing</div>
      <div class="np-artist">Swipe right for your albums</div>
    {/if}
  </div>

  <div class="np-progress" data-own-swipe="progress"><Progress /></div>
  {#if quality}<div class="np-quality">{quality}</div>{/if}

  <div class="np-transport">
    {#if settings.showBeat}<BeatMeter side="left" segments={6} />{/if}
    <Transport />
    {#if settings.showBeat}<BeatMeter side="right" segments={6} />{/if}
  </div>

  <div class="np-tabs" role="tablist">
    {#each PANELS as p, i (p.id)}
      <button
        role="tab"
        class="np-tab"
        class:on={settings.phonePanel === i}
        aria-selected={settings.phonePanel === i}
        onclick={() => setPanel(i)}
      >{p.label}{#if p.id === 'lyrics' && meta && !hasLyrics}<span class="none"> · none</span>{/if}</button>
    {/each}
  </div>

  <div
    class="np-panels surface"
    data-own-swipe="panel"
    use:pager={{ name: 'panel', count: PANELS.length, index: settings.phonePanel, onChange: setPanel }}
  >
    <div class="np-track">
      <section class="np-panel" aria-label="Lyrics">
        {#if hasLyrics}<Lyrics />{:else}<p class="np-empty">{meta ? 'No lyrics for this song.' : 'Lyrics show here while a song plays.'}</p>{/if}
      </section>
      <section class="np-panel" aria-label="Queue"><Queue compact /></section>
      <section class="np-panel np-viz" aria-label="Visualizer">
        {#if settings.phonePanel === 2}<Visualizer />{/if}
      </section>
    </div>
  </div>
</div>

<style>
  .phone-np {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding: 4px 20px 10px;
    gap: 8px;
    min-height: 0;
  }
  .np-cover {
    flex: none;
    align-self: center;
    width: min(100%, 33svh);
    aspect-ratio: 1;
  }
  .np-cover :global(.m-cover),
  .np-cover :global(.cover-stack),
  .np-cover :global(.cover-frame) {
    width: 100%;
    height: 100%;
  }
  .np-song {
    flex: none;
    text-align: center;
    min-width: 0;
    margin-top: 6px;
  }
  .np-title {
    display: block;
    width: 100%;
    font: inherit;
    font-family: var(--font-display);
    font-size: 20px;
    font-weight: 700;
    line-height: 1.2;
    color: inherit;
    background: none;
    border: none;
    padding: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .np-artist {
    font-size: 14px;
    opacity: 0.75;
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .np-progress {
    flex: none;
    font-size: 12px;
  }
  .np-quality {
    flex: none;
    align-self: center;
    margin-top: -6px;
    font-size: 11px;
    letter-spacing: 0.04em;
    opacity: 0.6;
  }
  .np-transport {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  .np-tabs {
    flex: none;
    display: flex;
    justify-content: center;
    gap: 4px;
    margin-top: 2px;
  }
  .np-tab {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    color: inherit;
    opacity: 0.55;
    background: none;
    border: none;
    padding: 6px 12px;
    border-radius: 99px;
    transition: opacity 0.2s, background 0.2s;
  }
  .np-tab.on {
    opacity: 1;
    background: rgba(255, 255, 255, 0.14);
  }
  .np-tab .none {
    font-weight: 400;
    opacity: 0.7;
  }
  .np-panels {
    flex: 1 1 0;
    min-height: 140px;
    overflow: hidden;
    border-radius: 18px;
    touch-action: pan-y;
  }
  .np-track {
    display: flex;
    height: 100%;
    will-change: transform;
  }
  .np-panel {
    flex: 0 0 100%;
    height: 100%;
    min-width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .np-panel > :global(*) {
    flex: 1 1 auto;
    min-height: 0;
  }
  .np-empty {
    margin: auto;
    flex: none !important;
    opacity: 0.6;
    font-size: 14px;
    padding: 0 24px;
    text-align: center;
  }
</style>

<script lang="ts">
  import { player } from '../lib/state/player.svelte'
  import { settings, DEFAULTS } from '../lib/state/settings.svelte'
  import { THEMES } from '../lib/themes'
  import { theme } from '../lib/themes/theme.svelte'
  import { VISUALIZERS, VIZ_ORDER } from '../lib/modules/viz/visualizers'
  import { bridge } from '../lib/engine/bridge'
  import { library } from '../lib/state/library.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Page from './Page.svelte'

  const scanned = $derived(library.snap.scannedAt ? new Date(library.snap.scannedAt).toLocaleString() : null)

  function useThemeDefaults(): void {
    settings.visualizer = null
  }

  const out = $derived(player.status.output)
  /** The last colour picked, so turning the option back on restores it. */
  let lastColor = $state(settings.bgColor || '#2a3350')
  function setSolid(on: boolean): void {
    settings.bgColor = on ? lastColor : ''
  }
  function pick(e: Event): void {
    lastColor = (e.currentTarget as HTMLInputElement).value
    settings.bgColor = lastColor
  }

  function resetLook(): void {
    for (const k of ['reflection', 'glassTint', 'glassBlur', 'backdropBlur', 'albumColors', 'bgColor', 'coverTilt'] as const) {
      ;(settings as unknown as Record<string, unknown>)[k] = DEFAULTS[k]
    }
  }
</script>

<Page id="settings">
  <header class="page-head"><h1>Settings</h1></header>

  <div class="settings-grid">
    <section class="surface panel">
      <h2>Theme</h2>
      <div class="theme-cards">
        {#each THEMES as t (t.id)}
          <button
            class="theme-card theme-card-{t.id}"
            class:selected={settings.theme === t.id}
            aria-pressed={settings.theme === t.id}
            onclick={() => (settings.theme = t.id)}
          >
            <span class="theme-swatch" aria-hidden="true"></span>
            <span class="theme-name">{t.name}</span>
            <span class="theme-desc">{t.description}</span>
          </button>
        {/each}
      </div>
    </section>

    <section class="surface panel">
      <h2>Appearance</h2>
      <label class="slider">
        <span>Album art reflection</span>
        <input type="range" min="0" max="0.6" step="0.02" bind:value={settings.reflection} />
        <output>{settings.reflection === 0 ? 'Off' : Math.round((settings.reflection / 0.6) * 100) + '%'}</output>
      </label>
      {#if settings.theme === 'glass'}
        <label class="slider">
          <span>Glass opacity</span>
          <input type="range" min="0" max="2.5" step="0.05" bind:value={settings.glassTint} />
          <output>{Math.round(settings.glassTint * 100)}%</output>
        </label>
        <label class="slider">
          <span>Glass frost</span>
          <input type="range" min="0" max="60" step="1" bind:value={settings.glassBlur} />
          <output>{settings.glassBlur === 0 ? 'Clear' : settings.glassBlur + ' px'}</output>
        </label>
      {/if}
      <label class="slider">
        <span>Background blur</span>
        <input type="range" min="20" max="160" step="2" bind:value={settings.backdropBlur} />
        <output>{settings.backdropBlur} px</output>
      </label>
      <label class="toggle"><input type="checkbox" bind:checked={settings.albumColors} disabled={!!settings.bgColor} /> <span>Colours from the album art</span></label>
      <div class="color-row">
        <label class="toggle"><input type="checkbox" checked={!!settings.bgColor} onchange={(e) => setSolid(e.currentTarget.checked)} /> <span>Solid background colour</span></label>
        {#if settings.bgColor}
          <input class="swatch" type="color" value={settings.bgColor} oninput={pick} aria-label="Background colour" title="Pick a colour" />
        {/if}
      </div>
      <label class="toggle"><input type="checkbox" bind:checked={settings.coverTilt} /> <span>Covers tilt toward the mouse</span></label>
      <button class="link-button" onclick={resetLook}>Reset appearance</button>
    </section>

    <section class="surface panel">
      <h2>Now Playing</h2>
      <p class="muted small">These are also on the right edge of the Now Playing page.</p>
      <label class="toggle"><input type="checkbox" bind:checked={settings.showCover} /> <span>Album art</span></label>
      <label class="toggle"><input type="checkbox" bind:checked={settings.showQueue} /> <span>Queue</span></label>
      <label class="toggle"><input type="checkbox" bind:checked={settings.showLyrics} /> <span>Lyrics (when the song has them)</span></label>
      <label class="toggle"><input type="checkbox" bind:checked={settings.showVisualizer} /> <span>Visualizer</span></label>
      <label class="toggle"><input type="checkbox" bind:checked={settings.showBeat} /> <span>Beat meter</span></label>

      <h3>Visualizer style</h3>
      <div class="choice-row">
        {#each VIZ_ORDER as v (v)}
          <button class="pill" class:on={theme.visualizer === v} onclick={() => (settings.visualizer = v)}>{VISUALIZERS[v].name}</button>
        {/each}
      </div>
      {#if theme.visualizer === 'bars'}
        <label class="slider">
          <span>Number of bars</span>
          <input type="range" min="12" max="96" step="2" bind:value={settings.vizBars} />
          <output>{settings.vizBars}</output>
        </label>
      {/if}

      <h3>Beat meter</h3>
      <div class="choice-row">
        <button class="pill" class:on={settings.beatPlace === 'bar'} onclick={() => (settings.beatPlace = 'bar')}>In the control bar</button>
        <button class="pill" class:on={settings.beatPlace === 'above'} onclick={() => (settings.beatPlace = 'above')}>Under the cover</button>
        <button class="pill" class:on={settings.beatPlace === 'centre'} onclick={() => (settings.beatPlace = 'centre')}>Centred</button>
      </div>
      <label class="toggle"><input type="checkbox" bind:checked={settings.beatKick} /> <span>Kick</span></label>
      <label class="toggle"><input type="checkbox" bind:checked={settings.beatSnare} /> <span>Snare</span></label>

      <button class="link-button" onclick={useThemeDefaults} disabled={settings.visualizer === null}>
        Use the theme's own visualizer
      </button>
    </section>

    <section class="surface panel">
      <h2>Library</h2>
      {#if library.snap.folders.length === 0}
        <p class="muted">No music folders yet.</p>
      {:else}
        <ul class="folders">
          {#each library.snap.folders as f (f)}
            <li>
              <Icon name="folder" size={16} />
              <span class="folder-path" title={f}>{f}</span>
              <button class="pill icon-pill" onclick={() => library.removeFolder(f)} aria-label="Remove {f}" title="Remove from library"><Icon name="close" size={14} /></button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="choice-row">
        <button class="pill" onclick={() => library.addFolder()}><Icon name="plus" size={15} /> Add folder</button>
        <button class="pill" onclick={() => library.rescan()} disabled={library.progress.running || library.snap.folders.length === 0}>
          <Icon name="refresh" size={15} /> {library.progress.running ? "Scanning…" : "Rescan"}
        </button>
      </div>
      <p class="muted small">
        {#if library.progress.running}
          Reading {library.progress.done} of {library.progress.total || "…"} files
        {:else}
          {library.snap.albums.length} albums · {library.snap.tracks.length} songs{scanned ? ` · checked ${scanned}` : ""}
        {/if}
      </p>
    </section>

    <section class="surface panel">
      <h2>Audio</h2>
      {#if bridge.demo}
        <p class="muted">Design preview: the audio engine isn't running here, so these values are made up.</p>
      {:else if player.info && !player.info.available}
        <p class="warn">Audio engine not loaded: {player.info.loadError}</p>
      {/if}
      <dl class="facts">
        <dt>Engine</dt><dd>{player.info?.version ?? '—'}</dd>
        <dt>Device</dt><dd>{out?.device ?? '—'}</dd>
        <dt>Output</dt><dd>{out ? `${out.sampleRate / 1000} kHz · ${out.sampleFormat} · ${out.channels} ch` : '—'}</dd>
        <dt>Mode</dt><dd>{out ? (out.exclusive ? 'Exclusive (bit-perfect)' : 'Shared') : '—'}</dd>
      </dl>
    </section>
  </div>
</Page>

<style>
  .color-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  /* The swatch opens the colour picker. */
  .swatch {
    width: 34px;
    height: 24px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.5);
    border-radius: 8px;
    background: none;
    cursor: pointer;
  }
  .swatch::-webkit-color-swatch-wrapper {
    padding: 0;
  }
  .swatch::-webkit-color-swatch {
    border: none;
    border-radius: 7px;
  }
</style>

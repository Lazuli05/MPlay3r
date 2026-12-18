<script lang="ts">
  import { player } from '../lib/state/player.svelte'
  import { settings, DEFAULTS } from '../lib/state/settings.svelte'
  import { theme } from '../lib/themes/theme.svelte'
  import { VISUALIZERS, VIZ_ORDER } from '../lib/modules/viz/visualizers'
  import { bridge } from '../lib/engine/bridge'
  import { dj } from '../lib/state/dj.svelte'
  import { library } from '../lib/state/library.svelte'
  import type { DjGenreMode, DjNoRepeatHours } from '@shared/dj'
  import Icon from '../lib/ui/Icon.svelte'
  import Page from './Page.svelte'
  import GenreMap from './GenreMap.svelte'
  let showMap = $state(false)
  import RemoteLibraries from '../lib/settings/RemoteLibraries.svelte'
  import DjTuning from '../lib/settings/DjTuning.svelte'
  import { ask } from '../lib/ui/Confirm.svelte'
  import { APP_VERSION } from '../lib/version'
  import { PHONE_FOLDER } from '../lib/engine/mobile'

  const phone = bridge.platform === 'phone'

  const scanned = $derived(library.snap.scannedAt ? new Date(library.snap.scannedAt).toLocaleString() : null)
  const djPct = $derived(dj.status && dj.status.total > 0 ? Math.min(100, Math.round((dj.status.analysed / dj.status.total) * 100)) : 0)
  let showFailed = $state(false)

  const NO_REPEAT_OPTIONS: Array<{ hours: DjNoRepeatHours; label: string }> = [
    { hours: 1, label: '1 h' },
    { hours: 6, label: '6 h' },
    { hours: 24, label: '24 h' },
    { hours: 72, label: '3 days' }
  ]
  const GENRE_OPTIONS: Array<{ mode: DjGenreMode; label: string }> = [
    { mode: 'loose', label: 'Loose' },
    { mode: 'normal', label: 'Normal' },
    { mode: 'strict', label: 'Strict' }
  ]

  async function confirmReanalyse(): Promise<void> {
    const ok = await ask({
      title: 'Re-analyse the whole library?',
      message: 'This clears the cached audio features and analyses every song again in the background.',
      confirm: 'Re-analyse'
    })
    if (ok) void dj.reanalyse(true)
  }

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
    for (const k of ['reflection', 'glassTint', 'glassBlur', 'reducedTransparency', 'backdropBlur', 'albumColors', 'bgColor', 'coverTilt'] as const) {
      ;(settings as unknown as Record<string, unknown>)[k] = DEFAULTS[k]
    }
  }
</script>

{#if showMap}
  <GenreMap back={() => showMap = false} />
{:else}
<Page id="settings">
  <div class="settings-wrap">
    <header class="page-head"><h1>Settings</h1></header>

    <div class="settings-grid">
      <div class="settings-col">
        <section class="surface panel">
          <h2>Appearance</h2>
          {#if !phone}
            <label class="slider">
              <span>Album art reflection</span>
              <input type="range" min="0" max="0.6" step="0.02" bind:value={settings.reflection} />
              <output>{settings.reflection === 0 ? 'Off' : Math.round((settings.reflection / 0.6) * 100) + '%'}</output>
            </label>
          {/if}
          <label class="slider">
            <span>Glass opacity</span>
            <input type="range" min="0" max="2.5" step="0.05" bind:value={settings.glassTint} />
            <output>{Math.round(settings.glassTint * 100)}%</output>
          </label>
          <label class="slider">
            <span>Glass frost</span>
            <input type="range" min="0" max="60" step="1" bind:value={settings.glassBlur} disabled={settings.reducedTransparency} />
            <output>{settings.reducedTransparency ? 'Off' : settings.glassBlur === 0 ? 'Clear' : settings.glassBlur + ' px'}</output>
          </label>
          <label class="toggle"><input type="checkbox" bind:checked={settings.reducedTransparency} /> <span>Reduced transparency (faster on older GPUs)</span></label>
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
          {#if !phone}
            <label class="toggle"><input type="checkbox" bind:checked={settings.coverTilt} /> <span>Covers tilt toward the mouse</span></label>
          {/if}
          <button class="link-button" onclick={resetLook}>Reset appearance</button>
        </section>

        <section class="surface panel">
          <h2>Now Playing</h2>
          {#if phone}
            <label class="toggle"><input type="checkbox" bind:checked={settings.showBeat} /> <span>Beat meter beside the controls</span></label>
          {:else}
            <p class="muted small">These are also on the right edge of the Now Playing page.</p>
            <label class="toggle"><input type="checkbox" bind:checked={settings.showCover} /> <span>Album art</span></label>
            <label class="toggle"><input type="checkbox" bind:checked={settings.showQueue} /> <span>Queue</span></label>
            <label class="toggle"><input type="checkbox" bind:checked={settings.showLyrics} /> <span>Lyrics (when the song has them)</span></label>
            <label class="toggle"><input type="checkbox" bind:checked={settings.showVisualizer} /> <span>Visualizer</span></label>
            <label class="toggle"><input type="checkbox" bind:checked={settings.showBeat} /> <span>Beat meter</span></label>
          {/if}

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
          {:else if theme.visualizer === 'trail'}
            <label class="slider">
              <span>Trail length</span>
              <input type="range" min="6" max="90" step="2" bind:value={settings.vizTrail} />
              <output>{(settings.vizTrail / 60).toFixed(1)} s</output>
            </label>
          {/if}

          {#if !phone}
          <h3>Beat meter</h3>
          <div class="choice-row">
            <button class="pill" class:on={settings.beatPlace === 'bar'} onclick={() => (settings.beatPlace = 'bar')}>In the control bar</button>
            <button class="pill" class:on={settings.beatPlace === 'above'} onclick={() => (settings.beatPlace = 'above')}>Under the cover</button>
            <button class="pill" class:on={settings.beatPlace === 'centre'} onclick={() => (settings.beatPlace = 'centre')}>Centred</button>
          </div>
          <label class="toggle"><input type="checkbox" bind:checked={settings.beatKick} /> <span>Low beats</span></label>
          <label class="toggle"><input type="checkbox" bind:checked={settings.beatSnare} /> <span>High beats</span></label>
          {/if}

          <button class="link-button" onclick={useThemeDefaults} disabled={settings.visualizer === null}>
            Use default visualizer
          </button>
        </section>
      </div>

      <div class="settings-col">
        <section class="surface panel">
          <h2>Library</h2>
          {#if library.snap.folders.length === 0}
            <p class="muted">{phone ? 'No music yet: let MPlay3r read the music on this phone, or add a library server.' : 'No music folders yet.'}</p>
          {:else}
            <ul class="folders">
              {#each library.snap.folders as f (f)}
                <li>
                  <Icon name={phone && f !== PHONE_FOLDER ? 'albums' : 'folder'} size={16} />
                  <span class="folder-path" title={f}>{f}</span>
                  {#if !phone || f === PHONE_FOLDER}
                    <button class="pill icon-pill" onclick={() => library.removeFolder(f)} aria-label="Remove {f}" title="Remove from library"><Icon name="close" size={14} /></button>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
          <div class="choice-row">
            {#if !phone}
              <button class="pill" onclick={() => library.addFolder()}><Icon name="plus" size={15} /> Add folder</button>
            {:else if !library.snap.folders.includes(PHONE_FOLDER)}
              <button class="pill" onclick={() => library.addFolder()}><Icon name="plus" size={15} /> Use music on this phone</button>
            {/if}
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
          {#if library.snap.skipped?.length}
            <details>
              <summary>{library.snap.skipped.length} empty or incomplete files skipped</summary>
              <ul class="dj-failed-list">
                {#each library.snap.skipped as file (file.path)}
                  <li><span class="dj-failed-path" title={file.path}>{file.path}</span>
                    <span class="muted small">{file.reason}</span></li>
                {/each}
              </ul>
            </details>
          {/if}
        </section>

        <RemoteLibraries />

        <section class="surface panel">
          <h2>DJ</h2>
          {#if dj.status && !dj.status.available}
            <p class="muted">DJ analysis isn't installed in this build; picks use tags only.</p>
          {:else if dj.status}
            <p class="muted small">
              Analysed {dj.status.analysed.toLocaleString()} of {dj.status.total.toLocaleString()} songs
              {#if dj.status.running}
                · {dj.status.paused ? 'Paused' : 'Analysing…'}
              {/if}
            </p>
            <div class="dj-progress" role="progressbar" aria-valuenow={djPct} aria-valuemin={0} aria-valuemax={100}>
              <div class="dj-progress-fill" style:width="{djPct}%"></div>
            </div>
            <div class="choice-row">
              {#if dj.status.running}
                <button class="pill" onclick={() => (dj.status?.paused ? dj.resumeAnalysis() : dj.pauseAnalysis())}>
                  <Icon name={dj.status.paused ? 'play' : 'pause'} size={14} />
                  {dj.status.paused ? 'Resume' : 'Pause'}
                </button>
              {/if}
              <button class="pill" onclick={confirmReanalyse} disabled={dj.status.total === 0}>
                <Icon name="refresh" size={14} /> Re-analyse library
              </button>
              <button class="pill" onclick={() => showMap = true}>
                <Icon name="network" size={15} /> Show genre map
              </button>
            </div>
            {#if dj.status.failed > 0}
              <div class="dj-failed-row">
                <span class="muted small">{dj.status.failed} file{dj.status.failed === 1 ? '' : 's'} couldn't be analysed</span>
                <button class="link-button" onclick={() => (showFailed = !showFailed)}>{showFailed ? 'Hide' : 'Show'}</button>
              </div>
              {#if showFailed}
                <ul class="dj-failed-list">
                  {#each dj.status.failedFiles as f (f.path)}
                    <li>
                      <span class="dj-failed-path" title={f.path}>{f.path}</span>
                      <span class="muted small">{f.error}</span>
                    </li>
                  {/each}
                </ul>
              {/if}
            {/if}
          {/if}

          <h3>Don't repeat songs played in the last</h3>
          <div class="choice-row">
            {#each NO_REPEAT_OPTIONS as opt (opt.hours)}
              <button
                class="pill"
                class:on={settings.djNoRepeatHours === opt.hours}
                onclick={() => (settings.djNoRepeatHours = opt.hours)}
              >{opt.label}</button>
            {/each}
          </div>

          <h3>Stick to the genre</h3>
          <div class="choice-row">
            {#each GENRE_OPTIONS as opt (opt.mode)}
              <button
                class="pill"
                class:on={settings.djGenre === opt.mode}
                onclick={() => (settings.djGenre = opt.mode)}
              >{opt.label}</button>
            {/each}
          </div>
          <p class="muted small">Loose halves the two tag weights. Strict also drops songs whose tags match the session less than 16%.</p>

          <details class="dj-tuning">
            <summary><h3>Tuning</h3></summary>
            <DjTuning />
          </details>
        </section>

        <section class="surface panel">
          <h2>Audio</h2>
          {#if bridge.demo}
            <p class="muted">Design preview: the audio engine isn't running here, so these values are made up.</p>
          {:else if player.info && !player.info.available}
            <p class="warn">Audio engine not loaded: {player.info.loadError}</p>
          {/if}
          <dl class="facts">
            <dt>MPlay3r</dt><dd>{APP_VERSION}</dd>
            <!-- The Rust audio engine is versioned on its own (engine/Cargo.toml). -->
            <dt>Audio engine</dt><dd>{player.info?.version ?? '—'}</dd>
            {#if phone}
              <dt>Playing</dt><dd>{player.quality || '—'}</dd>
            {:else}
              <dt>Device</dt><dd>{out?.device ?? '—'}</dd>
              <dt>Output</dt><dd>{out ? `${out.sampleRate / 1000} kHz · ${out.sampleFormat} · ${out.channels} ch` : '—'}</dd>
              <dt>Mode</dt><dd>{out ? (out.exclusive ? 'Exclusive (bit-perfect)' : 'Shared') : '—'}</dd>
            {/if}
          </dl>
        </section>
      </div>
    </div>
  </div>
</Page>
{/if}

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
    border: 1px solid color-mix(in srgb, var(--ink) 45%, transparent);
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
  .dj-tuning summary {
    cursor: pointer;
    list-style-position: inside;
  }
  .dj-tuning summary h3 {
    display: inline;
  }
  .dj-tuning[open] summary {
    margin-bottom: 8px;
  }
  .dj-progress {
    height: 5px;
    border-radius: 99px;
    background: color-mix(in srgb, var(--ink) 16%, transparent);
    overflow: hidden;
  }
  .dj-progress-fill {
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 0.25s ease;
  }
  .dj-failed-row {
    display: flex;
    align-items: baseline;
    gap: 10px;
  }
  .dj-failed-row .link-button {
    margin-top: 0;
    font-size: 12px;
  }
  .dj-failed-list {
    list-style: none;
    margin: 0;
    padding: 8px 10px;
    max-height: 160px;
    overflow-y: auto;
    border-radius: 10px;
    background: color-mix(in srgb, var(--ink) 10%, transparent);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .dj-failed-list li {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .dj-failed-path {
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>

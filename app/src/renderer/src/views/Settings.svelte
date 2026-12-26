<script lang="ts">
  import { player } from '../lib/state/player.svelte'
  import { settings, sharing, DEFAULTS, type BeatPlace } from '../lib/state/settings.svelte'
  import { theme } from '../lib/themes/theme.svelte'
  import { VISUALIZERS, VIZ_ORDER } from '../lib/modules/viz/visualizers'
  import { bridge } from '../lib/engine/bridge'
  import { dj } from '../lib/state/dj.svelte'
  import { library } from '../lib/state/library.svelte'
  import type { DjGenreMode, DjNoRepeatHours } from '@shared/dj'
  import Icon from '../lib/ui/Icon.svelte'
  import Page from './Page.svelte'
  import GenreMap from './GenreMap.svelte'
  import RemoteLibraries from '../lib/settings/RemoteLibraries.svelte'
  import DjTuning from '../lib/settings/DjTuning.svelte'
  import { ask } from '../lib/ui/Confirm.svelte'
  import { APP_VERSION } from '../lib/version'
  import { PHONE_FOLDER } from '../lib/engine/mobile'

  let showMap = $state(false)
  const phone = bridge.platform === 'phone'

  const scanned = $derived(library.snap.scannedAt ? new Date(library.snap.scannedAt).toLocaleString() : null)
  const djPct = $derived(dj.status && dj.status.total > 0 ? Math.min(100, Math.round((dj.status.analysed / dj.status.total) * 100)) : 0)
  let showFailed = $state(false)

  const NO_REPEAT: Array<[DjNoRepeatHours, string]> = [[1, '1 h'], [6, '6 h'], [24, '24 h'], [72, '3 days']]
  const GENRES: Array<[DjGenreMode, string]> = [['loose', 'Loose'], ['normal', 'Normal'], ['strict', 'Strict']]
  const BEATS: Array<[BeatPlace, string]> = [['bar', 'In the control bar'], ['above', 'Under the cover'], ['centre', 'Centred']]
  type Flag = { [K in keyof typeof settings]: (typeof settings)[K] extends boolean ? K : never }[keyof typeof settings]

  async function confirmReanalyse(): Promise<void> {
    const ok = await ask({
      title: 'Re-analyse the whole library?',
      message: 'This clears the cached audio features and analyses every song again in the background.',
      confirm: 'Re-analyse'
    })
    if (ok) void dj.reanalyse(true)
  }

  const out = $derived(player.status.output)
  let lastColor = $state(settings.bgColor || '#2a3350')
  function setSolid(on: boolean): void {
    settings.bgColor = on ? lastColor : ''
  }
  function pick(e: Event): void {
    lastColor = (e.currentTarget as HTMLInputElement).value
    settings.bgColor = lastColor
  }

  function resetLook(): void {
    const { reflection, glassTint, glassBlur, reducedTransparency, backdropBlur, albumColors, bgColor, coverTilt } = DEFAULTS
    Object.assign(settings, { reflection, glassTint, glassBlur, reducedTransparency, backdropBlur, albumColors, bgColor, coverTilt })
  }
</script>

{#snippet toggle(key: Flag, text: string, disabled = false)}
  <label class="toggle"><input type="checkbox" bind:checked={settings[key]} {disabled} /> <span>{text}</span></label>
{/snippet}

{#snippet choices<T>(options: Array<[T, string]>, current: T, choose: (value: T) => void)}
  <div class="choice-row">
    {#each options as [value, label] (value)}
      <button class="pill" class:on={current === value} onclick={() => choose(value)}>{label}</button>
    {/each}
  </div>
{/snippet}

{#snippet problems(files: Array<{ path: string; text: string }>)}
  <ul class="dj-failed-list">
    {#each files as f (f.path)}
      <li>
        <span class="dj-failed-path ellipsis" title={f.path}>{f.path}</span>
        <span class="muted small">{f.text}</span>
      </li>
    {/each}
  </ul>
{/snippet}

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
          {@render toggle('reducedTransparency', 'Reduced transparency (faster on older GPUs)')}
          <label class="slider">
            <span>Background blur</span>
            <input type="range" min="20" max="160" step="2" bind:value={settings.backdropBlur} />
            <output>{settings.backdropBlur} px</output>
          </label>
          {@render toggle('albumColors', 'Colours from the album art', !!settings.bgColor)}
          <div class="color-row">
            <label class="toggle"><input type="checkbox" checked={!!settings.bgColor} onchange={(e) => setSolid(e.currentTarget.checked)} /> <span>Solid background colour</span></label>
            {#if settings.bgColor}
              <input class="swatch" type="color" value={settings.bgColor} oninput={pick} aria-label="Background colour" title="Pick a colour" />
            {/if}
          </div>
          {#if !phone}
            {@render toggle('coverTilt', 'Covers tilt toward the mouse')}
          {/if}
          <button class="link-button" onclick={resetLook}>Reset appearance</button>
        </section>

        <section class="surface panel">
          <h2>Now Playing</h2>
          {#if phone}
            {@render toggle('showBeat', 'Beat meter beside the controls')}
          {:else}
            <p class="muted small">These are also on the right edge of the Now Playing page.</p>
            {@render toggle('showCover', 'Album art')}
            {@render toggle('showQueue', 'Queue')}
            {@render toggle('showLyrics', 'Lyrics (when the song has them)')}
            {@render toggle('showVisualizer', 'Visualizer')}
            {@render toggle('showBeat', 'Beat meter')}
          {/if}

          <h3>Visualizer style</h3>
          {@render choices(VIZ_ORDER.map((v) => [v, VISUALIZERS[v].name]), theme.visualizer, (v) => (settings.visualizer = v))}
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
              <output>{(settings.vizTrail / 30).toFixed(1)} s</output>
            </label>
          {/if}

          {#if !phone}
          <h3>Beat meter</h3>
          {@render choices(BEATS, settings.beatPlace, (v) => (settings.beatPlace = v))}
          {@render toggle('beatKick', 'Low beats')}
          {@render toggle('beatSnare', 'High beats')}
          {/if}

          <button class="link-button" onclick={() => (settings.visualizer = null)} disabled={settings.visualizer === null}>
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
          {#if window.muq?.online && library.snap.folders.length}
            {@render toggle('shareMusic', 'Share these folders on Soulseek while MPlay3r is open')}
            <p class="small" class:muted={sharing.ok} class:warn={!sharing.ok}>
              {settings.shareMusic
                ? sharing.text || 'Starting…'
                : 'Lets anyone on Soulseek browse and download these folders. Uses your Soulseek login from Tagger.'}
            </p>
          {/if}
          {#if library.snap.skipped?.length}
            <details>
              <summary>{library.snap.skipped.length} empty or incomplete files skipped</summary>
              {@render problems(library.snap.skipped.map((f) => ({ path: f.path, text: f.reason })))}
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
              {#if showFailed}{@render problems(dj.status.failedFiles.map((f) => ({ path: f.path, text: f.error })))}{/if}
            {/if}
          {/if}

          <h3>Don't repeat songs played in the last</h3>
          {@render choices(NO_REPEAT, settings.djNoRepeatHours, (v) => (settings.djNoRepeatHours = v))}

          <h3>Stick to the genre</h3>
          {@render choices(GENRES, settings.djGenre, (v) => (settings.djGenre = v))}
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
  }
</style>

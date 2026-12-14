<script lang="ts">
  // The DJ's real scoring parameters, each with what it does. The formula is
  // in shared/dj.ts (DjTuning) and shared/dj/recommend.ts (scoreCandidates).
  import { DEFAULT_TUNING, type DjTuning } from '@shared/dj'
  import { settings } from '../state/settings.svelte'

  type Key = keyof DjTuning
  interface Param { key: Key; label: string; min: number; max: number; step: number; unit?: string; help: string }

  const WEIGHTS: Param[] = [
    { key: 'wTags', label: 'Same tags', min: 0, max: 1, step: 0.01,
      help: 'Shared genre tags, and shared words inside them ("deep house" partly matches "house"). Rare tags count more than common ones.' },
    { key: 'wRelatedTags', label: 'Related tags', min: 0, max: 1, step: 0.01,
      help: 'Tags that tend to appear on the same songs in your library, so "trap" counts as close to "cloud rap" without sharing a word.' },
    { key: 'wSound', label: 'Sound', min: 0, max: 1, step: 0.01,
      help: 'How alike the audio is: spectrum, timbre (MFCCs), dynamics and rhythm. Features that measure the same thing (brightness) are merged first so none counts twice.' },
    { key: 'wGenreSound', label: 'Genre sound', min: 0, max: 1, step: 0.01,
      help: 'How alike the two songs’ genres sound across your whole library. Counts only as far as each genre has a consistent sound over several albums.' },
    { key: 'wIntensity', label: 'Intensity', min: 0, max: 1, step: 0.01,
      help: 'Staying near the session’s and the previous song’s intensity (loudness, brightness, density) and contrast (quiet/loud swings).' },
    { key: 'wTempo', label: 'Tempo', min: 0, max: 1, step: 0.01,
      help: 'Matching the previous song’s BPM. Counts fully only when both tempos were detected clearly.' },
    { key: 'wEra', label: 'Era', min: 0, max: 1, step: 0.01,
      help: 'Closeness in release year.' }
  ]

  const SESSION: Param[] = [
    { key: 'seedHalfLife', label: 'Seed half-life', min: 1, max: 20, step: 1, unit: 'songs',
      help: 'After this many songs, what you started from has half its pull; the songs played since have the rest. Low drifts quickly, high stays close to the seed.' },
    { key: 'temperature', label: 'Randomness (temperature)', min: 0.005, max: 0.3, step: 0.005,
      help: '' },
    { key: 'topK', label: 'Pick from the best', min: 1, max: 100, step: 1, unit: 'songs',
      help: 'Only this many top-scoring songs are candidates for each pick.' }
  ]

  const WIDTHS: Param[] = [
    { key: 'tempoPct', label: 'Tempo width', min: 1, max: 30, step: 0.5, unit: '%',
      help: 'Tempo similarity is 100% at the same BPM and 37% this far apart. Half or double time scores 70% of that.' },
    { key: 'intensitySpread', label: 'Intensity width', min: 0.25, max: 6, step: 0.25, unit: '× album spread',
      help: 'Intensity similarity falls to 37% at this distance, measured in how much songs typically vary within one album.' },
    { key: 'eraYears', label: 'Era width', min: 1, max: 50, step: 1, unit: 'years',
      help: 'Era similarity falls to 37% this many years apart.' }
  ]

  const PENALTIES: Param[] = [
    { key: 'penaltyArtist', label: 'Same artist', min: 0, max: 1, step: 0.01,
      help: 'Subtracted when the artist is one of the last 2 songs’; 80% of it when the artist already has 2 of the last 10.' },
    { key: 'penaltyAlbum', label: 'Same album', min: 0, max: 1, step: 0.01,
      help: 'Subtracted when the album was among the last 8 songs.' },
    { key: 'penaltySkip', label: 'Like a skipped song', min: 0, max: 1, step: 0.01,
      help: 'Subtracted when a song is tagged and sounds like (above 85% similar to) one of the last 10 you skipped.' },
    { key: 'penaltyShort', label: 'Short songs', min: 0, max: 1, step: 0.01,
      help: 'Subtracted from songs under 75 seconds (skits, intros), unless you started from one.' }
  ]

  const t = $derived(settings.djTuning)
  const weightSum = $derived(WEIGHTS.reduce((s, p) => s + t[p.key], 0))
  const changed = $derived((Object.keys(DEFAULT_TUNING) as Key[]).some(k => t[k] !== DEFAULT_TUNING[k]))

  function fmt(p: Param, v: number): string {
    const digits = p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : p.step >= 0.01 ? 2 : 3
    return v.toFixed(digits) + (p.unit ? ` ${p.unit}` : '')
  }
  function share(v: number): string {
    return weightSum > 0 ? `${Math.round((v / weightSum) * 100)}%` : '0%'
  }
  function set(key: Key, value: number): void {
    settings.djTuning[key] = value
  }
  function reset(): void {
    settings.djTuning = { ...DEFAULT_TUNING }
  }
  // How often a song that scores `gap` below the best is picked, relative to the best.
  const odds = (gap: number) => Math.round(Math.exp(-gap / t.temperature) * 100)
</script>

{#snippet row(p: Param, extra?: string)}
  <div class="param">
    <label class="slider">
      <span>{p.label}</span>
      <input type="range" min={p.min} max={p.max} step={p.step} value={t[p.key]}
        oninput={(e) => set(p.key, +e.currentTarget.value)} />
      <output>{fmt(p, t[p.key])}{extra ? ` · ${extra}` : ''}</output>
    </label>
    {#if p.help}<p class="muted small">{p.help}</p>{/if}
  </div>
{/snippet}

<div class="tuning">
  <p class="muted small formula">
    Each candidate's score is the weighted average of the similarities below, over the parts both songs have
    (an unanalysed song has no sound, tempo or intensity), minus any penalties. The percentage is that part's
    share when all of them apply.
  </p>

  <h3>Score weights</h3>
  {#each WEIGHTS as p (p.key)}{@render row(p, share(t[p.key]))}{/each}

  <h3>Picking</h3>
  {#each SESSION as p (p.key)}
    {@render row(p)}
    {#if p.key === 'temperature'}
      <p class="muted small help-under">
        Each pick is drawn at random from the best songs, weighted by e^(score ÷ temperature).
        At {t.temperature.toFixed(3)}, a song scoring 0.05 below the best is picked {odds(0.05)}% as often as it,
        and one 0.10 below {odds(0.1)}% as often. Lower is more predictable.
      </p>
    {/if}
  {/each}

  <h3>Similarity widths</h3>
  {#each WIDTHS as p (p.key)}{@render row(p)}{/each}

  <h3>Penalties</h3>
  <p class="muted small">Scores run from 0 to 1, so a penalty of 0.25 is a quarter of the whole range.</p>
  {#each PENALTIES as p (p.key)}{@render row(p)}{/each}

  <div class="choice-row">
    <button class="pill" onclick={reset} disabled={!changed}>Reset to defaults</button>
  </div>
</div>

<style>
  .tuning {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .param {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .param p, .help-under {
    margin: 0 0 4px;
    line-height: 1.35;
  }
  .help-under {
    margin-top: -6px;
  }
  .formula {
    line-height: 1.4;
  }
  .param :global(output) {
    min-width: 92px;
    white-space: nowrap;
  }
</style>

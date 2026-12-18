// User preferences, saved in localStorage. Anything a theme only suggests
// (visualizer style, beat meter style) is null here until the user picks.

import { DEFAULT_TUNING, cleanTuning, type DjGenreMode, type DjNoRepeatHours, type DjTuning } from '@shared/dj'

export type VizVariant = 'bars' | 'trail'
export type BeatVariant = 'glow' | 'segments'
export type BeatPlace = 'bar' | 'above' | 'centre'
export const BEAT_PLACES: BeatPlace[] = ['bar', 'above', 'centre']
export type ViewId = 'now-playing' | 'albums' | 'playlists' | 'settings'

interface Saved {
  theme: string
  visualizer: VizVariant | null
  beat: BeatVariant | null
  showLyrics: boolean
  showVisualizer: boolean
  showBeat: boolean
  /** Where the beat meter shows: in the control bar beside the buttons, under
   *  the cover (above the visualizer), or centred above the visualizer. */
  beatPlace: BeatPlace
  /** Which beats it shows. */
  beatKick: boolean
  beatSnare: boolean
  sidebarPinned: boolean
  volume: number
  shuffle: boolean
  showCover: boolean
  showQueue: boolean
  optionsPinned: boolean
  /** Strength of the reflection under the album art, 0 = off. */
  reflection: number
  /** Glass opacity multiplier: lower is clearer, higher is milkier. */
  glassTint: number
  /** Glass frost: blur radius in px. */
  glassBlur: number
  /** Turns off glass backdrop-filter blur and uses opaque surfaces for better performance. */
  reducedTransparency: boolean
  /** Blur of the album-art background in px. */
  backdropBlur: number
  coverTilt: boolean
  /** How many bars the Bars visualizer draws. */
  vizBars: number
  /** Frames of history the line visualizer's trail keeps (longer fades slower). */
  vizTrail: number
  /** Now Playing part sizes, as multipliers dragged from each part's corner. */
  npCover: number
  npQueueW: number
  npQueueH: number
  npLyricsW: number
  npLyricsH: number
  /** Left-to-right order of the Now Playing parts. */
  npOrder: Array<'queue' | 'cover' | 'lyrics'>
  /** Tint the theme with colours from the cover. */
  albumColors: boolean
  /** A fixed background colour (#rrggbb) instead of the album art; empty for the album. */
  bgColor: string
  /** DJ armed toggle. */
  dj: boolean
  /** Old DJ variety slider 0..1; only seeds the temperature for older saved settings. */
  djVariety: number
  /** The DJ's scoring parameters (see DjTuning in shared/dj.ts). */
  djTuning: DjTuning
  /** DJ no-repeat window in hours. */
  djNoRepeatHours: DjNoRepeatHours
  /** DJ genre strictness. */
  djGenre: DjGenreMode
  /** Phone Now Playing: the strip under the controls shows lyrics (0), queue (1) or visualizer (2). */
  phonePanel: number
}

const KEY = 'muq.settings.v1'

export const DEFAULTS: Saved = {
  theme: 'glass',
  visualizer: null,
  beat: null,
  showLyrics: true,
  showVisualizer: true,
  showBeat: true,
  beatPlace: 'bar',
  beatKick: true,
  beatSnare: true,
  sidebarPinned: true,
  volume: 0.8,
  shuffle: false,
  showCover: true,
  showQueue: false,
  optionsPinned: false,
  reflection: 0.25,
  glassTint: 1,
  glassBlur: 30,
  reducedTransparency: false,
  backdropBlur: 90,
  coverTilt: true,
  vizBars: 40,
  vizTrail: 30,
  npCover: 1,
  npQueueW: 1,
  npQueueH: 1,
  npLyricsW: 1,
  npLyricsH: 1,
  npOrder: ['queue', 'cover', 'lyrics'],
  albumColors: true,
  bgColor: '',
  dj: false,
  djVariety: 0.35,
  djTuning: DEFAULT_TUNING,
  djNoRepeatHours: 6,
  djGenre: 'normal',
  phonePanel: 0
}

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Saved>) } : { ...DEFAULTS }
    // Normalize any retired theme id (e.g. previously saved 'tuner') to Liquid Glass.
    parsed.theme = DEFAULTS.theme
    const saved = raw ? (JSON.parse(raw) as Partial<Saved>) : {}
    // Settings from before the tuning panel: carry the variety slider over as a temperature.
    parsed.djTuning = cleanTuning(saved.djTuning ?? { temperature: 0.04 + 0.16 * (saved.djVariety ?? DEFAULTS.djVariety) })
    return parsed
  } catch {
    return { ...DEFAULTS }
  }
}

class Settings {
  theme = $state(DEFAULTS.theme)
  visualizer = $state<VizVariant | null>(null)
  beat = $state<BeatVariant | null>(null)
  showLyrics = $state(true)
  showVisualizer = $state(true)
  showBeat = $state(true)
  beatPlace = $state<BeatPlace>(DEFAULTS.beatPlace)
  beatKick = $state(DEFAULTS.beatKick)
  beatSnare = $state(DEFAULTS.beatSnare)
  sidebarPinned = $state(true)
  volume = $state(0.8)
  shuffle = $state(false)
  showCover = $state(DEFAULTS.showCover)
  showQueue = $state(DEFAULTS.showQueue)
  optionsPinned = $state(DEFAULTS.optionsPinned)
  reflection = $state(DEFAULTS.reflection)
  glassTint = $state(DEFAULTS.glassTint)
  glassBlur = $state(DEFAULTS.glassBlur)
  reducedTransparency = $state(DEFAULTS.reducedTransparency)
  backdropBlur = $state(DEFAULTS.backdropBlur)
  coverTilt = $state(DEFAULTS.coverTilt)
  vizBars = $state(DEFAULTS.vizBars)
  vizTrail = $state(DEFAULTS.vizTrail)
  npCover = $state(DEFAULTS.npCover)
  npQueueW = $state(DEFAULTS.npQueueW)
  npQueueH = $state(DEFAULTS.npQueueH)
  npLyricsW = $state(DEFAULTS.npLyricsW)
  npLyricsH = $state(DEFAULTS.npLyricsH)
  npOrder = $state(DEFAULTS.npOrder)
  albumColors = $state(DEFAULTS.albumColors)
  bgColor = $state(DEFAULTS.bgColor)
  dj = $state(DEFAULTS.dj)
  djVariety = $state(DEFAULTS.djVariety)
  djTuning = $state<DjTuning>({ ...DEFAULTS.djTuning })
  djNoRepeatHours = $state<DjNoRepeatHours>(DEFAULTS.djNoRepeatHours)
  djGenre = $state<DjGenreMode>(DEFAULTS.djGenre)
  phonePanel = $state(DEFAULTS.phonePanel)
  /** Not saved: the app always opens on Now Playing. */
  view = $state<ViewId>('now-playing')

  constructor() {
    Object.assign(this, load())
    $effect.root(() => {
      $effect(() => {
        const data: Saved = {
          theme: this.theme,
          visualizer: this.visualizer,
          beat: this.beat,
          showLyrics: this.showLyrics,
          showVisualizer: this.showVisualizer,
          showBeat: this.showBeat,
          beatPlace: this.beatPlace,
          beatKick: this.beatKick,
          beatSnare: this.beatSnare,
          sidebarPinned: this.sidebarPinned,
          volume: this.volume,
          shuffle: this.shuffle,
          showCover: this.showCover,
          showQueue: this.showQueue,
          optionsPinned: this.optionsPinned,
          reflection: this.reflection,
          glassTint: this.glassTint,
          glassBlur: this.glassBlur,
          reducedTransparency: this.reducedTransparency,
          backdropBlur: this.backdropBlur,
          coverTilt: this.coverTilt,
          vizBars: this.vizBars,
          vizTrail: this.vizTrail,
          npCover: this.npCover,
          npQueueW: this.npQueueW,
          npQueueH: this.npQueueH,
          npLyricsW: this.npLyricsW,
          npLyricsH: this.npLyricsH,
          npOrder: this.npOrder,
          albumColors: this.albumColors,
          bgColor: this.bgColor,
          dj: this.dj,
          djVariety: this.djVariety,
          djTuning: this.djTuning,
          djNoRepeatHours: this.djNoRepeatHours,
          djGenre: this.djGenre,
          phonePanel: this.phonePanel
        }
        localStorage.setItem(KEY, JSON.stringify(data))
      })
    })
  }

  /** Re-applies saved settings from localStorage (e.g. after returning from browser mode). */
  reload(): void {
    Object.assign(this, load())
  }
}

export const settings = new Settings()

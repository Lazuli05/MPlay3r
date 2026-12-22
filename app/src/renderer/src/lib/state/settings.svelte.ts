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
  beatPlace: BeatPlace
  beatKick: boolean
  beatSnare: boolean
  sidebarPinned: boolean
  volume: number
  shuffle: boolean
  showCover: boolean
  showQueue: boolean
  optionsPinned: boolean
  reflection: number
  glassTint: number
  glassBlur: number
  reducedTransparency: boolean
  backdropBlur: number
  coverTilt: boolean
  vizBars: number
  vizTrail: number
  npCover: number
  npQueueW: number
  npQueueH: number
  npLyricsW: number
  npLyricsH: number
  npOrder: Array<'queue' | 'cover' | 'lyrics'>
  albumColors: boolean
  bgColor: string
  dj: boolean
  djVariety: number
  djTuning: DjTuning
  djNoRepeatHours: DjNoRepeatHours
  djGenre: DjGenreMode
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
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>
    return {
      ...DEFAULTS,
      ...saved,
      theme: DEFAULTS.theme,
      djTuning: cleanTuning(saved.djTuning ?? { temperature: 0.04 + 0.16 * (saved.djVariety ?? DEFAULTS.djVariety) })
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export const settings: Saved & { view: ViewId } = $state({ ...load(), view: 'now-playing' })

export function reloadSettings(): void {
  Object.assign(settings, load())
}

$effect.root(() => {
  $effect(() => {
    const keys = Object.keys(DEFAULTS) as Array<keyof Saved>
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keys.map((k) => [k, settings[k]]))))
  })
})

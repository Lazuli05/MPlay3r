import type { SharingStatus } from '@shared/online'
import { DEFAULT_TUNING, cleanTuning, type DjGenreMode, type DjNoRepeatHours, type DjTuning } from '@shared/dj'

export type VizVariant = 'bars' | 'trail'
export type BeatPlace = 'bar' | 'above' | 'centre'
export const BEAT_PLACES: BeatPlace[] = ['bar', 'above', 'centre']
export type ViewId = 'now-playing' | 'albums' | 'playlists' | 'settings'

interface Saved {
  visualizer: VizVariant | null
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
  reflection: number
  glassTint: number
  glassBlur: number
  reducedTransparency: boolean
  backdropBlur: number
  coverTilt: boolean
  vizBars: number
  vizTrail: number
  npCover: number
  npQueueH: number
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
  shareMusic: boolean
}

const KEY = 'muq.settings.v1'

export const DEFAULTS: Saved = {
  visualizer: null,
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
  reflection: 0.25,
  glassTint: 1,
  glassBlur: 30,
  reducedTransparency: false,
  backdropBlur: 90,
  coverTilt: true,
  vizBars: 40,
  vizTrail: 30,
  npCover: 1,
  npQueueH: 1,
  npLyricsH: 1,
  npOrder: ['queue', 'cover', 'lyrics'],
  albumColors: true,
  bgColor: '',
  dj: false,
  djVariety: 0.35,
  djTuning: DEFAULT_TUNING,
  djNoRepeatHours: 6,
  djGenre: 'normal',
  phonePanel: 0,
  shareMusic: false
}

function load(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>
    return {
      ...DEFAULTS,
      ...saved,
      djTuning: cleanTuning(saved.djTuning ?? { temperature: 0.04 + 0.16 * (saved.djVariety ?? DEFAULTS.djVariety) })
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export const settings: Saved & { view: ViewId } = $state({ ...load(), view: 'now-playing' })

export const sharing: SharingStatus = $state({ ok: true, text: '' })

export function reloadSettings(): void {
  Object.assign(settings, load())
}

$effect.root(() => {
  const online = window.muq?.online
  online?.onSharing((status) => Object.assign(sharing, status))
  $effect(() => {
    sharing.text = ''
    void online?.share(settings.shareMusic)
  })
  $effect(() => {
    const keys = Object.keys(DEFAULTS) as Array<keyof Saved>
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keys.map((k) => [k, settings[k]]))))
  })
})

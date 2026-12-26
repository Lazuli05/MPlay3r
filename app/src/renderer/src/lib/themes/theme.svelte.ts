import { settings } from '../state/settings.svelte'
import { player } from '../state/player.svelte'
import { bridge } from '../engine/bridge'
import { layouts } from './glass'
import { phoneLayouts } from './phone'
import type { PlayerParts, ResponsiveGrid } from './types'

const PHONE = bridge.platform === 'phone'

class ActiveTheme {
  visualizer = $derived(settings.visualizer ?? 'bars')
  hasLyrics = $derived(!!(player.meta?.syncedLyrics?.length || player.meta?.plainLyrics?.trim()))
  lyricsPanel = $state(false)

  constructor() {
    $effect.root(() => {
      $effect(() => {
        if (this.hasLyrics) {
          this.lyricsPanel = true
          return
        }
        const t = setTimeout(() => (this.lyricsPanel = false), 1500)
        return () => clearTimeout(t)
      })
    })
  }
  parts = $derived<PlayerParts>({
    queue: settings.showQueue,
    cover: settings.showCover,
    lyrics: settings.showLyrics && this.lyricsPanel,
    visualizer: settings.showVisualizer,
    beat: !PHONE && settings.showBeat && settings.beatPlace !== 'bar' && (settings.beatKick || settings.beatSnare),
    beatCentred: settings.beatPlace === 'centre',
    order: settings.npOrder
  })
  phone = PHONE
  playerGrid = $derived<ResponsiveGrid>(PHONE ? phoneLayouts.player(this.parts) : layouts.player(this.parts))
  consoleGrid = PHONE ? phoneLayouts.console : layouts.console
  pageGrid = PHONE ? phoneLayouts.page : layouts.page
  pageConsoleGrid = PHONE ? phoneLayouts.pageConsole : layouts.console
  beatInBar = $derived(PHONE || settings.beatPlace === 'bar')
}

export const theme = new ActiveTheme()

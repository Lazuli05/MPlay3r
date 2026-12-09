// The active theme, with user overrides applied.

import { settings } from '../state/settings.svelte'
import { player } from '../state/player.svelte'
import { themeById } from './index'
import type { PlayerParts, ResponsiveGrid } from './types'

class ActiveTheme {
  def = $derived(themeById(settings.theme))
  visualizer = $derived(settings.visualizer ?? this.def.defaults.visualizer)
  beat = $derived(settings.beat ?? this.def.defaults.beat)
  /** Whether the playing song has lyrics; without them the lyrics panel steps aside. */
  hasLyrics = $derived(!!(player.meta?.syncedLyrics?.length || player.meta?.plainLyrics?.trim()))
  /**
   * Whether the lyrics panel holds its place. It comes back as soon as a song
   * has lyrics, but only steps aside once a song without them has been on for
   * a moment, so quick skips don't keep reshuffling the page.
   */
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
    beat: settings.showBeat && settings.beatPlace !== 'bar' && (settings.beatKick || settings.beatSnare),
    beatCentred: settings.beatPlace === 'centre',
    order: settings.npOrder
  })
  playerGrid = $derived<ResponsiveGrid>(this.def.layouts.player(this.parts))
}

export const theme = new ActiveTheme()

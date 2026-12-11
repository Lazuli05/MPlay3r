// The active theme, with user overrides applied.

import { settings } from '../state/settings.svelte'
import { player } from '../state/player.svelte'
import { bridge } from '../engine/bridge'
import { themeById } from './index'
import { phoneLayouts } from './phone'
import type { PhoneLayouts, PlayerParts, ResponsiveGrid } from './types'

/** The phone app arranges the same modules its own way (phone.ts). */
const PHONE = bridge.platform === 'phone'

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
    beat: !PHONE && settings.showBeat && settings.beatPlace !== 'bar' && (settings.beatKick || settings.beatSnare),
    beatCentred: settings.beatPlace === 'centre',
    order: settings.npOrder
  })
  /** True in the phone app. */
  phone = PHONE
  /** The phone's arrangements: phone.ts, with anything the theme overrides. */
  phoneLayouts = $derived<PhoneLayouts>({ ...phoneLayouts, ...this.def.layouts.phone })
  playerGrid = $derived<ResponsiveGrid>(PHONE ? this.phoneLayouts.player(this.parts) : this.def.layouts.player(this.parts))
  consoleGrid = $derived<ResponsiveGrid>(PHONE ? this.phoneLayouts.console : this.def.layouts.console)
  pageGrid = $derived<ResponsiveGrid>(PHONE ? this.phoneLayouts.page : this.def.layouts.page)
  pageConsoleGrid = $derived<ResponsiveGrid>(
    PHONE ? this.phoneLayouts.pageConsole : (this.def.layouts.pageConsole ?? this.def.layouts.console)
  )
  /** The beat meters sit in the control bar (always, on the phone). */
  beatInBar = $derived(PHONE || settings.beatPlace === 'bar')
}

export const theme = new ActiveTheme()

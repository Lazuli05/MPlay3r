// A theme is data plus a stylesheet:
// - this definition says where each module goes (CSS grid areas), which
//   variants to use by default, and which fonts;
// - a global CSS file, scoped by [data-theme="<id>"], styles the stable
//   class names the modules render (.m-console, .key, .knob, ...).
// Moving the song text, swapping the visualizer or adding a theme never
// means touching a module's code.

import type { BeatVariant, VizVariant } from '../state/settings.svelte'

/** One CSS grid. `areas` rows use module ids; "." leaves a cell empty. */
export interface GridSpec {
  columns: string
  rows: string
  areas: string[]
  gap?: string
  padding?: string
  /** CSS custom properties set on the grid, for its modules' styles. */
  vars?: Record<string, string>
}

/** A grid with optional narrower alternatives below given widths. */
export interface ResponsiveGrid {
  wide: GridSpec
  /** Optional intermediate layout below `mediumBreakpoint` (and above `breakpoint`). */
  medium?: GridSpec
  mediumBreakpoint?: number
  narrow?: GridSpec
  /** Width of the layout's own box (not the window) where `narrow` kicks in. Default 900. */
  breakpoint?: number
}

/** Which optional parts the Now Playing page shows (the user's toggles;
 *  lyrics only when the song has some). Info and console always show. */
export interface PlayerParts {
  queue: boolean
  cover: boolean
  lyrics: boolean
  visualizer: boolean
  /** The beat meter shown above the visualizer (when it is not in the console). */
  beat: boolean
  /** The beat meter is centred on the stage rather than under the cover. */
  beatCentred: boolean
  /** Left-to-right order of queue, cover and lyrics (the user can drag to swap). */
  order: Array<'queue' | 'cover' | 'lyrics'>
}

export interface ThemeDef {
  id: string
  name: string
  description: string
  fonts: { display: string; body: string; mono?: string }
  defaults: { visualizer: VizVariant; beat: BeatVariant }
  /** Tint accents with colours from the cover art. */
  albumTint: boolean
  layouts: {
    /** Builds the Now Playing grid for the parts that are on. Module ids:
     *  queue, cover, lyrics, visualizer, info, console. */
    player: (parts: PlayerParts) => ResponsiveGrid
    /** Pages other than Now Playing: the page itself goes in "page". */
    page: ResponsiveGrid
    /** Inside the console: art, progress, transport, beat-l, beat-r, volume. */
    console: ResponsiveGrid
    /** The console on pages other than Now Playing; falls back to `console`.
     *  Can also use info (title, artist, album) and beat (both levels in one bar). */
    pageConsole?: ResponsiveGrid
    /** The console inside the album browser's side panel (narrow, no cover). */
    panelConsole: ResponsiveGrid
    /** The phone app's arrangements; phone.ts has the defaults for any left out. */
    phone?: Partial<PhoneLayouts>
  }
}

/** The same modules arranged for a phone. Now Playing can also use "strip":
 *  lyrics, queue and visualizer side by side, swiped between. */
export interface PhoneLayouts {
  player: (parts: PlayerParts) => ResponsiveGrid
  console: ResponsiveGrid
  page: ResponsiveGrid
  pageConsole: ResponsiveGrid
}

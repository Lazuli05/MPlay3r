import type { BeatVariant, VizVariant } from '../state/settings.svelte'

export interface GridSpec {
  columns: string
  rows: string
  areas: string[]
  gap?: string
  padding?: string
  vars?: Record<string, string>
}

export interface ResponsiveGrid {
  wide: GridSpec
  medium?: GridSpec
  mediumBreakpoint?: number
  narrow?: GridSpec
  breakpoint?: number
}

export interface PlayerParts {
  queue: boolean
  cover: boolean
  lyrics: boolean
  visualizer: boolean
  beat: boolean
  beatCentred: boolean
  order: Array<'queue' | 'cover' | 'lyrics'>
}

export interface ThemeDef {
  id: string
  name: string
  description: string
  fonts: { display: string; body: string; mono?: string }
  defaults: { visualizer: VizVariant; beat: BeatVariant }
  albumTint: boolean
  layouts: {
    player: (parts: PlayerParts) => ResponsiveGrid
    page: ResponsiveGrid
    console: ResponsiveGrid
    pageConsole?: ResponsiveGrid
    panelConsole: ResponsiveGrid
    phone?: Partial<PhoneLayouts>
  }
}

export interface PhoneLayouts {
  player: (parts: PlayerParts) => ResponsiveGrid
  console: ResponsiveGrid
  page: ResponsiveGrid
  pageConsole: ResponsiveGrid
}

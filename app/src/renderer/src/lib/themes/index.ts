import { glass } from './glass'
import { tuner } from './tuner'
import type { ThemeDef } from './types'

import '@fontsource-variable/manrope'
import '@fontsource-variable/oxanium'
import '@fontsource/chakra-petch/400.css'
import '@fontsource/chakra-petch/600.css'
import './base.css'
import './glass.css'
import './tuner.css'

export const THEMES: ThemeDef[] = [glass, tuner]

export function themeById(id: string): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? glass
}

export type { ThemeDef, GridSpec, ResponsiveGrid, PlayerParts } from './types'

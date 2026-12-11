import { glass } from './glass'
import type { ThemeDef } from './types'

import '@fontsource-variable/manrope'
import './base.css'
import './glass.css'

export const THEMES: ThemeDef[] = [glass]

export function themeById(id: string): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? glass
}

export type { ThemeDef, GridSpec, ResponsiveGrid, PlayerParts } from './types'

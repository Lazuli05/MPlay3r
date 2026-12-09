import type { GridSpec, PlayerParts, ResponsiveGrid, ThemeDef } from './types'

// A Y2K car head unit: the track display sits on top like the unit's
// readout, the console is a full-width faceplate at the bottom.

function g(spec: Omit<GridSpec, 'gap' | 'padding'> & Partial<GridSpec>): GridSpec {
  return { gap: '16px 26px', padding: '12px 28px 10px', ...spec }
}

const WIDTH: Record<string, string> = {
  queue: 'minmax(0, 0.85fr)',
  cover: 'minmax(0, 1.15fr)',
  lyrics: 'minmax(0, 1.1fr)'
}
const HEIGHT: Record<string, string> = {
  queue: 'minmax(0, 0.6fr)',
  cover: 'minmax(0, 1fr)',
  lyrics: 'minmax(0, 0.8fr)'
}

/** The display on top, queue/cover/lyrics side by side under it, the
 *  visualizer, and the faceplate at the bottom; all centred between two
 *  margins. Narrow: the middle parts stack. */
function player(p: PlayerParts): ResponsiveGrid {
  const mid = (['queue', 'cover', 'lyrics'] as const).filter((k) => p[k]) as string[]
  const cols = mid.length ? mid : ['.']
  const span = (name: string): string => cols.map(() => name).join(' ')
  const edge = mid.length >= 3 ? 'minmax(0, 0.12fr)' : mid.length === 2 ? 'minmax(0, 0.3fr)' : 'minmax(0, 0.6fr)'
  const widths = mid.length ? mid.map((m) => WIDTH[m]) : ['minmax(0, 1fr)']

  const rows = ['auto', 'minmax(0, 1fr)']
  const areas = ['. ' + span('info') + ' .', '. ' + cols.join(' ') + ' .']
  if (p.visualizer) {
    rows.push('clamp(70px, 15vh, 150px)')
    areas.push('. ' + span('visualizer') + ' .')
  }
  rows.push('auto')
  areas.push('. ' + span('console') + ' .')

  const wide = g({ columns: [edge, ...widths, edge].join(' '), rows: rows.join(' '), areas })
  if (mid.length < 2) return { wide, narrow: g({ columns: 'minmax(0, 1fr)', rows: rows.join(' '), areas: areas.map((r) => r.split(' ')[1]) }), breakpoint: 900 }
  const narrow = g({
    columns: 'minmax(0, 1fr)',
    rows: ['auto', ...mid.map((m) => HEIGHT[m]), ...(p.visualizer ? ['clamp(60px, 12vh, 120px)'] : []), 'auto'].join(' '),
    areas: ['info', ...mid, ...(p.visualizer ? ['visualizer'] : []), 'console']
  })
  return { wide, narrow, breakpoint: 1000 }
}

export const tuner: ThemeDef = {
  id: 'tuner',
  name: 'Tuner',
  description: 'Gunmetal head unit with smoked-glass displays, ice-blue key lights and a knurled knob.',
  fonts: { display: "'Oxanium Variable', 'Bahnschrift', sans-serif", body: "'Chakra Petch', 'Bahnschrift', sans-serif" },
  defaults: { visualizer: 'trail', beat: 'segments' },
  albumTint: false,
  layouts: {
    player,
    page: {
      wide: g({ columns: '1fr', rows: 'minmax(0, 1fr) auto', areas: ['page', 'console'] })
    },
    console: {
      wide: {
        columns: '72px minmax(0, 1fr) auto minmax(0, 1fr) 84px',
        rows: 'auto auto',
        areas: ['art beat-l transport beat-r volume', 'art progress progress progress volume'],
        gap: '10px 18px',
        padding: '12px 18px 14px'
      },
      narrow: {
        columns: '56px minmax(0, 1fr) 64px',
        rows: 'auto auto auto',
        areas: ['art transport volume', 'art progress volume', 'beat-l beat-l beat-r'],
        gap: '8px 12px',
        padding: '10px 12px'
      },
      breakpoint: 620
    },
    panelConsole: {
      wide: {
        columns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
        rows: 'auto auto auto',
        areas: ['beat-l volume beat-r', 'transport transport transport', 'progress progress progress'],
        gap: '10px 12px',
        padding: '12px 14px 14px'
      }
    }
  }
}

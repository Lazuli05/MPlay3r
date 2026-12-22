import type { PhoneLayouts, PlayerParts, ResponsiveGrid } from './types'

function player(p: PlayerParts): ResponsiveGrid {
  const areas = [...(p.cover ? ['cover'] : []), 'strip', 'console']
  const rows = [...(p.cover ? ['auto'] : []), 'minmax(0, 1fr)', 'auto']
  return {
    wide: { columns: 'minmax(0, 1fr)', rows: rows.join(' '), areas, gap: '14px 0', padding: '4px 14px 10px' }
  }
}

export const phoneLayouts: PhoneLayouts = {
  player,
  console: {
    wide: {
      columns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
      rows: 'auto auto auto',
      areas: ['info info info', 'progress progress progress', 'beat-l transport beat-r'],
      gap: '10px 8px',
      padding: '14px 16px 14px'
    }
  },
  page: {
    wide: { columns: 'minmax(0, 1fr)', rows: 'minmax(0, 1fr) auto', areas: ['page', 'console'], gap: '0', padding: '0 14px 8px' }
  },
  pageConsole: {
    wide: {
      columns: '44px minmax(0, 1fr) auto',
      rows: 'auto',
      areas: ['art info transport'],
      gap: '0 12px',
      padding: '6px 8px 6px 6px'
    }
  }
}

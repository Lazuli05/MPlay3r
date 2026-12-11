import type { GridSpec, PlayerParts, ResponsiveGrid, ThemeDef } from './types'

const COLS = 'minmax(0, 0.8fr) minmax(0, 1.2fr) minmax(0, 1.2fr) minmax(0, 0.6fr)'
/** Nearly flush with the window top and bottom. */
const PAD = '12px var(--edge-x) 12px'

function g(spec: Omit<GridSpec, 'gap' | 'padding'> & Partial<GridSpec>): GridSpec {
  return { gap: '18px 28px', padding: PAD, ...spec }
}

/** Width of each side-by-side part, as a share of the band (the cover's size). */
const SHARE: Record<string, number> = { queue: 0.8, cover: 1, lyrics: 0.9 }
/** Cover size multiplier set by dragging its corner (queue & lyrics resize height only). */
const WIDTH_VAR: Record<string, string> = { queue: '1', cover: 'var(--np-cover, 1)', lyrics: '1' }
const VIZ_ROW = 'clamp(36px, 10cqh, 110px)'
const BEAT_ROW = 'clamp(18px, 3.6cqh, 30px)'
/** Widest the queue should ever stretch, so timestamps stay close to song titles. */
const MAX_QUEUE = '380px'

/**
 * Wide: the parts sit on evenly spaced lines across the stage. With three,
 * it is split in four and they centre on the three lines (the queue a little
 * further left, as its weight is on its left); with two, thirds; one, the
 * middle. glass.css places them from the --np-at-* fractions and sizes.
 * Each part is the band times its share times the size the user dragged it
 * to; the band shrinks so neighbours never overlap. The visualizer row is
 * always there, so turning it off moves nothing, and the console spans the
 * whole width, so resizing parts never changes it. The same arrangement
 * holds at every window width, so resizing the window is continuous too.
 */
function player(p: PlayerParts): ResponsiveGrid {
  const order = p.order.filter((k) => p[k])
  const n = order.length
  const term = (m: string): string => `${SHARE[m]}`
  // Fixed amounts in the formulas below scale down with the window instead of
  // staying fixed, so the layout adapts smoothly without crushing any list.
  const W = '(100cqw - 2 * var(--edge-x))'
  const ROOM_2 = 'clamp(72px, 10cqw, 160px)'
  const MIN_LIST = '240px'
  // The natural band: what fits at the parts' normal widths and inside row 1's
  // real height (even on short windows where the bottom rows take a larger share).
  // With three parts, divide the usable stage width by the sum of their shares
  // so the cover grows generously on large windows instead of staying cramped.
  const totalShare = order.map(term).join(' + ')
  const rowH = 'min(62cqh, max(72px, 100cqh - 210px))'
  const band =
    n === 2
      ? `min(${rowH}, calc((${W} - ${ROOM_2}) / (${term(order[0])} + ${term(order[1])})))`
      : n > 2
        ? `min(${rowH}, calc((${W} - 104px) / (${totalShare})))`
        : n === 1
          ? `min(${rowH}, calc((100cqw - 120px) / ${term(order[0])}))`
          : rowH
  const want = (m: string): string => `${band} * ${SHARE[m]} * ${WIDTH_VAR[m]}`

  // The cover is sized first (limited by the window and MIN_LIST for any
  // neighbouring list). Lyrics always take the full available width; queue
  // takes the full available width up to MAX_QUEUE so timestamps stay close.
  const GAP = 28
  const EDGE = 12
  const sizes: Record<string, string> = {}
  const regions: Record<string, string> = {}
  if (n === 1) {
    const m = order[0]
    sizes[m] =
      m === 'cover'
        ? `min(${want('cover')}, 100cqw - 120px)`
        : m === 'queue'
          ? `min(${MAX_QUEUE}, 100cqw - 120px)`
          : '100cqw - 120px'
  } else if (n === 2) {
    const c = order.indexOf('cover')
    if (c >= 0) {
      sizes.cover = `min(${want('cover')}, ${W} - ${ROOM_2} - ${MIN_LIST})`
      const o = order[1 - c]
      const rest = `max(${MIN_LIST}, ${W} - ${ROOM_2} - var(--np-cover-size))`
      sizes[o] = o === 'queue' ? `min(${MAX_QUEUE}, ${rest})` : rest
    } else {
      sizes.queue = `min(${MAX_QUEUE}, (${W} - ${ROOM_2}) / 2)`
      sizes.lyrics = `max(${MIN_LIST}, ${W} - ${ROOM_2} - var(--np-queue-size))`
    }
  } else if (n > 2) {
    // The cover first: as big as asked, leaving each part on either side at
    // least MIN_W (and the gaps), and inside the window.
    const ic = order.indexOf('cover')
    const cl = (ic + 1) / (n + 1)
    // Each part beside the cover keeps at least MIN_W so titles stay readable.
    const MIN_W = `min(230px, (${W} - ${(n - 1) * GAP}px) / ${n} * 0.8)`
    const room = (dist: string, k: number): string => `${dist} - ${EDGE}px - ${k} * (${MIN_W} + ${GAP}px)`
    sizes.cover = `min(${want('cover')}, 2 * min(${room(`${W} * ${cl.toFixed(4)}`, ic)}, ${room(`${W} * ${(1 - cl).toFixed(4)}`, n - 1 - ic)}))`
    const C = 'var(--np-cover-size)'
    const coverL = `${W} * ${cl.toFixed(4)} - ${C} / 2`
    const coverR = `${W} * ${cl.toFixed(4)} + ${C} / 2`
    // Each other part fills its share of the room between the window edge and
    // the cover (lyrics at full width, queue capped at MAX_QUEUE).
    const sides = [order.slice(0, ic), order.slice(ic + 1)]
    sides.forEach((parts, side) => {
      const lo0 = side === 0 ? `${EDGE}px` : `${coverR} + ${GAP}px`
      const hi0 = side === 0 ? `${coverL} - ${GAP}px` : `${W} - ${EDGE}px`
      const k = parts.length
      parts.forEach((m, j) => {
        const share = `((${hi0}) - (${lo0}) - ${(k - 1) * GAP}px) / ${k}`
        const lo = `${lo0} + (${share} + ${GAP}px) * ${j}`
        const hi = `${lo} + ${share}`
        sizes[m] = m === 'queue' ? `min(${MAX_QUEUE}, ${share})` : share
        const i = order.indexOf(m)
        const s = `var(--np-${m}-size)`
        regions[m] = `clamp(${lo}, ${W} * ${((i + 1) / (n + 1)).toFixed(4)} - ${s} / 2 + var(--np-nudge-${m}, 0px), ${hi} - ${s})`
      })
    })
    regions.cover = coverL
  }

  const vars: Record<string, string> = { '--band': band, '--band-h': band }
  for (const m of ['queue', 'cover', 'lyrics']) vars[`--np-${m}-size`] = sizes[m] ? `calc(${sizes[m]})` : `calc(${want(m)})`
  order.forEach((m, i) => (vars[`--np-at-${m}`] = ((i + 1) / (n + 1)).toFixed(4)))
  if (!p.cover) vars['--np-at-cover'] = '0.5'
  // The beat meter's middle: under the cover, or the middle of the stage.
  vars['--np-beat-mid'] = p.beatCentred || !p.cover ? '50%' : 'calc(var(--np-x-cover) + var(--np-cover-size) / 2)'
  // Queue and lyrics are left-aligned lists, heavy on their left: each moves
  // a little further out toward its own edge, away from the middle.
  for (const m of ['queue', 'lyrics']) {
    const i = order.indexOf(m as 'queue' | 'lyrics')
    const at = (i + 1) / (n + 1)
    vars[`--np-nudge-${m}`] = i < 0 || at === 0.5 ? '0px' : `calc(${W} * ${at < 0.5 ? -0.07 : 0.07})`
  }
  // Where each part's left edge goes (glass.css keeps it inside the stage).
  for (const m of order) {
    const s = `var(--np-${m}-size)`
    if (n === 2) {
      // Distribute free space evenly between outer margins (26% each) and the
      // centre gap (48%) so the two parts stay balanced without a wide canyon.
      const edge = `max(16px, (100% - var(--np-${order[0]}-size) - var(--np-${order[1]}-size)) * 0.26)`
      vars[`--np-x-${m}`] = m === order[0] ? `calc(${edge})` : `calc(100% - ${s} - ${edge})`
    } else if (regions[m]) {
      vars[`--np-x-${m}`] = `calc(${regions[m]})`
    } else {
      vars[`--np-x-${m}`] = `calc(100% * var(--np-at-${m}) - ${s} / 2 + var(--np-nudge-${m}, 0px))`
    }
  }

  const cols = n ? order : ['.']
  const all = (name: string): string => cols.map(() => name).join(' ')
  // The beat row is always there (empty without the meter), so turning the
  // meter on or off moves nothing.
  const wideAreas = [cols.join(' '), all(p.beat ? 'beat' : '.')]
  const wideRows = ['minmax(0, 1fr)', BEAT_ROW]
  wideAreas.push(all(p.visualizer ? 'visualizer' : '.'), all('console'))
  wideRows.push(VIZ_ROW, 'auto')

  const wide = g({
    columns: cols.map(() => 'minmax(0, 1fr)').join(' '),
    rows: wideRows.join(' '),
    areas: wideAreas,
    gap: '14px 0',
    vars
  })

  if (n < 2) return { wide }

  // Very narrow: stack all parts vertically with the album cover on top.
  const stacked = [
    ...(p.cover ? ['cover'] : []),
    ...order.filter((m) => m !== 'cover')
  ]
  const narrowAreas = [...stacked]
  const narrowRows: string[] = stacked.map((m) =>
    m === 'cover'
      ? (n > 2 ? 'clamp(84px, 26cqh, 260px)' : 'clamp(100px, 34cqh, 320px)')
      : 'minmax(0, 1fr)'
  )
  if (p.beat) {
    narrowAreas.push('beat')
    narrowRows.push(BEAT_ROW)
  }
  if (p.visualizer) {
    narrowAreas.push('visualizer')
    narrowRows.push(VIZ_ROW)
  }
  narrowAreas.push('console')
  narrowRows.push('auto')

  const narrow = g({
    columns: 'minmax(0, 1fr)',
    rows: narrowRows.join(' '),
    areas: narrowAreas,
    gap: '12px 0',
    padding: '14px var(--edge-x) 12px'
  })

  if (n === 3) {
    // Half-screen / square-ish ratio (520..960px): album art top-left, queue
    // beside it on the top-right (capped at MAX_QUEUE), and full-width lyrics underneath.
    const splitAreas = ['. cover queue .', 'lyrics lyrics lyrics lyrics']
    const splitRows: string[] = ['var(--split-cover)', 'minmax(0, 1fr)']
    if (p.beat) {
      splitAreas.push('. beat beat .')
      splitRows.push(BEAT_ROW)
    }
    if (p.visualizer) {
      splitAreas.push('visualizer visualizer visualizer visualizer')
      splitRows.push(VIZ_ROW)
    }
    splitAreas.push('console console console console')
    splitRows.push('auto')

    const splitCover = 'clamp(150px, min(40cqw, 36cqh), 360px)'
    const splitQueue = `min(${MAX_QUEUE}, calc(100cqw - 2 * var(--edge-x) - 60px - var(--split-cover)))`

    const medium = g({
      columns: 'minmax(0, 1fr) var(--split-cover) var(--split-queue) minmax(0, 1fr)',
      rows: splitRows.join(' '),
      areas: splitAreas,
      gap: '14px 20px',
      padding: '16px var(--edge-x) 12px',
      vars: { '--split-cover': splitCover, '--split-queue': splitQueue }
    })

    return { wide, medium, mediumBreakpoint: 960, narrow, breakpoint: 520 }
  }

  return { wide, narrow, breakpoint: 680 }
}

export const glass: ThemeDef = {
  id: 'glass',
  name: 'Liquid Glass',
  description: 'Frosted, light-bending panels over the blurred cover art.',
  fonts: { display: "'Manrope Variable', 'Segoe UI Variable', system-ui, sans-serif", body: "'Manrope Variable', 'Segoe UI Variable', system-ui, sans-serif" },
  defaults: { visualizer: 'bars', beat: 'glow' },
  albumTint: true,
  layouts: {
    player,
    page: {
      wide: g({ columns: COLS, rows: 'minmax(0, 1fr) auto', areas: ['page page page page', 'console console console console'] })
    },
    // One arrangement at every width, so resizing never jumps: the sides are
    // groups (cover and song; knob and format) around the time bar and the
    // buttons, with a kick and a snare meter either side of the buttons.
    // Everything scales with the bar's own width (glass.css sets the sizes
    // on the bar, a container): with room to spare the sides are equal and
    // the buttons sit in the exact middle; as it narrows the meters give way
    // first (shrinking and fading out), and the song keeps a minimum that
    // scales with the bar, so it always has the room it needs.
    console: {
      wide: {
        columns: 'minmax(var(--bar-song-min), 1fr) minmax(0, 0.42fr) auto minmax(0, 0.42fr) minmax(var(--bar-vol-min), 1fr)',
        rows: 'auto auto',
        areas: ['left progress progress progress right', 'left beat-l transport beat-r right'],
        gap: 'var(--bar-row-gap) var(--bar-gap)',
        padding: 'var(--bar-pad-y) var(--bar-pad-x)'
      }
    },
    panelConsole: {
      wide: {
        columns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
        rows: 'auto auto auto',
        areas: ['progress progress progress', 'transport transport transport', 'beat-l volume beat-r'],
        gap: '12px 14px',
        padding: '14px 16px 16px'
      }
    }
  }
}

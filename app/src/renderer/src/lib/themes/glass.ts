import type { GridSpec, PlayerParts, ResponsiveGrid, ThemeDef } from './types'

const COLS = 'minmax(0, 0.8fr) minmax(0, 1.2fr) minmax(0, 1.2fr) minmax(0, 0.6fr)'
/** Below this layout width the page stacks (the "half page" view). */
const BREAK = 1100
/** Nearly flush with the window top and bottom. */
const PAD = '12px 32px 12px'

function g(spec: Omit<GridSpec, 'gap' | 'padding'> & Partial<GridSpec>): GridSpec {
  return { gap: '18px 28px', padding: PAD, ...spec }
}

/** Width of each side-by-side part, as a share of the band (the cover's size). */
const SHARE: Record<string, number> = { queue: 0.74, cover: 1, lyrics: 0.9 }
/** Size multipliers the user sets by dragging each part's corner (CSS variables). */
const WIDTH_VAR: Record<string, string> = { queue: 'var(--np-queue-w, 1)', cover: 'var(--np-cover, 1)', lyrics: 'var(--np-lyrics-w, 1)' }
const VIZ_ROW = 'clamp(60px, 11vh, 110px)'
const BEAT_ROW = '30px'

/**
 * Wide: the parts sit on evenly spaced lines across the stage. With three,
 * it is split in four and they centre on the three lines (the queue a little
 * further left, as its weight is on its left); with two, thirds; one, the
 * middle. glass.css places them from the --np-at-* fractions and sizes.
 * Each part is the band times its share times the size the user dragged it
 * to; the band shrinks so neighbours never overlap. The visualizer row is
 * always there, so turning it off moves nothing, and the console spans the
 * whole width, so resizing parts never changes it. Narrow: it stacks.
 */
function player(p: PlayerParts): ResponsiveGrid {
  const order = p.order.filter((k) => p[k])
  const n = order.length
  const term = (m: string): string => `${SHARE[m]}`
  // The natural band: what fits at the parts' normal widths. Heights follow it,
  // so they track the window but never how wide anything has been dragged.
  const pairs = order.slice(1).map((m, i) => `(${term(order[i])} + ${term(m)})`)
  const band =
    n === 2
      ? `min(62cqh, calc((100cqw - 320px) / (${term(order[0])} + ${term(order[1])})))`
      : n > 2
        ? `min(62cqh, calc((${(200 / (n + 1)).toFixed(3)}cqw - 56px) / max(${pairs.join(', ')})))`
        : n === 1
          ? `min(62cqh, calc((100cqw - 120px) / ${term(order[0])}))`
          : '62cqh'
  const want = (m: string): string => `${band} * ${SHARE[m]} * ${WIDTH_VAR[m]}`

  // The cover is sized first, limited only by the window; the queue and lyrics
  // each get what they ask for, capped by the room on their side of it. So the
  // cover can squeeze them, but they never squeeze it or each other.
  const W = '(100cqw - 64px)'
  const line = `${W} / ${n + 1}`
  const GAP = 28
  const EDGE = 12
  const MIN_HALF = 90
  const at = (i: number): string => `${W} * ${((i + 1) / (n + 1)).toFixed(4)}`
  const sizes: Record<string, string> = {}
  const regions: Record<string, string> = {}
  if (n === 1) {
    sizes[order[0]] = `min(${want(order[0])}, 100cqw - 120px)`
  } else if (n === 2) {
    const c = order.indexOf('cover')
    if (c >= 0) {
      sizes.cover = `min(${want('cover')}, 100cqw - 320px - ${MIN_HALF * 2}px)`
      const o = order[1 - c]
      sizes[o] = `max(120px, min(${want(o)}, 100cqw - 320px - var(--np-cover-size)))`
    } else for (const m of order) sizes[m] = `max(120px, min(${want(m)}, (100cqw - 320px) / 2))`
  } else if (n > 2) {
    // The cover first: as big as asked, leaving each part on either side at
    // least MIN_W (and the gaps), and inside the window.
    const ic = order.indexOf('cover')
    const cl = (ic + 1) / (n + 1)
    const MIN_W = 180
    const room = (dist: string, k: number): string => `${dist} - ${EDGE}px - ${k * (MIN_W + GAP)}px`
    sizes.cover = `min(${want('cover')}, 2 * min(${room(`${W} * ${cl.toFixed(4)}`, ic)}, ${room(`${W} * ${(1 - cl).toFixed(4)}`, n - 1 - ic)}))`
    const C = 'var(--np-cover-size)'
    const coverL = `${W} * ${cl.toFixed(4)} - ${C} / 2`
    const coverR = `${W} * ${cl.toFixed(4)} + ${C} / 2`
    // Each other part may use its share of the room between the window edge
    // and the cover: centred on its line while it fits, sliding outward when not.
    const sides = [order.slice(0, ic), order.slice(ic + 1)]
    sides.forEach((parts, side) => {
      const lo0 = side === 0 ? `${EDGE}px` : `${coverR} + ${GAP}px`
      const hi0 = side === 0 ? `${coverL} - ${GAP}px` : `${W} - ${EDGE}px`
      const k = parts.length
      parts.forEach((m, j) => {
        const share = `((${hi0}) - (${lo0}) - ${(k - 1) * GAP}px) / ${k}`
        const lo = `${lo0} + (${share} + ${GAP}px) * ${j}`
        const hi = `${lo} + ${share}`
        sizes[m] = `max(120px, min(${want(m)}, ${share}))`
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
      // Outer margins take 0.15 of the free space each, the gap between the rest.
      const edge = `(100% - var(--np-${order[0]}-size) - var(--np-${order[1]}-size)) * 0.115`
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

  const k = Math.max(1, n)
  const span = (name: string): string => Array(k).fill(name).join(' ')
  const narrowAreas = [cols.join(' '), span(p.beat ? 'beat' : '.')]
  const narrowRows = ['minmax(0, 1fr)', BEAT_ROW]
  narrowAreas.push(span(p.visualizer ? 'visualizer' : '.'), span('console'))
  narrowRows.push('clamp(56px, 10vh, 110px)', 'auto')

  return {
    wide: g({
      columns: cols.map(() => 'minmax(0, 1fr)').join(' '),
      rows: wideRows.join(' '),
      areas: wideAreas,
      gap: '14px 0',
      vars
    }),
    narrow: g({
      columns: Array(k).fill('minmax(0, 1fr)').join(' '),
      rows: narrowRows.join(' '),
      areas: narrowAreas,
      padding: '12px 18px 10px',
      gap: '14px 20px',
      vars: { '--band': `min(52cqh, calc((100cqw - ${36 + (k - 1) * 20}px) / ${k}))`, '--np-cover-size': 'var(--band)', '--band-h': 'var(--band)' }
    }),
    breakpoint: BREAK
  }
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
      wide: g({ columns: COLS, rows: 'minmax(0, 1fr) auto', areas: ['page page page page', 'console console console console'] }),
      narrow: g({ columns: '1fr', rows: 'minmax(0, 1fr) auto', areas: ['page', 'console'] }),
      // Same switch point as Now Playing, so the console changes in step.
      breakpoint: BREAK
    },
    // The sides are groups (cover and song; knob and format), so the time
    // bar, the buttons and the kick / snare meters beside them sit in the
    // exact middle. Pages use the same.
    console: {
      wide: {
        columns: 'minmax(0, 1fr) minmax(60px, 0.42fr) auto minmax(60px, 0.42fr) minmax(0, 1fr)',
        rows: 'auto auto',
        areas: ['left progress progress progress right', 'left beat-l transport beat-r right'],
        gap: '8px 24px',
        padding: '12px 16px'
      },
      // Narrower: the song stays (it matters most) and gets all the room the
      // smaller controls give up; the volume keeps the right, and kick and
      // snare share one meter beside the buttons (no space when it's off).
      narrow: {
        // The song side takes the larger share of the spare room, but the volume
        // side grows too, so with room to spare the buttons stay near the middle.
        columns: 'minmax(0, 1.4fr) auto fit-content(96px) minmax(104px, 1fr)',
        rows: 'auto auto',
        areas: ['left progress progress right', 'left transport beat right'],
        gap: '6px 12px',
        padding: '10px 14px'
      },
      breakpoint: 1000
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

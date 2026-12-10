// Keeps text and accents readable over whatever colour the album makes the
// background: picks light or dark text by real contrast, and shifts the
// album's accent lighter or darker (same hue) until it stands out enough.

export type Rgb = [number, number, number]

/** WCAG relative luminance, 0..1. */
export function luminance([r, g, b]: number[]): number {
  const lin = (c: number): number => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio between two luminances, 1..21. */
export function contrast(la: number, lb: number): number {
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

/** True when dark text reads better than white on this background. */
export function prefersDarkText(bgLum: number): boolean {
  return contrast(bgLum, 0) > contrast(bgLum, 1)
}

/**
 * The colour, made lighter (on dark backgrounds) or darker (on light ones)
 * with its hue kept, until it reaches `min` contrast against the background.
 * `darker` says which way (to match the text it sits with); by default the
 * way that can reach more contrast.
 */
export function readable(c: number[], bgLum: number, min: number, darker = prefersDarkText(bgLum)): Rgb {
  if (contrast(luminance(c), bgLum) >= min) return [c[0], c[1], c[2]]
  const [h, s, l] = toHsl(c)
  let best: Rgb = [c[0], c[1], c[2]]
  for (let i = 1; i <= 40; i++) {
    const nl = darker ? l * (1 - i / 40) : l + (1 - l) * (i / 40)
    best = toRgb(h, s, nl)
    if (contrast(luminance(best), bgLum) >= min) break
  }
  return best
}

function toHsl([r, g, b]: number[]): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255
  const max = Math.max(R, G, B), min = Math.min(R, G, B)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  return [h / 6, s, l]
}

function toRgb(h: number, s: number, l: number): Rgb {
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number): number => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)]
}

/** What a text colour needs from the background behind one area. */
export interface Judgement {
  /** The text is dark (the area is light). */
  darkText: boolean
  /** The text colour: white, or a grey just dark enough to read. */
  ink: Rgb
  /** The background luminance an accent must stand out against. */
  accentAgainst: number
}

/** Below this contrast white text gives way to dark text. */
const MIN = 3
/** Dark text is only as dark as it needs to be to reach this. */
const TARGET = 4.5

/** The grey (0..255) with this luminance. */
function grey(lum: number): number {
  const v = lum <= 0.0031308 ? 12.92 * lum : 1.055 * lum ** (1 / 2.4) - 0.055
  return Math.round(Math.min(1, Math.max(0, v)) * 255)
}

/**
 * The glass backdrop as drawn on a `w`×`h` window, as a function from a
 * window point to the luminance there: the cover (already filtered,
 * `grid`×`grid` colours) scaled to cover the window and zoomed 1.45×,
 * shown at 90% over black, under the theme's vignette and top-to-bottom shade.
 */
export function backdropSampler(cells: number[][], grid: number, w: number, h: number): (px: number, py: number) => number {
  const span = Math.max(w, h) * 1.45
  const fw = w / span
  const fh = h / span
  return (px, py) => {
    const x = px / w
    const y = py / h
    const u = Math.min(grid - 1, Math.max(0, Math.floor((0.5 + (x - 0.5) * fw) * grid)))
    const v = Math.min(grid - 1, Math.max(0, Math.floor((0.5 + (y - 0.5) * fh) * grid)))
    const c = cells[Math.min(cells.length - 1, v * grid + u)]
    // Vignette: clear out to 30% of the ellipse, then up to 50% black.
    const d = Math.hypot((x - 0.5) / 1.3, y - 0.35)
    const vignette = Math.min(1, Math.max(0, (d - 0.3) / 0.7)) * 0.5
    const shade = 0.05 + 0.3 * Math.min(1, Math.max(0, y))
    const k = 0.9 * (1 - vignette) * (1 - shade)
    return luminance([c[0] * k, c[1] * k, c[2] * k])
  }
}

/**
 * One text colour for a whole area, from the background luminances across it.
 * Text is white while white reads well enough on all but the lightest few
 * spots; past that it turns a grey that is only as dark as the darker spots
 * need, so a light area gets mid-grey text and only a mid-tone one gets
 * near-black.
 */
export function judge(lums: number[]): Judgement {
  const sorted = [...lums].sort((a, b) => a - b)
  const at = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
  const light = at(0.85) // the lightest spots, which light text struggles on
  const dark = at(0.15) // the darkest, which dark text struggles on
  if (contrast(1, light) >= MIN || contrast(1, light) >= contrast(0, dark)) {
    return { darkText: false, ink: [255, 255, 255], accentAgainst: light }
  }
  const v = grey(Math.max(0, (dark + 0.05) / TARGET - 0.05))
  return { darkText: true, ink: [v, v, v], accentAgainst: dark }
}

type Rect = { left: number; top: number; width: number; height: number }

/** Samples window rectangles (a section's parts) on a grid and judges them as one. */
export function judgeRects(sample: (px: number, py: number) => number, rects: Rect[]): Judgement {
  const lums: number[] = []
  for (const r of rects) {
    // About one sample per 40px, at least 4 each way.
    const nx = Math.max(4, Math.min(16, Math.round(r.width / 40)))
    const ny = Math.max(4, Math.min(16, Math.round(r.height / 40)))
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) lums.push(sample(r.left + (r.width * (i + 0.5)) / nx, r.top + (r.height * (j + 0.5)) / ny))
  }
  return judge(lums)
}

export interface Backdrop extends Judgement {
  /** The cover's average colour as the backdrop roughly shows it. */
  mean: number[]
}

/** Judges the whole area above the control bar, for the page-wide tone. */
export function judgeBackdrop(cells: number[][], grid: number, w: number, h: number): Backdrop {
  const sample = backdropSampler(cells, grid, w, h)
  const lums: number[] = []
  const N = 10
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) lums.push(sample((w * (i + 0.5)) / N, (h * 0.82 * (j + 0.5)) / N))
  const sum = [0, 0, 0]
  for (const c of cells) { sum[0] += c[0]; sum[1] += c[1]; sum[2] += c[2] }
  const k = 0.9 * 0.8 / cells.length
  return { ...judge(lums), mean: [sum[0] * k, sum[1] * k, sum[2] * k] }
}

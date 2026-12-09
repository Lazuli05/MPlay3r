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
 */
export function readable(c: number[], bgLum: number, min: number): Rgb {
  if (contrast(luminance(c), bgLum) >= min) return [c[0], c[1], c[2]]
  const [h, s, l] = toHsl(c)
  const darker = prefersDarkText(bgLum)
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

/** What a text colour needs from the background behind one element. */
export interface Judgement {
  /** Dark text reads better than white over most of the area. */
  darkText: boolean
  /** The background luminance an accent must stand out against. */
  accentAgainst: number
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

/** Luminance of the theme's dark text colour (#14121a). */
const DARK_INK = luminance([20, 18, 26])

/** Picks the text colour that reads best across a set of background luminances. */
export function judge(lums: number[]): Judgement {
  // Contrast past 7:1 doesn't read any better, so cap it; log so a few very
  // poor spots weigh more than many very good ones.
  const score = (ink: number): number => lums.reduce((s, l) => s + Math.log(Math.min(7, contrast(l, ink))), 0)
  const darkText = score(DARK_INK) > score(1)
  const sorted = [...lums].sort((a, b) => a - b)
  // White text struggles on the lightest spots, dark text on the darkest.
  const at = darkText ? 0.15 : 0.85
  return { darkText, accentAgainst: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))] }
}

/** Samples a window rectangle on a small grid and judges it. */
export function judgeRect(sample: (px: number, py: number) => number, r: { left: number; top: number; width: number; height: number }): Judgement {
  const lums: number[] = []
  const nx = 5, ny = 3
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) lums.push(sample(r.left + (r.width * (i + 0.5)) / nx, r.top + (r.height * (j + 0.5)) / ny))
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

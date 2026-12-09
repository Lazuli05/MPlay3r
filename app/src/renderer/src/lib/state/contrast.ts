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

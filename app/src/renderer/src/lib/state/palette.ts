// Pulls two colours out of a cover image: a vivid accent and a deep base.

export interface Palette {
  /** Vivid colour for accents, bright enough to read on dark glass. */
  accent: [number, number, number]
  /** Darker average colour for backgrounds. */
  base: [number, number, number]
  /** The cover's plain average colour. */
  avg: [number, number, number]
  /**
   * The cover shrunk to GRID×GRID with the glass backdrop's colour filters
   * applied (rows top to bottom), for judging what sits behind the text.
   */
  backdrop: number[][] | null
}

export const GRID = 12

export const NEUTRAL: Palette = { accent: [120, 190, 255], base: [24, 30, 44], avg: [40, 50, 72], backdrop: null }

export async function paletteFromImage(src: string | null): Promise<Palette> {
  if (!src) return NEUTRAL
  const img = new Image()
  img.decoding = 'async'
  img.src = src
  try {
    await img.decode()
  } catch {
    return NEUTRAL
  }
  const size = 32
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return NEUTRAL
  ctx.drawImage(img, 0, 0, size, size)
  const { data } = ctx.getImageData(0, 0, size, size)

  let sr = 0, sg = 0, sb = 0
  let best: [number, number, number] = NEUTRAL.accent
  let bestScore = -1
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2]
    sr += r; sg += g; sb += b
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    const sat = max === 0 ? 0 : (max - min) / max
    const val = max / 255
    // Prefer saturated mid-to-bright colours; ignore near-black and near-white.
    const score = sat * sat * (val > 0.2 ? val : 0) * (val > 0.97 && sat < 0.1 ? 0 : 1)
    if (score > bestScore) {
      bestScore = score
      best = [r, g, b]
    }
  }
  const n = data.length / 4
  const avg: [number, number, number] = [sr / n, sg / n, sb / n]

  const accent = bestScore < 0.05 ? lift(avg, 0.55) : lift(best, 0.35)
  const base = scale(avg, 0.45)
  return { accent: round(accent), base: round(base), avg: round(avg), backdrop: filtered(img) }
}

/** The cover as the backdrop shows it (saturated, dimmed), shrunk to GRID×GRID. */
function filtered(img: HTMLImageElement): number[][] | null {
  const canvas = document.createElement('canvas')
  canvas.width = GRID
  canvas.height = GRID
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.imageSmoothingQuality = 'high'
  ctx.filter = 'saturate(1.8) brightness(0.85)'
  ctx.drawImage(img, 0, 0, GRID, GRID)
  const { data } = ctx.getImageData(0, 0, GRID, GRID)
  const out: number[][] = []
  for (let i = 0; i < data.length; i += 4) out.push([data[i], data[i + 1], data[i + 2]])
  return out
}

/** Mixes towards white until relative luminance reaches `min`. */
function lift(c: [number, number, number], min: number): [number, number, number] {
  let out = c
  for (let i = 0; i < 10 && luminance(out) < min; i++) {
    out = [out[0] + (255 - out[0]) * 0.18, out[1] + (255 - out[1]) * 0.18, out[2] + (255 - out[2]) * 0.18]
  }
  return out
}

function scale(c: [number, number, number], k: number): [number, number, number] {
  return [c[0] * k, c[1] * k, c[2] * k]
}

function round(c: [number, number, number]): [number, number, number] {
  return [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])]
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number): number => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

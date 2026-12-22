import { luminance, type Rgb } from './contrast'

export interface Palette {
  accent: Rgb
  base: Rgb
  avg: Rgb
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
  const ctx = square(size)
  if (!ctx) return NEUTRAL
  ctx.drawImage(img, 0, 0, size, size)
  const { data } = ctx.getImageData(0, 0, size, size)

  let sr = 0, sg = 0, sb = 0
  let best: Rgb = NEUTRAL.accent
  let bestScore = -1
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2]
    sr += r; sg += g; sb += b
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    const sat = max === 0 ? 0 : (max - min) / max
    const val = max / 255
    const score = sat * sat * (val > 0.2 ? val : 0) * (val > 0.97 && sat < 0.1 ? 0 : 1)
    if (score > bestScore) {
      bestScore = score
      best = [r, g, b]
    }
  }
  const n = data.length / 4
  const avg: Rgb = [sr / n, sg / n, sb / n]

  const accent = bestScore < 0.05 ? lift(avg, 0.55) : lift(best, 0.35)
  const base = each(avg, (v) => v * 0.45)
  return { accent: each(accent, Math.round), base: each(base, Math.round), avg: each(avg, Math.round), backdrop: filtered(img) }
}

function square(size: number): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  return canvas.getContext('2d', { willReadFrequently: true })
}

function filtered(img: HTMLImageElement): number[][] | null {
  const ctx = square(GRID)
  if (!ctx) return null
  ctx.imageSmoothingQuality = 'high'
  ctx.filter = 'saturate(1.8) brightness(0.85)'
  ctx.drawImage(img, 0, 0, GRID, GRID)
  const { data } = ctx.getImageData(0, 0, GRID, GRID)
  const out: number[][] = []
  for (let i = 0; i < data.length; i += 4) out.push([data[i], data[i + 1], data[i + 2]])
  return out
}

function lift(c: Rgb, min: number): Rgb {
  let out = c
  for (let i = 0; i < 10 && luminance(out) < min; i++) out = each(out, (v) => v + (255 - v) * 0.18)
  return out
}

const each = (c: Rgb, f: (v: number) => number): Rgb => [f(c[0]), f(c[1]), f(c[2])]

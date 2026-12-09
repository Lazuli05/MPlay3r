// Visualizers are plain draw functions, so adding one is one entry here.
// Each gets smoothed band levels (0..1) and the theme's colours every frame.

import { settings, type VizVariant } from '../../state/settings.svelte'

export interface VizColors {
  a: string
  b: string
  glow: string
}

export interface Visualizer {
  name: string
  /** Called every animation frame. `ctx` is already scaled for the display. */
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, bands: Float32Array, c: VizColors, state: Record<string, unknown>): void
}

const bars: Visualizer = {
  name: 'Bars',
  draw(ctx, w, h, all, c) {
    ctx.clearRect(0, 0, w, h)
    const bands = resample(all, settings.vizBars)
    const n = bands.length
    const gap = Math.max(2, Math.round(w / n / 4.5))
    const bw = (w - gap * (n - 1)) / n
    const grad = ctx.createLinearGradient(0, h, 0, 0)
    grad.addColorStop(0, c.a)
    grad.addColorStop(1, c.b)
    ctx.shadowColor = c.glow
    ctx.shadowBlur = 12
    for (let i = 0; i < n; i++) {
      const v = bands[i]
      const bh = Math.max(2, v * h * 0.92)
      const x = i * (bw + gap)
      ctx.fillStyle = grad
      roundRect(ctx, x, h - bh, bw, bh, Math.min(bw / 2, 4))
    }
    ctx.shadowBlur = 0
  }
}

/** Frames of history the trail keeps; older ones are drawn fainter. */
const TRAIL_FRAMES = 14

const trail: Visualizer = {
  name: 'Line with trail',
  draw(ctx, w, h, bands, c, state) {
    // The trail is redrawn from recent frames each time. (Fading the canvas
    // in place never quite reaches zero and leaves a haze with hard edges.)
    ctx.clearRect(0, 0, w, h)
    const history = (state.history ??= []) as Float32Array[]
    history.push(bands.slice())
    if (history.length > TRAIL_FRAMES) history.shift()

    const grad = ctx.createLinearGradient(0, 0, w, 0)
    grad.addColorStop(0, c.a)
    grad.addColorStop(1, c.b)
    ctx.strokeStyle = grad
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'

    for (let f = 0; f < history.length; f++) {
      const newest = f === history.length - 1
      const age = (f + 1) / history.length
      ctx.globalAlpha = newest ? 1 : age * age * 0.45
      ctx.lineWidth = newest ? 2.2 : 1.4
      ctx.shadowColor = c.glow
      ctx.shadowBlur = newest ? 14 : 0
      line(ctx, w, h, history[f])
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    ctx.shadowBlur = 0
  }
}

function line(ctx: CanvasRenderingContext2D, w: number, h: number, bands: Float32Array): void {
  const n = bands.length
  const x = (i: number): number => (i / (n - 1)) * w
  const y = (i: number): number => h - 4 - bands[i] * (h - 10)
  ctx.beginPath()
  ctx.moveTo(x(0), y(0))
  for (let i = 1; i < n - 1; i++) {
    ctx.quadraticCurveTo(x(i), y(i), (x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2)
  }
  ctx.lineTo(x(n - 1), y(n - 1))
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, [r, r, 0, 0])
  ctx.fill()
}

export const VISUALIZERS: Record<VizVariant, Visualizer> = { bars, trail }
export const VIZ_ORDER: VizVariant[] = ['bars', 'trail']

/** Averages the analyser's bands down (or spreads them up) to `n` bars. */
function resample(bands: Float32Array, n: number): Float32Array {
  const m = bands.length
  if (!n || n === m) return bands
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = (i * m) / n
    const b = ((i + 1) * m) / n
    let sum = 0
    let weight = 0
    for (let j = Math.floor(a); j < Math.ceil(b); j++) {
      const wgt = Math.min(b, j + 1) - Math.max(a, j)
      sum += bands[Math.min(m - 1, j)] * wgt
      weight += wgt
    }
    out[i] = weight ? sum / weight : 0
  }
  return out
}

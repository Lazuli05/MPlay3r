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

/** Gradients are rebuilt only when the size or colours change, not every frame. */
function gradient(state: Record<string, unknown>, ctx: CanvasRenderingContext2D, key: string, x0: number, y0: number, x1: number, y1: number, c: VizColors): CanvasGradient {
  const k = `${key}|${x0},${y0},${x1},${y1}|${c.a}|${c.b}`
  const hit = state.gradKey === k ? (state.grad as CanvasGradient | undefined) : undefined
  if (hit) return hit
  const g = ctx.createLinearGradient(x0, y0, x1, y1)
  g.addColorStop(0, c.a)
  g.addColorStop(1, c.b)
  state.gradKey = k
  state.grad = g
  return g
}

const bars: Visualizer = {
  name: 'Bars',
  draw(ctx, w, h, all, c, state) {
    ctx.clearRect(0, 0, w, h)
    const bands = resample(all, settings.vizBars, state)
    const n = bands.length
    const gap = Math.max(2, Math.round(w / n / 4.5))
    const bw = (w - gap * (n - 1)) / n
    ctx.fillStyle = gradient(state, ctx, 'bars', 0, h, 0, 0, c)
    // Glow: a soft wider copy underneath (canvas shadowBlur is far costlier).
    ctx.globalAlpha = 0.22
    // Batch non-overlapping rectangles. On narrow screens paint alternate
    // glows separately so their overlapping edges still blend.
    const stride = gap < 4 ? 2 : 1
    for (let start = 0; start < stride; start++) {
      ctx.beginPath()
      for (let i = start; i < n; i += stride) {
        const bh = Math.max(2, bands[i] * h * 0.92)
        roundRect(ctx, i * (bw + gap) - 2, h - bh - 2, bw + 4, bh + 2, Math.min(bw / 2 + 2, 6))
      }
      ctx.fill()
    }
    ctx.globalAlpha = 1
    ctx.beginPath()
    for (let i = 0; i < n; i++) {
      const bh = Math.max(2, bands[i] * h * 0.92)
      roundRect(ctx, i * (bw + gap), h - bh, bw, bh, Math.min(bw / 2, 4))
    }
    ctx.fill()
  }
}

const trail: Visualizer = {
  name: 'Line with trail',
  draw(ctx, w, h, bands, c, state) {
    // The trail is redrawn from recent frames each time. (Fading the canvas
    // in place never quite reaches zero and leaves a haze with hard edges.)
    ctx.clearRect(0, 0, w, h)
    if (state.width !== w || state.height !== h) {
      state.width = w
      state.height = h
      state.history = []
    }
    const history = state.history as Path2D[]
    // Settings > Trail length: how many recent frames are kept; older ones are fainter.
    // Build each curve once, then reuse it as it fades.
    while (history.length >= Math.max(1, settings.vizTrail)) history.shift()
    history.push(line(w, h, bands))

    ctx.strokeStyle = gradient(state, ctx, 'trail', 0, 0, w, 0, c)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'

    for (let f = 0; f < history.length; f++) {
      const newest = f === history.length - 1
      const age = (f + 1) / history.length
      if (newest) {
        // Glow: a wide faint stroke under the line.
        ctx.globalAlpha = 0.25
        ctx.lineWidth = 7
        ctx.stroke(history[f])
      }
      ctx.globalAlpha = newest ? 1 : age * age * 0.45
      ctx.lineWidth = newest ? 2.2 : 1.4
      ctx.stroke(history[f])
    }
    ctx.globalAlpha = 1
  }
}

function line(w: number, h: number, bands: Float32Array): Path2D {
  const n = bands.length
  const x = (i: number): number => (i / (n - 1)) * w
  const y = (i: number): number => h - 4 - bands[i] * (h - 10)
  const ctx = new Path2D()
  ctx.moveTo(x(0), y(0))
  for (let i = 1; i < n - 1; i++) {
    ctx.quadraticCurveTo(x(i), y(i), (x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2)
  }
  ctx.lineTo(x(n - 1), y(n - 1))
  return ctx
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.roundRect(x, y, w, h, [r, r, 0, 0])
}

export const VISUALIZERS: Record<VizVariant, Visualizer> = { bars, trail }
export const VIZ_ORDER: VizVariant[] = ['bars', 'trail']

/** Averages the analyser's bands down (or spreads them up) to `n` bars. */
function resample(bands: Float32Array, n: number, state: Record<string, unknown>): Float32Array {
  const m = bands.length
  if (!n || n === m) return bands
  let out = state.bars as Float32Array | undefined
  if (out?.length !== n) state.bars = out = new Float32Array(n)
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

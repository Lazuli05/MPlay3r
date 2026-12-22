<script lang="ts">
  import { onMount } from 'svelte'
  import { SPECTRUM_BANDS } from '@shared/engine'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { theme } from '../themes/theme.svelte'
  import { VISUALIZERS, VIZ_ORDER, type VizColors } from './viz/visualizers'
  import { spectrumLoop, type SpectrumLoop } from '../ui/spectrumLoop'

  let canvas: HTMLCanvasElement
  const variant = $derived(theme.visualizer)

  function cycle(): void {
    const i = VIZ_ORDER.indexOf(variant)
    settings.visualizer = VIZ_ORDER[(i + 1) % VIZ_ORDER.length]
  }

  const FRAME_MS = 1000 / 30

  let loop: SpectrumLoop | undefined
  $effect(() => {
    void player.playing
    void variant
    loop?.sync()
  })

  onMount(() => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const smooth = new Float32Array(SPECTRUM_BANDS)
    let colors: VizColors = { a: '#fff', b: '#fff', glow: 'transparent' }
    let state: Record<string, unknown> = {}
    let lastVariant = ''
    let lastColors = -Infinity
    let animating = false

    const readColors = (): void => {
      const cs = getComputedStyle(canvas)
      colors = {
        a: cs.getPropertyValue('--viz-a').trim() || '#7cc4ff',
        b: cs.getPropertyValue('--viz-b').trim() || '#ffffff',
        glow: cs.getPropertyValue('--viz-glow').trim() || 'transparent'
      }
    }

    const draw = (now: number, elapsed: number): boolean => {
      const live = player.playing
      const dt = Math.min(100, elapsed || FRAME_MS)
      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (w === 0 || h === 0) return false
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      if (now - lastColors > 500) {
        lastColors = now
        readColors()
      }
      if (variant !== lastVariant) {
        lastVariant = variant
        state = {}
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
      }
      const src = player.bands
      const steps = dt / (1000 / 60)
      const up = 1 - Math.pow(1 - 0.55, steps)
      const down = 1 - Math.pow(1 - 0.14, steps)
      for (let i = 0; i < smooth.length; i++) {
        const target = live ? (src[i] ?? 0) : 0
        smooth[i] += (target - smooth[i]) * (target > smooth[i] ? up : down)
      }
      const moving = live || smooth.some((v) => v > 0.004)
      if (!moving) smooth.fill(0)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const trailing = VISUALIZERS[variant].draw(ctx, w, h, smooth, colors, state)
      animating = moving || !!trailing
      return animating
    }

    loop = spectrumLoop(canvas, draw, () => animating || variant !== lastVariant)
    return loop.destroy
  })
</script>

<button class="m-viz" onclick={cycle} title="Visualizer: {VISUALIZERS[variant].name} (click to change)">
  <canvas bind:this={canvas}></canvas>
</button>

<style>
  .m-viz {
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    border: none;
    background: none;
    cursor: pointer;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    mask-image: linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent);
  }
</style>

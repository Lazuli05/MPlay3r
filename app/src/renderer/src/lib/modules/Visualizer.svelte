<script lang="ts">
  // Hosts whichever visualizer is chosen. Click to switch to the next one.
  import { onMount } from 'svelte'
  import { SPECTRUM_BANDS } from '@shared/engine'
  import { player } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { theme } from '../themes/theme.svelte'
  import { VISUALIZERS, VIZ_ORDER, type VizColors } from './viz/visualizers'

  let canvas: HTMLCanvasElement
  const variant = $derived(theme.visualizer)

  function cycle(): void {
    const i = VIZ_ORDER.indexOf(variant)
    settings.visualizer = VIZ_ORDER[(i + 1) % VIZ_ORDER.length]
  }

  onMount(() => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const smooth = new Float32Array(SPECTRUM_BANDS)
    let colors: VizColors = { a: '#fff', b: '#fff', glow: 'transparent' }
    let state: Record<string, unknown> = {}
    let lastVariant = ''
    let frame = 0
    let raf = 0

    const readColors = (): void => {
      const cs = getComputedStyle(canvas)
      colors = {
        a: cs.getPropertyValue('--viz-a').trim() || '#7cc4ff',
        b: cs.getPropertyValue('--viz-b').trim() || '#ffffff',
        glow: cs.getPropertyValue('--viz-glow').trim() || 'transparent'
      }
    }

    const draw = (): void => {
      raf = requestAnimationFrame(draw)
      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (w === 0 || h === 0) return
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      if (frame++ % 20 === 0) readColors()
      if (variant !== lastVariant) {
        lastVariant = variant
        state = {}
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
      }
      const live = player.playing
      const src = player.bands
      for (let i = 0; i < smooth.length; i++) {
        const target = live ? (src[i] ?? 0) : 0
        // Fast attack, slower release.
        smooth[i] += (target - smooth[i]) * (target > smooth[i] ? 0.55 : 0.14)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      VISUALIZERS[variant].draw(ctx, w, h, smooth, colors, state)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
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
    /* Soft ends, so the drawing never starts or stops at a hard line. */
    mask-image: linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent);
  }
</style>

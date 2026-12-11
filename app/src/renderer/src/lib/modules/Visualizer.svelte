<script lang="ts">
  // Hosts whichever visualizer is chosen. Click to switch to the next one.
  import { onMount } from 'svelte'
  import { SPECTRUM_BANDS } from '@shared/engine'
  import { player, useSpectrum } from '../state/player.svelte'
  import { settings } from '../state/settings.svelte'
  import { theme } from '../themes/theme.svelte'
  import { VISUALIZERS, VIZ_ORDER, type VizColors } from './viz/visualizers'
  import { onFrame } from '../ui/frameClock'

  let canvas: HTMLCanvasElement
  const variant = $derived(theme.visualizer)

  function cycle(): void {
    const i = VIZ_ORDER.indexOf(variant)
    settings.visualizer = VIZ_ORDER[(i + 1) % VIZ_ORDER.length]
  }

  /** Drawn on the window's shared ~30 fps clock, in the same frames as the beat meters. */
  const FRAME_MS = 1000 / 30

  let wake: () => void = () => {}
  // Playback starting (or the style changing) wakes a loop that had gone to sleep.
  $effect(() => {
    void player.playing
    void variant
    wake()
  })

  onMount(() => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const smooth = new Float32Array(SPECTRUM_BANDS)
    let colors: VizColors = { a: '#fff', b: '#fff', glow: 'transparent' }
    let state: Record<string, unknown> = {}
    let lastVariant = ''
    let unsub: (() => void) | null = null
    let last = 0
    let lastColors = -Infinity
    let onScreen = true
    let release: (() => void) | null = null

    const readColors = (): void => {
      const cs = getComputedStyle(canvas)
      colors = {
        a: cs.getPropertyValue('--viz-a').trim() || '#7cc4ff',
        b: cs.getPropertyValue('--viz-b').trim() || '#ffffff',
        glow: cs.getPropertyValue('--viz-glow').trim() || 'transparent'
      }
    }

    const decaying = (): boolean => {
      for (let i = 0; i < smooth.length; i++) if (smooth[i] > 0.004) return true
      return false
    }

    /** Draws one frame; false once there is nothing more to animate. */
    const draw = (now: number): boolean => {
      const live = player.playing
      const dt = Math.min(100, last ? now - last : FRAME_MS)
      last = now
      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (w === 0 || h === 0) return false // Resized into view: the observer restarts us.
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      // The theme's colours move with the album; a look twice a second keeps up.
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
      // Fast attack, slower release (rates are per 60Hz frame; scaled to the real step).
      const steps = dt / (1000 / 60)
      const up = 1 - Math.pow(1 - 0.55, steps)
      const down = 1 - Math.pow(1 - 0.14, steps)
      for (let i = 0; i < smooth.length; i++) {
        const target = live ? (src[i] ?? 0) : 0
        smooth[i] += (target - smooth[i]) * (target > smooth[i] ? up : down)
      }
      const more = live || decaying()
      if (!more) smooth.fill(0)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      VISUALIZERS[variant].draw(ctx, w, h, smooth, colors, state)
      // Silent and settled: that was the last (empty) frame, so stop until playback resumes.
      return more
    }

    const schedule = (): void => {
      unsub ??= onFrame((t) => {
        if (draw(t)) return true
        unsub = null
        // Zero-sized: wait for the ResizeObserver rather than polling every frame.
        if (canvas.clientWidth && canvas.clientHeight) sync()
        return false
      })
    }
    const stop = (): void => {
      unsub?.()
      unsub = null
    }

    /** Runs the loop only while there's something to see, and holds the spectrum feed only then. */
    const sync = (): void => {
      const animating = player.playing && onScreen && !document.hidden
      if (animating && !release) release = useSpectrum()
      else if (!animating && release) {
        release()
        release = null
      }
      const run = onScreen && !document.hidden && (player.playing || decaying() || variant !== lastVariant)
      if (run) schedule()
      else {
        stop()
        last = 0
      }
    }
    wake = sync

    const io = new IntersectionObserver((e) => {
      onScreen = e[e.length - 1].isIntersecting
      sync()
    })
    io.observe(canvas)
    const ro = new ResizeObserver(sync)
    ro.observe(canvas)
    const vis = (): void => {
      lastColors = -Infinity
      sync()
    }
    document.addEventListener('visibilitychange', vis)
    sync()
    return () => {
      wake = () => {}
      stop()
      io.disconnect()
      ro.disconnect()
      document.removeEventListener('visibilitychange', vis)
      release?.()
    }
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

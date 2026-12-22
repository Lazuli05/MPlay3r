import { onFrame } from './frameClock'

const PERIOD_MS = 900
const LOW = 0.25

const ease = (x: number): number => x * x * (3 - 2 * x)

export function eqBars(node: HTMLElement): { destroy: () => void } {
  const bars = [...node.children] as HTMLElement[]
  const height = node.getBoundingClientRect().height || 12
  const levels = Math.max(4, Math.round(height * (window.devicePixelRatio || 1)))
  const shown = bars.map(() => -1)
  const start = performance.now()
  const stop = onFrame((now) => {
    bars.forEach((bar, i) => {
      let p = ((now - start) / PERIOD_MS + (bars.length - i) / 3) % 2
      if (p > 1) p = 2 - p
      const scale = Math.round((LOW + (1 - LOW) * ease(p)) * levels) / levels
      if (scale !== shown[i]) {
        shown[i] = scale
        bar.style.transform = `scaleY(${scale})`
      }
    })
  })
  return { destroy: stop }
}

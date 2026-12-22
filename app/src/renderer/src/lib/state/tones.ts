import { accentFor, backdropSampler, judgeRects, type Rgb } from './contrast'
import { clearVar, tweenVar } from '../ui/tweenVar'

const SECTIONS = [
  '.view-now-playing > :is(.slot-queue, .slot-lyrics, .slot-beat, .slot-visualizer)',
  '.layout > .slot-console',
  '.layout > .slot-page',
  '.page-head'
]

interface Source {
  cells: number[][]
  grid: number
  accent: number[]
}

let source: Source | null = null
let queued = 0
let toned = new Set<HTMLElement>()

export function setToneSource(next: Source | null): void {
  source = next
  schedule()
}

export function schedule(): void {
  if (!queued) queued = requestAnimationFrame(apply)
}

function apply(): void {
  queued = 0
  const now = new Set<HTMLElement>()
  if (source && document.documentElement.dataset.theme === 'glass') {
    const sample = backdropSampler(source.cells, source.grid, innerWidth, innerHeight)
    for (const sel of SECTIONS) {
      const parts = [...document.querySelectorAll<HTMLElement>(sel)]
      const rects = parts
        .map((el) => visible(el.getBoundingClientRect()))
        .filter((r): r is DOMRect => r !== null)
      if (!rects.length) continue
      const j = judgeRects(sample, rects)
      const ink = j.ink
      const accent = accentFor(source.accent, j)
      for (const el of parts) {
        set(el, j.darkText ? 'light' : 'dark', ink, accent)
        now.add(el)
      }
    }
  }
  for (const el of toned) if (!now.has(el)) clear(el)
  toned = now
}

function visible(r: DOMRect): DOMRect | null {
  const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
  const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
  return right - left > 1 && bottom - top > 1 ? new DOMRect(left, top, right - left, bottom - top) : null
}

function set(el: HTMLElement, tone: string, ink: Rgb, accent: Rgb): void {
  if (el.dataset.tone !== tone) el.dataset.tone = tone
  tweenVar(el, '--ink-rgb', ink)
  tweenVar(el, '--album-accent-text', accent)
}

function clear(el: HTMLElement): void {
  if (el.dataset.tone) delete el.dataset.tone
  clearVar(el, '--ink-rgb')
  clearVar(el, '--album-accent-text')
}

export function installTones(): () => void {
  const onChange = (): void => schedule()
  addEventListener('resize', onChange)
  addEventListener('scroll', onChange, { capture: true, passive: true })
  addEventListener('transitionend', onChange, { capture: true })
  const mo = new MutationObserver(onChange)
  mo.observe(document.body, { childList: true, subtree: true })
  schedule()
  return () => {
    removeEventListener('resize', onChange)
    removeEventListener('scroll', onChange, { capture: true })
    removeEventListener('transitionend', onChange, { capture: true })
    mo.disconnect()
  }
}

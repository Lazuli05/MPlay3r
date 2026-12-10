// Section tones for the glass theme: each section of the screen gets one text
// colour (white, or a grey just dark enough) and one accent shade, judged from
// the backdrop behind the whole section, so everything in it matches. Rechecked
// whenever the cover or window changes, something scrolls, or parts come and
// go, at most once a frame.

import { backdropSampler, judgeRects, readable } from './contrast'

/**
 * The sections. All parts matched by one entry share a colour; a later entry
 * nested inside an earlier one (the page header inside a page) has its own.
 */
const SECTIONS = [
  // Now Playing: queue, lyrics, beats and visualizer together.
  '.view-now-playing > :is(.slot-queue, .slot-lyrics, .slot-beat, .slot-visualizer)',
  // The control bar.
  '.layout > .slot-console',
  // A page (the album grid and the rest)...
  '.layout > .slot-page',
  // ...and its header with the top controls.
  '.page-head'
]

/** Accents need less contrast than body text: they are bold and large. */
const ACCENT_MIN = 3

interface Source {
  cells: number[][]
  grid: number
  accent: number[]
}

let source: Source | null = null
let queued = 0
/** Everything given a tone last time, to clear what is gone. */
let toned = new Set<HTMLElement>()

/** Sets what the backdrop looks like (null clears section tones) and rechecks. */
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
      const ink = j.ink.join(' ')
      const accent = readable(source.accent, j.accentAgainst, ACCENT_MIN, j.darkText).join(' ')
      for (const el of parts) {
        set(el, j.darkText ? 'light' : 'dark', ink, accent)
        now.add(el)
      }
    }
  }
  for (const el of toned) if (!now.has(el)) clear(el)
  toned = now
}

/** The part of a rectangle inside the window, or null if none of it is. */
function visible(r: DOMRect): DOMRect | null {
  const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
  const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
  return right - left > 1 && bottom - top > 1 ? new DOMRect(left, top, right - left, bottom - top) : null
}

function set(el: HTMLElement, tone: string, ink: string, accent: string): void {
  if (el.dataset.tone !== tone) el.dataset.tone = tone
  if (el.style.getPropertyValue('--ink-rgb') !== ink) el.style.setProperty('--ink-rgb', ink)
  if (el.style.getPropertyValue('--album-accent-text') !== accent) el.style.setProperty('--album-accent-text', accent)
}

function clear(el: HTMLElement): void {
  if (el.dataset.tone) delete el.dataset.tone
  el.style.removeProperty('--ink-rgb')
  el.style.removeProperty('--album-accent-text')
}

/** Starts watching for changes that move sections over a different part of the backdrop. */
export function installTones(): () => void {
  const onChange = (): void => schedule()
  addEventListener('resize', onChange)
  addEventListener('scroll', onChange, { capture: true, passive: true })
  addEventListener('transitionend', onChange, { capture: true })
  // Only additions and removals: watching attributes would retrigger on our own writes.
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

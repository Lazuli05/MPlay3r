// Per-element contrast for the glass theme: each element that sits straight
// on the blurred cover gets light or dark text, and an accent shade, picked
// from the part of the backdrop right behind it. Rechecked whenever the cover
// or window changes, something scrolls, or elements come and go, at most
// once a frame.

import { backdropSampler, judgeRect, readable } from './contrast'

/** Elements judged on their own. Nested ones override their container. */
const SELECTOR = [
  '.layout > .slot:not(.slot-transport):not(.slot-cover)',
  '.q-head',
  '.q-row',
  '.dj-divider',
  '.lyrics-line',
  '.page-head',
  '.card'
].join(', ')

/** Elements on their own glass panels keep the page-wide tone. */
const ON_GLASS = '.m-console, .surface, .sidebar-pill, .menu, .modal'

interface Source {
  cells: number[][]
  grid: number
  accent: number[]
}

let source: Source | null = null
let queued = 0

/** Sets what the backdrop looks like (null clears per-element tones) and rechecks. */
export function setToneSource(next: Source | null): void {
  source = next
  schedule()
}

export function schedule(): void {
  if (!queued) queued = requestAnimationFrame(apply)
}

function apply(): void {
  queued = 0
  const els = document.querySelectorAll<HTMLElement>(SELECTOR)
  if (!source || document.documentElement.dataset.theme !== 'glass') {
    els.forEach(clear)
    return
  }
  const sample = backdropSampler(source.cells, source.grid, innerWidth, innerHeight)
  for (const el of els) {
    if (el.closest(ON_GLASS)) {
      clear(el)
      continue
    }
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue
    const j = judgeRect(sample, r)
    const tone = j.darkText ? 'light' : 'dark'
    if (el.dataset.tone !== tone) el.dataset.tone = tone
    const accent = readable(source.accent, j.accentAgainst, 4.5).join(' ')
    if (el.style.getPropertyValue('--album-accent-text') !== accent) el.style.setProperty('--album-accent-text', accent)
  }
}

function clear(el: HTMLElement): void {
  if (el.dataset.tone) delete el.dataset.tone
  el.style.removeProperty('--album-accent-text')
}

/** Starts watching for changes that move elements over a different part of the backdrop. */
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

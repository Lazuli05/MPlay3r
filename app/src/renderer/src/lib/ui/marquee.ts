// Text cut off with "…" scrolls sideways while the mouse is over it, then
// jumps back to the start when the mouse leaves. Works for any element whose
// text is clipped (overflow hidden, nowrap): no markup changes needed.

const DELAY = 450 // ms before it starts moving
const SPEED = 40 // px per second
const HOLD = 900 // ms paused at the end

/** The clipped text element under the pointer, if any (looks a few levels up). */
function clipped(start: Element | null): HTMLElement | null {
  let el = start instanceof HTMLElement ? start : null
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const s = getComputedStyle(el)
      if (s.whiteSpace === 'nowrap' && s.overflowX !== 'visible' && s.overflowX !== 'auto' && s.overflowX !== 'scroll') return el
    }
  }
  return null
}

export function installMarquee(): () => void {
  let active: HTMLElement | null = null
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function stop(): void {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    if (active) {
      active.scrollLeft = 0
      active.style.textOverflow = ''
    }
    active = null
  }

  function run(el: HTMLElement): void {
    const max = el.scrollWidth - el.clientWidth
    let pos = 0
    let last = 0
    const step = (t: number): void => {
      if (active !== el) return
      pos += last ? ((t - last) / 1000) * SPEED : 0
      last = t
      el.scrollLeft = pos
      if (pos >= max) {
        // Pause at the end, then go round again from the start.
        timer = setTimeout(() => {
          if (active !== el) return
          el.scrollLeft = 0
          timer = setTimeout(() => active === el && run(el), DELAY)
        }, HOLD)
        return
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }

  function over(e: PointerEvent): void {
    const el = clipped(e.target as Element)
    if (el === active) return
    stop()
    if (!el) return
    active = el
    // No "…" while it moves, so the hidden end can show.
    el.style.textOverflow = 'clip'
    timer = setTimeout(() => active === el && run(el), DELAY)
  }

  function out(e: PointerEvent): void {
    if (active && !active.contains(e.relatedTarget as Node | null)) stop()
  }

  document.addEventListener('pointerover', over)
  document.addEventListener('pointerout', out)
  return () => {
    stop()
    document.removeEventListener('pointerover', over)
    document.removeEventListener('pointerout', out)
  }
}

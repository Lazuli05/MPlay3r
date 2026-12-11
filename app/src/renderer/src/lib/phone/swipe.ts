// Side-to-side paging for touch screens. The element's first child is the
// track holding the pages side by side; dragging sideways moves it and
// letting go settles on a page. Vertical drags are left to scrolling.
//
// A gesture that starts inside an element marked data-own-swipe (an inner
// pager, a slider) belongs to that element and never moves this pager.

export interface PagerOptions {
  count: number
  index: number
  onChange: (index: number) => void
  /** This pager's own name, so nested pagers don't both react. */
  name: string
}

const DECIDE_PX = 10
const FLICK_SPEED = 0.35 // px per ms

export function pager(node: HTMLElement, options: PagerOptions) {
  let opts = options
  const track = node.firstElementChild as HTMLElement

  let start: { x: number; y: number; t: number; id: number } | null = null
  let dragging = false
  let lastX = 0
  let lastT = 0
  let speed = 0

  const place = (dx: number, animate: boolean): void => {
    track.style.transition = animate ? 'transform 0.34s cubic-bezier(0.2, 0.9, 0.2, 1)' : 'none'
    track.style.transform = `translate3d(calc(${-opts.index * 100}% + ${dx}px), 0, 0)`
  }
  place(0, false)

  const owns = (target: EventTarget | null): boolean => {
    const el = target as Element | null
    const owner = el?.closest?.('[data-own-swipe], input, textarea, select, [role="slider"]')
    // An inner element that owns its swipes, unless it is this pager itself.
    return !!owner && owner !== node && node.contains(owner) && owner.getAttribute('data-own-swipe') !== opts.name
  }

  function down(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (owns(e.target)) return
    start = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId }
    dragging = false
    lastX = e.clientX
    lastT = start.t
    speed = 0
  }

  function move(e: PointerEvent): void {
    if (!start || e.pointerId !== start.id) return
    const dx = e.clientX - start.x
    const dy = e.clientY - start.y
    if (!dragging) {
      if (Math.abs(dy) > DECIDE_PX && Math.abs(dy) > Math.abs(dx)) {
        start = null // a scroll
        return
      }
      if (Math.abs(dx) < DECIDE_PX || Math.abs(dx) < Math.abs(dy) * 1.2) return
      dragging = true
      node.setPointerCapture(e.pointerId)
      node.classList.add('swiping')
    }
    const now = performance.now()
    if (now > lastT) speed = speed * 0.6 + ((e.clientX - lastX) / (now - lastT)) * 0.4
    lastX = e.clientX
    lastT = now
    // Resist past the first and last page.
    const atEdge = (dx > 0 && opts.index === 0) || (dx < 0 && opts.index === opts.count - 1)
    place(atEdge ? dx * 0.25 : dx, false)
  }

  function up(e: PointerEvent): void {
    if (!start || e.pointerId !== start.id) return
    const dx = e.clientX - start.x
    const wasDragging = dragging
    start = null
    dragging = false
    node.classList.remove('swiping')
    if (!wasDragging) return
    const width = node.clientWidth || 1
    let next = opts.index
    if (dx < -width * 0.22 || speed < -FLICK_SPEED) next = Math.min(opts.count - 1, opts.index + 1)
    else if (dx > width * 0.22 || speed > FLICK_SPEED) next = Math.max(0, opts.index - 1)
    // The drag ends with a click on whatever is under the finger: swallow it.
    const swallow = (ev: MouseEvent): void => { ev.stopPropagation(); ev.preventDefault() }
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
    if (next !== opts.index) opts.onChange(next)
    else place(0, true)
  }

  function cancel(): void {
    if (dragging) place(0, true)
    start = null
    dragging = false
    node.classList.remove('swiping')
  }

  node.addEventListener('pointerdown', down)
  node.addEventListener('pointermove', move)
  node.addEventListener('pointerup', up)
  node.addEventListener('pointercancel', cancel)

  return {
    update(o: PagerOptions): void {
      const moved = o.index !== opts.index
      opts = o
      place(0, moved)
    },
    destroy(): void {
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', up)
      node.removeEventListener('pointercancel', cancel)
    }
  }
}

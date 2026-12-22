const ROWS = 2
/** The title and gap under each cover, so that a row is counted whole. */
const ROW_EXTRA = 80
const MIN_AHEAD = 400
const STEP = 100

const callbacks = new WeakMap<Element, () => void>()
const observers = new WeakMap<Element | Document, Map<number, IntersectionObserver>>()

function scrollerOf(node: HTMLElement): HTMLElement | null {
  for (let e = node.parentElement; e; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e
  }
  return null
}

/** Watches from the scrolling panel itself: measured from the window, everything past the panel's edge counts as hidden. */
function observerFor(root: HTMLElement | null, ahead: number): IntersectionObserver {
  let sizes = observers.get(root ?? document)
  if (!sizes) observers.set(root ?? document, (sizes = new Map()))
  let io = sizes.get(ahead)
  if (!io) {
    io = new IntersectionObserver((entries, self) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        self.unobserve(e.target)
        callbacks.get(e.target)?.()
        callbacks.delete(e.target)
      }
    }, { root, rootMargin: `${ahead}px 0px` })
    sizes.set(ahead, io)
  }
  return io
}

/** Calls back once, when the element is on screen or within about two rows of it. */
export function nearby(node: HTMLElement, onNear: () => void): { destroy(): void } {
  const ahead = Math.max(MIN_AHEAD, ROWS * (node.offsetHeight + ROW_EXTRA))
  const io = observerFor(scrollerOf(node), Math.ceil(ahead / STEP) * STEP)
  callbacks.set(node, onNear)
  io.observe(node)
  return {
    destroy() {
      io.unobserve(node)
      callbacks.delete(node)
    }
  }
}

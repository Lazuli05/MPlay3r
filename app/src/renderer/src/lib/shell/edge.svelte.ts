// Peek behaviour shared by the pop-outs on the screen edges (the left
// sidebar, the right toggles, the browser's player panel): coming near the
// edge opens it, moving away closes it again after a moment.

const ZONE = 56
const CLOSE_DELAY = 280
/** How far outside the panel the mouse may wander before it closes. */
const SLACK = 24

export class EdgePeek {
  open = $state(false)
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The panel, for "is the mouse still over it". */
  el: HTMLElement | undefined = undefined

  private dwell: ReturnType<typeof setTimeout> | undefined

  /** `delay`: how long (ms) the mouse must rest at the edge before it opens. */
  constructor(
    private readonly side: 'left' | 'right',
    private readonly zone = ZONE,
    private readonly delay = 0
  ) {}

  show(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.open = true
  }

  hideSoon(): void {
    if (!this.open || this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.open = false
      this.timer = undefined
    }, CLOSE_DELAY)
  }

  hideNow(): void {
    clearTimeout(this.dwell)
    this.dwell = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    this.open = false
  }

  /** Call when the pointer leaves the window or the window loses focus. */
  leave(): void {
    clearTimeout(this.dwell)
    this.dwell = undefined
    this.hideSoon()
  }

  /** Call from a window pointermove while the panel isn't pinned. */
  track(e: PointerEvent): void {
    if (e.pointerType === 'touch') return
    const nearEdge = this.side === 'left' ? e.clientX <= this.zone : e.clientX >= window.innerWidth - this.zone
    if (nearEdge) {
      if (this.open || !this.delay) this.show()
      else this.dwell ??= setTimeout(() => {
        this.dwell = undefined
        this.show()
      }, this.delay)
      return
    }
    // Left the edge before the wait was over: don't open.
    clearTimeout(this.dwell)
    this.dwell = undefined
    if (!this.open) return
    const r = this.el?.getBoundingClientRect()
    const inside =
      r !== undefined &&
      e.clientX >= r.left - SLACK &&
      e.clientX <= r.right + SLACK &&
      e.clientY >= r.top - SLACK &&
      e.clientY <= r.bottom + SLACK
    if (inside) this.show()
    else this.hideSoon()
  }
}

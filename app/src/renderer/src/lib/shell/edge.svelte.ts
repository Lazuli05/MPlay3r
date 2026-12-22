const ZONE = 56
const CLOSE_DELAY = 280
const SLACK = 24

export class EdgePeek {
  open = $state(false)
  private timer: ReturnType<typeof setTimeout> | undefined
  el: HTMLElement | undefined = undefined

  private dwell: ReturnType<typeof setTimeout> | undefined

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

  leave(): void {
    clearTimeout(this.dwell)
    this.dwell = undefined
    this.hideSoon()
  }

  track(e: PointerEvent): void {
    if (e.pointerType === 'touch') return
    const nearEdge = this.side === 'left' ? e.clientX <= this.zone : e.clientX >= window.innerWidth - this.zone
    if (!nearEdge && !this.open && !this.dwell) return
    // The hidden box only slides sideways, so its top and bottom already say where it will appear.
    const r = this.el?.getBoundingClientRect()
    if (nearEdge && r && e.clientY >= r.top && e.clientY <= r.bottom) {
      if (this.open || !this.delay) this.show()
      else this.dwell ??= setTimeout(() => {
        this.dwell = undefined
        this.show()
      }, this.delay)
      return
    }
    clearTimeout(this.dwell)
    this.dwell = undefined
    if (!this.open) return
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

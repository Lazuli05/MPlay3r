// One animation clock for the whole window, at ~30 frames a second.
//
// On this app every frame Chromium has to produce costs a fixed slice of CPU
// (style, paint, composite, present: ~1% of a core per frame-per-second),
// whatever changed. Animations on separate timers each cause their own frames;
// on this clock they all update in the same frame, so the visualizer, beat
// meters and "now playing" bars together cost about as much as one of them.

export type FrameFn = (now: number) => boolean | void

const FRAME_MS = 1000 / 30
const subscribers = new Set<FrameFn>()
let raf = 0
let timer: ReturnType<typeof setTimeout> | 0 = 0
let last = 0

function frame(now: number): void {
  raf = 0
  last = now
  for (const fn of [...subscribers]) {
    if (!subscribers.has(fn)) continue
    if (fn(now) === false) subscribers.delete(fn)
  }
  schedule()
}

function schedule(): void {
  if (raf || timer || !subscribers.size) return
  timer = setTimeout(
    () => {
      timer = 0
      if (subscribers.size) raf = requestAnimationFrame(frame)
    },
    Math.max(0, FRAME_MS - (performance.now() - last))
  )
}

/**
 * Calls `fn` on every clock frame until it returns false or the returned
 * function is called. Several calls for the same `fn` share one subscription.
 */
export function onFrame(fn: FrameFn): () => void {
  subscribers.add(fn)
  schedule()
  return () => {
    subscribers.delete(fn)
    if (!subscribers.size) {
      if (timer) clearTimeout(timer)
      cancelAnimationFrame(raf)
      timer = raf = 0
    }
  }
}

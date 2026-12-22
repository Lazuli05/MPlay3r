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

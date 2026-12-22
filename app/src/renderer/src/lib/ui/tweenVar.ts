const DURATION = 600

interface Tween {
  from: number[]
  to: number[]
  start: number
}

const tweens = new Map<string, { el: HTMLElement; name: string; t: Tween }>()
const shown = new WeakMap<HTMLElement, Map<string, { now: number[]; target: string }>>()
let frame = 0

export function tweenVar(el: HTMLElement, name: string, rgb: number[]): void {
  const target = rgb.map(Math.round).join(' ')
  let props = shown.get(el)
  if (!props) shown.set(el, (props = new Map()))
  const cur = props.get(name)
  if (cur?.target === target) return
  if (!cur) {
    props.set(name, { now: rgb.slice(), target })
    el.style.setProperty(name, target)
    return
  }
  cur.target = target
  tweens.set(key(el, name), { el, name, t: { from: cur.now.slice(), to: rgb.slice(), start: performance.now() } })
  if (!frame) frame = requestAnimationFrame(step)
}

export function clearVar(el: HTMLElement, name: string): void {
  shown.get(el)?.delete(name)
  tweens.delete(key(el, name))
  el.style.removeProperty(name)
}

const ids = new WeakMap<HTMLElement, number>()
let nextId = 0
function key(el: HTMLElement, name: string): string {
  let id = ids.get(el)
  if (id === undefined) ids.set(el, (id = nextId++))
  return `${id}${name}`
}

function step(time: number): void {
  frame = 0
  for (const [k, { el, name, t }] of tweens) {
    const p = Math.min(1, (time - t.start) / DURATION)
    const e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2
    const now = t.from.map((v, i) => v + (t.to[i] - v) * e)
    const cur = shown.get(el)?.get(name)
    if (cur) cur.now = now
    el.style.setProperty(name, now.map(Math.round).join(' '))
    if (p >= 1) tweens.delete(k)
  }
  if (tweens.size) frame = requestAnimationFrame(step)
}

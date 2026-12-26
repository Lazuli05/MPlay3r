const DURATION = 600

interface Var {
  el: HTMLElement
  name: string
  now: number[]
  from: number[]
  to: number[]
  target: string
  start: number
}

const shown = new WeakMap<HTMLElement, Map<string, Var>>()
const tweening = new Set<Var>()
let frame = 0

export function tweenVar(el: HTMLElement, name: string, rgb: number[]): void {
  const target = rgb.map(Math.round).join(' ')
  let vars = shown.get(el)
  if (!vars) shown.set(el, (vars = new Map()))
  const cur = vars.get(name)
  if (cur?.target === target) return
  if (!cur) {
    vars.set(name, { el, name, now: rgb.slice(), from: [], to: [], target, start: 0 })
    el.style.setProperty(name, target)
    return
  }
  Object.assign(cur, { target, from: cur.now.slice(), to: rgb.slice(), start: performance.now() })
  tweening.add(cur)
  if (!frame) frame = requestAnimationFrame(step)
}

export function clearVar(el: HTMLElement, name: string): void {
  const cur = shown.get(el)?.get(name)
  if (cur) tweening.delete(cur)
  shown.get(el)?.delete(name)
  el.style.removeProperty(name)
}

function step(time: number): void {
  frame = 0
  for (const v of tweening) {
    const p = Math.min(1, (time - v.start) / DURATION)
    const e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2
    v.now = v.from.map((from, i) => from + (v.to[i] - from) * e)
    v.el.style.setProperty(v.name, v.now.map(Math.round).join(' '))
    if (p >= 1) tweening.delete(v)
  }
  if (tweening.size) frame = requestAnimationFrame(step)
}

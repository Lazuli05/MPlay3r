// Svelte action: the element leans slightly toward the mouse while hovered,
// like a card held in the hand. Off for people who ask for reduced motion.

import { settings } from '../state/settings.svelte'

export type TiltOptions = number | { max?: number; onTilt?: (rx: number, ry: number, active: boolean) => void }

export function tilt(node: HTMLElement, opts: TiltOptions = 7): { destroy(): void } {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return { destroy() {} }

  const max = typeof opts === 'number' ? opts : (opts.max ?? 7)
  const onTilt = typeof opts === 'number' ? undefined : opts.onTilt

  node.style.transition = 'transform 0.5s cubic-bezier(0.2, 0.9, 0.2, 1)'
  let frame = 0

  const move = (e: PointerEvent): void => {
    if (!settings.coverTilt) return
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      node.style.willChange = 'transform'
      const r = node.getBoundingClientRect()
      const x = (e.clientX - r.left) / r.width - 0.5
      const y = (e.clientY - r.top) / r.height - 0.5
      const rx = -y * max
      const ry = x * max
      node.style.transition = 'transform 0.12s ease-out'
      node.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`
      onTilt?.(rx, ry, true)
    })
  }
  const leave = (): void => {
    cancelAnimationFrame(frame)
    node.style.transition = 'transform 0.5s cubic-bezier(0.2, 0.9, 0.2, 1)'
    node.style.transform = ''
    onTilt?.(0, 0, false)
  }
  const settled = (): void => {
    if (!node.style.transform) node.style.willChange = ''
  }

  node.addEventListener('pointermove', move)
  node.addEventListener('pointerleave', leave)
  node.addEventListener('transitionend', settled)
  return {
    destroy() {
      cancelAnimationFrame(frame)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerleave', leave)
      node.removeEventListener('transitionend', settled)
    }
  }
}

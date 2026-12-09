// Svelte action: the element leans slightly toward the mouse while hovered,
// like a card held in the hand. Off for people who ask for reduced motion.

import { settings } from '../state/settings.svelte'

export function tilt(node: HTMLElement, max = 7): { destroy(): void } {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return { destroy() {} }

  node.style.transition = 'transform 0.5s cubic-bezier(0.2, 0.9, 0.2, 1)'
  node.style.willChange = 'transform'
  let frame = 0

  const move = (e: PointerEvent): void => {
    if (!settings.coverTilt) return
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const r = node.getBoundingClientRect()
      const x = (e.clientX - r.left) / r.width - 0.5
      const y = (e.clientY - r.top) / r.height - 0.5
      node.style.transition = 'transform 0.12s ease-out'
      node.style.transform = `perspective(900px) rotateX(${(-y * max).toFixed(2)}deg) rotateY(${(x * max).toFixed(2)}deg)`
    })
  }
  const leave = (): void => {
    cancelAnimationFrame(frame)
    node.style.transition = 'transform 0.5s cubic-bezier(0.2, 0.9, 0.2, 1)'
    node.style.transform = ''
  }

  node.addEventListener('pointermove', move)
  node.addEventListener('pointerleave', leave)
  return {
    destroy() {
      cancelAnimationFrame(frame)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerleave', leave)
    }
  }
}

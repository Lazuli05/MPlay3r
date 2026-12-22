import { player, useSpectrum } from '../state/player.svelte'
import { onFrame } from './frameClock'

export interface SpectrumLoop {
  sync(): void
  destroy(): void
}

export function spectrumLoop(el: Element, tick: (now: number, elapsed: number) => boolean, busy: () => boolean): SpectrumLoop {
  let unsub: (() => void) | null = null
  let release: (() => void) | null = null
  let last = 0
  let onScreen = true

  const stop = (): void => {
    unsub?.()
    unsub = null
    last = 0
  }
  const listen = (on: boolean): void => {
    if (on) release ??= useSpectrum()
    else {
      release?.()
      release = null
    }
  }
  const sync = (): void => {
    const shown = onScreen && !document.hidden
    listen(shown && player.playing)
    if (!shown || !(player.playing || busy())) return stop()
    unsub ??= onFrame((now) => {
      const more = tick(now, last && now - last)
      last = now
      if (!more) stop()
      return more
    })
  }
  const io = new IntersectionObserver((e) => {
    onScreen = e[e.length - 1].isIntersecting
    sync()
  })
  io.observe(el)
  const ro = new ResizeObserver(sync)
  ro.observe(el)
  document.addEventListener('visibilitychange', sync)
  sync()
  return {
    sync,
    destroy() {
      stop()
      listen(false)
      io.disconnect()
      ro.disconnect()
      document.removeEventListener('visibilitychange', sync)
    }
  }
}

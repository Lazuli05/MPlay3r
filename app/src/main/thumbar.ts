// Previous / play-pause / next buttons in the Windows taskbar thumbnail
// (the preview that shows when hovering the app's taskbar button).
// The icons are drawn here, so no image files are needed.

import { nativeImage, type BrowserWindow, type NativeImage } from 'electron'

const SIZE = 32
type Point = [number, number]
type Shape = Point[]

const rect = (x0: number, y0: number, x1: number, y1: number): Shape => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

const SHAPES: Record<'previous' | 'play' | 'pause' | 'next', Shape[]> = {
  previous: [rect(7, 8, 10, 24), [[25, 8], [25, 24], [11, 16]]],
  next: [rect(22, 8, 25, 24), [[7, 8], [7, 24], [21, 16]]],
  play: [[[10, 7], [10, 25], [25, 16]]],
  pause: [rect(9, 8, 14, 24), rect(18, 8, 23, 24)]
}

function inside(shape: Shape, x: number, y: number): boolean {
  let hit = false
  for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
    const [xi, yi] = shape[i]
    const [xj, yj] = shape[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

/** White shapes on transparent, smoothed by sampling each pixel 4×4 times. */
function draw(shapes: Shape[]): NativeImage {
  const buf = Buffer.alloc(SIZE * SIZE * 4)
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      let n = 0
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const x = px + (sx + 0.5) / 4
          const y = py + (sy + 0.5) / 4
          if (shapes.some((s) => inside(s, x, y))) n++
        }
      }
      const a = Math.round((n / 16) * 255)
      buf.fill(a, (py * SIZE + px) * 4, (py * SIZE + px) * 4 + 4) // premultiplied white (BGRA)
    }
  }
  return nativeImage.createFromBitmap(buf, { width: SIZE, height: SIZE, scaleFactor: 2 })
}

let icons: Record<keyof typeof SHAPES, NativeImage> | null = null

export interface ThumbarActions {
  previous: () => void
  toggle: () => void
  next: () => void
}

/** Shows the buttons; call again when playing starts or stops. Windows only. */
export function setThumbar(win: BrowserWindow, playing: boolean, act: ThumbarActions): void {
  if (process.platform !== 'win32' || win.isDestroyed()) return
  icons ??= {
    previous: draw(SHAPES.previous),
    play: draw(SHAPES.play),
    pause: draw(SHAPES.pause),
    next: draw(SHAPES.next)
  }
  win.setThumbarButtons([
    { tooltip: 'Previous', icon: icons.previous, click: act.previous },
    { tooltip: playing ? 'Pause' : 'Play', icon: playing ? icons.pause : icons.play, click: act.toggle },
    { tooltip: 'Next', icon: icons.next, click: act.next }
  ])
}

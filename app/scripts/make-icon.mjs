// Draws the app icon (build/icon.png, 512×512) with no image tools:
// a blue CD inside a clear jewel case, on a transparent background.
// Run: node scripts/make-icon.mjs

import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const S = 512
const px = new Float64Array(S * S * 4)

const clamp = (v) => Math.max(0, Math.min(1, v))
const smooth = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)

// Signed distance to a rounded square centred in the canvas.
function roundedBox(x, y, half, r) {
  const qx = Math.abs(x) - half + r
  const qy = Math.abs(y) - half + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

function over(i, rgb, a) {
  if (a <= 0) return
  const oa = px[i + 3]
  const na = a + oa * (1 - a)
  for (let k = 0; k < 3; k++) px[i + k] = (rgb[k] * a + px[i + k] * oa * (1 - a)) / (na || 1)
  px[i + 3] = na
}

const BLUE = [0.16, 0.42, 1]
const BLUE_DEEP = [0.05, 0.16, 0.55]

const HALF = 224 // half the case's size
const SPINE = 44 // width of the hinged spine on the left
const CD_X = SPINE / 2 // the disc sits centred in the part right of the spine
const CD_R = 172

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4
    const cx = x + 0.5 - S / 2
    const cy = y + 0.5 - S / 2

    const box = roundedBox(cx, cy, HALF, 18)
    const caseA = 1 - smooth(-1, 1, box)
    if (caseA <= 0) continue

    // Back tray: smoky, see-through plastic.
    over(i, mix([0.1, 0.12, 0.16], [0.04, 0.05, 0.07], (cy + 256) / 512), caseA * 0.72)

    // The disc.
    const rx = cx - CD_X
    const d = Math.hypot(rx, cy)
    const disc = (1 - smooth(CD_R - 1, CD_R + 1, d)) * caseA
    if (disc > 0) {
      const shade = clamp(0.5 + (rx - cy) / 460)
      over(i, mix(BLUE_DEEP, BLUE, shade), disc)
      // Fine rings in the data area, and a rainbow-free sheen sweeping across.
      over(i, [1, 1, 1], disc * (0.5 + 0.5 * Math.sin(d * 1.4)) * 0.045 * smooth(62, 70, d))
      const sheen = Math.max(0, Math.cos(Math.atan2(cy, rx) + 2.3)) ** 6 * 0.4 * smooth(70, 160, d)
      over(i, [1, 1, 1], sheen * disc)
      // Clear plastic hub ring, then the hole showing the tray.
      over(i, [0.82, 0.9, 1], (1 - smooth(56, 58, d)) * 0.85 * disc)
      over(i, [0.55, 0.65, 0.8], (1 - smooth(34, 36, d)) * 0.9)
      over(i, [0.06, 0.07, 0.1], 1 - smooth(14, 16, d))
      // The disc's outer edge catches a little light.
      over(i, [1, 1, 1], (1 - smooth(0, 2, Math.abs(d - CD_R + 1.5))) * 0.35 * disc)
    }

    // Spine: a darker strip with moulded ridges.
    const inSpine = 1 - smooth(-HALF + SPINE - 1, -HALF + SPINE + 1, cx)
    if (inSpine > 0) {
      over(i, [0.05, 0.06, 0.08], inSpine * caseA * 0.75)
      const ridge = (0.5 + 0.5 * Math.cos(cy * 0.55)) * smooth(-HALF + 10, -HALF + 16, cx) * (1 - smooth(-HALF + SPINE - 14, -HALF + SPINE - 8, cx))
      over(i, [0.6, 0.68, 0.8], ridge * 0.12 * caseA * (1 - smooth(HALF - 30, HALF - 20, Math.abs(cy))))
      // The hinge line.
      over(i, [1, 1, 1], (1 - smooth(0.5, 2, Math.abs(cx - (-HALF + SPINE)))) * 0.4 * caseA)
    }

    // Clear front lid over everything right of the spine.
    const lid = caseA * smooth(-HALF + SPINE, -HALF + SPINE + 2, cx)
    if (lid > 0) {
      over(i, [0.86, 0.9, 0.96], lid * (0.07 + 0.08 * clamp((-cx - cy) / 520 + 0.5)))
      over(i, [1, 1, 1], Math.exp(-(((cx + cy + 90) / 22) ** 2)) * 0.2 * lid)
      over(i, [1, 1, 1], Math.exp(-(((cx + cy - 150) / 9) ** 2)) * 0.1 * lid)
    }

    // Bright cut edges around the case.
    const rim = 1 - smooth(0.5, 2.5, Math.abs(box + 1.5))
    over(i, [1, 1, 1], rim * (0.4 + 0.3 * smooth(120, -120, cy)))
  }
}

// ---- PNG encoding ----
const raw = Buffer.alloc(S * (S * 4 + 1))
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4
    const o = y * (S * 4 + 1) + 1 + x * 4
    for (let k = 0; k < 4; k++) raw[o + k] = Math.round(clamp(px[i + k]) * 255)
  }
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc32 = (buf) => {
  let c = -1
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(S, 0)
ihdr.writeUInt32BE(S, 4)
ihdr.set([8, 6, 0, 0, 0], 8)

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])
mkdirSync(new URL('../build/', import.meta.url), { recursive: true })
writeFileSync(new URL('../build/icon.png', import.meta.url), png)
console.log('wrote build/icon.png')

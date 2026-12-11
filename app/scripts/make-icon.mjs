// Draws the MPlay3r app icon (build/icon.png, 512×512) — a luminous, light-toned
// glossy glass CD with transparent background around the disc and through the
// centre spindle hole — and exports matching favicon + Android mipmaps.
// Run: node scripts/make-icon.mjs

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const S = 512

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
const smooth = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}
const mix = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t
]

/** Soft pearlescent spectral rainbow (periodic on integer t, zero seam). */
function spectrum(t) {
  const tau = Math.PI * 2
  return [
    0.66 + 0.34 * Math.cos(tau * (t + 0.0)),
    0.66 + 0.34 * Math.cos(tau * (t + 0.33)),
    0.70 + 0.30 * Math.cos(tau * (t + 0.67))
  ]
}

function over(dst, rgb, a) {
  if (a <= 0) return
  const oa = dst[3]
  const na = a + oa * (1 - a)
  if (na <= 0) return
  dst[0] = (rgb[0] * a + dst[0] * oa * (1 - a)) / na
  dst[1] = (rgb[1] * a + dst[1] * oa * (1 - a)) / na
  dst[2] = (rgb[2] * a + dst[2] * oa * (1 - a)) / na
  dst[3] = na
}

/** Evaluates one pixel (in normalised coordinates where disc radius ≈ 1). */
function sampleCd(nx, ny) {
  const d = Math.hypot(nx, ny)
  const HOLE_R = 0.21
  const HUB_R = 0.39
  const RING_R = 0.315
  const OUTER_R = 1.0

  if (d > OUTER_R + 0.015 || d < HOLE_R - 0.015) return [0, 0, 0, 0]

  const out = [0, 0, 0, 0]
  const outerMask = 1 - smooth(OUTER_R - 0.009, OUTER_R + 0.006, d)
  const holeMask = smooth(HOLE_R - 0.006, HOLE_R + 0.009, d)
  const discMask = outerMask * holeMask
  if (discMask <= 0) return out

  const angle = Math.atan2(ny, nx) // -pi..pi
  const turns = angle / (Math.PI * 2) // -0.5..0.5, exact 1-turn period

  // ---- Inner clear frosted polycarbonate hub (HOLE_R .. HUB_R) ----
  const inHub = (1 - smooth(HUB_R - 0.01, HUB_R + 0.01, d)) * discMask
  if (inHub > 0) {
    // Clear frosted glass ring around the transparent centre hole.
    const lightDir = clamp(0.55 - (nx * 0.45 + ny * 0.55))
    const hubCol = mix([0.74, 0.80, 0.90], [0.98, 0.99, 1.0], lightDir)
    over(out, hubCol, inHub * (0.42 + 0.22 * lightDir))

    // Stacking ridge bevel inside the hub.
    const stackRing = Math.exp(-(((d - RING_R) / 0.016) ** 2))
    over(out, [1, 1, 1], inHub * stackRing * (0.48 + 0.36 * lightDir))
    const stackShadow = Math.exp(-(((d - (RING_R + 0.015)) / 0.013) ** 2))
    over(out, [0.46, 0.54, 0.68], inHub * stackShadow * 0.32)
  }

  // ---- Main reflective glossy glass data surface (HUB_R .. OUTER_R) ----
  const inData = smooth(HUB_R - 0.01, HUB_R + 0.01, d) * discMask
  if (inData > 0) {
    // Luminous light silver-ice glass base with clear directional depth.
    const diag = clamp(0.52 - (nx * 0.44 + ny * 0.52))
    const base = mix([0.72, 0.78, 0.88], [0.96, 0.98, 1.0], diag)
    over(out, base, inData * 0.92)

    // Seamless periodic CD diffraction rainbow cones along opposite diagonals.
    const radialFade = smooth(HUB_R, HUB_R + 0.13, d) * (1 - smooth(OUTER_R - 0.06, OUTER_R, d))
    const conePrimary = Math.pow(0.5 + 0.5 * Math.cos(2 * angle - 1.45), 2.2)
    const rainbow1 = spectrum(turns * 2 + d * 0.55 + 0.12)
    over(out, rainbow1, inData * conePrimary * radialFade * 0.66)

    // Secondary softer off-axis prism band.
    const coneSecondary = Math.pow(0.5 + 0.5 * Math.cos(2 * angle + 1.4), 3.0)
    const rainbow2 = spectrum(-turns * 2 + d * 0.42 + 0.55)
    over(out, rainbow2, inData * coneSecondary * radialFade * 0.38)

    // Crisp metallic-glass radial shading (darker silver wedges between specular fans).
    const wedgeShade = Math.pow(0.5 + 0.5 * Math.cos(2 * angle + 0.15), 2.4)
    over(out, [0.52, 0.60, 0.74], inData * wedgeShade * radialFade * 0.24)

    // Fine concentric optical data grooves.
    const grooves = 0.5 + 0.5 * Math.sin(d * 195)
    over(out, [1, 1, 1], inData * grooves * radialFade * 0.085)

    // Bright opposing anisotropic white specular beams (classic glossy CD gleam).
    const beam1 = Math.pow(Math.max(0, Math.cos(angle + 2.32)), 10)
    const beam2 = Math.pow(Math.max(0, Math.cos(angle - 0.82)), 10)
    over(out, [1, 1, 1], inData * clamp(beam1 * 0.85 + beam2 * 0.68) * radialFade)

    // Subtle cool-silver bottom-right bevel shade for crispness on light backgrounds.
    const bottomShade = smooth(0.05, 1.0, (nx * 0.55 + ny * 0.72) * d)
    over(out, [0.46, 0.55, 0.72], inData * bottomShade * 0.26)
  }

  // ---- Glossy Liquid Glass upper-left dome highlight ----
  // A crisp curved specular cap across the top half like coated optical glass.
  const capDist = Math.hypot(nx * 0.92 + 0.16, (ny + 0.42) * 1.15)
  const glassCap = (1 - smooth(0.54, 0.66, capDist)) * smooth(0.18, -0.32, ny + nx * 0.22)
  over(out, [1, 1, 1], discMask * glassCap * 0.36)

  // Tight glossy specular crescent hugging the top-left rim.
  const arcGloss = Math.exp(-(((d - 0.86) / 0.07) ** 2)) * Math.pow(Math.max(0, Math.cos(angle + 2.35)), 3.2)
  over(out, [1, 1, 1], discMask * arcGloss * 0.58)

  // ---- Crisp optical bevels & glass edges ----
  // Data-to-hub boundary ring.
  const hubEdge = Math.exp(-(((d - HUB_R) / 0.011) ** 2))
  over(out, [1, 1, 1], discMask * hubEdge * 0.78)
  const hubEdgeShade = Math.exp(-(((d - (HUB_R - 0.014)) / 0.01) ** 2))
  over(out, [0.44, 0.53, 0.68], discMask * hubEdgeShade * 0.42)

  // Inner spindle hole glass rim (sharp light-catching edge around the transparent centre).
  const holeRim = Math.exp(-(((d - (HOLE_R + 0.013)) / 0.013) ** 2))
  const holeLight = clamp(0.45 + (nx * 0.45 + ny * 0.55))
  over(out, mix([0.48, 0.56, 0.70], [1, 1, 1], holeLight), discMask * holeRim * 0.88)

  // Outer perimeter glass bevel: bright white top-left, cool metallic silver bottom-right.
  const outerRim = Math.exp(-(((d - (OUTER_R - 0.016)) / 0.015) ** 2))
  const rimLight = clamp(0.5 - (nx * 0.48 + ny * 0.52))
  over(out, mix([0.48, 0.57, 0.72], [1, 1, 1], rimLight), discMask * outerRim * (0.65 + 0.35 * rimLight))

  // Subtle crisp outer hairline so the icon holds its edge even on pure white.
  const hairline = Math.exp(-(((d - (OUTER_R - 0.004)) / 0.005) ** 2))
  over(out, [0.42, 0.50, 0.66], outerMask * hairline * 0.46)

  return out
}

/** Renders the icon at `size x size` with 3×3 supersampling and optional scale/bg. */
function renderIcon(size, radiusRatio = 0.94, bgRgb = null) {
  const raw = Buffer.alloc(size * (size * 4 + 1))
  const SS = 3
  const invR = 1 / ((size * 0.5) * radiusRatio)

  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS - size / 2
          const py = y + (sy + 0.5) / SS - size / 2
          const s = sampleCd(px * invR, py * invR)
          // Premultiply for accurate supersampled blending.
          r += s[0] * s[3]
          g += s[1] * s[3]
          b += s[2] * s[3]
          a += s[3]
        }
      }
      const n = SS * SS
      a /= n
      if (a > 0) {
        r /= n * a
        g /= n * a
        b /= n * a
      }
      if (bgRgb) {
        r = r * a + bgRgb[0] * (1 - a)
        g = g * a + bgRgb[1] * (1 - a)
        b = b * a + bgRgb[2] * (1 - a)
        a = 1
      }
      const o = y * (size * 4 + 1) + 1 + x * 4
      raw[o] = Math.round(clamp(r) * 255)
      raw[o + 1] = Math.round(clamp(g) * 255)
      raw[o + 2] = Math.round(clamp(b) * 255)
      raw[o + 3] = Math.round(clamp(a) * 255)
    }
  }
  return encodePng(size, size, raw)
}

// ---- PNG encoding ----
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
function encodePng(w, h, raw) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// 1. Desktop app icon (512×512 transparent PNG).
const icon512 = renderIcon(S, 0.94, null)
mkdirSync(new URL('../build/', import.meta.url), { recursive: true })
writeFileSync(new URL('../build/icon.png', import.meta.url), icon512)
console.log('wrote app/build/icon.png')

// 2. Browser favicon (128×128 transparent PNG).
const favicon = renderIcon(128, 0.94, null)
mkdirSync(new URL('../src/renderer/public/', import.meta.url), { recursive: true })
writeFileSync(new URL('../src/renderer/public/favicon.png', import.meta.url), favicon)
console.log('wrote app/src/renderer/public/favicon.png')

// 3. Android launcher mipmaps (if mobile/android is present).
const resRoot = new URL('../../mobile/android/app/src/main/res/', import.meta.url)
if (existsSync(resRoot)) {
  const LIGHT_BG = [0.933, 0.949, 0.973] // #EEF2F8 soft light backdrop
  const DENSITIES = [
    ['mipmap-mdpi', 48, 108],
    ['mipmap-hdpi', 72, 162],
    ['mipmap-xhdpi', 96, 216],
    ['mipmap-xxhdpi', 144, 324],
    ['mipmap-xxxhdpi', 192, 432]
  ]
  for (const [dir, legacySize, fgSize] of DENSITIES) {
    const outDir = new URL(`${dir}/`, resRoot)
    if (!existsSync(outDir)) continue
    // Adaptive icon foreground: safe zone is inner 66%, transparent around & in hole.
    writeFileSync(new URL('ic_launcher_foreground.png', outDir), renderIcon(fgSize, 0.62, null))
    // Legacy & round launcher icons on a light frosted backdrop.
    writeFileSync(new URL('ic_launcher.png', outDir), renderIcon(legacySize, 0.86, LIGHT_BG))
    writeFileSync(new URL('ic_launcher_round.png', outDir), renderIcon(legacySize, 0.88, LIGHT_BG))
  }
  console.log('wrote Android mipmap icons')
}

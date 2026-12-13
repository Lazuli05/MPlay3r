import { open, stat } from 'node:fs/promises'
import { parseFile } from 'music-metadata'

export const isFrameAudio = (path: string): boolean => /\.(flac|mp3)$/i.test(path)
export const emptyAudio = 'Empty file (0 bytes). Finish downloading or replace this file.'
const incomplete = 'Incomplete FLAC. The audio cannot contain the sample count in its header.'

// STREAMINFO gives a lower bound on the space needed for the claimed samples.
// Exclude pictures and padding, which can be larger than a partial download.
async function payload(path: string, size: number) {
  const file = await open(path, 'r')
  try {
    const b = Buffer.alloc(42)
    const { bytesRead } = await file.read(b, 0, b.length, 0)
    if (bytesRead >= 10 && b.toString('ascii', 0, 3) === 'ID3') {
      const tag = b.subarray(6, 10).reduce((n, v) => n * 128 + v, 0)
      return { bytes: Math.max(0, size - 10 - tag) }
    }
    if (bytesRead !== 42 || b.toString('ascii', 0, 4) !== 'fLaC' || b.readUIntBE(5, 3) !== 34) {
      return { bytes: size }
    }
    const maxBlock = b.readUInt16BE(10)
    const minFrame = b.readUIntBE(12, 3)
    const samples = b.readUIntBE(21, 5) % 2 ** 36
    let offset = 42
    let last = b[4] & 128
    for (let i = 0; !last && i < 1024; i++) {
      if ((await file.read(b, 0, 4, offset)).bytesRead < 4) return { bytes: 0, issue: incomplete }
      last = b[0] & 128
      offset += 4 + b.readUIntBE(1, 3)
    }
    const bytes = size - offset
    const minimum = maxBlock ? Math.floor(samples / maxBlock) * minFrame : 0
    return { bytes, issue: bytes <= 0 || bytes < minimum ? incomplete : undefined }
  } finally {
    await file.close()
  }
}

export async function readAudio(path: string, skipCovers: boolean, size?: number) {
  const frameAudio = isFrameAudio(path)
  const options = { skipCovers, skipPostHeaders: true, duration: frameAudio }
  const tags = await parseFile(path, options).catch(async err => {
    if (!frameAudio) throw err
    // A malformed cover or a failed frame walk should not discard readable tags.
    return parseFile(path, { ...options, duration: false, skipCovers: true })
  })
  const { format } = tags
  const duration = format.duration && Number.isFinite(format.duration) && format.duration > 0 ? format.duration : 0
  let bitrate = format.bitrate ?? 0
  let issue: string | undefined
  if (frameAudio && (/\.flac$/i.test(path) || !(bitrate > 0))) {
    const data = await payload(path, size ?? (await stat(path)).size)
    issue = data.issue
    if (!(bitrate > 0) && duration) bitrate = data.bytes * 8 / duration
  }
  const bitrateKbps = !issue && bitrate > 0 && Number.isFinite(bitrate) ? Math.max(1, Math.round(bitrate / 1000)) : undefined
  return { common: tags.common, duration, bitrateKbps, issue }
}

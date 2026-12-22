import { open, readdir, readFile, stat } from 'node:fs/promises'
import { extname, join, parse } from 'node:path'
import { parseFile, type ICommonTagsResult } from 'music-metadata'

export const isFrameAudio = (path: string): boolean => /\.(flac|mp3)$/i.test(path)
export const emptyAudio = 'Empty file (0 bytes). Finish downloading or replace this file.'
const incomplete = 'Incomplete FLAC. The audio cannot contain the sample count in its header.'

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

export function frontCover(common: ICommonTagsResult) {
  return common.picture?.find((p) => /front/i.test(p.type ?? '')) ?? common.picture?.[0]
}

const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart']
const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }
const imageType = (file: string): string | undefined => IMAGE_TYPES[extname(file).toLowerCase()]

export async function folderImage(dir: string, anyName: boolean): Promise<{ data: Buffer; format: string } | null> {
  try {
    const images = (await readdir(dir)).filter(imageType)
    const found = images.find((f) => COVER_NAMES.includes(parse(f).name.toLowerCase())) ?? (anyName ? images[0] : undefined)
    return found ? { data: await readFile(join(dir, found)), format: imageType(found)! } : null
  } catch {
    return null
  }
}

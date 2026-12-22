import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join, parse } from 'node:path'
import { nativeImage, type NativeImage } from 'electron'
import { blankMeta, parseLrc, readLyrics, type TrackMeta } from '@shared/meta'
import { folderImage, frontCover, readAudio } from './audioInfo'

const COVER_MAX = 1024
const CACHE_LIMIT = 64
const COVER_CACHE_LIMIT = 16 * 1024 * 1024

const cache = new Map<string, TrackMeta>()
let cachedCoverChars = 0

export async function readTrackMeta(path: string): Promise<TrackMeta> {
  const key = `${path}|${await stat(path).then((s) => s.mtimeMs, () => 0)}`
  const hit = cache.get(key)
  if (hit) return hit

  const meta = blankMeta(path)
  try {
    const { common, bitrateKbps } = await readAudio(path, false)
    Object.assign(meta, readLyrics(common.lyrics))
    meta.bitrateKbps = bitrateKbps
    meta.title = common.title?.trim() || meta.title
    meta.artist = common.artist ?? common.artists?.join(', ') ?? null
    meta.album = common.album ?? null
    meta.albumArtist = common.albumArtist ?? null
    meta.year = common.year ?? null
    meta.trackNo = common.trackNumber ?? null
    const pic = frontCover(common)
    if (pic) meta.cover = coverDataUrl(Buffer.from(pic.data.buffer, pic.data.byteOffset, pic.data.byteLength), pic.format)
  } catch (err) {
    console.warn('[meta] could not read tags of', path, err)
  }

  const { dir, name } = parse(path)
  const lrc = await readFile(join(dir, name + '.lrc'), 'utf8').catch(() => '')
  meta.syncedLyrics = parseLrc(lrc) ?? meta.syncedLyrics
  if (!meta.cover) {
    const image = await folderImage(dirname(path), false)
    if (image) meta.cover = coverDataUrl(image.data, image.format)
  }

  const existing = cache.get(key)
  if (existing) return existing
  const size = meta.cover?.length ?? 0
  if (size > COVER_CACHE_LIMIT) return meta
  cache.set(key, meta)
  cachedCoverChars += size
  while (cache.size > CACHE_LIMIT || cachedCoverChars > COVER_CACHE_LIMIT) {
    const [oldest, { cover }] = cache.entries().next().value!
    cachedCoverChars -= cover?.length ?? 0
    cache.delete(oldest)
  }
  return meta
}

let lastCover: { key: string; url: string } | undefined
export function coverDataUrl(data: Buffer, type: string): string {
  const key = type + ':' + createHash('sha256').update(data).digest('hex')
  if (lastCover?.key === key) return lastCover.url
  const img = nativeImage.createFromBuffer(data)
  const small = shrink(img, COVER_MAX)
  const url = small === img
    ? `data:${type};base64,${data.toString('base64')}`
    : `data:image/jpeg;base64,${small.toJPEG(90).toString('base64')}`
  if (url.length <= COVER_CACHE_LIMIT) lastCover = { key, url }
  return url
}

export function shrink(img: NativeImage, max: number): NativeImage {
  const { width, height } = img.getSize()
  if (img.isEmpty() || Math.max(width, height) <= max) return img
  return img.resize({ [width >= height ? 'width' : 'height']: max, quality: 'best' })
}

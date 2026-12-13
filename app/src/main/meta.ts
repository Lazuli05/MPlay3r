// Reads tags, cover art and lyrics for one file.

import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { nativeImage } from 'electron'
import { createHash } from 'node:crypto'
import { parseFile } from 'music-metadata'
import { parseLrc, titleFromPath, type LyricLine, type TrackMeta } from '@shared/meta'

const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart']
const COVER_EXT: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }

// Now Playing never shows a cover bigger than this (CSS px x DPR). Embedded art
// is often 3000px+ and would otherwise sit decoded in GPU memory several times.
const COVER_MAX = 1024

const cache = new Map<string, TrackMeta>()
const CACHE_LIMIT = 64
// Base64 URLs are ASCII. Count shared covers conservatively for a simple bound.
const COVER_CACHE_LIMIT = 16 * 1024 * 1024
let cachedCoverChars = 0

export async function readTrackMeta(path: string): Promise<TrackMeta> {
  const hit = cache.get(path)
  if (hit) return hit

  const meta: TrackMeta = {
    path,
    title: titleFromPath(path),
    artist: null,
    album: null,
    albumArtist: null,
    year: null,
    trackNo: null,
    cover: null,
    syncedLyrics: null,
    plainLyrics: null
  }

  try {
    const { common, format } = await parseFile(path, { duration: false, skipPostHeaders: true })
    if (format.bitrate) meta.bitrateKbps = Math.round(format.bitrate / 1000)
    meta.title = common.title?.trim() || meta.title
    meta.artist = common.artist ?? common.artists?.join(', ') ?? null
    meta.album = common.album ?? null
    meta.albumArtist = common.albumArtist ?? null
    meta.year = common.year ?? null
    meta.trackNo = common.trackNumber ?? null
    const pic = common.picture?.find((p) => /front/i.test(p.type ?? '')) ?? common.picture?.[0]
    if (pic) meta.cover = coverDataUrl(Buffer.from(pic.data.buffer, pic.data.byteOffset, pic.data.byteLength), pic.format)

    for (const tag of common.lyrics ?? []) {
      const synced: LyricLine[] = tag.syncText
        .filter((l) => typeof l.timestamp === 'number')
        .map((l) => ({ time: (l.timestamp as number) / 1000, text: l.text.trim() }))
      if (synced.length > 0) {
        meta.syncedLyrics = synced.sort((a, b) => a.time - b.time)
        break
      }
      if (tag.text) {
        // Many taggers store LRC text in the plain lyrics field.
        const parsed = parseLrc(tag.text)
        if (parsed) {
          meta.syncedLyrics = parsed
          break
        }
        meta.plainLyrics ??= tag.text.trim()
      }
    }
  } catch (err) {
    console.warn('[meta] could not read tags of', path, err)
  }

  // A sidecar .lrc beside the file wins over tags.
  try {
    const lrc = await readFile(join(dirname(path), basename(path, extname(path)) + '.lrc'), 'utf8')
    const parsed = parseLrc(lrc)
    if (parsed) meta.syncedLyrics = parsed
  } catch {
    // no sidecar
  }

  if (!meta.cover) meta.cover = await folderCover(dirname(path))

  // Concurrent requests for a track can finish in either order.
  const existing = cache.get(path)
  if (existing) return existing
  const size = meta.cover?.length ?? 0
  if (size > COVER_CACHE_LIMIT) return meta
  cache.set(path, meta)
  cachedCoverChars += size
  while (cache.size > CACHE_LIMIT || cachedCoverChars > COVER_CACHE_LIMIT) {
    const oldest = cache.values().next().value!
    cachedCoverChars -= oldest.cover?.length ?? 0
    cache.delete(oldest.path)
  }
  return meta
}

async function folderCover(dir: string): Promise<string | null> {
  try {
    const files = await readdir(dir)
    const found = files.find((f) => {
      const ext = extname(f).toLowerCase()
      return ext in COVER_EXT && COVER_NAMES.includes(basename(f, extname(f)).toLowerCase())
    })
    if (!found) return null
    return coverDataUrl(await readFile(join(dir, found)), COVER_EXT[extname(found).toLowerCase()])
  } catch {
    return null
  }
}

// Consecutive tracks often embed identical art. Share the encoded string across
// cache entries and skip decoding and resizing it again.
let lastCover: { key: string; url: string } | undefined
export function coverDataUrl(data: Buffer, type: string): string {
  const key = type + ':' + createHash('sha256').update(data).digest('hex')
  if (lastCover?.key === key) return lastCover.url
  const url = encodeCover(data, type)
  if (url.length <= COVER_CACHE_LIMIT) lastCover = { key, url }
  return url
}

/** A cover as a data: URL, shrunk to COVER_MAX on its longest side when larger. */
function encodeCover(data: Buffer, type: string): string {
  const img = nativeImage.createFromBuffer(data)
  if (!img.isEmpty()) {
    const { width, height } = img.getSize()
    if (Math.max(width, height) > COVER_MAX) {
      const scaled = img.resize(width >= height ? { width: COVER_MAX, quality: 'best' } : { height: COVER_MAX, quality: 'best' })
      return `data:image/jpeg;base64,${scaled.toJPEG(90).toString('base64')}`
    }
  }
  return `data:${type};base64,${data.toString('base64')}`
}

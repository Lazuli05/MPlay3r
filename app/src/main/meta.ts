// Reads tags, cover art and lyrics for one file.

import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { parseFile } from 'music-metadata'
import { parseLrc, titleFromPath, type LyricLine, type TrackMeta } from '@shared/meta'

const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart']
const COVER_EXT: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }

const cache = new Map<string, TrackMeta>()
const CACHE_LIMIT = 64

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
    const { common } = await parseFile(path, { duration: false, skipPostHeaders: true })
    meta.title = common.title?.trim() || meta.title
    meta.artist = common.artist ?? common.artists?.join(', ') ?? null
    meta.album = common.album ?? null
    meta.albumArtist = common.albumArtist ?? null
    meta.year = common.year ?? null
    meta.trackNo = common.trackNumber ?? null
    const pic = common.picture?.find((p) => /front/i.test(p.type ?? '')) ?? common.picture?.[0]
    if (pic) meta.cover = `data:${pic.format};base64,${Buffer.from(pic.data).toString('base64')}`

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

  cache.set(path, meta)
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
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
    const data = await readFile(join(dir, found))
    return `data:${COVER_EXT[extname(found).toLowerCase()]};base64,${data.toString('base64')}`
  } catch {
    return null
  }
}

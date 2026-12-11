// Serves album covers to the UI as muq-cover://album/<albumId>?s=<size>.
// Covers come from the first track with an embedded picture, else a
// cover/folder image beside the files; they're shrunk and cached on disk.

import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { nativeImage, protocol } from 'electron'
import { parseFile } from 'music-metadata'
import type { Library } from './library'
import { isRemotePath } from '@shared/remote'

export const COVER_SCHEME = 'muq-cover'
const SIZES = [160, 320, 640] as const
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart']
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp'])

/** Must run before the app is ready. */
export function registerCoverScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: COVER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

/** Fetches a library server's cover for one of its tracks. */
export type RemoteCover = (trackPath: string, size: number) => Promise<Buffer | null>

export function handleCovers(library: Library, cacheDir: string, remoteCover: RemoteCover): void {
  // Requests for the same cover at the same time share one read.
  const pending = new Map<string, Promise<Buffer | null>>()

  // Remove cached cover thumbnails for albums that were deleted from the library.
  library.on('changed', (snap) => {
    const valid = new Set<string>(snap.albums.map((a: { id: string }) => a.id))
    void pruneCovers(cacheDir, valid)
  })
  const initialAlbums = library.snapshot().albums
  if (initialAlbums.length > 0) {
    void pruneCovers(cacheDir, new Set(initialAlbums.map((a) => a.id)))
  }

  protocol.handle(COVER_SCHEME, async (request) => {
    const url = new URL(request.url)
    const albumId = url.pathname.replace(/^\//, '')
    const wanted = Number(url.searchParams.get('s') ?? 320)
    const size = SIZES.find((s) => s >= wanted) ?? SIZES[SIZES.length - 1]
    if (url.hostname !== 'album' || !/^[0-9a-f]{16}$/.test(albumId)) {
      return new Response(null, { status: 400 })
    }
    const key = `${albumId}-${size}`
    let job = pending.get(key)
    if (!job) {
      job = coverFor(library, cacheDir, albumId, size, remoteCover).finally(() => pending.delete(key))
      pending.set(key, job)
    }
    const data = await job
    if (!data) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(data), {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=31536000' }
    })
  })
}

async function coverFor(library: Library, cacheDir: string, albumId: string, size: number, remoteCover: RemoteCover): Promise<Buffer | null> {
  // A library server's album: the server sizes and caches its covers.
  const remoteAlbum = library.album(albumId)
  const first = remoteAlbum && library.track(remoteAlbum.trackIds[0])
  if (first && isRemotePath(first.path)) return remoteCover(first.path, size)

  const cached = join(cacheDir, `${albumId}-${size}.jpg`)
  try {
    return await readFile(cached)
  } catch {
    // not cached yet
  }
  const album = library.album(albumId)
  if (!album) return null

  const original = await findCover(library, album.trackIds)
  if (!original) return null
  const img = nativeImage.createFromBuffer(original)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  const scaled = Math.max(width, height) > size
    ? img.resize(width >= height ? { width: size, quality: 'best' } : { height: size, quality: 'best' })
    : img
  const jpeg = scaled.toJPEG(88)
  try {
    await mkdir(cacheDir, { recursive: true })
    await writeFile(cached, jpeg)
  } catch {
    // cache is best effort
  }
  return jpeg
}

async function findCover(library: Library, trackIds: string[]): Promise<Buffer | null> {
  const dirs = new Set<string>()
  for (const id of trackIds.slice(0, 4)) {
    const t = library.track(id)
    if (!t) continue
    dirs.add(dirname(t.path))
    try {
      const { common } = await parseFile(t.path, { duration: false, skipPostHeaders: true })
      const pic = common.picture?.find((p) => /front/i.test(p.type ?? '')) ?? common.picture?.[0]
      if (pic) return Buffer.from(pic.data)
    } catch {
      // try the next track
    }
  }
  for (const dir of dirs) {
    try {
      const files = await readdir(dir)
      const found =
        files.find((f) => IMAGE_EXT.has(extname(f).toLowerCase()) && COVER_NAMES.includes(basename(f, extname(f)).toLowerCase())) ??
        files.find((f) => IMAGE_EXT.has(extname(f).toLowerCase()))
      if (found) return await readFile(join(dir, found))
    } catch {
      // unreadable folder
    }
  }
  return null
}

/** Deletes cached cover JPEGs whose albumId is no longer in the library. */
export async function pruneCovers(cacheDir: string, validAlbumIds: Set<string>): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(cacheDir)
  } catch {
    return
  }
  for (const name of entries) {
    const m = /^([0-9a-f]{16})-\d+\.jpg$/.exec(name)
    if (!m) continue
    if (!validAlbumIds.has(m[1])) {
      try {
        await unlink(join(cacheDir, name))
      } catch {
        // already gone or locked
      }
    }
  }
}

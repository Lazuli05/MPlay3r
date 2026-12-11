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

/** Shared cover lookup used by both muq-cover:// and the local browser host. */
export async function readCover(
  library: Library,
  cacheDir: string,
  kind: 'album' | 'track',
  id: string,
  wantedSize: number,
  remoteCover: RemoteCover
): Promise<Buffer | null> {
  if (!/^[0-9a-f]{16}$/.test(id)) return null
  const size = SIZES.find((s) => s >= wantedSize) ?? SIZES[SIZES.length - 1]
  return kind === 'track'
    ? trackCoverFor(library, cacheDir, id, size, remoteCover)
    : coverFor(library, cacheDir, id, size, remoteCover)
}

export function handleCovers(library: Library, cacheDir: string, remoteCover: RemoteCover): void {
  // Requests for the same cover at the same time share one read.
  const pending = new Map<string, Promise<Buffer | null>>()

  // Remove cached cover thumbnails for albums/tracks that were deleted from the library.
  library.on('changed', (snap) => {
    const validAlbums = new Set<string>(snap.albums.map((a: { id: string }) => a.id))
    const validTracks = new Set<string>(snap.tracks.map((t: { id: string }) => t.id))
    void pruneCovers(cacheDir, validAlbums, validTracks)
  })
  const initialSnap = library.snapshot()
  if (initialSnap.albums.length > 0) {
    void pruneCovers(
      cacheDir,
      new Set(initialSnap.albums.map((a) => a.id)),
      new Set(initialSnap.tracks.map((t) => t.id))
    )
  }

  protocol.handle(COVER_SCHEME, async (request) => {
    const url = new URL(request.url)
    const id = url.pathname.replace(/^\//, '')
    const wanted = Number(url.searchParams.get('s') ?? 320)
    const size = SIZES.find((s) => s >= wanted) ?? SIZES[SIZES.length - 1]
    const kind = url.hostname
    if ((kind !== 'album' && kind !== 'track') || !/^[0-9a-f]{16}$/.test(id)) {
      return new Response(null, { status: 400 })
    }
    const key = `${kind}-${id}-${size}`
    let job = pending.get(key)
    if (!job) {
      job = (
        kind === 'track'
          ? trackCoverFor(library, cacheDir, id, size, remoteCover)
          : coverFor(library, cacheDir, id, size, remoteCover)
      ).finally(() => pending.delete(key))
      pending.set(key, job)
    }
    const data = await job
    if (!data) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(data), {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=31536000' }
    })
  })
}

async function trackCoverFor(library: Library, cacheDir: string, trackId: string, size: number, remoteCover: RemoteCover): Promise<Buffer | null> {
  const track = library.track(trackId)
  if (!track) return null
  if (isRemotePath(track.path)) return remoteCover(track.path, size)

  const cached = join(cacheDir, `t-${trackId}-${size}.jpg`)
  try {
    return await readFile(cached)
  } catch {
    // not cached yet
  }

  // Read this track's own embedded art first (essential for mixed/genre folders
  // where each file belongs to a different release), else fall back to album art.
  let original: Buffer | null = null
  try {
    const { common } = await parseFile(track.path, { duration: false, skipPostHeaders: true })
    const pic = common.picture?.find((p) => /front/i.test(p.type ?? '')) ?? common.picture?.[0]
    if (pic) original = Buffer.from(pic.data)
  } catch {
    // fall back to album cover
  }
  if (!original) return coverFor(library, cacheDir, track.albumId, size, remoteCover)

  const jpeg = resizeCover(original, size)
  if (!jpeg) return coverFor(library, cacheDir, track.albumId, size, remoteCover)
  try {
    await mkdir(cacheDir, { recursive: true })
    await writeFile(cached, jpeg)
  } catch {
    // cache is best effort
  }
  return jpeg
}

function resizeCover(original: Buffer, size: number): Buffer | null {
  const img = nativeImage.createFromBuffer(original)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  const scaled = Math.max(width, height) > size
    ? img.resize(width >= height ? { width: size, quality: 'best' } : { height: size, quality: 'best' })
    : img
  return scaled.toJPEG(88)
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
  const jpeg = resizeCover(original, size)
  if (!jpeg) return null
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

/** Deletes cached cover JPEGs whose albumId or trackId is no longer in the library. */
export async function pruneCovers(
  cacheDir: string,
  validAlbumIds: Set<string>,
  validTrackIds?: Set<string>
): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(cacheDir)
  } catch {
    return
  }
  for (const name of entries) {
    const albumMatch = /^([0-9a-f]{16})-\d+\.jpg$/.exec(name)
    if (albumMatch) {
      if (!validAlbumIds.has(albumMatch[1])) {
        try { await unlink(join(cacheDir, name)) } catch { /* already gone or locked */ }
      }
      continue
    }
    const trackMatch = /^t-([0-9a-f]{16})-\d+\.jpg$/.exec(name)
    if (trackMatch && validTrackIds && !validTrackIds.has(trackMatch[1])) {
      try { await unlink(join(cacheDir, name)) } catch { /* already gone or locked */ }
    }
  }
}

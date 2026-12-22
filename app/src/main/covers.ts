import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { nativeImage, protocol } from 'electron'
import { parseFile } from 'music-metadata'
import type { LibrarySnapshot } from '@shared/library'
import { isRemotePath } from '@shared/remote'
import { folderImage, frontCover } from './audioInfo'
import type { Library } from './library'
import { shrink } from './meta'

const COVER_SCHEME = 'muq-cover'
const SIZES = [160, 320, 640]

export type RemoteCover = (trackPath: string, size: number) => Promise<Buffer | null>
export type ReadCover = (kind: string, id: string, wantedSize: number) => Promise<Buffer | null>

export function registerCoverScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: COVER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
  ])
}

export function handleCovers(library: Library, cacheDir: string, remoteCover: RemoteCover): ReadCover {
  const pending = new Map<string, Promise<Buffer | null>>()

  const prune = (snap: LibrarySnapshot): void => void pruneCovers(cacheDir, new Set([
    ...snap.albums.map((a) => `${a.id}-${a.addedAt}`),
    ...snap.tracks.map((t) => `t-${t.id}-${t.mtime}`)
  ]))
  library.on('changed', prune)
  const initial = library.snapshot()
  if (initial.albums.length > 0) prune(initial)

  async function cached(name: string, size: number, find: () => Promise<Uint8Array | null>): Promise<Buffer | null> {
    const file = join(cacheDir, `${name}-${size}.jpg`)
    const hit = await readFile(file).catch(() => null)
    if (hit) return hit
    const original = await find()
    const img = original && nativeImage.createFromBuffer(Buffer.from(original))
    if (!img || img.isEmpty()) return null
    const jpeg = shrink(img, size).toJPEG(88)
    await mkdir(cacheDir, { recursive: true }).then(() => writeFile(file, jpeg)).catch(() => {})
    return jpeg
  }

  async function albumCover(id: string, size: number): Promise<Buffer | null> {
    const album = library.album(id)
    if (!album) return null
    const paths = album.trackIds.slice(0, 4).flatMap((t) => library.track(t)?.path ?? [])
    if (paths[0] && isRemotePath(paths[0])) return remoteCover(paths[0], size)
    return cached(`${id}-${album.addedAt}`, size, async () => {
      for (const path of paths) {
        const data = await embedded(path)
        if (data) return data
      }
      for (const dir of new Set(paths.map((p) => dirname(p)))) {
        const image = await folderImage(dir, true)
        if (image) return image.data
      }
      return null
    })
  }

  async function trackCover(id: string, size: number): Promise<Buffer | null> {
    const track = library.track(id)
    if (!track) return null
    if (isRemotePath(track.path)) return remoteCover(track.path, size)
    return await cached(`t-${id}-${track.mtime}`, size, () => embedded(track.path)) ?? albumCover(track.albumId, size)
  }

  const read: ReadCover = async (kind, id, wantedSize) => {
    const size = SIZES.find((s) => s >= wantedSize) ?? 640
    const key = `${kind}-${id}-${size}`
    let job = pending.get(key)
    if (!job) {
      job = (kind === 'track' ? trackCover : albumCover)(id, size).finally(() => pending.delete(key))
      pending.set(key, job)
    }
    return job
  }

  protocol.handle(COVER_SCHEME, async (request) => {
    const { hostname, pathname, searchParams } = new URL(request.url)
    const data = await read(hostname, pathname.slice(1), Number(searchParams.get('s') ?? 320))
    return data
      ? new Response(new Uint8Array(data), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=31536000', 'access-control-allow-origin': '*' } })
      : new Response(null, { status: 404 })
  })
  return read
}

async function embedded(path: string): Promise<Uint8Array | null> {
  try {
    const { common } = await parseFile(path, { duration: false, skipPostHeaders: true })
    return frontCover(common)?.data ?? null
  } catch {
    return null
  }
}

async function pruneCovers(cacheDir: string, valid: Set<string>): Promise<void> {
  const names = await readdir(cacheDir).catch((): string[] => [])
  for (const name of names) {
    const match = /^((?:t-)?[0-9a-f]{16}(?:-\d+)?)-\d+\.jpg$/.exec(name)
    if (match && !valid.has(match[1])) await unlink(join(cacheDir, name)).catch(() => {})
  }
}

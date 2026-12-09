import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CoverInfo } from '@shared/types'

/**
 * Deduplicated disk-backed cover cache.
 * - Embedded covers: stored normalized (<=1200x1200) at `<cacheDir>/<id>.<jpg|png>`.
 * - Folder cover sync: preserves full highest-resolution source at `fullResPath`
 *   (pointing directly to local file if local, or `<cacheDir>/<id>_full.<jpg|png>` if online >1200px).
 * - Automatically prunes oldest cache files if total size exceeds 250 MB.
 */
export class CoverStore {
  constructor(private readonly cacheDir: string) {
    mkdirSync(cacheDir, { recursive: true })
    this.pruneIfNeeded(250 * 1024 * 1024)
  }

  private extForMime(mime: string): string {
    return mime.toLowerCase().includes('png') ? '.png' : '.jpg'
  }

  private filePathFor(id: string, mime: string): string {
    return join(this.cacheDir, `${id}${this.extForMime(mime)}`)
  }

  private fullResPathFor(id: string, raw: Buffer): string {
    const isPng = raw.length >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47
    return join(this.cacheDir, `${id}_full${isPng ? '.png' : '.jpg'}`)
  }

  /**
   * Persist normalized cover bytes (<=1200px for audio embedding) AND preserve highest-res
   * source path for folder image syncing.
   */
  put(
    data: Buffer,
    mime: string,
    width: number,
    height: number,
    source: string,
    opts?: {
      fullResRaw?: Buffer
      existingFullResPath?: string
      origWidth?: number
      origHeight?: number
    }
  ): CoverInfo {
    const id = createHash('sha256').update(data).digest('hex').slice(0, 24)
    const filePath = this.filePathFor(id, mime)
    if (!existsSync(filePath)) {
      mkdirSync(this.cacheDir, { recursive: true })
      writeFileSync(filePath, data)
    }

    const origW = opts?.origWidth || width
    const origH = opts?.origHeight || height
    let fullResPath: string | undefined = opts?.existingFullResPath

    // If online source is strictly higher resolution than the 1200px embedded version, keep full-res copy for folder cover sync!
    if (!fullResPath && opts?.fullResRaw && (origW > width || origH > height)) {
      const fp = this.fullResPathFor(id, opts.fullResRaw)
      if (!existsSync(fp)) {
        try {
          writeFileSync(fp, opts.fullResRaw)
        } catch {
          /* non-fatal */
        }
      }
      if (existsSync(fp)) fullResPath = fp
    }

    return {
      id,
      url: `tagger-media://staged?id=${id}`,
      filePath,
      fullResPath: fullResPath || filePath,
      mime,
      width,
      height,
      origWidth: origW,
      origHeight: origH,
      source
    }
  }

  /** Resolve a staged cover ID to its disk path & MIME for the `tagger-media://staged` protocol. */
  resolveFile(id: string): { filePath: string; mime: string } | null {
    if (!/^[a-f0-9]{12,64}$/.test(id)) return null
    const jpg = join(this.cacheDir, `${id}.jpg`)
    if (existsSync(jpg)) return { filePath: jpg, mime: 'image/jpeg' }
    const png = join(this.cacheDir, `${id}.png`)
    if (existsSync(png)) return { filePath: png, mime: 'image/png' }
    return null
  }

  /** Re-hydrate a cached CoverInfo from tagging.db if its file still exists on disk. */
  rehydrate(
    meta: {
      id: string
      mime: string
      width: number
      height: number
      origWidth?: number
      origHeight?: number
      source: string
    } | null | undefined
  ): CoverInfo | null {
    if (!meta?.id) return null
    const resolved = this.resolveFile(meta.id)
    if (!resolved) return null
    const fullJpg = join(this.cacheDir, `${meta.id}_full.jpg`)
    const fullPng = join(this.cacheDir, `${meta.id}_full.png`)
    const fullResPath = existsSync(fullJpg) ? fullJpg : existsSync(fullPng) ? fullPng : resolved.filePath
    return {
      id: meta.id,
      url: `tagger-media://staged?id=${meta.id}`,
      filePath: resolved.filePath,
      fullResPath,
      mime: meta.mime || resolved.mime,
      width: meta.width,
      height: meta.height,
      origWidth: meta.origWidth || meta.width,
      origHeight: meta.origHeight || meta.height,
      source: meta.source
    }
  }

  /** Keep cover-cache bounded so it never silently bloats disk space. */
  private pruneIfNeeded(maxBytes: number): void {
    try {
      const files = readdirSync(this.cacheDir).map((name) => {
        const p = join(this.cacheDir, name)
        const st = statSync(p)
        return { p, size: st.size, mtime: st.mtimeMs }
      })
      let total = files.reduce((s, f) => s + f.size, 0)
      if (total <= maxBytes) return
      files.sort((a, b) => a.mtime - b.mtime)
      const target = Math.floor(maxBytes * 0.75)
      for (const f of files) {
        if (total <= target) break
        try {
          unlinkSync(f.p)
          total -= f.size
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }
}

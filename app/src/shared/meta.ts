export interface LyricLine {
  time: number
  text: string
}

export interface TrackMeta {
  path: string
  bitrateKbps?: number
  title: string
  artist: string | null
  album: string | null
  albumArtist: string | null
  year: number | null
  trackNo: number | null
  cover: string | null
  syncedLyrics: LyricLine[] | null
  plainLyrics: string | null
}

const LRC_TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g

export function parseLrc(text: string): LyricLine[] | null {
  const lines: LyricLine[] = []
  let offset = 0
  for (const raw of text.split(/\r?\n/)) {
    const off = /^\[offset:\s*([+-]?\d+)\]/i.exec(raw.trim())
    if (off) {
      offset = Number(off[1]) / 1000
      continue
    }
    const stamps = [...raw.matchAll(LRC_TIME)]
    if (stamps.length === 0) continue
    const lyric = raw.replace(LRC_TIME, '').trim()
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3]) / 10 ** m[3].length : 0
      lines.push({ time: Number(m[1]) * 60 + Number(m[2]) + frac, text: lyric })
    }
  }
  if (lines.length === 0) return null
  for (const l of lines) l.time = Math.max(0, l.time - offset)
  return lines.sort((a, b) => a.time - b.time)
}

export function titleFromPath(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path
  return name.replace(/\.[^.]+$/, '')
}

export function blankMeta(path: string, known: Partial<TrackMeta> = {}): TrackMeta {
  const { title, artist = null, album = null, albumArtist = null, year = null, trackNo = null } = known
  return {
    path, title: title ?? titleFromPath(path), artist, album, albumArtist, year, trackNo,
    cover: null, syncedLyrics: null, plainLyrics: null
  }
}

interface LyricsTag {
  text?: string
  syncText: Array<{ text: string; timestamp?: number }>
}

export function readLyrics(tags: LyricsTag[] = []): Pick<TrackMeta, 'syncedLyrics' | 'plainLyrics'> {
  let plainLyrics: string | null = null
  for (const tag of tags) {
    const synced = tag.syncText.flatMap((l) =>
      typeof l.timestamp === 'number' ? [{ time: l.timestamp / 1000, text: l.text.trim() }] : [])
    const syncedLyrics = synced.length ? synced.sort((a, b) => a.time - b.time) : tag.text ? parseLrc(tag.text) : null
    if (syncedLyrics) return { syncedLyrics, plainLyrics }
    plainLyrics ??= tag.text?.trim() || null
  }
  return { syncedLyrics: null, plainLyrics }
}

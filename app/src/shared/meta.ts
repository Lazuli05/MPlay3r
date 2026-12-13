// Track metadata the main process reads from tags and sidecar files.

export interface LyricLine {
  /** Seconds from the start of the track. */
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
  /** data: URL of the embedded (or folder) cover, or null. */
  cover: string | null
  /** Time-synced lyrics (from a .lrc file or tags), sorted by time. */
  syncedLyrics: LyricLine[] | null
  /** Plain lyrics when no synced version exists. */
  plainLyrics: string | null
}

const LRC_TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g

/** Parses LRC text. Returns null when it has no timestamps. */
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

/** Title fallback: the file name without folders or extension. */
export function titleFromPath(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path
  return name.replace(/\.[^.]+$/, '')
}

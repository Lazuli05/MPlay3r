export type TrackProgress = {
  i: number
  state: 'queued' | 'downloading' | 'downloaded' | 'tagging' | 'tagged' | 'failed'
  pct: number
}

export type SharingStatus = { ok: boolean; text: string }

export type DownloadProgress = {
  phase: 'signing-in' | 'searching' | 'connecting' | 'downloading' | 'tagging' | 'saving' | 'adding'
  attempt: number
  tracks: TrackProgress[]
}

const phases = new Set<DownloadProgress['phase']>(['signing-in', 'searching', 'connecting', 'downloading', 'tagging', 'saving', 'adding'])
const states = new Set<TrackProgress['state']>(['queued', 'downloading', 'downloaded', 'tagging', 'tagged', 'failed'])

export function cleanProgress(value: unknown): DownloadProgress | undefined {
  const v = value as Partial<DownloadProgress> | null
  if (!v || typeof v !== 'object' || !phases.has(v.phase!) || !Array.isArray(v.tracks)) return undefined
  const tracks = v.tracks.slice(0, 500).flatMap((t): TrackProgress[] =>
    t && Number.isSafeInteger(t.i) && t.i >= 0 && states.has(t.state) && typeof t.pct === 'number'
      ? [{ i: t.i, state: t.state, pct: Math.max(0, Math.min(100, Math.round(t.pct))) }] : [])
  return { phase: v.phase!, attempt: Number.isSafeInteger(v.attempt) ? v.attempt! : 1, tracks }
}

export function overall(p: DownloadProgress): number {
  if (!p.tracks.length) return 0
  const each = p.tracks.map(t =>
    t.state === 'tagged' ? 100 : t.state === 'tagging' ? 80 : t.state === 'downloaded' ? 80 : t.pct * 0.8)
  return Math.round(each.reduce((a, b) => a + b, 0) / each.length)
}

export function summary(p: DownloadProgress): string {
  const n = p.tracks.length
  const count = (...s: TrackProgress['state'][]): number => p.tracks.filter(t => s.includes(t.state)).length
  switch (p.phase) {
    case 'signing-in': return 'Signing in…'
    case 'searching': return 'Finding a source…'
    case 'connecting': return p.attempt > 1 ? `Trying another source (${p.attempt})…` : 'Connecting…'
    case 'downloading': return `Downloading ${count('downloaded', 'tagging', 'tagged')}/${n} · ${overall(p)}%`
    case 'tagging': return `Tagging ${n} song${n === 1 ? '' : 's'}…`
    case 'saving': return `Tagging ${count('tagged')}/${n} · ${overall(p)}%`
    case 'adding': return 'Adding to library…'
  }
}

export function trackLabel(t: TrackProgress, phase: DownloadProgress['phase']): string {
  switch (t.state) {
    case 'queued': return phase === 'searching' || phase === 'signing-in' ? 'Waiting' : 'Queued'
    case 'downloading': return `Downloading ${t.pct}%`
    case 'downloaded': return 'Downloaded'
    case 'tagging': return 'Tagging…'
    case 'tagged': return 'Tagged'
    case 'failed': return 'Failed, retrying'
  }
}

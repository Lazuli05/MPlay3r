import { SvelteMap } from 'svelte/reactivity'
import { overall, summary, type DownloadProgress, type TrackProgress } from '@shared/online'
import { library } from './library.svelte'

type Api = NonNullable<typeof window.muq.online>
export type Release = Awaited<ReturnType<Api['search']>>[number]

export interface DownloadJob {
  key: string
  release: Release
  index?: number
  state: 'active' | 'done' | 'error'
  error?: string
  progress?: DownloadProgress
}

const norm = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase()

export function errorText(error: unknown): string {
  return String(error).split('Error: ').at(-1) || 'Tagger unavailable.'
}

class Downloads {
  jobs = new SvelteMap<string, DownloadJob>()

  key(release: Release, index?: number): string {
    return release.id + '/' + (index ?? 'album')
  }

  get(release: Release, index?: number): DownloadJob | undefined {
    return this.jobs.get(this.key(release, index))
  }

  forRelease(id: string): DownloadJob[] {
    return [...this.jobs.values()]
      .filter((j) => j.release.id === id && j.state === 'active')
      .sort((a, b) => (a.index == null ? -1 : b.index == null ? 1 : 0))
  }

  busy(release: Release, index?: number): boolean {
    return this.get(release, index)?.state === 'active' || this.get(release)?.state === 'active'
  }

  label(job: DownloadJob | undefined): string | undefined {
    if (!job) return undefined
    if (job.state === 'done') return 'In library'
    if (job.state === 'error') return job.error
    return job.progress ? summary(job.progress) : 'Starting…'
  }

  percent(id: string): number {
    const jobs = this.forRelease(id).filter((j) => j.progress?.tracks.length)
    if (!jobs.length) return 0
    return Math.round(jobs.reduce((n, j) => n + overall(j.progress!), 0) / jobs.length)
  }

  track(id: string, index: number): { progress: TrackProgress; phase: DownloadProgress['phase'] } | undefined {
    for (const job of this.forRelease(id)) {
      const progress = job.progress?.tracks.find((t) => t.i === index)
      if (progress) return { progress, phase: job.progress!.phase }
      if (job.index === index || (job.index == null && !job.progress?.tracks.length))
        return { progress: { i: index, state: 'queued', pct: 0 }, phase: job.progress?.phase ?? 'searching' }
    }
    return undefined
  }

  libraryAlbum(release: Release): string | undefined {
    const title = norm(release.title), artist = norm(release.artist)
    return library.snap.albums.find((a) => norm(a.title) === title && norm(a.artist) === artist)?.id
  }

  forLibraryAlbum(albumId: string): Release | undefined {
    for (const job of this.jobs.values())
      if (job.state === 'active' && this.libraryAlbum(job.release) === albumId) return job.release
    return undefined
  }

  get placeholders(): Release[] {
    const seen = new Set<string>()
    const out: Release[] = []
    for (const job of this.jobs.values()) {
      if (job.state !== 'active' || seen.has(job.release.id) || this.libraryAlbum(job.release)) continue
      seen.add(job.release.id)
      out.push(job.release)
    }
    return out
  }

  async start(api: Api, release: Release, index?: number): Promise<boolean> {
    if (this.busy(release, index)) return false
    const key = this.key(release, index)
    this.jobs.set(key, { key, release, index, state: 'active' })
    const update = (patch: Partial<DownloadJob>): void => {
      const job = this.jobs.get(key)
      if (job) this.jobs.set(key, { ...job, ...patch })
    }
    try {
      await api.download(release.id, index, (progress) => update({ progress }))
      update({ state: 'done', progress: undefined })
      return true
    } catch (error) {
      update({ state: 'error', error: errorText(error), progress: undefined })
      return false
    }
  }
}

export const downloads = new Downloads()

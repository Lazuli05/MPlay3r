import { randomUUID } from 'node:crypto'
import type {
  ApplyScope,
  FolderPlan,
  TaggerSettings,
  WriteJobResultEvent,
  WriteQueueItem,
  WriteQueueState
} from '@shared/types'
import type { CoverStore } from './covers'
import type { NativeApplyRequest, NativeTaggerEngine } from './engine'
import type { LookupService } from './lookup'
import { scannedFolderToPlan } from './planner'
import { hydrateFolderFromTaggingDb, recordApplyToTaggingDb } from './taggingStore'

export function scopeLabel(scope: ApplyScope): string {
  switch (scope) {
    case 'all': return 'All Changes'
    case 'tags': return 'All Tags'
    case 'tags_new': return 'New Tags'
    case 'tags_replace': return 'Tag Replacements'
    case 'cover': return 'All Covers'
    case 'cover_local': return 'Local Covers'
    case 'cover_online': return 'Online Covers'
    case 'lyrics': return 'All Lyrics'
    case 'lyrics_new': return 'New / Synced Lyrics'
    case 'lyrics_replace': return 'Replaced Lyrics'
    case 'rename': return 'Renames'
  }
}

interface InternalJob {
  item: WriteQueueItem
  fp: FolderPlan
  scope: ApplyScope
  settings: TaggerSettings
  onlyTrackPaths?: string[]
  req: NativeApplyRequest
  folderCoverAction?: string
}

const MAX_CONCURRENT_FOLDERS = 2

/**
 * High-speed non-blocking background WriteQueue.
 * - Executes up to 2 disjoint folders concurrently, while each folder writes its tracks in parallel
 *   across Rust's bounded rayon worker pool (up to 8 threads) with zero full-audio backup copies!
 * - Never executes two jobs for the same folder simultaneously (strict per-folder FIFO ordering).
 * - Uses `result.refreshedFolder` returned directly from Rust worker thread — zero main-thread I/O stall!
 */
export class WriteQueue {
  private pending: InternalJob[] = []
  private active = new Map<string, InternalJob>() // job.item.id -> InternalJob
  private activeFolders = new Set<string>()
  private history: WriteQueueItem[] = []
  private completedCount = 0
  private failedCount = 0

  constructor(
    private readonly getEngine: () => NativeTaggerEngine | null,
    private readonly getLookup: () => LookupService | null,
    private readonly covers: CoverStore,
    private readonly backupRoot: () => string,
    private readonly onQueueUpdate: (state: WriteQueueState) => void,
    private readonly onJobComplete: (ev: WriteJobResultEvent) => void
  ) {}

  getState(): WriteQueueState {
    const runningItems = Array.from(this.active.values()).map((j) => j.item)
    const items: WriteQueueItem[] = [
      ...runningItems,
      ...this.pending.slice(0, 40).map((j) => j.item),
      ...this.history.slice(0, 25)
    ]
    const queuedFolderIds = Array.from(
      new Set([
        ...runningItems.map((i) => i.folderId),
        ...this.pending.map((j) => j.item.folderId)
      ])
    )
    return {
      pending: this.pending.length,
      running: runningItems.length,
      completed: this.completedCount,
      failed: this.failedCount,
      activeLabel: runningItems[0]?.label ?? '',
      items,
      queuedFolderIds
    }
  }

  private emitState(): void {
    this.onQueueUpdate(this.getState())
  }

  private buildRequest(
    fp: FolderPlan,
    scope: ApplyScope,
    settings: TaggerSettings,
    onlyTrackPaths?: string[]
  ): { req: NativeApplyRequest; workTracks: number; folderCoverAction?: string } | null {
    const filterSet = onlyTrackPaths?.length ? new Set(onlyTrackPaths) : null
    const applyTags = scope === 'all' || scope === 'tags' || scope === 'tags_new' || scope === 'tags_replace'
    const applyCover = scope === 'all' || scope === 'cover' || scope === 'cover_local' || scope === 'cover_online'
    const applyLyrics = scope === 'all' || scope === 'lyrics' || scope === 'lyrics_new' || scope === 'lyrics_replace'
    const applyRenameFiles = (scope === 'all' && settings.renameFiles) || scope === 'rename'
    const applyRenameFolder =
      ((scope === 'all' && settings.renameFolders) || scope === 'rename') && !filterSet

    const tracks = fp.tracks
      .filter((t) => t.include && !t.error && (!filterSet || filterSet.has(t.path)))
      .map((t) => {
        const allChanged = t.acceptedFields.filter((k) => (t.proposed[k] || '') !== (t.current[k] || ''))
        const changedFields = !applyTags
          ? []
          : scope === 'tags_new'
            ? allChanged.filter((k) => !(t.current[k] || '').trim())
            : scope === 'tags_replace'
              ? allChanged.filter((k) => Boolean((t.current[k] || '').trim()))
              : allChanged

        const finalTags = { ...t.current }
        for (const k of changedFields) finalTags[k] = t.proposed[k]

        const isLocalCov = Boolean(t.useCover && t.proposedCover && t.proposedCover.source === 'Folder Image')
        const isOnlineCov = Boolean(t.useCover && t.proposedCover && t.proposedCover.source !== 'Folder Image')
        const wantCover =
          applyCover &&
          ((scope === 'cover_local' && isLocalCov) ||
            (scope === 'cover_online' && isOnlineCov) ||
            ((scope === 'all' || scope === 'cover') && Boolean(t.useCover && t.proposedCover)))

        const hasSyncedAlready = t.lrcSynced || t.embeddedLyricsSynced
        const hasProposedLyr = Boolean(t.useLyrics && t.proposedLyrics?.text)
        const wantLyrics =
          applyLyrics &&
          hasProposedLyr &&
          ((scope === 'lyrics_new' && !hasSyncedAlready) ||
            (scope === 'lyrics_replace' && hasSyncedAlready) ||
            scope === 'all' ||
            scope === 'lyrics')

        return {
          path: t.path,
          fields: finalTags,
          changedFields,
          coverPath: wantCover && t.proposedCover ? t.proposedCover.filePath : undefined,
          coverMime: wantCover && t.proposedCover ? t.proposedCover.mime : undefined,
          lyricsText: wantLyrics && t.proposedLyrics?.text ? t.proposedLyrics.text : undefined,
          writeLrcFile: settings.writeLrcFile,
          embedLyrics: settings.embedLyrics,
          newFileName:
            applyRenameFiles && t.newFileName && t.newFileName !== t.fileName ? t.newFileName : undefined
        }
      })

    const activeTracks = tracks.filter(
      (tr) => tr.changedFields.length > 0 || tr.coverPath || tr.lyricsText || tr.newFileName
    )
    const hasFolderWork = Boolean(applyRenameFolder && fp.newFolderName && fp.newFolderName !== fp.folderName)
    if (activeTracks.length === 0 && !hasFolderWork) {
      return null
    }

    // Safe folder cover image handling: ONLY when embedding a DIFFERENT (non-local) cover
    // across a whole single-album folder — and ALWAYS passes `fullResPath` so folder art keeps MAX resolution!
    let folderCoverAction: string | undefined
    let folderCoverPath: string | undefined
    if (
      applyCover &&
      !fp.mixed &&
      fp.singleAlbum &&
      !filterSet &&
      fp.localCoverPath &&
      settings.folderCoverAction !== 'keep'
    ) {
      const nonLocalCov = fp.tracks.find(
        (t) =>
          t.include &&
          !t.error &&
          t.useCover &&
          t.proposedCover &&
          t.proposedCover.source !== 'Folder Image'
      )?.proposedCover
      const anyTrackEmbeddingCover = activeTracks.some((tr) => Boolean(tr.coverPath))
      if (nonLocalCov && anyTrackEmbeddingCover) {
        folderCoverAction = settings.folderCoverAction
        folderCoverPath = nonLocalCov.fullResPath || nonLocalCov.filePath
      }
    }

    const req: NativeApplyRequest = {
      backupRoot: this.backupRoot(),
      dbPath: settings.syncMusicDb && settings.musicDbPath ? settings.musicDbPath : undefined,
      label: `${fp.artist ? `${fp.artist} – ` : ''}${fp.album || fp.folderName} (${scopeLabel(scope)})`,
      folder: fp.folder,
      newFolderName: applyRenameFolder ? fp.newFolderName : undefined,
      applyTags,
      applyCover,
      applyLyrics,
      applyRenameFiles,
      applyRenameFolder,
      folderCoverAction,
      localCoverPath: folderCoverAction ? (fp.localCoverPath ?? undefined) : undefined,
      folderCoverPath,
      tracks: activeTracks
    }

    return { req, workTracks: activeTracks.length, folderCoverAction }
  }

  enqueue(
    fp: FolderPlan,
    scope: ApplyScope,
    settings: TaggerSettings,
    onlyTrackPaths?: string[]
  ): WriteQueueItem | null {
    const built = this.buildRequest(fp, scope, settings, onlyTrackPaths)
    if (!built) return null

    const item: WriteQueueItem = {
      id: randomUUID().slice(0, 12),
      folderId: fp.id,
      folderName: fp.album || fp.folderName,
      label: `${fp.album || fp.folderName} · ${scopeLabel(scope)}`,
      scope,
      trackCount: built.workTracks,
      status: 'pending'
    }
    this.pending.push({
      item,
      fp,
      scope,
      settings: { ...settings },
      onlyTrackPaths,
      req: built.req,
      folderCoverAction: built.folderCoverAction
    })
    this.emitState()
    this.schedule()
    return item
  }

  enqueueBatch(folders: FolderPlan[], scope: ApplyScope, settings: TaggerSettings): WriteQueueItem[] {
    const added: WriteQueueItem[] = []
    for (const fp of folders) {
      const built = this.buildRequest(fp, scope, settings)
      if (!built) continue
      const item: WriteQueueItem = {
        id: randomUUID().slice(0, 12),
        folderId: fp.id,
        folderName: fp.album || fp.folderName,
        label: `${fp.album || fp.folderName} · ${scopeLabel(scope)}`,
        scope,
        trackCount: built.workTracks,
        status: 'pending'
      }
      this.pending.push({
        item,
        fp,
        scope,
        settings: { ...settings },
        req: built.req,
        folderCoverAction: built.folderCoverAction
      })
      added.push(item)
    }
    if (added.length > 0) {
      this.emitState()
      this.schedule()
    }
    return added
  }

  cancelPending(): number {
    const count = this.pending.length
    this.pending = []
    this.emitState()
    return count
  }

  clearHistory(): void {
    this.history = []
    this.completedCount = 0
    this.failedCount = 0
    this.emitState()
  }

  private schedule(): void {
    while (this.active.size < MAX_CONCURRENT_FOLDERS && this.pending.length > 0) {
      // Pick first pending job whose folder is NOT currently running (keeps per-folder FIFO!)
      const nextIdx = this.pending.findIndex((j) => !this.activeFolders.has(j.item.folderId))
      if (nextIdx < 0) break
      const [job] = this.pending.splice(nextIdx, 1)
      void this.runJob(job)
    }
  }

  private async runJob(job: InternalJob): Promise<void> {
    const engine = this.getEngine()
    if (!engine) {
      job.item.status = 'error'
      job.item.error = 'Rust engine unavailable'
      this.failedCount++
      this.history.unshift(job.item)
      this.emitState()
      this.schedule()
      return
    }

    this.active.set(job.item.id, job)
    this.activeFolders.add(job.item.folderId)
    job.item.status = 'running'
    this.emitState()

    try {
      const result = await engine.applyFolderPlanAsync(job.req)
      const lookup = this.getLookup()
      if (job.folderCoverAction && job.fp.localCoverPath) {
        lookup?.clearLocalCoverCache(job.fp.localCoverPath)
      }

      // Persist applied timestamps & renames to <rootDir>/tagging.db
      recordApplyToTaggingDb(engine, job.fp, job.scope, result)

      // Use refreshedFolder computed inside Rust worker thread (ZERO synchronous main-thread scan stall!)
      let refreshed: FolderPlan | null = null
      if (result.refreshedFolder) {
        refreshed = scannedFolderToPlan(
          engine,
          result.refreshedFolder,
          job.settings,
          lookup ?? undefined,
          job.fp.rootDir
        )
        try {
          const dbRecords = engine.loadTaggingDb(job.fp.rootDir)
          hydrateFolderFromTaggingDb(engine, refreshed, dbRecords, job.settings, this.covers)
        } catch {
          /* non-fatal */
        }
      }

      job.item.status = result.failed > 0 && result.succeeded === 0 ? 'error' : 'done'
      job.item.succeeded = result.succeeded
      job.item.failed = result.failed
      if (result.failed > 0) {
        const firstErr = result.outcomes.find((o) => !o.ok)?.error || result.folderError
        if (firstErr) job.item.error = firstErr
      }
      if (job.item.status === 'error') this.failedCount++
      else this.completedCount++

      this.active.delete(job.item.id)
      this.activeFolders.delete(job.item.folderId)
      this.history.unshift(job.item)
      if (this.history.length > 50) this.history.length = 50

      // Strip bulky refreshedFolder from result before IPC event
      const { refreshedFolder: _drop, ...cleanResult } = result
      this.onJobComplete({
        jobId: job.item.id,
        origFolderId: job.fp.id,
        scope: job.scope,
        onlyTrackPaths: job.onlyTrackPaths,
        result: cleanResult,
        refreshed
      })
      this.emitState()
    } catch (err) {
      job.item.status = 'error'
      job.item.error = err instanceof Error ? err.message : String(err)
      this.failedCount++
      this.active.delete(job.item.id)
      this.activeFolders.delete(job.item.folderId)
      this.history.unshift(job.item)
      this.emitState()
    } finally {
      this.schedule()
    }
  }
}

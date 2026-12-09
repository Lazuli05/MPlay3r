import {
  DEFAULT_SETTINGS,
  type ApplyScope,
  type BackupSessionSummary,
  type CoverInfo,
  type EngineInfo,
  type FolderPlan,
  type LyricsState,
  type MatchProgress,
  type SongCandidate,
  type TagFieldKey,
  type TaggerSettings,
  type TrackPlan,
  type WriteJobResultEvent,
  type WriteQueueState
} from '@shared/types'

export type HealthFilter =
  | 'all'
  | 'unapplied'
  | 'pending'
  | 'pending_covers'
  | 'missing_genre'
  | 'missing_cover'
  | 'missing_lyrics'
  | 'remaster'
  | 'unmatched'

export type InspectorTab = 'edit' | 'match' | 'cover' | 'lyrics'

export interface FolderChangeStats {
  tagFields: number
  tagTracks: number
  newTagFields: number
  newTagTracks: number
  replaceTagFields: number
  replaceTagTracks: number
  overwrites: number
  covers: number
  stagedCoversTotal: number
  localCovers: number
  onlineCovers: number
  lyrics: number
  newLyrics: number
  replaceLyrics: number
  fileRenames: number
  folderRename: boolean
  totalWork: number
  missingGenre: number
  missingCover: number
  missingLyrics: number
  remasterCount: number
  unmatchedCount: number
  appliedInDb: boolean
  matchedInDb: boolean
}

const ALL_COMPARE_KEYS: TagFieldKey[] = [
  'title',
  'artist',
  'album',
  'albumArtist',
  'track',
  'trackTotal',
  'disc',
  'discTotal',
  'year',
  'originalYear',
  'genre',
  'bpm',
  'label',
  'isrc',
  'comment',
  'mood',
  'mbTrackId',
  'mbAlbumId',
  'mbReleaseGroupId'
]

export function trackEffectiveTag(t: TrackPlan, k: TagFieldKey): string {
  return t.acceptedFields.includes(k) ? t.proposed[k] : t.current[k]
}

export function trackChangedFields(t: TrackPlan): TagFieldKey[] {
  return t.acceptedFields.filter((k) => (t.proposed[k] || '') !== (t.current[k] || ''))
}

export function computeFolderStats(fp: FolderPlan): FolderChangeStats {
  let tagFields = 0
  let tagTracks = 0
  let newTagFields = 0
  let newTagTracks = 0
  let replaceTagFields = 0
  let replaceTagTracks = 0
  let overwrites = 0
  let covers = 0
  let stagedCoversTotal = 0
  let localCovers = 0
  let onlineCovers = 0
  let lyrics = 0
  let newLyrics = 0
  let replaceLyrics = 0
  let fileRenames = 0
  let missingGenre = 0
  let missingCover = 0
  let missingLyrics = 0
  let remasterCount = 0
  let unmatchedCount = 0
  let goodTracks = 0
  let appliedTracks = 0
  let matchedTracks = 0

  for (const t of fp.tracks) {
    if (t.error) continue
    goodTracks++
    if (t.tagging && !t.tagging.modified) {
      if (t.tagging.matchedAt) matchedTracks++
      if (t.tagging.tagsAppliedAt || t.tagging.coverAppliedAt || t.tagging.lyricsAppliedAt) {
        appliedTracks++
      }
    }

    const effGenre = trackEffectiveTag(t, 'genre').trim()
    if (!effGenre) missingGenre++
    if (!t.hasCover && !(t.useCover && t.proposedCover)) missingCover++
    if (!t.lrcSynced && !t.embeddedLyricsSynced && !(t.useLyrics && t.proposedLyrics?.text)) missingLyrics++
    if (t.looksRemaster || t.remasterYearMismatch) remasterCount++
    if (fp.status === 'ready' && t.confidence < 0.65 && !t.editedFields.length) unmatchedCount++

    if (!t.include) continue
    const changed = trackChangedFields(t)
    if (changed.length > 0) {
      tagTracks++
      tagFields += changed.length
      let trackNew = 0
      let trackRep = 0
      for (const k of changed) {
        if ((t.current[k] || '').trim()) {
          overwrites++
          replaceTagFields++
          trackRep++
        } else {
          newTagFields++
          trackNew++
        }
      }
      if (trackNew > 0) newTagTracks++
      if (trackRep > 0) replaceTagTracks++
    }
    if (t.proposedCover) {
      stagedCoversTotal++
      if (t.useCover) {
        covers++
        if (t.proposedCover.source === 'Folder Image') localCovers++
        else onlineCovers++
      }
    }
    if (t.useLyrics && t.proposedLyrics?.text) {
      lyrics++
      if (t.lrcSynced || t.embeddedLyricsSynced) replaceLyrics++
      else newLyrics++
    }
    if (t.newFileName && t.newFileName !== t.fileName) fileRenames++
  }

  const folderRename = Boolean(fp.newFolderName && fp.newFolderName !== fp.folderName)
  const totalWork = tagTracks + covers + lyrics + fileRenames + (folderRename ? 1 : 0)
  return {
    tagFields,
    tagTracks,
    newTagFields,
    newTagTracks,
    replaceTagFields,
    replaceTagTracks,
    overwrites,
    covers,
    stagedCoversTotal,
    localCovers,
    onlineCovers,
    lyrics,
    newLyrics,
    replaceLyrics,
    fileRenames,
    folderRename,
    totalWork,
    missingGenre,
    missingCover,
    missingLyrics,
    remasterCount,
    unmatchedCount,
    appliedInDb: goodTracks > 0 && appliedTracks === goodTracks,
    matchedInDb: goodTracks > 0 && matchedTracks === goodTracks
  }
}

export function mediaCoverUrl(path: string, rev = 0): string {
  return `tagger-media://cover?path=${encodeURIComponent(path)}&v=${rev}`
}

export function mediaAudioUrl(path: string): string {
  return `tagger-media://audio?path=${encodeURIComponent(path)}`
}

export function formatDuration(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '--:--'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function emptyQueueState(): WriteQueueState {
  return {
    pending: 0,
    running: 0,
    completed: 0,
    failed: 0,
    activeLabel: '',
    items: [],
    queuedFolderIds: []
  }
}

class TaggerStore {
  engineInfo = $state<EngineInfo>({ available: false, version: null, loadError: null })
  settings = $state<TaggerSettings>({ ...DEFAULT_SETTINGS })
  folders = $state<FolderPlan[]>([])
  selectedFolderId = $state<string | null>(null)
  selectedTrackIds = $state<string[]>([])
  inspectorTab = $state<InspectorTab>('edit')
  inspectorOpen = $state<boolean>(true)
  searchQuery = $state<string>('')
  healthFilter = $state<HealthFilter>('all')

  scanning = $state<boolean>(false)
  progress = $state<MatchProgress>({ active: false, done: 0, total: 0, folder: '', message: '' })
  queue = $state<WriteQueueState>(emptyQueueState())

  backups = $state<BackupSessionSummary[]>([])
  showHistory = $state<boolean>(false)
  showSettings = $state<boolean>(false)
  showGlobalMenu = $state<boolean>(false)
  showQueuePopover = $state<boolean>(false)
  coverRevision = $state<number>(1)

  toast = $state<{ text: string; tone: 'info' | 'ok' | 'warn' | 'err' } | null>(null)
  private toastTimer: ReturnType<typeof setTimeout> | null = null

  // Built-in quick audio preview
  playingPath = $state<string | null>(null)
  isPlaying = $state<boolean>(false)
  private audioEl: HTMLAudioElement | null = null

  get selectedFolder(): FolderPlan | null {
    if (!this.selectedFolderId) return this.folders[0] ?? null
    return this.folders.find((f) => f.id === this.selectedFolderId) ?? this.folders[0] ?? null
  }

  get selectedTracks(): TrackPlan[] {
    const fp = this.selectedFolder
    if (!fp) return []
    const set = new Set(this.selectedTrackIds)
    return fp.tracks.filter((t) => set.has(t.id))
  }

  get queueActiveCount(): number {
    return this.queue.running + this.queue.pending
  }

  isFolderQueued(folderId: string): boolean {
    return this.queue.queuedFolderIds.includes(folderId)
  }

  get filteredFolders(): FolderPlan[] {
    const q = this.searchQuery.trim().toLowerCase()
    return this.folders.filter((fp) => {
      const st = computeFolderStats(fp)
      if (this.healthFilter === 'unapplied' && st.appliedInDb && st.totalWork === 0) return false
      if (this.healthFilter === 'pending' && st.totalWork === 0) return false
      if (this.healthFilter === 'pending_covers' && st.stagedCoversTotal === 0) return false
      if (this.healthFilter === 'missing_genre' && st.missingGenre === 0) return false
      if (this.healthFilter === 'missing_cover' && st.missingCover === 0) return false
      if (this.healthFilter === 'missing_lyrics' && st.missingLyrics === 0) return false
      if (this.healthFilter === 'remaster' && st.remasterCount === 0) return false
      if (this.healthFilter === 'unmatched' && st.unmatchedCount === 0) return false

      if (!q) return true
      if (
        fp.album.toLowerCase().includes(q) ||
        fp.artist.toLowerCase().includes(q) ||
        fp.folderName.toLowerCase().includes(q)
      ) {
        return true
      }
      return fp.tracks.some(
        (t) =>
          t.current.title.toLowerCase().includes(q) ||
          t.proposed.title.toLowerCase().includes(q) ||
          t.current.genre.toLowerCase().includes(q) ||
          t.proposed.genre.toLowerCase().includes(q) ||
          t.fileName.toLowerCase().includes(q)
      )
    })
  }

  get globalCounts() {
    let tracks = 0
    let unapplied = 0
    let pendingFolders = 0
    let pendingCovers = 0
    let missingGenre = 0
    let missingCover = 0
    let missingLyrics = 0
    let remaster = 0
    let unmatched = 0
    for (const fp of this.folders) {
      tracks += fp.tracks.length
      const s = computeFolderStats(fp)
      if (!s.appliedInDb || s.totalWork > 0) unapplied++
      if (s.totalWork > 0) pendingFolders++
      if (s.stagedCoversTotal > 0) pendingCovers++
      if (s.missingGenre > 0) missingGenre++
      if (s.missingCover > 0) missingCover++
      if (s.missingLyrics > 0) missingLyrics++
      if (s.remasterCount > 0) remaster++
      if (s.unmatchedCount > 0) unmatched++
    }
    return {
      folders: this.folders.length,
      tracks,
      unapplied,
      pendingFolders,
      pendingCovers,
      missingGenre,
      missingCover,
      missingLyrics,
      remaster,
      unmatched
    }
  }

  get globalApplyStats() {
    let newTagFields = 0
    let newTagAlbums = 0
    let replaceTagFields = 0
    let replaceTagAlbums = 0
    let newLyrics = 0
    let replaceLyrics = 0
    let localCovers = 0
    let onlineCovers = 0
    let fileRenames = 0
    let folderRenames = 0
    let totalActions = 0

    for (const fp of this.folders) {
      const s = computeFolderStats(fp)
      if (s.newTagFields > 0) {
        newTagFields += s.newTagFields
        newTagAlbums++
      }
      if (s.replaceTagFields > 0) {
        replaceTagFields += s.replaceTagFields
        replaceTagAlbums++
      }
      newLyrics += s.newLyrics
      replaceLyrics += s.replaceLyrics
      localCovers += s.localCovers
      onlineCovers += s.onlineCovers
      fileRenames += s.fileRenames
      if (s.folderRename) folderRenames++
      totalActions += s.totalWork
    }
    return {
      newTagFields,
      newTagAlbums,
      replaceTagFields,
      replaceTagAlbums,
      newLyrics,
      replaceLyrics,
      localCovers,
      onlineCovers,
      fileRenames,
      folderRenames,
      totalActions
    }
  }

  notify(text: string, tone: 'info' | 'ok' | 'warn' | 'err' = 'info'): void {
    this.toast = { text, tone }
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => {
      this.toast = null
    }, 4200)
  }

  async init(): Promise<void> {
    this.engineInfo = await window.tagger.engineInfo()
    this.settings = await window.tagger.getSettings()
    this.backups = await window.tagger.listBackups()
    this.queue = await window.tagger.getQueueState()

    window.tagger.onProgress((p) => {
      this.progress = p
    })
    window.tagger.onFolderUpdated((updated) => {
      this.replaceFolder(updated)
    })
    window.tagger.onQueueUpdate((qState) => {
      this.queue = qState
    })
    window.tagger.onJobComplete((ev) => {
      void this.handleJobComplete(ev)
    })
  }

  private replaceFolder(updated: FolderPlan): void {
    const idx = this.folders.findIndex((f) => f.id === updated.id || f.folder === updated.folder)
    if (idx >= 0) {
      this.folders[idx] = updated
    } else {
      this.folders = [...this.folders, updated]
    }
  }

  /**
   * Live-apply settings across ALL loaded folders immediately without requiring re-match!
   * Re-evaluates cover overwriting (`useCover`), tag acceptance (`fillOnly`, `preferOriginalYear`, `multiGenre`),
   * lyrics (`allowPlainLyrics`), and rename previews across the entire workspace.
   */
  private async reapplySettingsToAllFolders(): Promise<void> {
    if (!this.folders.length) return
    const s = this.settings
    let coversChanged = 0

    for (const fp of this.folders) {
      for (const t of fp.tracks) {
        if (t.error) continue

        // 1. Live cover overwrite evaluation (NEVER auto-enable a lower/equal-res duplicate of the same cover!)
        if (t.proposedCover) {
          const nextUse = t.coverBlockedDowngrade ? false : (s.replaceCover || !t.hasCover)
          if (t.useCover !== nextUse) {
            t.useCover = nextUse
            coversChanged++
          }
        }

        // 2. Live tag acceptance re-evaluation (preserving manual editedFields!)
        const nextAccepted: TagFieldKey[] = []
        for (const k of ALL_COMPARE_KEYS) {
          const oldVal = (t.current[k] || '').trim()
          const newVal = (t.proposed[k] || '').trim()
          if (!newVal || newVal === oldVal) continue
          if (t.editedFields.includes(k)) {
            nextAccepted.push(k)
            continue
          }
          const remasterFix = k === 'year' && s.preferOriginalYear && t.remasterYearMismatch
          const genreUpgrade = k === 'genre' && s.multiGenre && oldVal.length > 0 && !oldVal.includes(';') && newVal.includes(';')
          if (!oldVal || !s.fillOnly || remasterFix || genreUpgrade) {
            nextAccepted.push(k)
          }
        }
        t.acceptedFields = nextAccepted

        // 3. Live lyrics evaluation
        if (t.proposedLyrics?.text) {
          const usable = t.proposedLyrics.synced || s.allowPlainLyrics
          t.useLyrics = usable
        }
      }
    }

    // 4. Recompute rename previews across all folders cleanly (fast now — zero base64!)
    try {
      const updated = await window.tagger.recomputeRenamesBatch(JSON.parse(JSON.stringify(this.folders)))
      this.folders = updated
    } catch {
      /* ignore */
    }

    if (coversChanged > 0) {
      this.notify(
        s.replaceCover
          ? `Live updated: ${coversChanged} staged cover replacement(s) activated`
          : `Live updated: ${coversChanged} cover overwrite(s) turned off`,
        'ok'
      )
    }
  }

  async updateSettings(next: TaggerSettings): Promise<void> {
    this.settings = await window.tagger.saveSettings(JSON.parse(JSON.stringify(next)))
    await this.reapplySettingsToAllFolders()
    this.notify('Settings saved & applied live', 'ok')
  }

  /** Instant 1-click live toggle for cover overwriting without opening the modal. */
  async toggleReplaceCoverLive(): Promise<void> {
    const next = { ...this.settings, replaceCover: !this.settings.replaceCover }
    this.settings = await window.tagger.saveSettings(JSON.parse(JSON.stringify(next)))
    await this.reapplySettingsToAllFolders()
  }

  async scanPaths(paths: string[], append = false): Promise<void> {
    if (!paths.length) return
    this.scanning = true
    try {
      const scanned = await window.tagger.scan(paths)
      if (append) {
        const existing = new Map(this.folders.map((f) => [f.folder.toLowerCase(), f]))
        for (const f of scanned) existing.set(f.folder.toLowerCase(), f)
        this.folders = Array.from(existing.values()).sort((a, b) => a.folderName.localeCompare(b.folderName))
      } else {
        this.folders = scanned
      }
      if (this.folders.length && (!this.selectedFolderId || !this.folders.some((f) => f.id === this.selectedFolderId))) {
        this.selectFolder(this.folders[0].id)
      }
      const totalTracks = scanned.reduce((s, f) => s + f.tracks.length, 0)
      const inDb = scanned.filter((f) => computeFolderStats(f).matchedInDb).length
      this.notify(
        inDb > 0
          ? `Scanned ${totalTracks.toLocaleString()} tracks (${inDb} albums loaded from tagging.db)`
          : `Scanned ${totalTracks.toLocaleString()} tracks across ${scanned.length} folders`,
        'ok'
      )
    } catch (err) {
      this.notify(`Scan failed: ${err instanceof Error ? err.message : String(err)}`, 'err')
    } finally {
      this.scanning = false
    }
  }

  async scanLibrary(): Promise<void> {
    const roots = await window.tagger.detectLibrary()
    await this.scanPaths(roots, false)
  }

  async addFolders(): Promise<void> {
    const picked = await window.tagger.pickFolders()
    if (picked.length) await this.scanPaths(picked, this.folders.length > 0)
  }

  async addFiles(): Promise<void> {
    const picked = await window.tagger.pickFiles()
    if (picked.length) await this.scanPaths(picked, this.folders.length > 0)
  }

  selectFolder(folderId: string): void {
    this.selectedFolderId = folderId
    const fp = this.folders.find((f) => f.id === folderId)
    this.selectedTrackIds = fp?.tracks[0] ? [fp.tracks[0].id] : []
  }

  selectTrack(trackId: string, opts?: { multi?: boolean; range?: boolean }): void {
    const fp = this.selectedFolder
    if (!fp) return
    if (opts?.range && this.selectedTrackIds.length) {
      const anchor = this.selectedTrackIds[this.selectedTrackIds.length - 1]
      const i1 = fp.tracks.findIndex((t) => t.id === anchor)
      const i2 = fp.tracks.findIndex((t) => t.id === trackId)
      if (i1 >= 0 && i2 >= 0) {
        const [lo, hi] = i1 < i2 ? [i1, i2] : [i2, i1]
        this.selectedTrackIds = fp.tracks.slice(lo, hi + 1).map((t) => t.id)
        return
      }
    }
    if (opts?.multi) {
      if (this.selectedTrackIds.includes(trackId)) {
        this.selectedTrackIds = this.selectedTrackIds.filter((id) => id !== trackId)
      } else {
        this.selectedTrackIds = [...this.selectedTrackIds, trackId]
      }
      return
    }
    this.selectedTrackIds = [trackId]
  }

  selectAllTracksInFolder(): void {
    const fp = this.selectedFolder
    if (!fp) return
    this.selectedTrackIds = fp.tracks.map((t) => t.id)
  }

  stepTrack(delta: number): void {
    const fp = this.selectedFolder
    if (!fp || !fp.tracks.length) return
    const curId = this.selectedTrackIds[0]
    const curIdx = curId ? fp.tracks.findIndex((t) => t.id === curId) : 0
    const nextIdx = Math.max(0, Math.min(fp.tracks.length - 1, (curIdx < 0 ? 0 : curIdx) + delta))
    this.selectedTrackIds = [fp.tracks[nextIdx].id]
  }

  async matchFolder(fp: FolderPlan, forceDeep = false): Promise<void> {
    try {
      const { updated } = await window.tagger.matchFolders([JSON.parse(JSON.stringify(fp))], forceDeep)
      const res = updated[0]
      if (res) {
        this.replaceFolder(res)
        this.notify(
          res.note === 'Up to date (tagging.db)'
            ? `Already up to date in tagging.db — use Deep Scan to re-fetch`
            : `${forceDeep ? 'Deep matched' : 'Matched'} ${res.album || res.folderName}`,
          'ok'
        )
      }
    } catch (err) {
      this.notify(`Lookup failed: ${err instanceof Error ? err.message : String(err)}`, 'err')
    }
  }

  async matchVisibleFolders(forceDeep = false): Promise<void> {
    const list = this.filteredFolders
    if (!list.length) return
    try {
      const { updated, skippedCount } = await window.tagger.matchFolders(
        JSON.parse(JSON.stringify(list)),
        forceDeep
      )
      const fetched = updated.length - skippedCount
      this.notify(
        skippedCount > 0 && !forceDeep
          ? `Matched ${fetched} new album(s) · skipped ${skippedCount} already in tagging.db`
          : `${forceDeep ? 'Deep scanned' : 'Matched'} ${updated.length} album(s)`,
        'ok'
      )
    } catch (err) {
      this.notify(`Match stopped: ${err instanceof Error ? err.message : String(err)}`, 'warn')
    }
  }

  async cancelMatch(): Promise<void> {
    await window.tagger.cancelMatch()
    this.notify('Lookup cancelled', 'warn')
  }

  async clearTaggingDbForLoaded(): Promise<void> {
    const roots = Array.from(new Set(this.folders.map((f) => f.rootDir).filter(Boolean)))
    if (!roots.length) {
      this.notify('No library scanned yet', 'info')
      return
    }
    const cleared = await window.tagger.clearTaggingDb(roots)
    for (const fp of this.folders) {
      for (const t of fp.tracks) t.tagging = null
    }
    this.notify(`Cleared tagging.db in ${cleared} library root(s)`, 'ok')
  }

  toggleFieldAccept(trackId: string, field: TagFieldKey): void {
    const fp = this.selectedFolder
    if (!fp) return
    const t = fp.tracks.find((x) => x.id === trackId)
    if (!t) return
    if (t.proposed[field] === t.current[field]) return
    if (t.acceptedFields.includes(field)) {
      t.acceptedFields = t.acceptedFields.filter((k) => k !== field)
    } else {
      t.acceptedFields = [...t.acceptedFields, field]
    }
    void this.refreshRenames(fp)
  }

  toggleColumnForAlbum(field: TagFieldKey): void {
    const fp = this.selectedFolder
    if (!fp) return
    const candidates = fp.tracks.filter((t) => !t.error && (t.proposed[field] || '') !== (t.current[field] || ''))
    if (!candidates.length) return
    const allOn = candidates.every((t) => t.acceptedFields.includes(field))
    for (const t of candidates) {
      if (allOn) {
        t.acceptedFields = t.acceptedFields.filter((k) => k !== field)
      } else if (!t.acceptedFields.includes(field)) {
        t.acceptedFields = [...t.acceptedFields, field]
      }
    }
    void this.refreshRenames(fp)
  }

  editTracksField(trackIds: string[], field: TagFieldKey, value: string): void {
    const fp = this.selectedFolder
    if (!fp) return
    const set = new Set(trackIds)
    for (const t of fp.tracks) {
      if (!set.has(t.id) || t.error) continue
      t.proposed[field] = value
      if (value !== t.current[field]) {
        if (!t.acceptedFields.includes(field)) t.acceptedFields = [...t.acceptedFields, field]
        if (!t.editedFields.includes(field)) t.editedFields = [...t.editedFields, field]
      } else {
        t.acceptedFields = t.acceptedFields.filter((k) => k !== field)
        t.editedFields = t.editedFields.filter((k) => k !== field)
      }
    }
    void this.refreshRenames(fp)
  }

  setAlbumGenreChips(chips: string[], targetTrackIds?: string[]): void {
    const fp = this.selectedFolder
    if (!fp) return
    const joined = chips.map((c) => c.trim()).filter(Boolean).join('; ')
    const ids = targetTrackIds?.length ? targetTrackIds : fp.tracks.map((t) => t.id)
    this.editTracksField(ids, 'genre', joined)
  }

  setCoverForTracks(cover: CoverInfo | null, trackIds: string[]): void {
    const fp = this.selectedFolder
    if (!fp) return
    const set = new Set(trackIds)
    for (const t of fp.tracks) {
      if (!set.has(t.id) || t.error) continue
      t.proposedCover = cover
      t.useCover = Boolean(cover)
      t.coverNote = cover ? `New: ${cover.source} (${cover.width}×${cover.height})` : t.hasCover ? `${t.coverWidth}×${t.coverHeight}` : 'Missing'
    }
  }

  setAllStagedCovers(on: boolean): void {
    const fp = this.selectedFolder
    if (!fp) return
    for (const t of fp.tracks) {
      if (!t.error && t.proposedCover) {
        if (on && t.coverBlockedDowngrade) continue
        t.useCover = on
      }
    }
  }

  setLyricsForTrack(trackId: string, lyrics: LyricsState | null, useLyrics: boolean): void {
    const fp = this.selectedFolder
    if (!fp) return
    const t = fp.tracks.find((x) => x.id === trackId)
    if (!t) return
    t.proposedLyrics = lyrics
    t.useLyrics = useLyrics && Boolean(lyrics?.text)
  }

  parseFromFilename(trackIds: string[]): void {
    const fp = this.selectedFolder
    if (!fp) return
    for (const tid of trackIds) {
      const t = fp.tracks.find((x) => x.id === tid)
      if (!t) continue
      if (t.fileHints.title) this.editTracksField([tid], 'title', t.fileHints.title)
      if (t.fileHints.artist) this.editTracksField([tid], 'artist', t.fileHints.artist)
      if (t.fileHints.track) this.editTracksField([tid], 'track', String(t.fileHints.track))
      if (t.fileHints.disc) this.editTracksField([tid], 'disc', String(t.fileHints.disc))
    }
    this.notify(`Parsed tags from filename for ${trackIds.length} track(s)`, 'ok')
  }

  stripRemasterLabels(trackIds: string[]): void {
    const fp = this.selectedFolder
    if (!fp) return
    const re = /\s*(?:[\(\[](?:[^)\]]*(?:remaster|anniversary|deluxe|reissue|expanded)[^)\]]*)[\)\]]|\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?)/gi
    let count = 0
    for (const tid of trackIds) {
      const t = fp.tracks.find((x) => x.id === tid)
      if (!t) continue
      for (const field of ['title', 'album'] as const) {
        const cur = trackEffectiveTag(t, field)
        const cleaned = cur.replace(re, '').trim()
        if (cleaned && cleaned !== cur) {
          this.editTracksField([tid], field, cleaned)
          count++
        }
      }
    }
    this.notify(count ? `Cleaned ${count} remaster label(s)` : 'No remaster labels found in selection', count ? 'ok' : 'info')
  }

  swapArtistTitle(trackIds: string[]): void {
    const fp = this.selectedFolder
    if (!fp) return
    for (const tid of trackIds) {
      const t = fp.tracks.find((x) => x.id === tid)
      if (!t) continue
      const a = trackEffectiveTag(t, 'artist')
      const ti = trackEffectiveTag(t, 'title')
      this.editTracksField([tid], 'title', a)
      this.editTracksField([tid], 'artist', ti)
    }
    this.notify(`Swapped Artist ↔ Title on ${trackIds.length} track(s)`, 'ok')
  }

  revertTracks(trackIds: string[]): void {
    const fp = this.selectedFolder
    if (!fp) return
    const set = new Set(trackIds)
    for (const t of fp.tracks) {
      if (!set.has(t.id)) continue
      t.proposed = { ...t.current }
      t.acceptedFields = []
      t.editedFields = []
      t.useCover = false
      t.useLyrics = false
      t.newFileName = t.fileName
    }
    void this.refreshRenames(fp)
    this.notify('Reverted pending edits', 'info')
  }

  async useAlbumCandidate(candidateId: string, forceOverwrite: boolean): Promise<void> {
    const fp = this.selectedFolder
    if (!fp) return
    try {
      const updated = await window.tagger.useAlbumCandidate(
        JSON.parse(JSON.stringify(fp)),
        candidateId,
        forceOverwrite
      )
      this.replaceFolder(updated)
      this.notify(`Updated plan with ${updated.matchedSource} album match`, 'ok')
    } catch (err) {
      this.notify(`Failed to load album match: ${err instanceof Error ? err.message : String(err)}`, 'err')
    }
  }

  async useSongCandidate(trackId: string, song: SongCandidate, forceOverwrite: boolean): Promise<void> {
    const fp = this.selectedFolder
    if (!fp) return
    const idx = fp.tracks.findIndex((t) => t.id === trackId)
    if (idx < 0) return
    try {
      const updated = await window.tagger.useSongCandidate(
        JSON.parse(JSON.stringify(fp)),
        idx,
        JSON.parse(JSON.stringify(song)),
        forceOverwrite
      )
      this.replaceFolder(updated)
      this.notify(`Updated "${song.title}" from ${song.source}`, 'ok')
    } catch (err) {
      this.notify(`Failed to apply song match: ${err instanceof Error ? err.message : String(err)}`, 'err')
    }
  }

  async refreshRenames(fp: FolderPlan): Promise<void> {
    const updated = await window.tagger.recomputeRenames(JSON.parse(JSON.stringify(fp)))
    this.replaceFolder(updated)
  }

  private async mergePostApplyFolder(
    prevFp: FolderPlan,
    refreshed: FolderPlan,
    outcomes: { originalPath: string; finalPath: string; ok: boolean; summary: string; error: string }[],
    scope: ApplyScope,
    onlyTrackPaths?: string[]
  ): Promise<FolderPlan> {
    const prevByPath = new Map(prevFp.tracks.map((t) => [t.path, t]))
    const pathMap = new Map(outcomes.map((o) => [o.finalPath, o]))
    const filterSet = onlyTrackPaths?.length ? new Set(onlyTrackPaths) : null

    for (const nt of refreshed.tracks) {
      const out = pathMap.get(nt.path)
      const origKey = out ? out.originalPath : nt.path
      const prev = prevByPath.get(origKey)
      if (!prev) continue
      const trackWasInScope = !filterSet || filterSet.has(origKey)
      nt.confidence = prev.confidence
      nt.source = prev.source
      nt.lastResult = out ? (out.ok ? out.summary : `Error: ${out.error}`) : prev.lastResult

      // Preserve tag proposals NOT applied by this job
      const appliedAllTags = trackWasInScope && (scope === 'all' || scope === 'tags')
      if (!appliedAllTags) {
        nt.proposed = { ...nt.current }
        const keptAccept: TagFieldKey[] = []
        const keptEdit: TagFieldKey[] = []
        for (const k of prev.acceptedFields) {
          const prevOld = (prev.current[k] || '').trim()
          const prevNew = (prev.proposed[k] || '').trim()
          const nowCur = (nt.current[k] || '').trim()
          const wasApplied =
            trackWasInScope &&
            ((scope === 'tags_new' && !prevOld) || (scope === 'tags_replace' && Boolean(prevOld)))
          if (!wasApplied && prevNew && prevNew !== nowCur) {
            nt.proposed[k] = prev.proposed[k]
            keptAccept.push(k)
            if (prev.editedFields.includes(k)) keptEdit.push(k)
          }
        }
        nt.acceptedFields = keptAccept
        nt.editedFields = keptEdit
      }

      // Preserve cover proposals NOT applied by this job
      const prevIsLocal = prev.proposedCover?.source === 'Folder Image'
      const coverApplied =
        trackWasInScope &&
        (scope === 'all' ||
          scope === 'cover' ||
          (scope === 'cover_local' && prevIsLocal) ||
          (scope === 'cover_online' && !prevIsLocal))
      if (!coverApplied && prev.proposedCover) {
        nt.proposedCover = prev.proposedCover
        nt.useCover = prev.useCover
        nt.coverNote = prev.coverNote
      } else if (coverApplied) {
        nt.proposedCover = null
        nt.useCover = false
      }

      // Preserve lyrics proposals NOT applied by this job
      const prevHadSynced = prev.lrcSynced || prev.embeddedLyricsSynced
      const lyricsApplied =
        trackWasInScope &&
        (scope === 'all' ||
          scope === 'lyrics' ||
          (scope === 'lyrics_new' && !prevHadSynced) ||
          (scope === 'lyrics_replace' && prevHadSynced))
      if (!lyricsApplied && prev.proposedLyrics) {
        nt.proposedLyrics = prev.proposedLyrics
        nt.useLyrics = prev.useLyrics
      }
    }

    refreshed.matchedSource = prevFp.matchedSource
    refreshed.matchedConfidence = prevFp.matchedConfidence
    refreshed.matchedReleaseId = prevFp.matchedReleaseId
    refreshed.matchedReleaseGroupId = prevFp.matchedReleaseGroupId
    refreshed.status = 'applied'
    if (this.settings.renameFiles || this.settings.renameFolders) {
      return window.tagger.recomputeRenames(JSON.parse(JSON.stringify(refreshed)))
    }
    return refreshed
  }

  private async handleJobComplete(ev: WriteJobResultEvent): Promise<void> {
    const idx = this.folders.findIndex((f) => f.id === ev.origFolderId)
    if (idx >= 0 && ev.refreshed) {
      const prevFp = this.folders[idx]
      const wasSelected = this.selectedFolderId === ev.origFolderId
      const prevSel = wasSelected ? [...this.selectedTrackIds] : []
      const renamedMap = new Map(ev.result.outcomes.map((o) => [o.originalPath, o.finalPath]))

      const finalPlan = await this.mergePostApplyFolder(
        prevFp,
        ev.refreshed,
        ev.result.outcomes,
        ev.scope,
        ev.onlyTrackPaths
      )
      const latestIdx = this.folders.findIndex((f) => f.id === ev.origFolderId)
      if (latestIdx >= 0) this.folders[latestIdx] = finalPlan

      if (wasSelected) {
        this.selectedFolderId = finalPlan.id
        const nextIds = new Set(finalPlan.tracks.map((t) => t.id))
        const preserved = prevSel
          .map((id) => renamedMap.get(id) ?? id)
          .filter((id) => nextIds.has(id))
        this.selectedTrackIds = preserved.length
          ? preserved
          : finalPlan.tracks[0]
            ? [finalPlan.tracks[0].id]
            : []
      }
    }

    this.coverRevision++

    // Refresh backup list ONCE when the write queue drains (never mid-batch!)
    if (this.queue.pending === 0 && this.queue.running === 0) {
      this.backups = await window.tagger.listBackups()
      if (ev.result.failed > 0) {
        this.notify(`Write finished with ${ev.result.failed} error(s) — check Queue`, 'warn')
      } else {
        this.notify(`Writes finished cleanly — saved to tagging.db & backup`, 'ok')
      }
    }
  }

  /** Instant non-blocking enqueue for current album (or selected tracks). */
  async applyScope(scope: ApplyScope, onlySelected = false, overrideTrackPaths?: string[]): Promise<void> {
    const fp = this.selectedFolder
    if (!fp) return
    const selectedPaths = overrideTrackPaths ?? (onlySelected ? this.selectedTracks.map((t) => t.path) : undefined)
    const job = await window.tagger.enqueueApply(JSON.parse(JSON.stringify(fp)), scope, selectedPaths)
    if (!job) {
      this.notify(`Nothing pending for "${scope.replace('_', ' ')}"`, 'info')
      return
    }
    this.notify(`Queued: ${job.label} (${job.trackCount} track${job.trackCount === 1 ? '' : 's'})`, 'info')
  }

  /** Instant non-blocking Global Batch enqueue across ALL loaded folders (zero string overflow!). */
  async applyGlobal(scope: ApplyScope): Promise<void> {
    if (!this.folders.length) return
    const matching = this.folders.filter((fp) => {
      const s = computeFolderStats(fp)
      if (scope === 'tags_new') return s.newTagFields > 0
      if (scope === 'tags_replace') return s.replaceTagFields > 0
      if (scope === 'lyrics_new') return s.newLyrics > 0
      if (scope === 'lyrics_replace') return s.replaceLyrics > 0
      if (scope === 'cover_local') return s.localCovers > 0
      if (scope === 'cover_online') return s.onlineCovers > 0
      if (scope === 'rename') return s.fileRenames > 0 || s.folderRename
      return s.totalWork > 0
    })
    if (!matching.length) {
      this.notify('Nothing pending across library for that category', 'info')
      return
    }
    this.showGlobalMenu = false
    const jobs = await window.tagger.enqueueGlobal(JSON.parse(JSON.stringify(matching)), scope)
    if (!jobs.length) {
      this.notify('Nothing to queue', 'info')
      return
    }
    this.notify(`Queued ${jobs.length} album(s) in background write queue`, 'ok')
  }

  async cancelQueue(): Promise<void> {
    const n = await window.tagger.cancelQueue()
    this.notify(`Cancelled ${n} queued write job(s)`, 'warn')
  }

  async clearQueueHistory(): Promise<void> {
    await window.tagger.clearQueueHistory()
  }

  async rollbackSession(sessionId: string): Promise<void> {
    try {
      const res = await window.tagger.rollbackBackup(sessionId)
      this.backups = await window.tagger.listBackups()
      this.coverRevision++
      if (this.folders.length) {
        const cur = this.selectedFolder
        if (cur) {
          const rescanned = await window.tagger.scan([cur.folder])
          if (rescanned[0]) this.replaceFolder(rescanned[0])
        }
      }
      if (res.ok) {
        this.notify(`Rolled back ${res.restored} item(s) cleanly`, 'ok')
      } else {
        this.notify(`Rollback restored ${res.restored} with ${res.errors.length} error(s)`, 'warn')
      }
    } catch (err) {
      this.notify(`Rollback failed: ${err instanceof Error ? err.message : String(err)}`, 'err')
    }
  }

  async openHistory(): Promise<void> {
    this.showHistory = true
    this.backups = await window.tagger.listBackups()
  }

  async deleteSession(sessionId: string): Promise<void> {
    await window.tagger.deleteBackup(sessionId)
    this.backups = await window.tagger.listBackups()
    this.notify('Backup deleted', 'info')
  }

  async clearAllBackups(): Promise<void> {
    const n = await window.tagger.deleteAllBackups()
    this.backups = []
    this.notify(`Cleared ${n} backup folder(s) and freed disk space`, 'ok')
  }

  togglePreview(path: string): void {
    if (!this.audioEl) {
      this.audioEl = new Audio()
      this.audioEl.addEventListener('ended', () => {
        this.isPlaying = false
      })
      this.audioEl.addEventListener('pause', () => {
        this.isPlaying = false
      })
      this.audioEl.addEventListener('play', () => {
        this.isPlaying = true
      })
    }
    if (this.playingPath === path) {
      if (this.isPlaying) {
        this.audioEl.pause()
      } else {
        void this.audioEl.play()
      }
      return
    }
    this.playingPath = path
    this.audioEl.src = mediaAudioUrl(path)
    void this.audioEl.play().catch(() => {
      this.notify('Browser audio preview could not decode this format', 'warn')
      this.isPlaying = false
    })
  }

  stopPreview(): void {
    if (this.audioEl) {
      this.audioEl.pause()
      this.audioEl.src = ''
    }
    this.playingPath = null
    this.isPlaying = false
  }
}

export const store = new TaggerStore()

import { existsSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import type {
  ApplyScope,
  CoverInfo,
  FolderPlan,
  LyricsState,
  TagFieldKey,
  TagFields,
  TaggerSettings,
  TrackPlan
} from '@shared/types'
import type { CoverStore } from './covers'
import type { NativeApplyResult, NativeTaggingRecord, NativeTaggerEngine } from './engine'
import { mergeProposed, stageCoverForTrack } from './planner'

interface CachedCoverMeta {
  id: string
  mime: string
  width: number
  height: number
  origWidth?: number
  origHeight?: number
  source: string
}

interface CachedFetchPayload {
  proposed?: Partial<TagFields>
  confidence?: number
  source?: string
  remasterYearMismatch?: boolean
  proposedCover?: CachedCoverMeta | null
  proposedLyrics?: LyricsState | null
  matchedSource?: string
  matchedReleaseId?: string
  matchedReleaseGroupId?: string
}

/** Normalize a relative path inside rootDir to lowercase forward-slash (matches Rust tagging_db.rs). */
export function normalizeRelPath(rootDir: string, fullPath: string): string {
  const rel = relative(rootDir, fullPath).replace(/\\/g, '/')
  return rel.toLowerCase()
}

/**
 * Determine which library root folder owns `folderPath` (where `tagging.db` lives).
 * Prefers the scanned input root directory that contains `folderPath`, or an ancestor
 * directory that already has a `tagging.db`, falling back to `folderPath` itself.
 */
export function resolveRootDir(folderPath: string, inputRoots: string[]): string {
  const normFolder = resolve(folderPath)
  const normFolderLower = normFolder.toLowerCase()

  // Pick the shallowest scanned root directory that contains this folder
  const matchingRoots = inputRoots
    .map((p) => {
      try {
        const rp = resolve(p)
        return existsSync(rp) && statSync(rp).isFile() ? dirname(rp) : rp
      } catch {
        return resolve(p)
      }
    })
    .filter((r) => {
      const rl = r.toLowerCase()
      return normFolderLower === rl || normFolderLower.startsWith(rl + '\\') || normFolderLower.startsWith(rl + '/')
    })
    .sort((a, b) => a.length - b.length)

  if (matchingRoots.length > 0) {
    // If user picked a single album folder inside a library root that already has tagging.db, use that library root!
    const chosen = matchingRoots[0]
    const parent = dirname(chosen)
    if (parent && parent !== chosen && existsSync(resolve(parent, 'tagging.db'))) {
      return parent
    }
    return chosen
  }

  // Fallback: check up to 2 ancestor levels for an existing tagging.db
  let cur = normFolder
  for (let i = 0; i < 2; i++) {
    if (existsSync(resolve(cur, 'tagging.db'))) return cur
    const parent = dirname(cur)
    if (!parent || parent === cur) break
    cur = parent
  }
  return normFolder
}

function fileMtimeSecs(filePath: string): number {
  try {
    return Math.floor(statSync(filePath).mtimeMs / 1000)
  } catch {
    return 0
  }
}

function serializeCoverMeta(cov: CoverInfo | null): CachedCoverMeta | null {
  if (!cov) return null
  return {
    id: cov.id,
    mime: cov.mime,
    width: cov.width,
    height: cov.height,
    origWidth: cov.origWidth,
    origHeight: cov.origHeight,
    source: cov.source
  }
}

/**
 * Hydrate a newly scanned FolderPlan with persisted history and unapplied cached proposals
 * from `<rootDir>/tagging.db`.
 */
export function hydrateFolderFromTaggingDb(
  engine: NativeTaggerEngine,
  fp: FolderPlan,
  records: Record<string, NativeTaggingRecord>,
  settings: TaggerSettings,
  covers: CoverStore
): void {
  let anyMatched = false
  let allApplied = fp.tracks.length > 0

  for (const t of fp.tracks) {
    if (t.error) {
      allApplied = false
      continue
    }
    const rel = normalizeRelPath(fp.rootDir, t.path)
    const rec = records[rel]
    if (!rec) {
      allApplied = false
      continue
    }
    const modified = rec.fileSize > 0 && rec.fileSize !== t.fileSize
    t.tagging = {
      matchedAt: rec.matchedAt,
      matchSource: rec.matchSource || undefined,
      matchConfidence: rec.matchConfidence || undefined,
      tagsAppliedAt: rec.tagsAppliedAt,
      coverAppliedAt: rec.coverAppliedAt,
      lyricsAppliedAt: rec.lyricsAppliedAt,
      renameAppliedAt: rec.renameAppliedAt,
      modified
    }

    if (rec.matchedAt && !modified) {
      anyMatched = true
      t.confidence = rec.matchConfidence || t.confidence
      t.source = rec.matchSource || t.source
    }
    if (!rec.tagsAppliedAt && !rec.coverAppliedAt && !rec.lyricsAppliedAt) {
      allApplied = false
    }

    // Restore cached unapplied proposals if file has not been externally altered
    if (!modified && rec.fetchedJson) {
      try {
        const cached = JSON.parse(rec.fetchedJson) as CachedFetchPayload
        if (cached.matchedSource && !fp.matchedSource) fp.matchedSource = cached.matchedSource
        if (cached.matchedReleaseId && !fp.matchedReleaseId) fp.matchedReleaseId = cached.matchedReleaseId
        if (cached.matchedReleaseGroupId && !fp.matchedReleaseGroupId) {
          fp.matchedReleaseGroupId = cached.matchedReleaseGroupId
        }
        if (cached.proposed && !rec.tagsAppliedAt) {
          const { proposed, accepted, remasterMismatch } = mergeProposed(t.current, cached.proposed, settings, false)
          t.proposed = proposed
          t.acceptedFields = accepted
          t.remasterYearMismatch = remasterMismatch || Boolean(cached.remasterYearMismatch)
        }
        if (cached.proposedCover && !rec.coverAppliedAt && !t.proposedCover) {
          const rehydrated = covers.rehydrate(cached.proposedCover)
          if (rehydrated) {
            stageCoverForTrack(engine, t, rehydrated, settings, false)
          }
        }
        if (cached.proposedLyrics && !rec.lyricsAppliedAt && !t.lrcSynced && !t.embeddedLyricsSynced) {
          t.proposedLyrics = cached.proposedLyrics
          const usable = Boolean(
            cached.proposedLyrics.text && (cached.proposedLyrics.synced || settings.allowPlainLyrics)
          )
          t.useLyrics = usable
        }
      } catch {
        /* ignore corrupt cached JSON */
      }
    }
  }

  if (anyMatched) {
    fp.matchedConfidence =
      fp.tracks.reduce((sum, t) => sum + (t.confidence || 0), 0) / Math.max(1, fp.tracks.length)
    fp.status = allApplied ? 'applied' : 'ready'
  }
}

/**
 * Determine whether a track still needs online matching during normal (incremental) scan.
 * Returns `false` if already matched or already applied in `tagging.db` and file size is unchanged.
 */
export function trackNeedsOnlineMatch(t: TrackPlan, settings: TaggerSettings): boolean {
  if (t.error) return false
  const st = t.tagging
  if (!st || st.modified) return true
  if (st.matchedAt) return false
  // Even if matchedAt wasn't recorded, if tags + cover + lyrics were all applied, skip!
  const tagsDone = Boolean(st.tagsAppliedAt)
  const coverDone = Boolean(st.coverAppliedAt) || (t.hasCover && !settings.replaceCover)
  const lyricsDone =
    !settings.fetchLyrics || Boolean(st.lyricsAppliedAt) || t.lrcSynced || t.embeddedLyricsSynced
  return !(tagsDone && coverDone && lyricsDone)
}

/** Persist online lookup results for a FolderPlan into `<rootDir>/tagging.db`. */
export function saveMatchToTaggingDb(engine: NativeTaggerEngine, fp: FolderPlan): void {
  if (!fp.rootDir) return
  const now = Math.floor(Date.now() / 1000)
  const records: NativeTaggingRecord[] = []

  for (const t of fp.tracks) {
    if (t.error) continue
    const rel = normalizeRelPath(fp.rootDir, t.path)
    const diffFields: Partial<TagFields> = {}
    for (const k of Object.keys(t.proposed) as TagFieldKey[]) {
      if ((t.proposed[k] || '') !== (t.current[k] || '')) {
        diffFields[k] = t.proposed[k]
      }
    }
    const payload: CachedFetchPayload = {
      proposed: Object.keys(diffFields).length > 0 ? diffFields : undefined,
      confidence: t.confidence,
      source: t.source,
      remasterYearMismatch: t.remasterYearMismatch,
      proposedCover: serializeCoverMeta(t.proposedCover),
      proposedLyrics: t.proposedLyrics,
      matchedSource: fp.matchedSource || undefined,
      matchedReleaseId: fp.matchedReleaseId || undefined,
      matchedReleaseGroupId: fp.matchedReleaseGroupId || undefined
    }

    const prev = t.tagging
    t.tagging = {
      ...(prev ?? {}),
      matchedAt: now,
      matchSource: t.source || fp.matchedSource || prev?.matchSource,
      matchConfidence: t.confidence || fp.matchedConfidence || prev?.matchConfidence,
      modified: false
    }

    records.push({
      relPath: rel,
      fileSize: t.fileSize,
      fileMtime: fileMtimeSecs(t.path),
      matchedAt: now,
      matchSource: t.source || fp.matchedSource || '',
      matchConfidence: t.confidence || fp.matchedConfidence || 0,
      tagsAppliedAt: prev?.tagsAppliedAt,
      coverAppliedAt: prev?.coverAppliedAt,
      lyricsAppliedAt: prev?.lyricsAppliedAt,
      renameAppliedAt: prev?.renameAppliedAt,
      fetchedJson: JSON.stringify(payload)
    })
  }

  if (records.length > 0) {
    try {
      engine.upsertTaggingDb(fp.rootDir, records)
    } catch (err) {
      console.warn('[tagging.db] saveMatch failed:', err)
    }
  }
}

/** Update `<rootDir>/tagging.db` after an Apply job succeeds (timestamps + renames). */
export function recordApplyToTaggingDb(
  engine: NativeTaggerEngine,
  fp: FolderPlan,
  scope: ApplyScope,
  res: NativeApplyResult
): void {
  if (!fp.rootDir) return
  const now = Math.floor(Date.now() / 1000)

  const appliedTags = scope === 'all' || scope === 'tags' || scope === 'tags_new' || scope === 'tags_replace'
  const appliedCover = scope === 'all' || scope === 'cover' || scope === 'cover_local' || scope === 'cover_online'
  const appliedLyrics = scope === 'all' || scope === 'lyrics' || scope === 'lyrics_new' || scope === 'lyrics_replace'
  const appliedRename = scope === 'all' || scope === 'rename'

  const byOrigPath = new Map(fp.tracks.map((t) => [t.path, t]))
  const records: NativeTaggingRecord[] = []

  for (const out of res.outcomes) {
    if (!out.ok) continue
    const origRel = normalizeRelPath(fp.rootDir, out.originalPath)
    const finalRel = normalizeRelPath(fp.rootDir, out.finalPath)
    if (origRel !== finalRel) {
      try {
        engine.renameTaggingDbEntry(fp.rootDir, origRel, finalRel)
      } catch {
        /* non-fatal */
      }
    }

    const t = byOrigPath.get(out.originalPath)
    let size = t?.fileSize ?? 0
    try {
      if (existsSync(out.finalPath)) size = statSync(out.finalPath).size
    } catch {
      /* ignore */
    }
    const prev = t?.tagging
    const summary = out.summary.toLowerCase()
    const didTags = appliedTags && (summary.includes('tag') || scope === 'tags' || scope === 'all')
    const didCover = appliedCover && summary.includes('cover')
    const didLyrics = appliedLyrics && (summary.includes('lrc') || summary.includes('lyrics'))
    const didRename = appliedRename && origRel !== finalRel

    records.push({
      relPath: finalRel,
      fileSize: size,
      fileMtime: fileMtimeSecs(out.finalPath),
      matchedAt: prev?.matchedAt ?? now,
      matchSource: t?.source || fp.matchedSource || prev?.matchSource || '',
      matchConfidence: t?.confidence || fp.matchedConfidence || prev?.matchConfidence || 0,
      tagsAppliedAt: didTags ? now : prev?.tagsAppliedAt,
      coverAppliedAt: didCover ? now : prev?.coverAppliedAt,
      lyricsAppliedAt: didLyrics ? now : prev?.lyricsAppliedAt,
      renameAppliedAt: didRename ? now : prev?.renameAppliedAt,
      fetchedJson: '' // empty string tells Rust upsert COALESCE to keep existing fetched_json!
    })
  }

  if (records.length > 0) {
    try {
      engine.upsertTaggingDb(fp.rootDir, records)
    } catch (err) {
      console.warn('[tagging.db] recordApply failed:', err)
    }
  }
}

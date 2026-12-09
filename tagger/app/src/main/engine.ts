import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { BackupSessionSummary, EngineInfo, FileHints, FolderHints, TagFields } from '@shared/types'

export interface NativeScannedTrack {
  path: string
  fileName: string
  folder: string
  ext: string
  format: string
  fileSize: number
  duration: number
  bitrateKbps: number
  sampleRate: number
  bitDepth?: number
  tags: TagFields
  hasCover: boolean
  coverWidth: number
  coverHeight: number
  coverMime: string
  coverBytes: number
  hasLrc: boolean
  lrcSynced: boolean
  lrcPath: string
  embeddedLyrics: string
  embeddedLyricsSynced: boolean
  fileHints: FileHints
  looksRemaster: boolean
  error: string
}

export interface NativeScannedFolder {
  folder: string
  folderName: string
  hints: FolderHints
  localCoverPath?: string
  tracks: NativeScannedTrack[]
}

export interface NativeCoverPayload {
  data: Buffer
  mime: string
  width: number
  height: number
}

export interface NativeImageDimensions {
  width: number
  height: number
}

export interface NativeCoverCompareResult {
  similarity: number
  sameImage: boolean
  existingWidth: number
  existingHeight: number
  proposedWidth: number
  proposedHeight: number
  wouldLowerRes: boolean
  wouldNotImproveRes: boolean
}

export interface NativeAssignmentPair {
  localIdx: number
  releaseIdx: number
  score: number
}

export interface NativeTrackApplySpec {
  path: string
  fields: TagFields
  changedFields: string[]
  coverPath?: string
  coverBase64?: string
  coverMime?: string
  lyricsText?: string
  writeLrcFile: boolean
  embedLyrics: boolean
  newFileName?: string
}

export interface NativeApplyRequest {
  backupRoot: string
  dbPath?: string
  label: string
  folder: string
  newFolderName?: string
  applyTags: boolean
  applyCover: boolean
  applyLyrics: boolean
  applyRenameFiles: boolean
  applyRenameFolder: boolean
  folderCoverAction?: string
  localCoverPath?: string
  folderCoverPath?: string
  folderCoverBase64?: string
  tracks: NativeTrackApplySpec[]
}

export interface NativeApplyResult {
  sessionId: string
  finalFolder: string
  succeeded: number
  failed: number
  outcomes: {
    originalPath: string
    finalPath: string
    ok: boolean
    summary: string
    error: string
  }[]
  folderRenamed: boolean
  folderError: string
  refreshedFolder?: NativeScannedFolder
}

export interface NativeRollbackResult {
  ok: boolean
  restored: number
  errors: string[]
}

export interface NativeFolderFileList {
  folder: string
  files: string[]
}

export interface NativeTaggingRecord {
  relPath: string
  fileSize: number
  fileMtime: number
  matchedAt?: number
  matchSource: string
  matchConfidence: number
  tagsAppliedAt?: number
  coverAppliedAt?: number
  lyricsAppliedAt?: number
  renameAppliedAt?: number
  fetchedJson: string
}

export interface NativeTaggerEngine {
  engineVersion(): string
  scanPaths(paths: string[]): NativeScannedFolder[]
  discoverFolders(paths: string[]): NativeFolderFileList[]
  scanFolderEntries(entries: NativeFolderFileList[]): NativeScannedFolder[]
  readTrackFile(path: string): NativeScannedTrack
  extractCover(path: string): NativeCoverPayload | null
  probeImageDimensions(raw: Buffer): NativeImageDimensions | null
  normalizeCoverBytes(raw: Buffer, allowSmall?: boolean): NativeCoverPayload | null
  compareTrackToCover(trackPath: string, proposedCoverPath: string): NativeCoverCompareResult | null
  normText(s: string): string
  textSimilarity(a: string, b: string): number
  scoreSongMatch(
    title: string,
    artist: string,
    duration: number,
    candTitle: string,
    candArtist: string,
    candDuration: number,
    allowSwap: boolean
  ): number
  scoreAlbumTrackMatch(
    title: string,
    artist: string,
    number: number | null | undefined,
    duration: number,
    generic: boolean,
    rTitle: string,
    rArtist: string,
    rNumber: number,
    rDuration: number,
    disc: number | null | undefined,
    rDisc: number
  ): number
  assignTracks(scores: number[][], floor: number): NativeAssignmentPair[]
  isGenericName(name: string): boolean
  isMixedFolderName(name: string): boolean
  hasRemasterHint(text: string): boolean
  renderFileName(
    template: string,
    title: string,
    artist: string,
    album: string,
    albumArtist: string,
    track: string,
    disc: string,
    discTotal: string,
    year: string,
    genre: string,
    ext: string,
    folder: string
  ): string
  renderFolderName(
    template: string,
    artist: string,
    album: string,
    year: string,
    parentFolder: string
  ): string
  detectDbLibraryRoots(dbPath: string): string[]
  applyFolderPlan(req: NativeApplyRequest): NativeApplyResult
  applyFolderPlanAsync(req: NativeApplyRequest): Promise<NativeApplyResult>
  listBackupSessions(backupRoot: string): BackupSessionSummary[]
  rollbackBackupSession(backupRoot: string, sessionId: string, dbPath?: string): NativeRollbackResult
  deleteBackupSession(backupRoot: string, sessionId: string): void
  deleteAllBackupSessions(backupRoot: string): number
  loadTaggingDb(rootDir: string): Record<string, NativeTaggingRecord>
  upsertTaggingDb(rootDir: string, records: NativeTaggingRecord[]): number
  renameTaggingDbEntry(rootDir: string, oldRel: string, newRel: string): void
  clearTaggingDb(rootDir: string): void
}

function engineDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'engine')
    : join(app.getAppPath(), '..', 'engine')
}

export interface LoadedEngine {
  info: EngineInfo
  native: NativeTaggerEngine | null
}

export function loadTaggerEngine(): LoadedEngine {
  const dir = engineDir()
  const entry = join(dir, 'index.js')
  try {
    if (!existsSync(entry)) {
      throw new Error(`Tagger Rust engine not built: ${entry} is missing. Run "npm run build:engine".`)
    }
    const mod = createRequire(entry)(entry) as NativeTaggerEngine
    return {
      info: { available: true, version: mod.engineVersion(), loadError: null },
      native: mod
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn('[tagger-engine]', msg)
    return {
      info: { available: false, version: null, loadError: msg },
      native: null
    }
  }
}

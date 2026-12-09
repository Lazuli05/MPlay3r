export type TagFieldKey =
  | 'title'
  | 'artist'
  | 'album'
  | 'albumArtist'
  | 'track'
  | 'trackTotal'
  | 'disc'
  | 'discTotal'
  | 'year'
  | 'originalYear'
  | 'genre'
  | 'bpm'
  | 'label'
  | 'isrc'
  | 'comment'
  | 'mood'
  | 'mbTrackId'
  | 'mbAlbumId'
  | 'mbReleaseGroupId'

export const EDITABLE_FIELDS: readonly TagFieldKey[] = [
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
  'mood'
]

export const CORE_DIFF_FIELDS: readonly TagFieldKey[] = [
  'title',
  'artist',
  'album',
  'albumArtist',
  'track',
  'disc',
  'year',
  'originalYear',
  'genre',
  'bpm',
  'label'
]

export interface TagFields {
  title: string
  artist: string
  album: string
  albumArtist: string
  track: string
  trackTotal: string
  disc: string
  discTotal: string
  year: string
  originalYear: string
  genre: string
  bpm: string
  label: string
  isrc: string
  comment: string
  mood: string
  mbTrackId: string
  mbAlbumId: string
  mbReleaseGroupId: string
}

export interface FileHints {
  disc?: number | null
  track?: number | null
  artist: string
  title: string
}

export interface FolderHints {
  artist: string
  album: string
  year: string
  looksRemaster: boolean
}

/** Lightweight disk-backed cover reference (zero inline base64 — prevents V8 string overflow!). */
export interface CoverInfo {
  id: string
  url: string
  /** Normalized embedded-ready path (<= 1200x1200) */
  filePath: string
  /** Highest-resolution original file path (for folder cover sync — never downscaled to 1200px!) */
  fullResPath?: string
  mime: string
  width: number
  height: number
  origWidth?: number
  origHeight?: number
  source: string
}

export interface LyricsState {
  text: string | null
  synced: boolean
  instrumental: boolean
  source: string
  note: string
}

/** Persistent per-track history loaded from <libraryRoot>/tagging.db */
export interface TrackTaggingState {
  matchedAt?: number
  matchSource?: string
  matchConfidence?: number
  tagsAppliedAt?: number
  coverAppliedAt?: number
  lyricsAppliedAt?: number
  renameAppliedAt?: number
  modified?: boolean
}

export interface TrackPlan {
  id: string
  path: string
  fileName: string
  folder: string
  ext: string
  format: string
  fileSize: number
  duration: number
  bitrateKbps: number
  sampleRate: number
  bitDepth?: number | null
  current: TagFields
  proposed: TagFields
  /** Fields currently ticked to be written on Apply Tags */
  acceptedFields: TagFieldKey[]
  /** Fields the user manually edited */
  editedFields: TagFieldKey[]
  confidence: number
  source: string
  hasCover: boolean
  coverWidth: number
  coverHeight: number
  coverMime: string
  coverBytes: number
  proposedCover: CoverInfo | null
  useCover: boolean
  coverNote: string
  /** Perceptual similarity (0..1) between proposedCover and existing embedded cover */
  coverSimilarity?: number
  /** True when proposedCover is >=90% identical to existing cover and would not improve resolution */
  coverBlockedDowngrade?: boolean
  hasLrc: boolean
  lrcSynced: boolean
  lrcPath: string
  embeddedLyrics: string
  embeddedLyricsSynced: boolean
  proposedLyrics: LyricsState | null
  useLyrics: boolean
  newFileName: string
  include: boolean
  looksRemaster: boolean
  remasterYearMismatch: boolean
  fileHints: FileHints
  tagging: TrackTaggingState | null
  error: string
  lastResult: string
}

export interface FolderPlan {
  id: string
  /** Library root folder holding tagging.db (e.g. C:\Users\...\Music) */
  rootDir: string
  folder: string
  folderName: string
  hints: FolderHints
  localCoverPath: string | null
  tracks: TrackPlan[]
  singleAlbum: boolean
  mixed: boolean
  artist: string
  album: string
  year: string
  newFolderName: string
  matchedSource: string
  matchedConfidence: number
  matchedReleaseId: string
  matchedReleaseGroupId: string
  status: 'scanned' | 'matching' | 'ready' | 'applied' | 'error'
  note: string
}

export interface ReleaseTrackCandidate {
  title: string
  artist: string
  number: number
  total: number
  disc: number
  discs: number
  duration: number
  recordingId: string
  bpm: string
  isrc: string
}

export interface AlbumCandidate {
  id: string
  source: 'MusicBrainz' | 'Deezer' | 'iTunes'
  title: string
  artist: string
  year: string
  originalYear: string
  genres: string[]
  label: string
  trackCount: number
  releaseId: string
  releaseGroupId: string
  coverUrl: string
  score: number
  tracks?: ReleaseTrackCandidate[]
}

export interface SongCandidate {
  id: string
  source: 'MusicBrainz' | 'Deezer' | 'iTunes'
  title: string
  artist: string
  album: string
  albumArtist: string
  track: string
  trackTotal: string
  disc: string
  discTotal: string
  year: string
  originalYear: string
  genres: string[]
  bpm: string
  isrc: string
  label: string
  duration: number
  coverUrl: string
  mbTrackId: string
  mbAlbumId: string
  mbReleaseGroupId: string
  score: number
}

export interface CoverCandidate {
  id: string
  coverId: string
  source: string
  sourceUrl: string
  url: string
  filePath: string
  fullResPath?: string
  mime: string
  width: number
  height: number
  origWidth?: number
  origHeight?: number
}

export interface LyricsCandidate {
  id: string
  title: string
  artist: string
  album: string
  duration: number
  synced: boolean
  instrumental: boolean
  text: string
  source: string
}

export type ApplyScope =
  | 'tags'
  | 'tags_new'
  | 'tags_replace'
  | 'cover'
  | 'cover_local'
  | 'cover_online'
  | 'lyrics'
  | 'lyrics_new'
  | 'lyrics_replace'
  | 'rename'
  | 'all'

export type FolderCoverAction = 'sync' | 'remove' | 'keep'

export interface TaggerSettings {
  fillOnly: boolean
  preferOriginalYear: boolean
  multiGenre: boolean
  maxGenres: number
  replaceCover: boolean
  folderCoverAction: FolderCoverAction
  fetchLyrics: boolean
  allowPlainLyrics: boolean
  writeLrcFile: boolean
  embedLyrics: boolean
  renameFiles: boolean
  fileTemplate: string
  renameFolders: boolean
  folderTemplate: string
  syncMusicDb: boolean
  musicDbPath: string
  lastfmApiKey: string
}

export const DEFAULT_SETTINGS: TaggerSettings = {
  fillOnly: true,
  preferOriginalYear: true,
  multiGenre: true,
  maxGenres: 4,
  replaceCover: false,
  folderCoverAction: 'sync',
  fetchLyrics: true,
  allowPlainLyrics: false,
  writeLrcFile: true,
  embedLyrics: true,
  renameFiles: false,
  fileTemplate: '{track:02} - {title}',
  renameFolders: false,
  folderTemplate: '{artist} - {album} ({year})',
  syncMusicDb: true,
  musicDbPath: '',
  lastfmApiKey: ''
}

export interface BackupSessionSummary {
  id: string
  createdAt: string
  label: string
  folder: string
  parts: string[]
  trackCount: number
  entryCount: number
  sizeBytes: number
  rolledBack: boolean
}

export interface ApplyFolderResult {
  sessionId: string
  finalFolder: string
  succeeded: number
  failed: number
  folderRenamed: boolean
  folderError: string
  outcomes: {
    originalPath: string
    finalPath: string
    ok: boolean
    summary: string
    error: string
  }[]
}

export interface WriteQueueItem {
  id: string
  folderId: string
  folderName: string
  label: string
  scope: ApplyScope
  trackCount: number
  status: 'pending' | 'running' | 'done' | 'error'
  succeeded?: number
  failed?: number
  error?: string
}

export interface WriteQueueState {
  pending: number
  running: number
  completed: number
  failed: number
  activeLabel: string
  items: WriteQueueItem[]
  queuedFolderIds: string[]
}

export interface WriteJobResultEvent {
  jobId: string
  origFolderId: string
  scope: ApplyScope
  onlyTrackPaths?: string[]
  result: ApplyFolderResult
  refreshed: FolderPlan | null
}

export interface MatchProgress {
  active: boolean
  done: number
  total: number
  folder: string
  message: string
}

export interface EngineInfo {
  available: boolean
  version: string | null
  loadError: string | null
}

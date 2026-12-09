import { dirname } from 'node:path'
import type {
  AlbumCandidate,
  CoverInfo,
  FolderPlan,
  SongCandidate,
  TagFieldKey,
  TagFields,
  TaggerSettings,
  TrackPlan
} from '@shared/types'
import type { NativeScannedFolder, NativeScannedTrack, NativeTaggerEngine } from './engine'
import { cleanGenreList, type LookupService } from './lookup'
import { trackNeedsOnlineMatch } from './taggingStore'

const CONFIDENT = 0.65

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

const NUMERIC_KEYS = new Set<TagFieldKey>(['track', 'trackTotal', 'disc', 'discTotal', 'bpm'])

function majority(values: string[]): string {
  const counts = new Map<string, number>()
  for (const raw of values) {
    const v = (raw || '').trim()
    if (!v) continue
    counts.set(v, (counts.get(v) ?? 0) + 1)
  }
  let best = ''
  let max = 0
  for (const [k, c] of counts) {
    if (c > max) {
      max = c
      best = k
    }
  }
  return best
}

function emptyTags(): TagFields {
  return {
    title: '',
    artist: '',
    album: '',
    albumArtist: '',
    track: '',
    trackTotal: '',
    disc: '',
    discTotal: '',
    year: '',
    originalYear: '',
    genre: '',
    bpm: '',
    label: '',
    isrc: '',
    comment: '',
    mood: '',
    mbTrackId: '',
    mbAlbumId: '',
    mbReleaseGroupId: ''
  }
}

export function mergeProposed(
  current: TagFields,
  found: Partial<TagFields>,
  settings: TaggerSettings,
  forceOverwrite = false
): { proposed: TagFields; accepted: TagFieldKey[]; remasterMismatch: boolean } {
  const proposed: TagFields = { ...current }
  const accepted: TagFieldKey[] = []
  let remasterMismatch = false

  const curYearNum = Number((current.year || '').slice(0, 4))
  const foundOrigNum = Number((found.originalYear || found.year || '').slice(0, 4))
  if (curYearNum >= 1950 && foundOrigNum >= 1950 && curYearNum - foundOrigNum >= 2) {
    remasterMismatch = true
  }

  for (const key of ALL_COMPARE_KEYS) {
    const newVal = (found[key] ?? '').trim()
    const oldVal = (current[key] ?? '').trim()
    if (!newVal || newVal === oldVal) continue
    if (key === 'year' || key === 'originalYear') {
      if (oldVal.slice(0, 4) === newVal.slice(0, 4)) continue
    }
    if (NUMERIC_KEYS.has(key)) {
      if (oldVal.replace(/^0+/, '') === newVal.replace(/^0+/, '')) continue
    }
    proposed[key] = newVal

    const shouldAcceptRemasterFix =
      key === 'year' && settings.preferOriginalYear && remasterMismatch
    const shouldAcceptGenreUpgrade =
      key === 'genre' &&
      settings.multiGenre &&
      oldVal.length > 0 &&
      !oldVal.includes(';') &&
      newVal.includes(';')

    if (!oldVal || !settings.fillOnly || forceOverwrite || shouldAcceptRemasterFix || shouldAcceptGenreUpgrade) {
      accepted.push(key)
    }
  }

  return { proposed, accepted, remasterMismatch }
}

/**
 * Stage a cover proposal onto a TrackPlan with perceptual image similarity protection:
 * If the track already has an embedded cover and the proposed cover is >=90% the same artwork
 * AND would lower or not improve embedded resolution (e.g. 3000x3000 -> 1200x1200),
 * NEVER auto-enable `useCover` (even if Overwrite Covers is ON!).
 */
export function stageCoverForTrack(
  engine: NativeTaggerEngine,
  t: TrackPlan,
  cover: CoverInfo,
  settings: TaggerSettings,
  forceOverwrite = false
): void {
  t.proposedCover = cover
  t.coverSimilarity = undefined
  t.coverBlockedDowngrade = false

  if (!t.hasCover) {
    t.useCover = true
    t.coverNote = `New: ${cover.source} (${cover.width}×${cover.height})`
    return
  }

  // Run fast perceptual image comparison against the existing embedded artwork
  const cmp = engine.compareTrackToCover(t.path, cover.filePath)
  if (cmp) {
    t.coverSimilarity = cmp.similarity
    const pct = Math.round(cmp.similarity * 100)
    if (cmp.sameImage && cmp.wouldNotImproveRes) {
      t.coverBlockedDowngrade = true
      t.useCover = false
      t.coverNote = `Same art (${pct}%) · existing ${cmp.existingWidth}×${cmp.existingHeight} ≥ ${cover.width}×${cover.height} (kept)`
      return
    }
    if (cmp.sameImage) {
      t.useCover = settings.replaceCover || forceOverwrite
      t.coverNote = `Same art (${pct}%) · upgrade ${cmp.existingWidth}×${cmp.existingHeight} → ${cover.width}×${cover.height}`
      return
    }
    t.useCover = settings.replaceCover || forceOverwrite
    t.coverNote = `Different art (${pct}% sim) · ${cover.source} (${cover.width}×${cover.height})`
    return
  }

  t.useCover = settings.replaceCover || forceOverwrite
  t.coverNote = `New: ${cover.source} (${cover.width}×${cover.height})`
}

export function scannedFolderToPlan(
  engine: NativeTaggerEngine,
  sf: NativeScannedFolder,
  settings: TaggerSettings,
  lookup?: LookupService,
  rootDir?: string
): FolderPlan {
  const tracks: TrackPlan[] = sf.tracks.map((st: NativeScannedTrack) => {
    const cur: TagFields = { ...emptyTags(), ...st.tags }
    return {
      id: st.path,
      path: st.path,
      fileName: st.fileName,
      folder: st.folder,
      ext: st.ext,
      format: st.format,
      fileSize: st.fileSize,
      duration: st.duration,
      bitrateKbps: st.bitrateKbps,
      sampleRate: st.sampleRate,
      bitDepth: st.bitDepth ?? null,
      current: cur,
      proposed: { ...cur },
      acceptedFields: [],
      editedFields: [],
      confidence: 0,
      source: '',
      hasCover: st.hasCover,
      coverWidth: st.coverWidth,
      coverHeight: st.coverHeight,
      coverMime: st.coverMime,
      coverBytes: st.coverBytes,
      proposedCover: null,
      useCover: false,
      coverNote: st.hasCover ? `${st.coverWidth || '?'}×${st.coverHeight || '?'}` : 'Missing',
      hasLrc: st.hasLrc,
      lrcSynced: st.lrcSynced,
      lrcPath: st.lrcPath,
      embeddedLyrics: st.embeddedLyrics,
      embeddedLyricsSynced: st.embeddedLyricsSynced,
      proposedLyrics: null,
      useLyrics: false,
      newFileName: st.fileName,
      include: !st.error,
      looksRemaster: st.looksRemaster,
      remasterYearMismatch: false,
      fileHints: st.fileHints,
      tagging: null,
      error: st.error,
      lastResult: ''
    }
  })

  const plan: FolderPlan = {
    id: sf.folder,
    rootDir: rootDir || sf.folder,
    folder: sf.folder,
    folderName: sf.folderName,
    hints: sf.hints,
    localCoverPath: sf.localCoverPath ?? null,
    tracks,
    singleAlbum: false,
    mixed: false,
    artist: sf.hints.artist,
    album: sf.hints.album,
    year: sf.hints.year,
    newFolderName: sf.folderName,
    matchedSource: '',
    matchedConfidence: 0,
    matchedReleaseId: '',
    matchedReleaseGroupId: '',
    status: 'scanned',
    note: ''
  }
  summariseAndRename(engine, plan, settings)

  // Only auto-stage a folder image onto tracks if this is a SINGLE-ALBUM folder (never a mixed/loose folder!)
  if (lookup && !plan.mixed && sf.localCoverPath) {
    const needsCov = plan.tracks.some((t) => !t.error && (!t.hasCover || settings.replaceCover))
    if (needsCov) {
      const localCov = lookup.loadLocalCover(sf.localCoverPath)
      if (localCov) {
        for (const t of plan.tracks) {
          if (!t.error && (!t.hasCover || settings.replaceCover)) {
            stageCoverForTrack(engine, t, localCov, settings, false)
          }
        }
      }
    }
  }

  return plan
}

export function effectiveTags(t: TrackPlan): TagFields {
  const out: TagFields = { ...t.current }
  for (const k of t.acceptedFields) {
    out[k] = t.proposed[k]
  }
  return out
}

export function summariseAndRename(
  engine: NativeTaggerEngine,
  fp: FolderPlan,
  settings: TaggerSettings
): void {
  const good = fp.tracks.filter((t) => !t.error)
  const finals = good.map(effectiveTags)
  const normAlbums = new Set(finals.map((f) => engine.normText(f.album)).filter(Boolean))
  const normArtists = new Set(finals.map((f) => engine.normText(f.albumArtist || f.artist)).filter(Boolean))

  fp.mixed =
    good.length > 1 &&
    (normAlbums.size >= 2 ||
      engine.isMixedFolderName(fp.folderName) ||
      (normAlbums.size === 0 && normArtists.size >= Math.max(2, Math.floor(good.length / 2))))

  fp.singleAlbum = !fp.mixed && (normAlbums.size === 1 || (good.length > 0 && Boolean(fp.hints.album)))
  fp.album = majority(finals.map((f) => f.album)) || fp.hints.album || fp.folderName
  fp.artist = majority(finals.map((f) => f.albumArtist || f.artist)) || fp.hints.artist
  fp.year = majority(finals.map((f) => (f.year || '').slice(0, 4))) || fp.hints.year

  // Recompute file rename preview with collision disambiguation
  const taken = new Set<string>()
  for (const t of fp.tracks) {
    t.newFileName = t.fileName
    if (t.error || !settings.renameFiles || !t.include) {
      taken.add(t.fileName.toLowerCase())
      continue
    }
    const f = effectiveTags(t)
    if (!f.title.trim()) {
      taken.add(t.fileName.toLowerCase())
      continue
    }
    let cand = engine.renderFileName(
      settings.fileTemplate,
      f.title,
      f.artist,
      f.album,
      f.albumArtist,
      f.track,
      f.disc,
      f.discTotal,
      f.year,
      f.genre,
      t.ext,
      fp.folder
    )
    if (!cand) {
      taken.add(t.fileName.toLowerCase())
      continue
    }
    const dot = cand.lastIndexOf('.')
    const stem = dot > 0 ? cand.slice(0, dot) : cand
    const ext = dot > 0 ? cand.slice(dot) : ''
    let n = 2
    while (taken.has(cand.toLowerCase())) {
      cand = `${stem} (${n})${ext}`
      n++
    }
    taken.add(cand.toLowerCase())
    t.newFileName = cand
  }

  fp.newFolderName = fp.folderName
  if (settings.renameFolders && fp.singleAlbum && !engine.isMixedFolderName(fp.folderName)) {
    const rendered = engine.renderFolderName(
      settings.folderTemplate,
      fp.artist,
      fp.album,
      fp.year,
      dirname(fp.folder)
    )
    if (rendered) fp.newFolderName = rendered
  }
}

function scoreReleaseMapping(
  engine: NativeTaggerEngine,
  tracks: TrackPlan[],
  release: AlbumCandidate
): { avg: number; pairs: Map<number, { rIdx: number; score: number }> } {
  const rTracks = release.tracks ?? []
  if (!rTracks.length) return { avg: 0, pairs: new Map() }

  const matrix: number[][] = tracks.map((t) => {
    const title = t.current.title || t.fileHints.title
    const artist = t.current.artist || t.fileHints.artist
    const tn = /^\d+$/.test(t.current.track) ? Number(t.current.track) : (t.fileHints.track ?? null)
    const dn = /^\d+$/.test(t.current.disc) ? Number(t.current.disc) : (t.fileHints.disc ?? null)
    const gen = engine.isGenericName(title)
    return rTracks.map((rt) =>
      engine.scoreAlbumTrackMatch(
        title,
        artist,
        tn,
        t.duration,
        gen,
        rt.title,
        rt.artist,
        rt.number,
        rt.duration,
        dn,
        rt.disc
      )
    )
  })

  const assigned = engine.assignTracks(matrix, CONFIDENT)
  const pairs = new Map<number, { rIdx: number; score: number }>()
  let sum = 0
  for (const p of assigned) {
    pairs.set(p.localIdx, { rIdx: p.releaseIdx, score: p.score })
    sum += p.score
  }
  if (!pairs.size) return { avg: 0, pairs }
  let avg = sum / tracks.length
  if (pairs.size === tracks.length && tracks.length === rTracks.length) {
    avg = Math.min(1, avg + 0.04)
  }
  return { avg, pairs }
}

/** Apply a chosen AlbumCandidate onto a FolderPlan (non-destructive: only updates proposed diffs!). */
export async function applyAlbumCandidate(
  engine: NativeTaggerEngine,
  lookup: LookupService,
  fp: FolderPlan,
  release: AlbumCandidate,
  settings: TaggerSettings,
  forceOverwrite = false,
  signal?: AbortSignal
): Promise<FolderPlan> {
  const rTracks = release.tracks ?? []
  const { avg, pairs } = scoreReleaseMapping(engine, fp.tracks, release)
  const genreJoined = cleanGenreList(release.genres, settings.multiGenre ? settings.maxGenres : 1).join('; ')

  const cover = await lookup.fetchBestCover(
    {
      localCoverPath: fp.localCoverPath,
      releaseId: release.releaseId,
      releaseGroupId: release.releaseGroupId,
      directUrl: release.coverUrl,
      artist: release.artist,
      album: release.title
    },
    signal
  )

  fp.matchedSource = release.source
  fp.matchedConfidence = avg
  fp.matchedReleaseId = release.releaseId
  fp.matchedReleaseGroupId = release.releaseGroupId

  for (let i = 0; i < fp.tracks.length; i++) {
    const t = fp.tracks[i]
    if (t.error) continue
    const match = pairs.get(i)
    if (!match) continue
    const rt = rTracks[match.rIdx]
    const found: Partial<TagFields> = {
      title: rt.title,
      artist: rt.artist || release.artist,
      album: release.title,
      albumArtist: release.artist,
      track: String(rt.number),
      trackTotal: String(rt.total),
      disc: String(rt.disc),
      discTotal: String(rt.discs),
      year: release.year || release.originalYear,
      originalYear: release.originalYear || release.year,
      genre: genreJoined,
      bpm: rt.bpm,
      label: release.label,
      isrc: rt.isrc,
      mbTrackId: rt.recordingId,
      mbAlbumId: release.releaseId,
      mbReleaseGroupId: release.releaseGroupId
    }
    const { proposed, accepted, remasterMismatch } = mergeProposed(t.current, found, settings, forceOverwrite)
    t.proposed = proposed
    t.acceptedFields = accepted
    t.confidence = match.score
    t.source = release.source
    t.remasterYearMismatch = remasterMismatch
    if (cover) {
      stageCoverForTrack(engine, t, cover, settings, forceOverwrite)
    }
  }

  summariseAndRename(engine, fp, settings)
  fp.status = 'ready'
  return fp
}

/** Apply a chosen SongCandidate onto one TrackPlan (non-destructive). */
export async function applySongCandidate(
  engine: NativeTaggerEngine,
  lookup: LookupService,
  fp: FolderPlan,
  trackIndex: number,
  song: SongCandidate,
  settings: TaggerSettings,
  forceOverwrite = true,
  signal?: AbortSignal
): Promise<FolderPlan> {
  const t = fp.tracks[trackIndex]
  if (!t) return fp
  let genres = [...song.genres]
  if (settings.multiGenre && genres.length < 2 && song.artist) {
    const extra = await lookup.fetchArtistMicrogenres(song.artist, settings, signal)
    genres = cleanGenreList([...genres, ...extra], settings.maxGenres)
  }
  const found: Partial<TagFields> = {
    title: song.title,
    artist: song.artist,
    album: song.album,
    albumArtist: song.albumArtist || song.artist,
    track: song.track,
    trackTotal: song.trackTotal,
    disc: song.disc,
    discTotal: song.discTotal,
    year: song.year || song.originalYear,
    originalYear: song.originalYear || song.year,
    genre: cleanGenreList(genres, settings.multiGenre ? settings.maxGenres : 1).join('; '),
    bpm: song.bpm,
    label: song.label,
    isrc: song.isrc,
    mbTrackId: song.mbTrackId,
    mbAlbumId: song.mbAlbumId,
    mbReleaseGroupId: song.mbReleaseGroupId
  }
  const { proposed, accepted, remasterMismatch } = mergeProposed(t.current, found, settings, forceOverwrite)
  t.proposed = proposed
  t.acceptedFields = accepted
  t.confidence = song.score
  t.source = song.source
  t.remasterYearMismatch = remasterMismatch

  const cov = await lookup.fetchBestCover(
    {
      localCoverPath: fp.mixed ? null : fp.localCoverPath,
      releaseId: song.mbAlbumId,
      releaseGroupId: song.mbReleaseGroupId,
      directUrl: song.coverUrl,
      artist: song.artist,
      album: song.album
    },
    signal
  )
  if (cov) {
    stageCoverForTrack(engine, t, cov, settings, forceOverwrite)
  }

  if (settings.fetchLyrics) {
    const eff = effectiveTags(t)
    const lyr = await lookup.fetchLyrics(
      eff.title,
      eff.artist,
      eff.album,
      t.duration,
      settings.allowPlainLyrics,
      true,
      signal
    )
    t.proposedLyrics = lyr
    t.useLyrics = Boolean(lyr.text)
  }

  summariseAndRename(engine, fp, settings)
  return fp
}

/** Auto-match one entire FolderPlan using MusicBrainz + Deezer + iTunes + Cover Art + LRCLIB. */
export async function matchFolderPlan(
  engine: NativeTaggerEngine,
  lookup: LookupService,
  fp: FolderPlan,
  settings: TaggerSettings,
  onStatus: (msg: string) => void,
  signal?: AbortSignal,
  forceDeep = false
): Promise<FolderPlan> {
  fp.status = 'matching'
  const goodTracks = fp.tracks.filter((t) => !t.error)
  if (!goodTracks.length) {
    fp.status = 'error'
    fp.note = 'No readable audio files'
    return fp
  }

  // Incremental tagging.db check: skip already matched/applied tracks unless Force Deep Scan
  const tracksNeedingMatch = forceDeep
    ? goodTracks
    : goodTracks.filter((t) => trackNeedsOnlineMatch(t, settings))

  if (!forceDeep && tracksNeedingMatch.length === 0) {
    fp.status = fp.tracks.every((t) => t.error || t.tagging?.tagsAppliedAt || t.tagging?.coverAppliedAt)
      ? 'applied'
      : 'ready'
    fp.note = 'Up to date (tagging.db)'
    return fp
  }

  if (forceDeep) {
    for (const t of goodTracks) {
      t.confidence = 0
    }
  }

  // Step 1: Try album-level matching when not a mixed loose-songs folder
  let bestRelease: AlbumCandidate | null = null
  let bestScore = 0
  if (!fp.mixed && goodTracks.length > 1) {
    const artist = fp.artist || fp.hints.artist
    const album = fp.album || fp.hints.album
    onStatus(`${forceDeep ? 'Deep matching' : 'Matching'} album: ${album || fp.folderName}…`)

    const knownMbId = majority(goodTracks.map((t) => t.current.mbAlbumId))
    if (knownMbId) {
      const rel = await lookup.fetchMbRelease(knownMbId, settings, signal)
      if (rel) {
        const { avg } = scoreReleaseMapping(engine, fp.tracks, rel)
        if (avg > bestScore) {
          bestScore = avg
          bestRelease = rel
        }
      }
    }

    if (bestScore < 0.85 && (album || artist)) {
      const cands = await lookup.searchAlbumCandidates(artist, album, goodTracks.length, settings, signal)
      for (const c of cands.slice(0, 4)) {
        if (signal?.aborted) throw new Error('Aborted')
        const full = await lookup.resolveAlbumCandidate(c.id, settings, signal)
        if (!full) continue
        const { avg } = scoreReleaseMapping(engine, fp.tracks, full)
        if (avg > bestScore) {
          bestScore = avg
          bestRelease = full
        }
        if (bestScore >= 0.88) break
      }
    }

    if (bestRelease && bestScore >= CONFIDENT) {
      await applyAlbumCandidate(engine, lookup, fp, bestRelease, settings, false, signal)
    }
  }

  // Step 2: Any unmatched tracks (or loose/single folders) get individual multi-source song lookup
  const neededSet = new Set(tracksNeedingMatch.map((t) => t.id))
  for (let i = 0; i < fp.tracks.length; i++) {
    if (signal?.aborted) throw new Error('Aborted')
    const t = fp.tracks[i]
    if (t.error || t.confidence >= CONFIDENT) continue
    if (!forceDeep && !neededSet.has(t.id)) continue
    const title = t.current.title || t.fileHints.title
    const artist = t.current.artist || t.fileHints.artist || (fp.mixed ? '' : fp.artist)
    const album = t.current.album || (fp.mixed ? '' : fp.album)
    onStatus(`Looking up ${title || t.fileName}…`)
    const cands = await lookup.searchSongCandidates(
      title,
      artist,
      album,
      t.duration,
      settings,
      !(t.current.title && t.current.artist),
      signal
    )
    const top = cands[0]
    if (top && top.score >= 0.72) {
      await applySongCandidate(engine, lookup, fp, i, top, settings, false, signal)
    }
  }

  // Step 3: Fill missing covers for tracks that had tags already
  for (const t of fp.tracks) {
    if (signal?.aborted) throw new Error('Aborted')
    if (t.error || t.proposedCover) continue
    if (!forceDeep && t.tagging?.coverAppliedAt && !t.tagging?.modified) continue
    if (settings.replaceCover || !t.hasCover) {
      const f = effectiveTags(t)
      if (f.album && (f.albumArtist || f.artist)) {
        const cov = await lookup.fetchBestCover(
          {
            localCoverPath: fp.mixed ? null : fp.localCoverPath,
            releaseId: f.mbAlbumId,
            releaseGroupId: f.mbReleaseGroupId,
            artist: f.albumArtist || f.artist,
            album: f.album
          },
          signal
        )
        if (cov) {
          stageCoverForTrack(engine, t, cov, settings, false)
        }
      }
    }
  }

  // Step 4: Parallel LRCLIB lyrics fetch (up to 4 concurrent)
  if (settings.fetchLyrics) {
    const needLyrics = fp.tracks.filter(
      (t) =>
        !t.error &&
        (!t.proposedLyrics || forceDeep) &&
        (forceDeep || !t.tagging?.lyricsAppliedAt || t.tagging?.modified) &&
        !t.lrcSynced &&
        !t.embeddedLyricsSynced &&
        Boolean(effectiveTags(t).title && effectiveTags(t).artist)
    )
    if (needLyrics.length) {
      onStatus(`Fetching lyrics for ${needLyrics.length} tracks in ${fp.folderName}…`)
      const batchSize = 4
      for (let i = 0; i < needLyrics.length; i += batchSize) {
        if (signal?.aborted) throw new Error('Aborted')
        const slice = needLyrics.slice(i, i + batchSize)
        await Promise.all(
          slice.map(async (t) => {
            const f = effectiveTags(t)
            const lyr = await lookup.fetchLyrics(
              f.title,
              f.artist,
              f.album,
              t.duration,
              settings.allowPlainLyrics,
              forceDeep,
              signal
            )
            t.proposedLyrics = lyr
            t.useLyrics = Boolean(lyr.text)
          })
        )
      }
      lookup.lyricsMisses.save()
    }
  }

  summariseAndRename(engine, fp, settings)
  fp.status = 'ready'
  fp.note = forceDeep ? 'Deep matched' : ''
  return fp
}

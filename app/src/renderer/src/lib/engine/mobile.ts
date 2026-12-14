// The Android app's bridge. Playback goes to the native Media3 player
// (mobile/android/.../PlayerPlugin.java); the library is the phone's own
// music (from Android's media index) plus any library servers the user
// added; play counts, playlists and DJ history are kept on the phone.

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { SPECTRUM_BANDS, type EngineInfo, type EngineStatus } from '@shared/engine'
import { titleFromPath, type TrackMeta, parseLrc, type LyricLine } from '@shared/meta'
import { EMPTY_LIBRARY, type LibAlbum, type LibrarySnapshot, type LibTrack, type PlayStat, type Playlist, type ScanProgress } from '@shared/library'
import type { DjRequest, DjResult, DjStatus } from '@shared/dj'
import { groupAlbums, idFor, sortAlbums, type IndexedTrack } from '@shared/group'
import { cleanUrl, isRemotePath, probeServer, RemoteLibrary, splitRemotePath, type RemoteSource, type RemoteStatus } from '@shared/remote'
import { buildCatalogue, changeGenre, randomSeed, recommend, type DjCatalogue, type FeatureInput } from '@shared/dj/recommend'
import { mapTracks } from '@shared/dj/map'
import type { Bridge, Unsubscribe } from './bridge'
import { PhoneAnalysis } from './phoneAnalysis'

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}

// ---- native plugins ----

interface QueueItem {
  id: string
  uri: string
  title?: string
  artist?: string
  album?: string
  art?: string
}

interface MPlayerPlugin {
  setQueue(o: { items: QueueItem[]; start: number }): Promise<void>
  setUpcoming(o: { items: QueueItem[] }): Promise<void>
  play(): Promise<void>
  pause(): Promise<void>
  toggle(): Promise<void>
  stop(): Promise<void>
  next(): Promise<void>
  previous(): Promise<void>
  jump(o: { index: number }): Promise<void>
  seek(o: { seconds: number }): Promise<void>
  setVolume(o: { volume: number }): Promise<void>
  setSpectrum(o: { on: boolean }): Promise<void>
  status(): Promise<EngineStatus>
  addListener(event: 'status', fn: (s: EngineStatus) => void): Promise<PluginListenerHandle>
  addListener(event: 'spectrum', fn: (s: { bands: number[] }) => void): Promise<PluginListenerHandle>
}

interface PhoneTrack extends Omit<IndexedTrack, 'id'> {
  mediaId: number
  uri: string
  mime: string | null
}

interface MLibraryPlugin {
  permission(): Promise<{ granted: boolean }>
  requestPermission(): Promise<{ granted: boolean }>
  scan(): Promise<{ tracks: PhoneTrack[] }>
}

const MPlayer = registerPlugin<MPlayerPlugin>('MPlayer')
const MLibrary = registerPlugin<MLibraryPlugin>('MLibrary')

// ---- storage on the phone ----

const STORE = 'mplay3r.phone.v1'
const PLAYS = 'mplay3r.plays.v1'
const PLAYLISTS = 'mplay3r.playlists.v1'
const HISTORY = 'mplay3r.djhistory.v1'
const HISTORY_LIMIT = 4000

interface Stored {
  phoneMusic: boolean
  remotes: RemoteSource[]
  /** The app has asked once, on first launch, to read the phone's music. */
  asked?: boolean
}

interface HistoryEntry {
  path: string
  /** ms since epoch */
  t: number
  skipped: boolean
}

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage full: keep going without saving
  }
}

/** Folder name shown for the phone's own music. */
export const PHONE_FOLDER = 'Phone storage'

export function createMobileBridge(): Bridge {
  // ---------------- library ----------------
  let stored: Stored = load<Stored>(STORE, { phoneMusic: true, remotes: [] })
  let plays: Record<string, PlayStat> = load(PLAYS, {})
  let playlists: Playlist[] = load(PLAYLISTS, [])
  let history: HistoryEntry[] = load(HISTORY, [])

  let phoneTracks: PhoneTrack[] = []
  const remotes = new Map<string, RemoteLibrary>(stored.remotes.map((r) => [r.id, new RemoteLibrary(r)]))
  let snap: LibrarySnapshot = EMPTY_LIBRARY
  let progress: ScanProgress = { running: false, done: 0, total: 0, current: null }
  const phoneByPath = new Map<string, PhoneTrack>()
  let trackByPath = new Map<string, LibTrack>()
  let trackPathById = new Map<string, string>()
  let albumFirstPath = new Map<string, string>()

  const changedListeners = new Set<(s: LibrarySnapshot) => void>()
  const progressListeners = new Set<(p: ScanProgress) => void>()
  const playsListeners = new Set<(p: Record<string, PlayStat>) => void>()
  const playlistListeners = new Set<(p: Playlist[]) => void>()
  const remoteListeners = new Set<(l: RemoteStatus[]) => void>()

  const on = <T>(set: Set<(v: T) => void>, l: (v: T) => void): Unsubscribe => {
    set.add(l)
    return () => set.delete(l)
  }

  const remoteList = (): RemoteStatus[] => [...remotes.values()].map((r) => r.status)
  const emitRemotes = (): void => remoteListeners.forEach((l) => l(remoteList()))
  const setProgress = (p: ScanProgress): void => {
    progress = p
    progressListeners.forEach((l) => l(p))
  }

  function rebuild(): void {
    const tracks: LibTrack[] = []
    const albums: LibAlbum[] = []
    const local = phoneTracks.map((t): IndexedTrack => {
      const { mediaId: _m, uri: _u, mime: _mi, ...rest } = t
      return { ...rest, id: idFor(t.path) }
    })
    const g = groupAlbums(local, '')
    tracks.push(...g.tracks)
    albums.push(...g.albums)
    for (const r of remotes.values()) {
      const rg = groupAlbums(r.tracks, r.scope)
      tracks.push(...rg.tracks)
      albums.push(...rg.albums)
    }
    sortAlbums(albums)
    trackByPath = new Map(tracks.map((t) => [t.path, t]))
    const byId = new Map(tracks.map((t) => [t.id, t]))
    trackPathById = new Map(tracks.map((t) => [t.id, t.path]))
    albumFirstPath = new Map(albums.map((a) => [a.id, byId.get(a.trackIds[0])?.path ?? '']))
    const folders = [
      ...(stored.phoneMusic ? [PHONE_FOLDER] : []),
      ...[...remotes.values()].map((r) => r.status.name)
    ]
    snap = { folders, tracks, albums, plays, playlists, scannedAt: Date.now() }
    catalogue = null
    changedListeners.forEach((l) => l(snap))
  }

  async function scanPhone(ask: boolean): Promise<void> {
    if (!stored.phoneMusic) {
      phoneTracks = []
      phoneByPath.clear()
      return
    }
    let { granted } = await MLibrary.permission()
    if (!granted && ask) {
      stored = { ...stored, asked: true }
      save(STORE, stored)
      granted = (await MLibrary.requestPermission()).granted
    }
    if (!granted) return
    try {
      const { tracks } = await MLibrary.scan()
      phoneTracks = tracks.map((t) => ({ ...t, title: t.title || titleFromPath(t.path) }))
      phoneByPath.clear()
      for (const t of phoneTracks) phoneByPath.set(t.path, t)
    } catch (err) {
      console.warn('[phone] scan failed', err)
    }
  }

  async function refreshRemotes(): Promise<boolean> {
    const results = await Promise.all([...remotes.values()].map((r) => r.refresh().catch(() => false)))
    emitRemotes()
    return results.some(Boolean)
  }

  async function scan(ask = false): Promise<void> {
    setProgress({ running: true, done: 0, total: 0, current: null })
    await Promise.all([scanPhone(ask), refreshRemotes()])
    rebuild()
    setProgress({ running: false, done: 0, total: 0, current: null })
    analysis.setTracks(phoneTracks.map((t) => ({ path: t.path, uri: t.uri, mtime: t.mtime, duration: t.duration })))
  }

  // Remote libraries change rarely; look again every few minutes and when the app comes back.
  // (Skipped while hidden: the visibilitychange handler below refreshes on return.)
  setInterval(() => {
    if (document.visibilityState !== 'visible') return
    void refreshRemotes().then((changed) => changed && rebuild())
  }, 5 * 60_000)
  document.addEventListener('visibilitychange', () => {
    spectrumWanted()
    if (document.visibilityState === 'visible') void refreshRemotes().then((changed) => changed && rebuild())
  })

  function remoteFor(path: string): RemoteLibrary | undefined {
    const p = splitRemotePath(path)
    return p ? remotes.get(p.id) : undefined
  }

  function artUrl(path: string, size: number): string {
    const phone = phoneByPath.get(path)
    if (phone) return `${location.origin}/_mplay3r_art/${phone.mediaId}?s=${size}`
    return remoteFor(path)?.coverUrl(path, size) ?? ''
  }

  function queueItem(path: string): QueueItem {
    const t = trackByPath.get(path)
    const phone = phoneByPath.get(path)
    const uri = phone?.uri ?? remoteFor(path)?.streamUrl(path) ?? path
    return {
      id: path,
      uri,
      title: t?.title ?? titleFromPath(path),
      artist: t?.artist ?? undefined,
      album: t?.album ?? undefined,
      // Media3 reads covers embedded in phone files itself; remote ones it fetches.
      art: isRemotePath(path) ? artUrl(path, 640) : undefined
    }
  }

  // ---------------- playback ----------------

  const IDLE: EngineStatus = {
    state: 'stopped', index: -1, path: null, positionSecs: 0, durationSecs: 0,
    volume: 1, format: null, output: null, error: null
  }
  let native: EngineStatus = IDLE
  let nativeAt = performance.now()
  let lastCounted: string | null = null
  const statusListeners = new Set<(s: EngineStatus) => void>()
  const spectrumListeners = new Set<(b: Float32Array) => void>()

  function onNativeStatus(s: EngineStatus): void {
    native = s
    nativeAt = performance.now()
    // Count a play when a track becomes the one being heard.
    if (s.path !== lastCounted) {
      lastCounted = s.path
      if (s.path && s.state === 'playing') {
        const p = plays[s.path] ?? { count: 0, last: 0 }
        plays = { ...plays, [s.path]: { count: p.count + 1, last: Date.now() } }
        save(PLAYS, plays)
        playsListeners.forEach((l) => l(plays))
      }
    }
    emitStatus()
  }

  // The native side reports ~10 times a second; between reports the clock
  // runs on here so progress bars and lyrics move smoothly.
  function emitStatus(): void {
    let s = native
    if (s.state === 'playing') {
      const pos = s.positionSecs + (performance.now() - nativeAt) / 1000
      s = { ...s, positionSecs: s.durationSecs > 0 ? Math.min(pos, s.durationSecs) : pos }
    }
    statusListeners.forEach((l) => l(s))
  }
  // ~10 Hz is plenty for a progress bar; native reports keep the media session current.
  setInterval(() => {
    if (native.state === 'playing' && document.visibilityState === 'visible') emitStatus()
  }, 100)

  void MPlayer.addListener('status', onNativeStatus)
  void MPlayer.addListener('spectrum', ({ bands }) => {
    const b = new Float32Array(SPECTRUM_BANDS)
    b.set(bands.slice(0, SPECTRUM_BANDS))
    spectrumListeners.forEach((l) => l(b))
  })
  void MPlayer.status().then(onNativeStatus)

  let spectrumDemand = false
  function spectrumWanted(): void {
    void MPlayer.setSpectrum({ on: spectrumDemand && spectrumListeners.size > 0 && document.visibilityState === 'visible' })
  }

  const info: EngineInfo = { available: true, version: 'Media3', loadError: null }

  // ---------------- DJ ----------------

  let catalogue: DjCatalogue | null = null
  let catalogueAnalysed = 0
  const djListeners = new Set<(s: DjStatus) => void>()
  const analysis = new PhoneAnalysis((st) => {
    djListeners.forEach((l) => l(djStatus()))
    // Rebuild the DJ's catalogue once enough new tracks are analysed.
    if (catalogue && st.analysed - catalogueAnalysed >= Math.max(20, snap.tracks.length * 0.05)) catalogue = null
  })

  async function features(): Promise<FeatureInput[]> {
    const lists = await Promise.all([...remotes.values()].map((r) => r.djFeatures()))
    return [...analysis.features(), ...lists.flat()]
  }

  async function ensureCatalogue(): Promise<DjCatalogue> {
    if (!catalogue) {
      const f = await features()
      catalogue = buildCatalogue(snap.tracks, f, true)
      catalogueAnalysed = analysis.status().analysed
    }
    return catalogue
  }

  function recentHistory(hours: number): Set<string> {
    const since = Date.now() - hours * 3600_000
    return new Set(history.filter((h) => h.t >= since).map((h) => h.path))
  }

  function djStatus(): DjStatus {
    const local = analysis.status()
    let remoteAnalysed = 0
    let remoteTotal = 0
    for (const r of remotes.values()) {
      remoteAnalysed += r.status.analysed
      remoteTotal += r.status.tracks
    }
    return {
      ...local,
      available: true,
      analysed: local.analysed + remoteAnalysed,
      total: local.total + remoteTotal
    }
  }

  async function context(hours: number) {
    return { catalogue: await ensureCatalogue(), recentHistoryPaths: recentHistory(hours), plays }
  }

  // ---------------- the bridge ----------------

  const bridge: Bridge = {
    demo: false,
    platform: 'phone',
    info: async () => info,
    onStatus: (l) => on(statusListeners, l),
    onSpectrum: (l) => {
      spectrumListeners.add(l)
      spectrumWanted()
      return () => {
        spectrumListeners.delete(l)
        spectrumWanted()
      }
    },
    setSpectrumDemand: (on) => {
      spectrumDemand = on
      spectrumWanted()
    },
    meta: (path) => readMeta(path),
    openAudio: async () => [],
    setQueue: (paths, start) => {
      analysis.prioritise(paths)
      void MPlayer.setQueue({ items: paths.map(queueItem), start })
    },
    setUpcoming: (paths) => {
      analysis.prioritise(paths)
      void MPlayer.setUpcoming({ items: paths.map(queueItem) })
    },
    play: () => void MPlayer.play(),
    pause: () => void MPlayer.pause(),
    toggle: () => void MPlayer.toggle(),
    stop: () => void MPlayer.stop(),
    next: () => void MPlayer.next(),
    previous: () => void MPlayer.previous(),
    jump: (index) => void MPlayer.jump({ index }),
    seek: (seconds) => {
      native = { ...native, positionSecs: seconds }
      nativeAt = performance.now()
      void MPlayer.seek({ seconds })
    },
    setVolume: (volume) => void MPlayer.setVolume({ volume }),
    library: {
      get: async () => snap,
      progress: async () => progress,
      // On the phone "adding a folder" means letting the app read its music.
      addFolder: async () => {
        stored = { ...stored, phoneMusic: true }
        save(STORE, stored)
        await scan(true)
        return true
      },
      removeFolder: async (folder) => {
        if (folder === PHONE_FOLDER) {
          stored = { ...stored, phoneMusic: false }
          save(STORE, stored)
          await scan()
        }
      },
      rescan: async () => {
        await Promise.all([...remotes.values()].map((r) => r.rescan()))
        await scan(true)
      },
      onChanged: (l) => on(changedListeners, l),
      onProgress: (l) => on(progressListeners, l),
      onPlays: (l) => on(playsListeners, l),
      onPlaylists: (l) => on(playlistListeners, l),
      coverUrl: (albumId, size = 320) => {
        const path = albumFirstPath.get(albumId)
        return path ? artUrl(path, size) : ''
      },
      trackCoverUrl: (trackId, size = 320) => {
        const path = trackPathById.get(trackId)
        return path ? artUrl(path, size) : ''
      },
      remotes: {
        list: async () => remoteList(),
        add: async (url, key) => {
          const clean = cleanUrl(url)
          const info = await probeServer(clean, key.trim())
          const source: RemoteSource = { id: info.id, url: clean, key: key.trim(), name: info.name }
          stored = { ...stored, remotes: [...stored.remotes.filter((r) => r.id !== info.id), source] }
          save(STORE, stored)
          const lib = new RemoteLibrary(source)
          remotes.set(info.id, lib)
          await lib.refresh()
          rebuild()
          emitRemotes()
          return lib.status
        },
        remove: async (id) => {
          remotes.delete(id)
          stored = { ...stored, remotes: stored.remotes.filter((r) => r.id !== id) }
          save(STORE, stored)
          rebuild()
          emitRemotes()
        },
        onChanged: (l) => on(remoteListeners, l)
      }
    },
    playlists: {
      create: async (name, paths = []) => {
        const now = Date.now()
        const p: Playlist = { id: crypto.randomUUID(), name: name.trim() || 'New playlist', paths: [...new Set(paths)], createdAt: now, updatedAt: now }
        setPlaylists([...playlists, p])
        return p
      },
      rename: async (id, name) => setPlaylists(playlists.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name, updatedAt: Date.now() } : p))),
      setPaths: async (id, paths) => setPlaylists(playlists.map((p) => (p.id === id ? { ...p, paths: [...paths], updatedAt: Date.now() } : p))),
      add: async (id, paths) =>
        setPlaylists(playlists.map((p) => {
          if (p.id !== id) return p
          const have = new Set(p.paths)
          return { ...p, paths: [...p.paths, ...paths.filter((x) => !have.has(x))], updatedAt: Date.now() }
        })),
      remove: async (id) => setPlaylists(playlists.filter((p) => p.id !== id))
    },
    dj: {
      genreMap: async () => {
        catalogue = null
        return mapTracks(await ensureCatalogue())
      },
      recommend: async (req: DjRequest): Promise<DjResult> => {
        analysis.prioritise(req.seed.paths)
        return recommend(req, await context(req.options?.noRepeatHours ?? 6))
      },
      changeGenre: async (req: DjRequest): Promise<DjResult> => changeGenre(req, await context(req.options?.noRepeatHours ?? 6)),
      randomSeed: async () => randomSeed(await context(24)),
      recordPlay: (path, _source, skipped) => {
        history = [...history, { path, t: Date.now(), skipped }].slice(-HISTORY_LIMIT)
        save(HISTORY, history)
      },
      status: async () => djStatus(),
      analyse: async (force = false) => analysis.start(force),
      pauseAnalysis: () => analysis.pause(),
      resumeAnalysis: () => analysis.resume(),
      onStatus: (l) => on(djListeners, l)
    }
  }

  function setPlaylists(list: Playlist[]): void {
    playlists = list
    save(PLAYLISTS, playlists)
    snap = { ...snap, playlists }
    playlistListeners.forEach((l) => l(playlists))
  }

  // ---------------- track details ----------------

  const metaCache = new Map<string, TrackMeta>()

  async function readMeta(path: string): Promise<TrackMeta> {
    const hit = metaCache.get(path)
    if (hit) return hit
    const t = trackByPath.get(path)
    const base: TrackMeta = {
      path,
      title: t?.title ?? titleFromPath(path),
      artist: t?.artist ?? null,
      album: t?.album ?? null,
      albumArtist: t?.albumArtist ?? null,
      year: t?.year ?? null,
      trackNo: t?.trackNo ?? null,
      cover: null,
      syncedLyrics: null,
      plainLyrics: null
    }
    let meta = base
    const remote = remoteFor(path)
    if (remote) {
      meta = await remote.meta(path, base)
    } else {
      const phone = phoneByPath.get(path)
      if (phone) {
        meta = { ...base, cover: artUrl(path, 640) }
        const lyrics = await embeddedLyrics(phone.uri)
        meta.syncedLyrics = lyrics.synced
        meta.plainLyrics = lyrics.plain
        // A cover that doesn't load (no embedded art) is dropped so the UI shows its placeholder.
        if (!(await imageLoads(meta.cover!))) meta.cover = null
      }
    }
    metaCache.set(path, meta)
    if (metaCache.size > 64) metaCache.delete(metaCache.keys().next().value as string)
    return meta
  }

  // Start: read what's there, then keep the DJ's analysis going in the background.
  // The first launch asks for the phone's music; later ones only ask from Settings.
  void scan(!stored.asked).then(() => analysis.scheduleStart())

  return bridge
}

function imageLoads(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img.naturalWidth > 0)
    img.onerror = () => resolve(false)
    img.src = src
  })
}

/** Lyrics stored in a phone file's tags (sidecar .lrc files aren't readable on Android). */
async function embeddedLyrics(uri: string): Promise<{ synced: LyricLine[] | null; plain: string | null }> {
  const none = { synced: null, plain: null }
  try {
    const { parseWebStream } = await import('music-metadata')
    const res = await fetch(Capacitor.convertFileSrc(uri))
    if (!res.ok || !res.body) return none
    const { common } = await parseWebStream(res.body, { mimeType: res.headers.get('content-type') ?? undefined }, {
      duration: false,
      skipCovers: true,
      skipPostHeaders: true
    })
    void res.body.cancel().catch(() => {})
    for (const tag of common.lyrics ?? []) {
      const synced = tag.syncText
        .filter((l) => typeof l.timestamp === 'number')
        .map((l) => ({ time: (l.timestamp as number) / 1000, text: l.text.trim() }))
      if (synced.length > 0) return { synced: synced.sort((a, b) => a.time - b.time), plain: null }
      if (tag.text) {
        const parsed = parseLrc(tag.text)
        if (parsed) return { synced: parsed, plain: null }
        return { synced: null, plain: tag.text.trim() }
      }
    }
  } catch (err) {
    console.warn('[phone] could not read lyrics', err)
  }
  return none
}

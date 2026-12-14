// A pretend engine and library for designing the UI in a browser: made-up
// albums with generated covers, a moving clock and a spectrum with a beat.
// Nothing here touches files or makes sound.

import { SPECTRUM_BANDS, type EngineInfo, type EngineStatus } from '@shared/engine'
import type { LyricLine, TrackMeta } from '@shared/meta'
import type { LibAlbum, LibrarySnapshot, LibTrack, PlayStat, Playlist, ScanProgress } from '@shared/library'
import type { DjRequest, DjResult, DjStatus } from '@shared/dj'
import type { Bridge } from './bridge'
import { parseTags } from '@shared/dj/genres'
import { cleanUrl, probeServer, type RemoteStatus } from '@shared/remote'

// ---- deterministic fake library ----

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

const ARTISTS = ['Glasshouse', 'Mira Okon', 'The Quiet Arcade', 'Neon Fathom', 'Sola Vance', 'Pale Harbor', 'Kite Theory', 'Ines Marrow', 'Low Orbit Club', 'Juniper Static']
const WORDS_A = ['Chrome', 'Salt', 'Paper', 'Velvet', 'Silver', 'Hollow', 'Electric', 'Quiet', 'Golden', 'Midnight', 'Glass', 'Northern', 'Satellite', 'Slow']
const WORDS_B = ['Weather', 'Static', 'Orbitals', 'Signals', 'Gardens', 'Tides', 'Machines', 'Hours', 'Rooms', 'Lights', 'Rivers', 'Echoes', 'Postcards', 'Engines']
const SONG_A = ['Night Drive', 'Low Tide', 'Paper', 'Neon', 'Static', 'Glass', 'Slow', 'Golden', 'Hollow', 'Northern', 'Satellite', 'Silver', 'Midnight', 'Open']
const SONG_B = ['Protocol', 'Signal', 'Satellites', 'Heart', 'Lines', 'Rain', 'Motion', 'Hour', 'Light', 'Roads', 'Window', 'Season', 'Fever', 'Sky']
const DEMO_GENRES = [
  'shoegaze; dream pop; alternative rock',
  'post-punk; indie rock',
  'ambient; electronic; downtempo',
  'synthwave; electronic; retrowave',
  'alternative metal; grunge; shoegaze',
  'trip hop; downtempo; ambient'
]
const PALETTES: Array<[string, string, string]> = [
  ['#ff6a3d', '#9b2fff', '#14102b'], ['#19d3c5', '#1257ff', '#06142b'], ['#ffd23f', '#ff3f8e', '#2a0b25'],
  ['#9cff6b', '#00a3a3', '#061a1a'], ['#ff9bd2', '#6b5bff', '#140b2e'], ['#ffb547', '#d62f2f', '#1f0a0a'],
  ['#6be1ff', '#b16bff', '#0b0f2e'], ['#f4f1de', '#e07a5f', '#3d405b'], ['#a8ff60', '#ffcf3f', '#1d1a05'],
  ['#ff5470', '#ffb86b', '#2b0a14'], ['#7bdff2', '#b2f7ef', '#0a2a2f'], ['#c3a6ff', '#ff7ab6', '#1c0f2e']
]

interface DemoAlbum extends LibAlbum { colors: [string, string, string] }

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function coverSvg(title: string, colors: [string, string, string], variant: number): string {
  const [a, b, c] = colors
  const shapes = [
    `<circle cx="420" cy="380" r="150" fill="none" stroke="url(#l)" stroke-width="2"/><circle cx="420" cy="380" r="110" fill="none" stroke="url(#l)" stroke-width="2"/><circle cx="420" cy="380" r="70" fill="url(#l)"/>`,
    `<rect x="120" y="120" width="360" height="360" rx="40" fill="none" stroke="url(#l)" stroke-width="3" transform="rotate(12 300 300)"/><rect x="190" y="190" width="220" height="220" rx="24" fill="url(#l)" transform="rotate(-8 300 300)"/>`,
    `<path d="M0 420 C 150 330 300 520 600 380 L600 600 L0 600 Z" fill="url(#l)"/><path d="M0 470 C 180 400 330 560 600 450" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2"/>`,
    `<polygon points="300,90 510,470 90,470" fill="none" stroke="url(#l)" stroke-width="3"/><circle cx="300" cy="340" r="80" fill="url(#l)"/>`
  ]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><defs><radialGradient id="g" cx="30%" cy="25%" r="90%"><stop offset="0" stop-color="${a}"/><stop offset="0.55" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></radialGradient><linearGradient id="l" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".4"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/>${shapes[variant % shapes.length]}<text x="40" y="548" font-family="sans-serif" font-size="34" font-weight="700" fill="#fff" fill-opacity=".88">${xml(title)}</text></svg>`
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`
}

function buildLibrary(): { albums: DemoAlbum[]; tracks: LibTrack[]; covers: Map<string, string> } {
  const r = rng(7)
  const albums: DemoAlbum[] = []
  const tracks: LibTrack[] = []
  const covers = new Map<string, string>()
  const used = new Set<string>()
  const now = Date.UTC(2026, 11, 1)
  for (let i = 0; i < 30; i++) {
    let title = ''
    do title = `${WORDS_A[Math.floor(r() * WORDS_A.length)]} ${WORDS_B[Math.floor(r() * WORDS_B.length)]}`
    while (used.has(title))
    used.add(title)
    if (i === 0) title = 'Chrome Weather'
    if (i === 1) title = 'Salt & Static'
    const artist = ARTISTS[i < 3 ? i : Math.floor(r() * ARTISTS.length)]
    const id = `a${i.toString(16).padStart(15, '0')}`
    const colors = PALETTES[i % PALETTES.length]
    const n = 5 + Math.floor(r() * 8)
    const ids: string[] = []
    let duration = 0
    for (let k = 0; k < n; k++) {
      const idx = tracks.length
      const d = 150 + Math.floor(r() * 150)
      duration += d
      const t: LibTrack = {
        id: `t${idx}`,
        path: `demo://${idx}`,
        title: `${SONG_A[Math.floor(r() * SONG_A.length)]} ${SONG_B[Math.floor(r() * SONG_B.length)]}`,
        artist, album: title, albumArtist: artist, trackNo: k + 1, discNo: 1,
        year: 2008 + Math.floor(r() * 18), genre: DEMO_GENRES[i % DEMO_GENRES.length], duration: d, albumId: id,
        mtime: now - Math.floor(r() * 400) * 86400000
      }
      tracks.push(t)
      ids.push(t.id)
    }
    if (i === 0) tracks[0].title = 'Night Drive Protocol'
    albums.push({ id, title, artist, year: tracks[tracks.length - 1].year, trackIds: ids, duration, addedAt: tracks[tracks.length - 1].mtime, colors })
    covers.set(id, coverSvg(title, colors, i))
  }
  return { albums, tracks, covers }
}

const LYRICS: string[] = [
  'Headlights paint the overpass', 'Every sign a little brighter', 'Hold the wheel, let the hours pass',
  'We were never meant to sleep tonight', '', 'Static on the radio', 'Somebody singing out of key',
  'All the cities that we used to know', 'Folding up like paper in the sea', '', 'And if the morning never comes',
  'I would keep this road for you', 'Count the lights like beating drums', 'Every one is passing through', '',
  'Headlights paint the overpass', 'Every sign a little brighter', 'Hold the wheel, let the hours pass'
]

function lyricsFor(duration: number): LyricLine[] {
  const step = (duration - 20) / LYRICS.length
  return LYRICS.map((text, i) => ({ time: 12 + i * step, text }))
}

// ---- the bridge ----

export function createDemoBridge(): Bridge {
  const lib = buildLibrary()
  const byPath = new Map(lib.tracks.map((t) => [t.path, t]))
  const albumById = new Map(lib.albums.map((a) => [a.id, a]))
  const r = rng(11)
  const plays: Record<string, PlayStat> = {}
  for (const t of lib.tracks) {
    if (r() < 0.45) plays[t.path] = { count: 1 + Math.floor(r() * 30), last: Date.now() - Math.floor(r() * 60) * 86400000 }
  }
  let playlists: Playlist[] = [
    { id: 'p1', name: 'Late night drives', paths: lib.tracks.filter((_, i) => i % 7 === 0).map((t) => t.path), createdAt: Date.now(), updatedAt: Date.now() },
    { id: 'p2', name: 'Focus', paths: lib.tracks.filter((_, i) => i % 11 === 3).map((t) => t.path), createdAt: Date.now(), updatedAt: Date.now() }
  ]

  const firstAlbum = lib.albums[0].trackIds.map((id) => lib.tracks.find((t) => t.id === id)!.path)
  let queue: string[] = [...firstAlbum]
  let index = 0
  let position = 0
  let state: EngineStatus['state'] = 'paused'
  let volume = 0.8
  let last = performance.now()
  let spectrumDemand = false
  let lastKey = ''

  const statusListeners = new Set<(s: EngineStatus) => void>()
  const spectrumListeners = new Set<(b: Float32Array) => void>()
  const playsListeners = new Set<(p: Record<string, PlayStat>) => void>()
  const playlistListeners = new Set<(p: Playlist[]) => void>()
  const djStatusListeners = new Set<(s: DjStatus) => void>()
  const bands = new Float32Array(SPECTRUM_BANDS)

  // Fake DJ analysis progress that counts up smoothly in browser preview.
  let djAnalysed = Math.floor(lib.tracks.length * 0.65)
  let djPaused = false
  let djRunning = true
  const djStatus = (): DjStatus => ({
    available: true,
    analysed: djAnalysed,
    total: lib.tracks.length,
    failed: 0,
    running: djRunning && djAnalysed < lib.tracks.length,
    paused: djPaused,
    current: djRunning && !djPaused && djAnalysed < lib.tracks.length ? lib.tracks[djAnalysed]?.path ?? null : null,
    failedFiles: []
  })
  const emitDjStatus = (): void => {
    const st = djStatus()
    djStatusListeners.forEach((l) => l(st))
  }
  setInterval(() => {
    if (!djRunning || djPaused || djAnalysed >= lib.tracks.length) return
    djAnalysed = Math.min(lib.tracks.length, djAnalysed + 3)
    if (djAnalysed >= lib.tracks.length) djRunning = false
    emitDjStatus()
  }, 500)

  const demoPick = (req: DjRequest, newGenreLabel?: string): Promise<DjResult> =>
    new Promise((resolve) => {
      setTimeout(() => {
        const exclude = new Set([...req.exclude, ...req.seed.paths])
        const pool = lib.tracks.filter((t) => !exclude.has(t.path))
        const shuffledPool = [...pool].sort(() => Math.random() - 0.5)
        const chosen = shuffledPool.slice(0, Math.max(0, req.count))
        const seed = newGenreLabel && chosen[0]
          ? { kind: 'genre' as const, paths: [chosen[0].path], label: newGenreLabel }
          : req.seed
        const reasonsPool = [
          ['Same tag: shoegaze', 'Similar sound & texture'],
          ['Related tag scene', 'Very similar sound & energy'],
          ['Shared tags: ambient, electronic', 'Similar era (2018)'],
          ['Same tag: post-punk', 'Similar sound & texture']
        ]
        resolve({
          mode: djAnalysed / Math.max(1, lib.tracks.length) >= 0.2 ? 'full' : 'tags',
          seed,
          picks: chosen.map((t, idx) => ({
            path: t.path,
            score: 0.85 - idx * 0.04,
            reasons: newGenreLabel && idx === 0
              ? [`Switched to ${newGenreLabel}`, 'Matched current energy & sound']
              : reasonsPool[(Number(t.id.slice(1)) + idx) % reasonsPool.length]
          }))
        })
      }, 150)
    })

  const current = (): LibTrack | undefined => byPath.get(queue[index] ?? '')

  function status(): EngineStatus {
    const t = current()
    return {
      state: t ? state : 'stopped',
      index: t ? index : -1,
      path: t?.path ?? null,
      positionSecs: position,
      durationSecs: t?.duration ?? 0,
      volume,
      format: t ? { codec: 'flac', sampleRate: 96000, channels: 2, bitsPerSample: 24 } : null,
      output: { device: 'Demo output', sampleRate: 96000, channels: 2, sampleFormat: 'f32', resampling: false, exclusive: true },
      error: null
    }
  }

  function countPlay(): void {
    const t = current()
    if (!t) return
    const s = plays[t.path] ?? { count: 0, last: 0 }
    plays[t.path] = { count: s.count + 1, last: Date.now() }
    playsListeners.forEach((l) => l({ ...plays }))
  }

  function go(i: number): void {
    index = i
    position = 0
    if (state === 'playing') countPlay()
  }

  function tick(now: number): void {
    const dt = (now - last) / 1000
    last = now
    const t = current()
    if (state === 'playing' && t) {
      position += dt
      if (position >= t.duration) {
        if (index + 1 < queue.length) go(index + 1)
        else { state = 'stopped'; position = 0 }
      }
      const bpm = 90 + (Number(t.id.slice(1)) % 5) * 9
      const beat = (position * bpm) / 60
      const kick = Math.pow(1 - (beat % 1), 6)
      const snare = Math.pow(1 - ((beat + 0.5) % 1), 10) * (Math.floor(beat) % 2)
      for (let i = 0; i < SPECTRUM_BANDS; i++) {
        const f = i / SPECTRUM_BANDS
        const tilt = 0.85 - f * 0.45
        const wobble = 0.12 * Math.sin(position * (2 + i * 0.37) + i) + 0.08 * Math.sin(position * 7.1 + i * 1.7)
        const hit = (f < 0.12 ? kick * 0.45 : 0) + (f > 0.35 && f < 0.6 ? snare * 0.35 : 0)
        bands[i] = Math.max(0, Math.min(1, tilt * 0.62 + wobble + hit))
      }
      if (spectrumDemand) {
        const copy = bands.slice()
        spectrumListeners.forEach((l) => l(copy))
      }
    }
    // While paused, only speak up when something changed.
    const s = status()
    const key = state === 'playing' ? '' : JSON.stringify(s)
    if (state === 'playing' || key !== lastKey) {
      lastKey = key
      statusListeners.forEach((l) => l(s))
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  const info: EngineInfo = { available: true, version: 'demo', loadError: null }
  const snapshot = (): LibrarySnapshot => ({
    folders: ['D:\\Music (demo)'],
    tracks: lib.tracks,
    albums: lib.albums,
    plays: { ...plays },
    playlists,
    scannedAt: Date.now()
  })
  const idle: ScanProgress = { running: false, done: 0, total: 0, current: null }
  const emitPlaylists = (): void => playlistListeners.forEach((l) => l(playlists))

  // Library servers can be added for real (the address is checked), but their
  // music isn't merged into the made-up library.
  let remotes: RemoteStatus[] = []
  const remoteListeners = new Set<(l: RemoteStatus[]) => void>()
  const emitRemotes = (): void => remoteListeners.forEach((l) => l(remotes))

  return {
    demo: true,
    // ?phone in the address previews the phone layout.
    platform: new URLSearchParams(location.search).has('phone') ? 'phone' : 'demo',
    info: async () => info,
    onStatus: (l) => (statusListeners.add(l), () => statusListeners.delete(l)),
    onSpectrum: (l) => (spectrumListeners.add(l), () => spectrumListeners.delete(l)),
    setSpectrumDemand: (on) => { spectrumDemand = on },
    meta: async (path) => {
      const t = byPath.get(path)
      const album = t ? albumById.get(t.albumId) : undefined
      const meta: TrackMeta = {
        path,
        title: t?.title ?? path,
        artist: t?.artist ?? null,
        album: t?.album ?? null,
        albumArtist: t?.albumArtist ?? null,
        year: t?.year ?? null,
        trackNo: t?.trackNo ?? null,
        cover: album ? lib.covers.get(album.id) ?? null : null,
        // Every third song has no lyrics, to show the page without them.
        syncedLyrics: t && (t.trackNo ?? 1) % 3 !== 2 ? lyricsFor(t.duration) : null,
        plainLyrics: null
      }
      return meta
    },
    openAudio: async () => firstAlbum,
    setQueue: (p, start) => { queue = p.length ? p : firstAlbum; index = Math.min(start, queue.length - 1); position = 0 },
    setUpcoming: (p) => { queue = [...queue.slice(0, index + 1), ...p] },
    play: () => { if (state !== 'playing') { state = 'playing'; countPlay() } },
    pause: () => { state = 'paused' },
    toggle: () => { if (state === 'playing') state = 'paused'; else { state = 'playing'; countPlay() } },
    stop: () => { state = 'stopped'; position = 0 },
    next: () => go(Math.min(queue.length - 1, index + 1)),
    previous: () => { if (position > 3) position = 0; else go(Math.max(0, index - 1)) },
    jump: (i) => { state = 'playing'; go(i) },
    seek: (s) => { position = Math.max(0, Math.min(current()?.duration ?? 0, s)) },
    setVolume: (v) => { volume = v },
    library: {
      get: async () => snapshot(),
      progress: async () => idle,
      addFolder: async () => false,
      removeFolder: async () => {},
      rescan: async () => {},
      onChanged: () => () => {},
      onProgress: () => () => {},
      onPlays: (l) => (playsListeners.add(l), () => playsListeners.delete(l)),
      onPlaylists: (l) => (playlistListeners.add(l), () => playlistListeners.delete(l)),
      coverUrl: (albumId) => lib.covers.get(albumId) ?? '',
      trackCoverUrl: (trackId) => {
        const t = lib.tracks.find((x) => x.id === trackId)
        return t ? lib.covers.get(t.albumId) ?? '' : ''
      },
      remotes: {
        list: async () => remotes,
        add: async (url, key) => {
          const clean = cleanUrl(url)
          const info = await probeServer(clean, key)
          const st: RemoteStatus = {
            id: info.id, name: info.name, url: clean, online: true, tracks: info.tracks,
            analysed: info.analysed, scanning: info.scan.running, error: null
          }
          remotes = [...remotes.filter((r) => r.id !== st.id), st]
          emitRemotes()
          return st
        },
        remove: async (id) => {
          remotes = remotes.filter((r) => r.id !== id)
          emitRemotes()
        },
        onChanged: (l) => (remoteListeners.add(l), () => remoteListeners.delete(l))
      }
    },
    playlists: {
      create: async (name, paths = []) => {
        const p: Playlist = { id: `p${Date.now()}`, name: name || 'New playlist', paths, createdAt: Date.now(), updatedAt: Date.now() }
        playlists = [...playlists, p]
        emitPlaylists()
        return p
      },
      rename: async (id, name) => { playlists = playlists.map((p) => (p.id === id ? { ...p, name } : p)); emitPlaylists() },
      setPaths: async (id, paths) => { playlists = playlists.map((p) => (p.id === id ? { ...p, paths } : p)); emitPlaylists() },
      add: async (id, paths) => {
        playlists = playlists.map((p) => (p.id === id ? { ...p, paths: [...p.paths, ...paths.filter((x) => !p.paths.includes(x))] } : p))
        emitPlaylists()
      },
      remove: async (id) => { playlists = playlists.filter((p) => p.id !== id); emitPlaylists() }
    },
    dj: {
      genreMap: async () => lib.tracks.map(t => ({ path: t.path, albumId: t.albumId, tags: parseTags(t.genre), sound: null })),
      recommend: (req) => demoPick(req),
      changeGenre: (req) => {
        const labels = ['Shoegaze', 'Post-Punk', 'Ambient', 'Synthwave', 'Trip Hop', 'Alternative Metal']
        const next = labels[Math.floor(Math.random() * labels.length)]
        return demoPick(req, next)
      },
      randomSeed: async () => {
        const t = lib.tracks[Math.floor(Math.random() * lib.tracks.length)]
        return t?.path ?? null
      },
      recordPlay: () => {},
      status: async () => djStatus(),
      analyse: async (force = false) => {
        if (force) djAnalysed = 0
        djPaused = false
        djRunning = djAnalysed < lib.tracks.length
        emitDjStatus()
      },
      pauseAnalysis: () => { djPaused = true; emitDjStatus() },
      resumeAnalysis: () => { djPaused = false; emitDjStatus() },
      onStatus: (l) => (djStatusListeners.add(l), () => djStatusListeners.delete(l))
    }
  }
}

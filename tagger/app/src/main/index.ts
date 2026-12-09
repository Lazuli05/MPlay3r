import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol } from 'electron'
import {
  DEFAULT_SETTINGS,
  type ApplyScope,
  type FolderPlan,
  type MatchProgress,
  type SongCandidate,
  type TaggerSettings
} from '@shared/types'
import { CoverStore } from './covers'
import { loadTaggerEngine, type LoadedEngine, type NativeTaggingRecord } from './engine'
import { LookupService } from './lookup'
import {
  applyAlbumCandidate,
  applySongCandidate,
  matchFolderPlan,
  scannedFolderToPlan,
  summariseAndRename
} from './planner'
import { WriteQueue } from './queue'
import {
  hydrateFolderFromTaggingDb,
  resolveRootDir,
  saveMatchToTaggingDb
} from './taggingStore'

let loaded: LoadedEngine
let covers: CoverStore
let lookup: LookupService | null = null
let writeQueue: WriteQueue
let mainWindow: BrowserWindow | null = null
let activeAbort: AbortController | null = null
let settings: TaggerSettings = { ...DEFAULT_SETTINGS }

if (process.env['MUQ_TAGGER_DATA_DIR']) {
  app.setPath('userData', process.env['MUQ_TAGGER_DATA_DIR'])
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'tagger-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

Menu.setApplicationMenu(null)

function settingsPath(): string {
  return join(app.getPath('userData'), 'tagger-settings.json')
}

function backupRoot(): string {
  return join(app.getPath('userData'), 'backups')
}

function detectDefaultMusicDb(): string {
  const candidates = [
    join(app.getPath('music'), 'music.db'),
    join(app.getPath('documents'), 'muqdj-neon', 'music.db')
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return ''
}

function loadSettings(): TaggerSettings {
  const base: TaggerSettings = { ...DEFAULT_SETTINGS, musicDbPath: detectDefaultMusicDb() }
  try {
    const p = settingsPath()
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf-8')) as Partial<TaggerSettings>
      return { ...base, ...parsed, musicDbPath: parsed.musicDbPath || base.musicDbPath }
    }
  } catch {
    /* ignore */
  }
  return base
}

function saveSettings(next: TaggerSettings): void {
  settings = { ...next }
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf-8')
  } catch {
    /* ignore */
  }
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function mimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.mp3': return 'audio/mpeg'
    case '.flac': return 'audio/flac'
    case '.m4a':
    case '.mp4': return 'audio/mp4'
    case '.ogg': return 'audio/ogg'
    case '.opus': return 'audio/opus'
    case '.wav': return 'audio/wav'
    case '.aiff':
    case '.aif': return 'audio/aiff'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.png': return 'image/png'
    case '.webp': return 'image/webp'
    default: return 'application/octet-stream'
  }
}

function registerMediaProtocol(): void {
  protocol.handle('tagger-media', async (request) => {
    const u = new URL(request.url)
    const kind = u.hostname // 'cover' | 'staged' | 'audio' | 'file'

    if (kind === 'staged') {
      const id = u.searchParams.get('id') || ''
      const found = covers.resolveFile(id)
      if (!found) return new Response('Not found', { status: 404 })
      const stat = statSync(found.filePath)
      const stream = createReadStream(found.filePath)
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': found.mime,
          'Content-Length': String(stat.size),
          'Cache-Control': 'public, max-age=31536000, immutable'
        }
      })
    }

    const filePath = u.searchParams.get('path') || ''
    if (!filePath || !existsSync(filePath)) {
      return new Response('Not found', { status: 404 })
    }

    if (kind === 'cover' && loaded.native) {
      const cov = loaded.native.extractCover(filePath)
      if (!cov) return new Response('No cover', { status: 404 })
      return new Response(new Uint8Array(cov.data), {
        status: 200,
        headers: { 'Content-Type': cov.mime, 'Cache-Control': 'no-cache' }
      })
    }

    if (kind === 'audio' || kind === 'file') {
      const stat = statSync(filePath)
      const mime = mimeForExt(extname(filePath))
      const range = request.headers.get('range')
      if (range && kind === 'audio') {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range)
        if (m) {
          const start = Number(m[1])
          const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1
          const stream = createReadStream(filePath, { start, end })
          return new Response(Readable.toWeb(stream) as ReadableStream, {
            status: 206,
            headers: {
              'Content-Type': mime,
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(end - start + 1)
            }
          })
        }
      }
      const stream = createReadStream(filePath)
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(stat.size)
        }
      })
    }

    return new Response('Unsupported', { status: 400 })
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1020,
    minHeight: 640,
    show: false,
    backgroundColor: '#07090e',
    title: 'MuQ Tagger',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  ipcMain.handle('tagger:engine-info', () => loaded.info)
  ipcMain.handle('tagger:get-settings', () => settings)
  ipcMain.handle('tagger:save-settings', (_e, next: TaggerSettings) => {
    saveSettings(next)
    return settings
  })

  ipcMain.handle('tagger:pick-folders', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Select music folders to tag',
      properties: ['openDirectory', 'multiSelections']
    }
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('tagger:pick-files', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Select audio files',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'flac', 'm4a', 'mp4', 'ogg', 'opus', 'wav', 'aiff', 'wv'] }]
    }
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('tagger:pick-image', async () => {
    if (!loaded.native) return null
    const opts: Electron.OpenDialogOptions = {
      title: 'Choose cover art image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
    }
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    const raw = readFileSync(res.filePaths[0])
    const origDim = loaded.native.probeImageDimensions(raw)
    const norm = loaded.native.normalizeCoverBytes(raw, true)
    if (!norm) return null
    return covers.put(norm.data, norm.mime, norm.width, norm.height, 'Custom File', {
      existingFullResPath: res.filePaths[0],
      origWidth: origDim?.width ?? norm.width,
      origHeight: origDim?.height ?? norm.height
    })
  })

  ipcMain.handle('tagger:pick-db', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Locate MuQ DJ music.db',
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db'] }]
    }
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    return res.canceled ? null : res.filePaths[0]
  })

  ipcMain.handle('tagger:detect-library', () => {
    if (!loaded.native) return [app.getPath('music')]
    const roots = settings.musicDbPath ? loaded.native.detectDbLibraryRoots(settings.musicDbPath) : []
    return roots.length ? roots : [app.getPath('music')]
  })

  ipcMain.handle('tagger:scan', async (_e, paths: string[]) => {
    if (!loaded.native) throw new Error(loaded.info.loadError || 'Rust engine unavailable')
    send('tagger:progress', {
      active: true,
      done: 0,
      total: 1,
      folder: '',
      message: 'Discovering audio files…'
    } satisfies MatchProgress)
    await new Promise((r) => setImmediate(r))

    const discovered = loaded.native.discoverFolders(paths)
    const totalTracks = discovered.reduce((sum, d) => sum + d.files.length, 0)
    if (totalTracks === 0) {
      send('tagger:progress', { active: false, done: 0, total: 0, folder: '', message: '' } satisfies MatchProgress)
      return []
    }

    // Load <rootDir>/tagging.db once per root directory encountered
    const dbCache = new Map<string, Record<string, NativeTaggingRecord>>()
    const getRootRecords = (rootDir: string): Record<string, NativeTaggingRecord> => {
      const key = rootDir.toLowerCase()
      let cached = dbCache.get(key)
      if (!cached && loaded.native) {
        try {
          cached = loaded.native.loadTaggingDb(rootDir)
        } catch {
          cached = {}
        }
        dbCache.set(key, cached)
      }
      return cached || {}
    }

    const plans: FolderPlan[] = []
    let scannedTracks = 0
    const batchSize = 6
    try {
      for (let i = 0; i < discovered.length; i += batchSize) {
        const slice = discovered.slice(i, i + batchSize)
        const pct = Math.min(99, Math.round((scannedTracks / totalTracks) * 100))
        send('tagger:progress', {
          active: true,
          done: scannedTracks,
          total: totalTracks,
          folder: slice[0]?.folder ?? '',
          message: `Scanning ${pct}% · ${scannedTracks.toLocaleString()} / ${totalTracks.toLocaleString()} tracks`
        } satisfies MatchProgress)
        await new Promise((r) => setImmediate(r))

        const batchScanned = loaded.native.scanFolderEntries(slice)
        for (const sf of batchScanned) {
          const rootDir = resolveRootDir(sf.folder, paths)
          const plan = scannedFolderToPlan(loaded.native, sf, settings, lookup ?? undefined, rootDir)
          hydrateFolderFromTaggingDb(loaded.native, plan, getRootRecords(rootDir), settings, covers)
          plans.push(plan)
          scannedTracks += sf.tracks.length
        }
      }
      send('tagger:progress', {
        active: true,
        done: totalTracks,
        total: totalTracks,
        folder: '',
        message: `Scanned 100% · ${totalTracks.toLocaleString()} tracks`
      } satisfies MatchProgress)
    } finally {
      send('tagger:progress', { active: false, done: totalTracks, total: totalTracks, folder: '', message: '' } satisfies MatchProgress)
    }
    return plans
  })

  ipcMain.handle('tagger:recompute-renames', (_e, fp: FolderPlan) => {
    if (!loaded.native) return fp
    summariseAndRename(loaded.native, fp, settings)
    return fp
  })

  ipcMain.handle('tagger:recompute-renames-batch', (_e, folders: FolderPlan[]) => {
    if (!loaded.native) return folders
    for (const fp of folders) {
      summariseAndRename(loaded.native, fp, settings)
    }
    return folders
  })

  ipcMain.handle('tagger:match-folders', async (_e, folders: FolderPlan[], forceDeep = false) => {
    if (!loaded.native || !lookup) throw new Error('Rust engine unavailable')
    activeAbort?.abort()
    const ac = new AbortController()
    activeAbort = ac

    const updated: FolderPlan[] = []
    const total = folders.length
    let done = 0
    let skippedCount = 0
    const emit = (folder: string, message: string): void => {
      const prog: MatchProgress = { active: true, done, total, folder, message }
      send('tagger:progress', prog)
    }

    try {
      for (const fp of folders) {
        if (ac.signal.aborted) break
        emit(fp.folderName, `${forceDeep ? 'Deep matching' : 'Matching'} ${fp.folderName} (${done + 1}/${total})…`)
        const res = await matchFolderPlan(
          loaded.native,
          lookup,
          fp,
          settings,
          (msg) => emit(fp.folderName, msg),
          ac.signal,
          forceDeep
        )
        if (res.note === 'Up to date (tagging.db)') {
          skippedCount++
        } else {
          saveMatchToTaggingDb(loaded.native, res)
        }
        done++
        updated.push(res)
        send('tagger:folder-updated', res)
        emit(fp.folderName, `Finished ${fp.folderName} (${done}/${total})`)
      }
    } catch (err) {
      if (!ac.signal.aborted) throw err
    } finally {
      send('tagger:progress', { active: false, done, total, folder: '', message: '' } satisfies MatchProgress)
      if (activeAbort === ac) activeAbort = null
    }
    return { updated, skippedCount }
  })

  ipcMain.handle('tagger:cancel-match', () => {
    activeAbort?.abort()
    activeAbort = null
  })

  ipcMain.handle('tagger:clear-tagging-db', (_e, roots: string[]) => {
    if (!loaded.native) return 0
    const uniq = Array.from(new Set(roots.filter(Boolean)))
    for (const r of uniq) {
      loaded.native.clearTaggingDb(r)
    }
    return uniq.length
  })

  ipcMain.handle('tagger:search-albums', async (_e, artist: string, album: string, trackCount: number) => {
    if (!lookup) return []
    return lookup.searchAlbumCandidates(artist, album, trackCount, settings)
  })

  ipcMain.handle('tagger:use-album-candidate', async (_e, fp: FolderPlan, candidateId: string, forceOverwrite: boolean) => {
    if (!loaded.native || !lookup) return fp
    const full = await lookup.resolveAlbumCandidate(candidateId, settings)
    if (!full) throw new Error('Could not load release tracklist from source')
    const updated = await applyAlbumCandidate(loaded.native, lookup, fp, full, settings, forceOverwrite)
    saveMatchToTaggingDb(loaded.native, updated)
    return updated
  })

  ipcMain.handle(
    'tagger:search-songs',
    async (_e, title: string, artist: string, album: string, duration: number) => {
      if (!lookup) return []
      return lookup.searchSongCandidates(title, artist, album, duration, settings, true)
    }
  )

  ipcMain.handle(
    'tagger:use-song-candidate',
    async (_e, fp: FolderPlan, trackIndex: number, song: SongCandidate, forceOverwrite: boolean) => {
      if (!loaded.native || !lookup) return fp
      const updated = await applySongCandidate(loaded.native, lookup, fp, trackIndex, song, settings, forceOverwrite)
      saveMatchToTaggingDb(loaded.native, updated)
      return updated
    }
  )

  ipcMain.handle(
    'tagger:search-covers',
    async (
      _e,
      artist: string,
      album: string,
      releaseId: string,
      releaseGroupId: string,
      localCoverPath: string | null,
      trackTitle?: string
    ) => {
      if (!lookup) return []
      return lookup.searchCoverCandidates(artist, album, releaseId, releaseGroupId, localCoverPath, trackTitle || '')
    }
  )

  ipcMain.handle('tagger:search-lyrics', async (_e, title: string, artist: string) => {
    if (!lookup) return []
    return lookup.searchLyricsCandidates(title, artist)
  })

  ipcMain.handle('tagger:read-lrc', (_e, lrcPath: string) => {
    try {
      return lrcPath && existsSync(lrcPath) ? readFileSync(lrcPath, 'utf-8') : ''
    } catch {
      return ''
    }
  })

  // Non-blocking background write queue endpoints
  ipcMain.handle('tagger:enqueue-apply', (_e, fp: FolderPlan, scope: ApplyScope, onlyTrackPaths?: string[]) => {
    return writeQueue.enqueue(fp, scope, settings, onlyTrackPaths)
  })

  ipcMain.handle('tagger:enqueue-global', (_e, folders: FolderPlan[], scope: ApplyScope) => {
    return writeQueue.enqueueBatch(folders, scope, settings)
  })

  ipcMain.handle('tagger:queue-state', () => writeQueue.getState())
  ipcMain.handle('tagger:cancel-queue', () => writeQueue.cancelPending())
  ipcMain.handle('tagger:clear-queue-history', () => {
    writeQueue.clearHistory()
    return true
  })

  ipcMain.handle('tagger:list-backups', () => {
    if (!loaded.native) return []
    return loaded.native.listBackupSessions(backupRoot())
  })

  ipcMain.handle('tagger:rollback-backup', (_e, sessionId: string) => {
    if (!loaded.native) throw new Error('Rust engine unavailable')
    return loaded.native.rollbackBackupSession(
      backupRoot(),
      sessionId,
      settings.syncMusicDb && settings.musicDbPath ? settings.musicDbPath : undefined
    )
  })

  ipcMain.handle('tagger:delete-backup', (_e, sessionId: string) => {
    if (!loaded.native) throw new Error('Rust engine unavailable')
    loaded.native.deleteBackupSession(backupRoot(), sessionId)
    return true
  })

  ipcMain.handle('tagger:delete-all-backups', () => {
    if (!loaded.native) throw new Error('Rust engine unavailable')
    return loaded.native.deleteAllBackupSessions(backupRoot())
  })
}

app.whenReady().then(() => {
  settings = loadSettings()
  covers = new CoverStore(join(app.getPath('userData'), 'cover-cache'))
  loaded = loadTaggerEngine()
  if (loaded.native) {
    lookup = new LookupService(loaded.native, covers, join(app.getPath('userData'), 'lyrics-misses.json'))
  }
  writeQueue = new WriteQueue(
    () => loaded.native,
    () => lookup,
    covers,
    backupRoot,
    (state) => send('tagger:queue-update', state),
    (ev) => send('tagger:job-complete', ev)
  )
  registerMediaProtocol()
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

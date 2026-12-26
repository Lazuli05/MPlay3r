import { cpSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { AUDIO_EXTENSIONS } from '@shared/library'
import type { HandoffState } from '@shared/handoff'
import { idFor } from '@shared/group'
import { isEngineCommand, loadEngine, type Engine } from './engine'
import { readTrackMeta } from './meta'
import { Library } from './library'
import { registerOnline } from './online'
import { handleCovers, registerCoverScheme } from './covers'
import { setThumbar } from './thumbar'
import { DjService } from './dj'
import { Remotes } from './remotes'
import { WebHost } from './webHost'

let engine: Engine
let library: Library
let remotes: Remotes
const streamPaths = new Map<string, string>()
let dj: DjService | null = null
let mainWindow: BrowserWindow | null = null
let webHost: WebHost | null = null
let pendingAppHandoff: HandoffState | null = null
let liveQueue: string[] = []
let liveSource: string[] = []
const openedPaths = new Set<string>()
const rpcHandlers = new Map<string, (...args: unknown[]) => unknown>()
let statusTimer: NodeJS.Timeout | null = null
let spectrumTimer: NodeJS.Timeout | null = null

if (process.env['MUQ_DATA_DIR']) app.setPath('userData', process.env['MUQ_DATA_DIR'])
else carryOverOldData()

function carryOverOldData(): void {
  const data = app.getPath('userData')
  const old = join(app.getPath('appData'), 'MuQ Player')
  if (existsSync(join(data, 'library')) || !existsSync(old)) return
  try {
    cpSync(old, data, { recursive: true })
  } catch (err) {
    console.error('could not copy MuQ Player data', err)
  }
}

registerCoverScheme()

if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

function createWindow(): void {
  const devIcon = join(app.getAppPath(), 'build', 'icon.png')
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: '#0d0f14',
    title: 'MPlay3r',
    icon: !app.isPackaged && existsSync(devIcon) ? devIcon : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    updateThumbar(true)
    dj?.onWindowReady()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    spectrumDemand = false
    syncSpectrum()
  })
  const revisit = (): void => {
    if (statusTimer) runStatusLoop(true)
  }
  mainWindow.on('show', revisit).on('hide', revisit).on('minimize', revisit).on('restore', revisit)
  mainWindow.webContents.on('did-start-loading', () => {
    spectrumDemand = false
    syncSpectrum()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const appOrigin = devUrl ? new URL(devUrl).origin : null
  const appFileHref = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const isAllowedUrl = (url: string): boolean => {
    if (appOrigin) {
      try {
        return new URL(url).origin === appOrigin
      } catch {
        return false
      }
    }
    return url === appFileHref || url.startsWith(appFileHref + '?') || url.startsWith(appFileHref + '#')
  }
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault()
  })
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })

  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function send(channel: string, value: unknown): void {
  const win = mainWindow
  if (win && !win.isDestroyed()) win.webContents.send(channel, value)
  if (webHost?.hasClients) webHost.broadcast(channel, value)
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  rpcHandlers.set(channel, fn)
  ipcMain.handle(channel, (_event, ...args) => fn(...args))
}

function currentStatus(): ReturnType<Engine['status']> {
  const status = engine.status()
  if (status.path) status.path = streamPaths.get(status.path) ?? status.path
  return status
}

let thumbPlaying: boolean | null = null
function updateThumbar(force = false, state?: string): void {
  const win = mainWindow
  if (!win || win.isDestroyed() || !win.isVisible()) return
  const playing = (state ?? engine.status().state) === 'playing'
  if (!force && playing === thumbPlaying) return
  thumbPlaying = playing
  setThumbar(win, playing, {
    previous: () => engine.previous(),
    toggle: () => engine.toggle(),
    next: () => engine.next()
  })
}

let spectrumDemand = false
let lastState = 'stopped'
let lastKey = ''
let lastSent = 0
let lastPath: string | null = null

function windowVisible(): boolean {
  const win = mainWindow
  return !!(win && !win.isDestroyed() && !win.isMinimized() && win.isVisible())
}

function statusKey(s: ReturnType<Engine['status']>): string {
  const pos = s.state === 'playing' ? '' : s.positionSecs
  return `${s.state}|${s.index}|${s.path}|${pos}|${s.durationSecs}|${s.volume}|${s.error}|${JSON.stringify(s.format)}|${JSON.stringify(s.output)}`
}

function tickSpectrum(): void {
  const bands = engine.spectrum()
  if (spectrumDemand && windowVisible()) mainWindow!.webContents.send('engine:spectrum', bands)
  if (webHost?.hasClients) webHost.broadcast('engine:spectrum', bands)
}

function syncSpectrum(): void {
  const want = lastState === 'playing' && ((spectrumDemand && windowVisible()) || !!webHost?.hasClients)
  if (want && !spectrumTimer) spectrumTimer = setInterval(tickSpectrum, 30)
  else if (!want && spectrumTimer) {
    clearInterval(spectrumTimer)
    spectrumTimer = null
  }
}

function pushStatus(force = false): void {
  const status = currentStatus()
  if (status.path !== lastPath) {
    lastPath = status.path
    if (status.path && status.state === 'playing') library.recordPlay(status.path)
  }
  lastState = status.state
  const visible = windowVisible()
  const web = !!webHost?.hasClients
  remotes.setActive(visible || web)
  const key = statusKey(status)
  const now = Date.now()
  const interval = status.state !== 'playing' ? 995 : visible ? 95 : web ? 245 : 1995
  if (force || key !== lastKey || now - lastSent >= interval) {
    lastKey = key
    lastSent = now
    send('engine:status', status)
  }
  updateThumbar(false, status.state)
  syncSpectrum()
}

function runStatusLoop(force = false): void {
  if (statusTimer) clearTimeout(statusTimer)
  try {
    pushStatus(force)
  } catch (err) {
    console.error('status push failed', err)
  }
  const playing = lastState === 'playing'
  const delay = playing ? (windowVisible() || webHost?.hasClients ? 100 : 500) : 400
  statusTimer = setTimeout(() => runStatusLoop(), delay)
}

function playable(path: string): string {
  const url = remotes.playable(path)
  if (url !== path) streamPaths.set(url, path)
  return url
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)

async function pickPaths(options: Electron.OpenDialogOptions): Promise<string[]> {
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
  return result.canceled ? [] : result.filePaths
}

function adoptQueue(handoff: HandoffState | null): void {
  if (handoff?.queue?.length) liveQueue = [...handoff.queue]
  if (handoff?.source?.length) liveSource = [...handoff.source]
}

function registerIpc(): void {
  handle('engine:info', () => engine.info)
  handle('engine:status', currentStatus)
  handle('engine:command', (name: unknown, args: unknown) => {
    if (!isEngineCommand(name)) throw new Error(`Unknown engine command: ${String(name)}`)
    const list = Array.isArray(args) ? [...args] : []
    const paths = (name === 'setQueue' || name === 'setUpcoming') && isStringArray(list[0]) ? list[0] : null
    if (paths) {
      if (name === 'setQueue') {
        liveQueue = [...paths]
        liveSource = [...paths]
      } else {
        liveQueue = [...liveQueue.slice(0, engine.status().index + 1), ...paths]
      }
      list[0] = paths.map(playable)
    }
    ;(engine[name] as (...a: unknown[]) => void)(...list)
    if (paths) dj?.prioritise(paths)
    runStatusLoop(true)
  })
  handle('engine:spectrum-demand', (on: unknown) => {
    spectrumDemand = on === true
    syncSpectrum()
  })

  handle('library:meta', (path: unknown) => {
    if (!isString(path) || path.length === 0) throw new Error('library:meta needs a file path')
    if (remotes.for(path)) return remotes.meta(path, library.track(idFor(path)) ?? {})
    if (!library.hasPath(path) && !openedPaths.has(path) && !liveQueue.includes(path)) {
      throw new Error('Unknown track path')
    }
    return readTrackMeta(path)
  })
  handle('library:get', () => library.snapshot())
  handle('library:progress', () => library.scanProgress())
  handle('library:add-folder', async () => {
    const folders = await pickPaths({ title: 'Add a music folder', properties: ['openDirectory', 'multiSelections'] })
    for (const folder of folders) void library.addFolder(folder)
    return folders.length > 0
  })
  handle('library:remove-folder', (folder: unknown) => {
    if (isString(folder)) return library.removeFolder(folder)
  })
  handle('library:rescan', () => {
    void library.scan()
    void Promise.all(remotes.all().map((r) => r.rescan())).then(() => remotes.refresh())
  })
  handle('remotes:list', () => remotes.list())
  handle('remotes:add', (url: unknown, key: unknown) => {
    if (!isString(url)) throw new Error('Enter the server address')
    return remotes.add(url, isString(key) ? key : '')
  })
  handle('remotes:remove', (id: unknown) => {
    if (isString(id)) return remotes.remove(id)
  })

  handle('playlists:create', (name: unknown, paths: unknown) =>
    library.createPlaylist(isString(name) ? name : 'New playlist', isStringArray(paths) ? paths : [])
  )
  handle('playlists:rename', (id: unknown, name: unknown) => {
    if (isString(id) && isString(name)) library.updatePlaylist(id, { name })
  })
  handle('playlists:set-paths', (id: unknown, paths: unknown) => {
    if (isString(id) && isStringArray(paths)) library.updatePlaylist(id, { paths })
  })
  handle('playlists:add', (id: unknown, paths: unknown) => {
    if (isString(id) && isStringArray(paths)) library.addToPlaylist(id, paths)
  })
  handle('playlists:delete', (id: unknown) => {
    if (isString(id)) library.deletePlaylist(id)
  })

  handle('dialog:open-audio', async () => {
    const files = await pickPaths({
      title: 'Open audio files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Audio', extensions: AUDIO_EXTENSIONS },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    for (const p of files) openedPaths.add(p)
    return files
  })

  ipcMain.handle('host:open-in-browser', async (_event, handoff: HandoffState | null) => {
    if (!webHost) return
    adoptQueue(handoff)
    const url = await webHost.start(handoff)
    await shell.openExternal(url)
    mainWindow?.close()
  })

  ipcMain.handle('host:take-handoff', () => {
    const h = pendingAppHandoff
    pendingAppHandoff = null
    return h
  })
}

app.whenReady().then(async () => {
  const data = app.getPath('userData')
  library = new Library(join(data, 'library'))
  await library.load(app.getPath('music'))
  for (const event of ['changed', 'progress', 'plays', 'playlists']) library.on(event, (value) => send(`library:${event}`, value))
  remotes = new Remotes(join(data, 'library'))
  await remotes.load()
  const getCover = handleCovers(library, join(data, 'covers'), (path, size) => remotes.cover(path, size))

  engine = loadEngine()
  dj = new DjService(data, library, send)
  await dj.init()
  webHost = new WebHost({
    rendererDir: join(__dirname, '../renderer'),
    devUrl: process.env['ELECTRON_RENDERER_URL'],
    rpc: async (method, args) => {
      const fn = rpcHandlers.get(method)
      if (!fn) throw new Error(`Unknown RPC method: ${method}`)
      return await fn(...args)
    },
    getCover,
    getInitialStatus: currentStatus,
    getLiveQueue: () => ({ queue: liveQueue, source: liveSource }),
    onOpenApp: (handoff) => {
      pendingAppHandoff = handoff
      adoptQueue(handoff)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show()
        mainWindow.focus()
      } else {
        createWindow()
      }
    },
    onAllTabsClosed: () => {
      if (!mainWindow || mainWindow.isDestroyed()) app.quit()
    }
  })
  remotes.on('status', (list) => send('remotes:changed', list))
  remotes.on('tracks', () => {
    library.setRemote(remotes.all().map((r) => ({ scope: r.scope, tracks: r.tracks })))
    void remotes.features().then((f) => dj?.setRemoteFeatures(f))
  })
  remotes.start()
  registerIpc()
  registerOnline(library, send)
  dj.registerIpc(handle)
  createWindow()
  runStatusLoop(true)
  library.startWatching()
  void library.scan()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (webHost?.isActive) return
  if (process.platform !== 'darwin') app.quit()
})

let flushed = false
app.on('before-quit', (event) => {
  webHost?.stop()
  dj?.shutdown()
  if (flushed || !library) return
  event.preventDefault()
  flushed = true
  void library.flush().finally(() => app.quit())
})

app.on('will-quit', () => {
  webHost?.stop()
  if (statusTimer) clearTimeout(statusTimer)
  if (spectrumTimer) clearInterval(spectrumTimer)
  library?.close()
  remotes?.stop()
  engine?.shutdown()
})

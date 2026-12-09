import { cpSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import { AUDIO_EXTENSIONS } from '@shared/library'
import { isEngineCommand, loadEngine, type Engine } from './engine'
import { readTrackMeta } from './meta'
import { Library } from './library'
import { handleCovers, registerCoverScheme } from './covers'
import { setThumbar } from './thumbar'
import { DjService } from './dj'

let engine: Engine
let library: Library
let dj: DjService | null = null
let mainWindow: BrowserWindow | null = null
let statusTimer: NodeJS.Timeout | null = null
let spectrumTimer: NodeJS.Timeout | null = null

// MUQ_DATA_DIR keeps the library and settings somewhere else (testing).
if (process.env['MUQ_DATA_DIR']) app.setPath('userData', process.env['MUQ_DATA_DIR'])
else carryOverOldData()

// The app was called MuQ Player before 1.1.0: on the first run as MPlay3r,
// copy the old library and settings across so nothing is lost.
function carryOverOldData(): void {
  const data = app.getPath('userData')
  const old = join(app.getPath('appData'), 'MuQ Player')
  // Electron makes the data folder itself before this runs, so look for the
  // library inside it rather than for the folder.
  if (existsSync(join(data, 'library')) || !existsSync(old)) return
  try {
    cpSync(old, data, { recursive: true })
  } catch (err) {
    console.error('could not copy MuQ Player data', err)
  }
}

registerCoverScheme()

// No File/Edit/View menu bar: the app has its own controls.
Menu.setApplicationMenu(null)

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: '#0d0f14',
    title: 'MPlay3r',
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
  mainWindow.on('closed', () => { mainWindow = null })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function send(channel: string, value: unknown): void {
  const win = mainWindow
  if (win && !win.isDestroyed()) win.webContents.send(channel, value)
}

let thumbPlaying: boolean | null = null
/** Taskbar thumbnail buttons; redrawn only when playing starts or stops. */
function updateThumbar(force = false): void {
  const win = mainWindow
  if (!win || win.isDestroyed() || !win.isVisible()) return
  const playing = engine.status().state === 'playing'
  if (!force && playing === thumbPlaying) return
  thumbPlaying = playing
  setThumbar(win, playing, {
    previous: () => engine.previous(),
    toggle: () => engine.toggle(),
    next: () => engine.next()
  })
}

/** Push engine state to the UI: status ~30 times a second, spectrum ~60. */
function startPushing(): void {
  let lastPath: string | null = null
  statusTimer = setInterval(() => {
    const status = engine.status()
    // Count a play when a track becomes the one being heard.
    if (status.path !== lastPath) {
      lastPath = status.path
      if (status.path && status.state === 'playing') library.recordPlay(status.path)
    }
    send('engine:status', status)
    updateThumbar()
  }, 33)
  spectrumTimer = setInterval(() => {
    const win = mainWindow
    if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return
    if (engine.status().state !== 'playing') return
    win.webContents.send('engine:spectrum', engine.spectrum())
  }, 16)
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)

function registerIpc(): void {
  ipcMain.handle('engine:info', () => engine.info)
  ipcMain.handle('engine:status', () => engine.status())
  ipcMain.handle('engine:command', (_event, name: unknown, args: unknown) => {
    if (!isEngineCommand(name)) throw new Error(`Unknown engine command: ${String(name)}`)
    const list = Array.isArray(args) ? args : []
    ;(engine[name] as (...a: unknown[]) => void)(...list)
    if ((name === 'setQueue' || name === 'setUpcoming') && isStringArray(list[0])) {
      dj?.prioritise(list[0])
    }
  })

  ipcMain.handle('library:meta', (_event, path: unknown) => {
    if (!isString(path) || path.length === 0) throw new Error('library:meta needs a file path')
    return readTrackMeta(path)
  })
  ipcMain.handle('library:get', () => library.snapshot())
  ipcMain.handle('library:progress', () => library.scanProgress())
  ipcMain.handle('library:add-folder', async () => {
    const options: Electron.OpenDialogOptions = { title: 'Add a music folder', properties: ['openDirectory', 'multiSelections'] }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    if (result.canceled) return false
    for (const folder of result.filePaths) void library.addFolder(folder)
    return true
  })
  ipcMain.handle('library:remove-folder', (_event, folder: unknown) => {
    if (isString(folder)) return library.removeFolder(folder)
  })
  ipcMain.handle('library:rescan', () => void library.scan())

  ipcMain.handle('playlists:create', (_event, name: unknown, paths: unknown) =>
    library.createPlaylist(isString(name) ? name : 'New playlist', isStringArray(paths) ? paths : [])
  )
  ipcMain.handle('playlists:rename', (_event, id: unknown, name: unknown) => {
    if (isString(id) && isString(name)) library.updatePlaylist(id, { name })
  })
  ipcMain.handle('playlists:set-paths', (_event, id: unknown, paths: unknown) => {
    if (isString(id) && isStringArray(paths)) library.updatePlaylist(id, { paths })
  })
  ipcMain.handle('playlists:add', (_event, id: unknown, paths: unknown) => {
    if (isString(id) && isStringArray(paths)) library.addToPlaylist(id, paths)
  })
  ipcMain.handle('playlists:delete', (_event, id: unknown) => {
    if (isString(id)) library.deletePlaylist(id)
  })

  ipcMain.handle('dialog:open-audio', async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Open audio files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Audio', extensions: AUDIO_EXTENSIONS },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })
}

app.whenReady().then(async () => {
  const data = app.getPath('userData')
  library = new Library(join(data, 'library'))
  await library.load(app.getPath('music'))
  library.on('changed', (snap) => send('library:changed', snap))
  library.on('progress', (p) => send('library:progress', p))
  library.on('plays', (plays) => send('library:plays', plays))
  library.on('playlists', (lists) => send('library:playlists', lists))
  handleCovers(library, join(data, 'covers'))

  engine = loadEngine()
  dj = new DjService(data, library, send)
  await dj.init()
  registerIpc()
  dj.registerIpc()
  createWindow()
  startPushing()
  // Pick up anything added, changed or deleted since last time, and watch source folders live.
  library.startWatching()
  void library.scan()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let flushed = false
app.on('before-quit', (event) => {
  dj?.shutdown()
  if (flushed || !library) return
  event.preventDefault()
  flushed = true
  void library.flush().finally(() => app.quit())
})

app.on('will-quit', () => {
  if (statusTimer) clearInterval(statusTimer)
  if (spectrumTimer) clearInterval(spectrumTimer)
  library?.close()
  engine?.shutdown()
})

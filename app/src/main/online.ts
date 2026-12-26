import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { app, ipcMain, net } from 'electron'
import type { Library } from './library'
import { cleanProgress, type DownloadProgress, type SharingStatus } from '@shared/online'

let connection: Promise<Socket> | undefined
let sequence = 0
const pending = new Map<number, {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  progress?: (value: unknown) => void
}>()

function connect(): Promise<Socket> {
  if (connection) return connection
  connection = new Promise((resolve, reject) => {
    const token = randomBytes(16).toString('hex')
    const server = createServer()
    const timer = setTimeout(() => fail(new Error('Tagger did not start in time.')), 30000)
    function fail(error: Error): void {
      clearTimeout(timer)
      server.close()
      connection = undefined
      reject(error)
    }
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const windows = process.platform === 'win32'
      const dir = join(app.getAppPath(), '..', 'tagger')
      const exe = app.isPackaged
        ? join(process.resourcesPath, windows ? 'MPlay3r-Tagger.exe' : 'MPlay3r-Tagger')
        : join(dir, '.venv', windows ? 'Scripts/python.exe' : 'bin/python')
      const args = app.isPackaged ? [] : [join(dir, 'launcher.py')]
      const child = spawn(exe, [...args, '--player-port', String((server.address() as AddressInfo).port)], {
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, MUQ_DATA_DIR: app.getPath('userData'), MPLAY3R_PLAYER_TOKEN: token }
      })
      const stopped = (): void => fail(new Error('Could not start the Tagger worker.'))
      child.once('error', stopped)
      child.once('exit', stopped)
      server.on('connection', (socket) => {
        const lines = createInterface({ input: socket })
        socket.on('error', () => socket.destroy())
        lines.once('line', (line) => {
          if (line !== token) return socket.destroy()
          clearTimeout(timer)
          server.close()
          child.off('exit', stopped)
          child.unref()
          socket.once('close', () => {
            connection = undefined
            for (const request of pending.values()) request.reject(new Error('Tagger disconnected. Please retry.'))
            pending.clear()
          })
          lines.on('line', (line) => {
            try {
              const { id, result, error, progress } = JSON.parse(line)
              const request = pending.get(id)
              if (progress !== undefined) {
                request?.progress?.(progress)
                return
              }
              pending.delete(id)
              if (error) request?.reject(new Error(error))
              else request?.resolve(result)
            } catch {
              socket.destroy()
            }
          })
          resolve(socket)
        })
      })
    })
  })
  return connection
}

async function call(method: string, value: unknown, index?: unknown, progress?: (value: unknown) => void): Promise<unknown> {
  const socket = await connect()
  const id = ++sequence
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress })
    socket.write(JSON.stringify({ id, method, value, index }) + '\n')
  })
}

async function request(method: string, value: unknown, index?: unknown, progress?: (value: unknown) => void): Promise<unknown> {
  if (!net.isOnline()) throw new Error('You’re offline. Reconnect to search and download music.')
  if (typeof value !== 'string' || !value.trim() || value.length > 300) throw new Error('Invalid search or release')
  if (index != null && !Number.isSafeInteger(index)) throw new Error('Invalid track')
  return call(method, value, index, progress)
}

function registerSharing(library: Library, send: (channel: string, value: unknown) => void): void {
  let timer: NodeJS.Timeout | undefined
  let shared = ''
  const share = async (): Promise<void> => {
    const folders = timer ? library.snapshot().folders : []
    shared = folders.join('\n')
    if (!folders.length && !connection) return
    const status: SharingStatus = await call('share', folders).then(
      (text) => ({ ok: true, text: String(text) }),
      (error: Error) => ({ ok: false, text: error.message })
    )
    send('online:sharing', status)
  }
  ipcMain.handle('online:share', (_, on) => {
    clearInterval(timer)
    timer = on === true ? setInterval(share, 10 * 60_000) : undefined
    return share()
  })
  library.on('changed', ({ folders }: { folders: string[] }) => {
    if (timer && folders.join('\n') !== shared) void share()
  })
}

export function registerOnline(library: Library, send: (channel: string, value: unknown) => void): void {
  registerSharing(library, send)
  ipcMain.handle('online:search', (_, query) => request('search', query))
  ipcMain.handle('online:tracks', (_, id) => request('tracks', id))
  ipcMain.handle('online:download', async (event, id, index, token) => {
    const previous = { ...library.snapshot().plays }
    let last: DownloadProgress | undefined
    const report = (value: unknown): void => {
      const progress = cleanProgress(value)
      if (!progress || typeof token !== 'string' || event.sender.isDestroyed()) return
      last = progress
      event.sender.send('online:progress', token, progress)
    }
    const { folder, moved } = await request('download', id, index, report) as { folder: string; moved: Record<string, string> }
    if (typeof folder !== 'string' || !folder) throw new Error('Missing Tagger library folder')
    if (last) report({ ...last, phase: 'adding', tracks: last.tracks.map(t => ({ ...t, state: 'tagged', pct: 100 })) })
    library.relocateTracks(moved, previous)
    await library.addFolder(folder)
  })
  app.once('will-quit', () => { void connection?.then(socket => socket.end(), () => {}) })
}

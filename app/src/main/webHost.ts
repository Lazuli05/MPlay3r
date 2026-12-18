// Local loopback HTTP + SSE server for "Open in browser" mode.
// Serves the built renderer UI on 127.0.0.1, bridges all RPC methods and
// real-time status/spectrum events to the browser tab, hands control back to
// Electron on "Open app", and shuts down the backend when the last tab closes.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import type { HandoffState } from '@shared/handoff'

const PREFERRED_PORT = 41357
/** How long to wait for the browser tab to open before giving up. */
const INITIAL_CONNECT_MS = 25_000
/** Grace window after the last tab disconnects (lets F5 reloads reconnect). */
const CLOSE_GRACE_MS = 2_500
const BEACON_GRACE_MS = 1_500

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm'
}

export interface WebHostOptions {
  rendererDir: string
  devUrl?: string
  rpc: (method: string, args: unknown[]) => Promise<unknown>
  getCover: (kind: 'album' | 'track', id: string, size: number) => Promise<Buffer | null>
  getInitialStatus: () => unknown
  getLiveQueue: () => { queue: string[]; source: string[] }
  onOpenApp: (handoff: HandoffState | null) => void
  onAllTabsClosed: () => void
}

export class WebHost {
  private server: Server | null = null
  private port = 0
  private token = ''
  private clients = new Set<ServerResponse>()
  private shutdownTimer: NodeJS.Timeout | null = null
  private handoff: HandoffState | null = null
  private active = false

  constructor(private readonly opts: WebHostOptions) {}

  get isActive(): boolean {
    return this.active
  }

  get hasClients(): boolean {
    return this.clients.size > 0
  }

  /** Starts the local HTTP server and returns the URL to open in the browser. */
  async start(handoff: HandoffState | null): Promise<string> {
    this.handoff = handoff
    this.active = true
    this.clearShutdownTimer()

    if (!this.server) {
      this.token = randomBytes(16).toString('hex')
      this.server = createServer((req, res) => {
        void this.handleRequest(req, res).catch((err) => {
          console.warn('[web-host] request error', err)
          if (!res.headersSent) {
            res.writeHead(500, { 'content-type': 'text/plain' })
            res.end('Internal error')
          }
        })
      })
      const port = await listenLocal(this.server, PREFERRED_PORT)
      this.port = port
      this.scheduleShutdown(INITIAL_CONNECT_MS)
      return `http://127.0.0.1:${port}/`
    }

    const addr = this.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : this.port || PREFERRED_PORT
    this.port = port
    this.scheduleShutdown(INITIAL_CONNECT_MS)
    return `http://127.0.0.1:${port}/`
  }

  /** Stops the HTTP server and closes all open SSE streams. */
  stop(): void {
    this.active = false
    this.clearShutdownTimer()
    for (const res of this.clients) {
      try { res.end() } catch { /* ignore */ }
    }
    this.clients.clear()
    if (this.server) {
      try { this.server.close() } catch { /* ignore */ }
      this.server = null
    }
  }

  /** Pushes an event to all connected browser tabs over SSE. */
  broadcast(channel: string, data: unknown): void {
    if (this.clients.size === 0) return
    const payload =
      data instanceof Float32Array
        ? JSON.stringify(Array.from(data, (v) => Math.round(v * 1000) / 1000))
        : JSON.stringify(data)
    const msg = `event: ${channel}\ndata: ${payload}\n\n`
    for (const res of [...this.clients]) {
      try {
        res.write(msg)
      } catch {
        this.clients.delete(res)
      }
    }
  }

  private clearShutdownTimer(): void {
    if (this.shutdownTimer) {
      clearTimeout(this.shutdownTimer)
      this.shutdownTimer = null
    }
  }

  private scheduleShutdown(ms: number): void {
    if (!this.active) return
    this.clearShutdownTimer()
    this.shutdownTimer = setTimeout(() => {
      this.shutdownTimer = null
      if (this.active && this.clients.size === 0) {
        this.stop()
        this.opts.onAllTabsClosed()
      }
    }, ms)
  }

  /** Rejects DNS-rebinding Host headers and cross-origin browser requests. */
  private isAllowedOrigin(req: IncomingMessage): boolean {
    const expectedHost = `127.0.0.1:${this.port}`
    const host = (req.headers.host ?? '').toLowerCase()
    if (host !== expectedHost) return false
    const origin = req.headers.origin
    if (origin !== undefined && origin.toLowerCase() !== `http://${expectedHost}`) return false
    return true
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    if (!this.token) return false
    const header = req.headers['x-muq-token']
    if (typeof header === 'string' && safeEqual(header, this.token)) return true
    const qp = url.searchParams.get('t') ?? url.searchParams.get('token')
    if (qp !== null && safeEqual(qp, this.token)) return true
    return false
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isAllowedOrigin(req)) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`)
    const pathname = url.pathname

    // ---- SSE event stream ----
    if (req.method === 'GET' && pathname === '/api/events') {
      if (!this.authorized(req, url)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      })
      res.write(': connected\n\n')
      this.clients.add(res)
      this.clearShutdownTimer()
      // Send current engine status immediately so the UI renders on frame 0.
      const initial = this.opts.getInitialStatus()
      res.write(`event: engine:status\ndata: ${JSON.stringify(initial)}\n\n`)

      req.on('close', () => {
        this.clients.delete(res)
        if (this.active && this.clients.size === 0) {
          this.scheduleShutdown(CLOSE_GRACE_MS)
        }
      })
      return
    }

    // ---- Tab closed beacon ----
    if (req.method === 'POST' && pathname === '/api/tab-closed') {
      if (!this.authorized(req, url)) {
        res.writeHead(403)
        res.end()
        return
      }
      res.writeHead(204)
      res.end()
      if (this.active && this.clients.size === 0) {
        this.scheduleShutdown(BEACON_GRACE_MS)
      }
      return
    }

    // ---- Switch back to Electron app ----
    if (req.method === 'POST' && pathname === '/api/open-app') {
      if (!this.authorized(req, url)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      const body = await readJsonBody<HandoffState | null>(req, null)
      this.active = false
      this.clearShutdownTimer()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      // Close the web server right after flushing the response and reopen the app.
      setTimeout(() => {
        this.stop()
        this.opts.onOpenApp(body)
      }, 60)
      return
    }

    // ---- RPC bridge ----
    if (req.method === 'POST' && pathname === '/api/rpc') {
      if (!this.authorized(req, url)) {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Forbidden' }))
        return
      }
      const body = await readJsonBody<{ method?: string; args?: unknown[] }>(req, {})
      if (!body.method || typeof body.method !== 'string') {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Missing method' }))
        return
      }
      try {
        const result = await this.opts.rpc(body.method, Array.isArray(body.args) ? body.args : [])
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, result: result === undefined ? null : result }))
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: message }))
      }
      return
    }

    // ---- Cover art (album & per-track) ----
    const coverMatch = /^\/cover\/(album|track)\/([0-9a-f]{16})$/.exec(pathname)
    if (req.method === 'GET' && coverMatch) {
      if (!this.authorized(req, url)) {
        res.writeHead(403)
        res.end()
        return
      }
      const kind = coverMatch[1] as 'album' | 'track'
      const id = coverMatch[2]
      const size = Number(url.searchParams.get('s') ?? 320)
      const data = await this.opts.getCover(kind, id, size)
      if (!data) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(200, {
        'content-type': 'image/jpeg',
        'cache-control': 'max-age=31536000'
      })
      res.end(data)
      return
    }

    // ---- Static renderer UI ----
    if (req.method === 'GET' || req.method === 'HEAD') {
      await this.serveUi(pathname, url.search, res)
      return
    }

    res.writeHead(404)
    res.end('Not found')
  }

  private injectMeta(html: string): string {
    const live = this.opts.getLiveQueue()
    const payload: HandoffState = {
      ...(this.handoff ?? { queue: [], source: [] }),
      queue: live.queue.length > 0 ? live.queue : (this.handoff?.queue ?? []),
      source: live.source.length > 0 ? live.source : (this.handoff?.source ?? [])
    }
    // Consume the one-shot storage handoff so an F5 reload keeps the browser's
    // own localStorage changes while still inheriting the live queue.
    this.handoff = null
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
    const tags = `<meta name="muq-host" content="${this.token}" /><meta name="muq-handoff" content="${encoded}" />`
    // In dev mode Vite serves inline module scripts; relax CSP only when proxying devUrl.
    let out = html
    if (this.opts.devUrl) {
      out = out.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i, '')
    }
    return out.replace('</head>', `    ${tags}\n  </head>`)
  }

  private async serveUi(pathname: string, search: string, res: ServerResponse): Promise<void> {
    if (this.opts.devUrl) {
      const upstream = new URL(pathname + search, this.opts.devUrl)
      const r = await fetch(upstream)
      const ct = r.headers.get('content-type') ?? 'application/octet-stream'
      if (pathname === '/' || pathname === '/index.html') {
        const text = this.injectMeta(await r.text())
        res.writeHead(r.status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(text)
        return
      }
      const buf = Buffer.from(await r.arrayBuffer())
      res.writeHead(r.status, { 'content-type': ct })
      res.end(buf)
      return
    }

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
    if (rel.includes('\0')) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }
    const full = resolve(this.opts.rendererDir, rel)
    const root = resolve(this.opts.rendererDir)
    if (full !== root && !full.startsWith(root + sep)) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }
    try {
      const buf = await readFile(full)
      const ext = extname(full).toLowerCase()
      if (rel === 'index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(this.injectMeta(buf.toString('utf8')))
        return
      }
      res.writeHead(200, {
        'content-type': MIME[ext] ?? 'application/octet-stream',
        'cache-control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
      })
      res.end(buf)
    } catch {
      // Fallback to index.html for unknown paths.
      try {
        const html = await readFile(join(this.opts.rendererDir, 'index.html'), 'utf8')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(this.injectMeta(html))
      } catch {
        res.writeHead(404)
        res.end('Not found')
      }
    }
  }
}

function listenLocal(server: Server, preferredPort: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const onError = (err: NodeJS.ErrnoException): void => {
      if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
        server.off('error', onError)
        listenLocal(server, 0).then(resolvePort, reject)
        return
      }
      reject(err)
    }
    server.once('error', onError)
    server.listen(preferredPort, '127.0.0.1', () => {
      server.off('error', onError)
      const addr = server.address()
      resolvePort(typeof addr === 'object' && addr ? addr.port : preferredPort)
    })
  })
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

async function readJsonBody<T>(req: IncomingMessage, fallback: T): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += b.length
    if (total > 4 * 1024 * 1024) break
    chunks.push(b)
  }
  if (chunks.length === 0) return fallback
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
  } catch {
    return fallback
  }
}

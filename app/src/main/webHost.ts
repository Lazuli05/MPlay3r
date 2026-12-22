import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import type { HandoffState } from '@shared/handoff'
import type { ReadCover } from './covers'

const PREFERRED_PORT = 41357
const INITIAL_CONNECT_MS = 25_000
const CLOSE_GRACE_MS = 2_500
const BEACON_GRACE_MS = 1_500

const JSON_TYPE = { 'content-type': 'application/json' }
const HTML_TYPE = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }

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
  getCover: ReadCover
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
  private shutdownTimer: NodeJS.Timeout | undefined
  private handoff: HandoffState | null = null
  private active = false

  constructor(private readonly opts: WebHostOptions) {}

  get isActive(): boolean {
    return this.active
  }

  get hasClients(): boolean {
    return this.clients.size > 0
  }

  async start(handoff: HandoffState | null): Promise<string> {
    this.handoff = handoff
    this.active = true
    if (!this.server) {
      this.token = randomBytes(16).toString('hex')
      this.server = createServer((req, res) => {
        void this.handleRequest(req, res).catch((err) => {
          console.warn('[web-host] request error', err)
          if (!res.headersSent) reply(res, 500, 'Internal error', { 'content-type': 'text/plain' })
        })
      })
      this.port = await listenLocal(this.server, PREFERRED_PORT)
    }
    this.scheduleShutdown(INITIAL_CONNECT_MS)
    return `http://127.0.0.1:${this.port}/`
  }

  stop(): void {
    this.active = false
    clearTimeout(this.shutdownTimer)
    for (const res of this.clients) {
      try { res.end() } catch { }
    }
    this.clients.clear()
    this.server?.close()
    this.server = null
  }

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

  private scheduleShutdown(ms: number): void {
    if (!this.active || this.clients.size > 0) return
    clearTimeout(this.shutdownTimer)
    this.shutdownTimer = setTimeout(() => {
      if (this.active && this.clients.size === 0) {
        this.stop()
        this.opts.onAllTabsClosed()
      }
    }, ms)
  }

  private isAllowedOrigin({ headers }: IncomingMessage): boolean {
    const host = `127.0.0.1:${this.port}`
    return headers.host?.toLowerCase() === host &&
      (headers.origin === undefined || headers.origin.toLowerCase() === `http://${host}`)
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    const given = [req.headers['x-muq-token'], url.searchParams.get('t') ?? url.searchParams.get('token')]
    return !!this.token && given.some((t) => typeof t === 'string' && safeEqual(t, this.token))
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isAllowedOrigin(req)) return reply(res, 403, 'Forbidden')
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`)
    const { pathname } = url
    const route = `${req.method} ${pathname}`
    const cover = req.method === 'GET' && /^\/cover\/(album|track)\/([0-9a-f]{16})$/.exec(pathname)
    const api = ['GET /api/events', 'POST /api/tab-closed', 'POST /api/open-app', 'POST /api/rpc'].includes(route)
    if ((cover || api) && !this.authorized(req, url)) return reply(res, 403, 'Forbidden')

    if (cover) {
      const data = await this.opts.getCover(cover[1], cover[2], Number(url.searchParams.get('s') ?? 320))
      return data
        ? reply(res, 200, data, { 'content-type': 'image/jpeg', 'cache-control': 'max-age=31536000' })
        : reply(res, 404)
    }

    switch (route) {
      case 'GET /api/events':
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no'
        })
        res.write(': connected\n\n')
        this.clients.add(res)
        clearTimeout(this.shutdownTimer)
        res.write(`event: engine:status\ndata: ${JSON.stringify(this.opts.getInitialStatus())}\n\n`)
        req.on('close', () => {
          this.clients.delete(res)
          this.scheduleShutdown(CLOSE_GRACE_MS)
        })
        return
      case 'POST /api/tab-closed':
        reply(res, 204)
        return this.scheduleShutdown(BEACON_GRACE_MS)
      case 'POST /api/open-app': {
        const body = await readJsonBody<HandoffState | null>(req, null)
        this.active = false
        clearTimeout(this.shutdownTimer)
        reply(res, 200, JSON.stringify({ ok: true }), JSON_TYPE)
        setTimeout(() => {
          this.stop()
          this.opts.onOpenApp(body)
        }, 60)
        return
      }
      case 'POST /api/rpc': {
        const body = await readJsonBody<{ method?: string; args?: unknown[] }>(req, {})
        if (!body.method || typeof body.method !== 'string') {
          return reply(res, 400, JSON.stringify({ ok: false, error: 'Missing method' }), JSON_TYPE)
        }
        try {
          const result = await this.opts.rpc(body.method, Array.isArray(body.args) ? body.args : [])
          return reply(res, 200, JSON.stringify({ ok: true, result: result ?? null }), JSON_TYPE)
        } catch (err) {
          return reply(res, 500, JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }), JSON_TYPE)
        }
      }
    }
    if (req.method === 'GET' || req.method === 'HEAD') return this.serveUi(pathname, url.search, res)
    reply(res, 404, 'Not found')
  }

  private injectMeta(html: string): string {
    const live = this.opts.getLiveQueue()
    const payload: HandoffState = {
      ...(this.handoff ?? { queue: [], source: [] }),
      queue: live.queue.length > 0 ? live.queue : (this.handoff?.queue ?? []),
      source: live.source.length > 0 ? live.source : (this.handoff?.source ?? [])
    }
    this.handoff = null
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
    const tags = `<meta name="muq-host" content="${this.token}" /><meta name="muq-handoff" content="${encoded}" />`
    const out = this.opts.devUrl ? html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i, '') : html
    return out.replace('</head>', `    ${tags}\n  </head>`)
  }

  private async serveUi(pathname: string, search: string, res: ServerResponse): Promise<void> {
    if (this.opts.devUrl) {
      const r = await fetch(new URL(pathname + search, this.opts.devUrl))
      if (pathname === '/' || pathname === '/index.html') return reply(res, r.status, this.injectMeta(await r.text()), HTML_TYPE)
      return reply(res, r.status, Buffer.from(await r.arrayBuffer()), {
        'content-type': r.headers.get('content-type') ?? 'application/octet-stream'
      })
    }

    const root = resolve(this.opts.rendererDir)
    const rel = pathname.replace(/^\/+/, '') || 'index.html'
    const full = resolve(root, rel)
    if (rel.includes('\0') || (full !== root && !full.startsWith(root + sep))) return reply(res, 403, 'Forbidden')
    const data = rel === 'index.html' ? null : await readFile(full).catch(() => null)
    if (data) {
      return reply(res, 200, data, {
        'content-type': MIME[extname(full).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
      })
    }
    const html = await readFile(join(root, 'index.html'), 'utf8').catch(() => null)
    return html === null ? reply(res, 404, 'Not found') : reply(res, 200, this.injectMeta(html), HTML_TYPE)
  }
}

function reply(res: ServerResponse, status: number, body?: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, headers)
  res.end(body)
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

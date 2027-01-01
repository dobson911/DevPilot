import type { HostMemoryCheck } from './host-memory.js'
import { randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { Duplex } from 'node:stream'
import type { FastifyRequest } from 'fastify'
import type { PreviewConnector } from './project-runtime.js'
import { extname } from 'node:path'
import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { readProjectBytes } from './project-files.js'

const assetTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json'], ['.txt', 'text/plain; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'], ['.wasm', 'application/wasm'],
])
const sessionLifetime = 30 * 60 * 1000
const token = () => randomBytes(32).toString('base64url')
type ProjectParams = { Params: { id: string } }

export async function registerPreviews(app: FastifyInstance, options: {
  origin?: string
  appOrigin: string
  directory: string | ((id: string) => string)
  checkHostMemory?: HostMemoryCheck
  projectExists(id: string): boolean
  deployment?: { active(projectId: string): string | undefined; isActive(releaseId: string): boolean; directory: string }
  startService?: (id: string, command: [string, ...string[]], port: number, signal: AbortSignal, connect: (value: PreviewConnector) => void) => Promise<void | { exitCode: number; timedOut: boolean }>
  port?: number
  host?: string
}) {
  const { origin, appOrigin, directory, projectExists, port = 8081 } = options
  const directoryFor = typeof directory === 'string' ? () => directory : directory
  const previews = new Map<string, { folder: string; session: string; expires: number; deployment?: boolean }>()
  type Service = { id: string; port: number; stop: AbortController; connect?: PreviewConnector }
  let service: Service | undefined
  const serviceErrors = new Map<string, string>()
  const tickets = new Map<string, { id: string; expires: number }>()
  const isActive = (id: string) => (previews.get(id)?.expires ?? 0) > Date.now()

  app.get<ProjectParams>('/api/projects/:id/preview', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    return { available: Boolean(origin), active: isActive(id), dynamicAvailable: Boolean(options.startService), error: serviceErrors.get(id) }
  })
  if (!origin) return

  const parsed = new URL(origin)
  if (parsed.origin !== origin || origin === appOrigin ||
      (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1'))) {
    throw new Error('Die Vorschau benötigt einen eigenen HTTPS-Origin oder einen lokalen Loopback-Origin.')
  }

  app.post<ProjectParams>('/api/projects/:id/preview', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if (isActive(id)) return { available: true, active: true }
    for (const [key, preview] of previews) if (preview.expires <= Date.now()) previews.delete(key)
    if (previews.size >= 8) return reply.code(429).send({ message: 'Es sind zu viele Vorschauen aktiv.' })

    for (const folder of ['dist', 'public']) {
      try {
        await readProjectBytes(directoryFor(id), id, `${folder}/index.html`, 1024 * 1024)
        serviceErrors.delete(id)
        previews.set(id, { folder, session: token(), expires: Date.now() + sessionLifetime })
        return { available: true, active: true }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          return reply.code(422).send({ message: 'Die HTML-Startdatei ist nicht lesbar.' })
        }
      }
    }
    return reply.code(422).send({ message: 'Lege eine index.html unter dist/ oder public/ ab.' })
  })

  app.post<{ Params: { id: string }; Body: { command: [string, ...string[]]; port: number } }>(
    '/api/projects/:id/preview/service', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['command', 'port'], properties: {
        command: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 300 } },
        port: { type: 'integer', minimum: 1024, maximum: 65535 },
      } } },
    }, async (request, reply) => {
      const { id } = request.params
      if (!projectExists(id) || !options.startService) return reply.code(404).send({ message: 'Dynamische Vorschau nicht verfügbar.' })
      if (service) return reply.code(409).send({ message: 'Es läuft bereits eine dynamische Vorschau.' })
      const { command, port: targetPort } = request.body
      if (command.some(item => item.includes('\0'))) return reply.code(400).send({ message: 'Ungültiges Kommando.' })
      const memoryBlock = options.checkHostMemory?.()
      if (memoryBlock) return reply.code(503).send(memoryBlock)
      const stop = new AbortController()
      const current: Service = { id, port: targetPort, stop }
      serviceErrors.delete(id)
      service = current
      previews.set(id, { folder: '', session: token(), expires: Date.now() + sessionLifetime })
      void options.startService(id, command, targetPort, stop.signal, connect => { current.connect = connect }).then(result => {
        if (stop.signal.aborted) return
        const reason = result?.timedOut ? 'Zeitlimit erreicht'
          : result ? 'Exit-Code ' + result.exitCode : 'Prozess beendet'
        serviceErrors.set(id, 'Die dynamische Vorschau wurde beendet (' + reason + '). Prüfe das Startkommando und starte sie erneut.')
      }).catch(() => {
        if (!stop.signal.aborted) {
          serviceErrors.set(id, 'Die dynamische Vorschau konnte nicht gestartet werden. Prüfe das Startkommando und versuche es erneut.')
          request.log.warn('Dynamic preview stopped')
        }
      }).finally(() => {
        if (service === current) {
          previews.delete(id)
          service = undefined
        }
      })
      return reply.code(202).send({ available: true, active: true, dynamicAvailable: true })
    },
  )

  app.delete<ProjectParams>('/api/projects/:id/preview', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if (service?.id === id) service.stop.abort()
    serviceErrors.delete(id)
    previews.delete(id)
    for (const [key, ticket] of tickets) if (ticket.id === id) tickets.delete(key)
    return { available: true, active: false, dynamicAvailable: Boolean(options.startService) }
  })

  app.post<ProjectParams>('/api/projects/:id/preview/ticket', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id) || !isActive(id)) return reply.code(404).send({ message: 'Vorschau nicht aktiv.' })
    for (const [key, ticket] of tickets) if (ticket.expires <= Date.now() || ticket.id === id) tickets.delete(key)
    const secret = token()
    tickets.set(secret, { id, expires: Date.now() + 60_000 })
    return { action: `${origin}/open/${id}`, ticket: secret }
  })

  app.post<ProjectParams>('/api/projects/:id/deployment/ticket', async (request, reply) => {
    const id = options.deployment?.active(request.params.id)
    if (!id) return reply.code(404).send({ message: 'Keine aktive Testversion.' })
    for (const [key, ticket] of tickets) if (ticket.expires <= Date.now() || ticket.id === id) tickets.delete(key)
    const secret = token()
    const previous = previews.get(id)
    if (!previous || !isActive(id)) previews.set(id, { folder: '', session: token(),
      expires: Date.now() + sessionLifetime, deployment: true })
    tickets.set(secret, { id, expires: Date.now() + 60000 })
    return { action: `${origin}/open/${id}`, ticket: secret }
  })

  const preview = Fastify({ bodyLimit: 512 * 1024, exposeHeadRoutes: false })
  preview.removeContentTypeParser(['application/json', 'text/plain'])
  preview.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body))
  preview.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' },
    (_request, body, done) => done(null, new URLSearchParams(String(body))))
  preview.addHook('onRequest', async (request, reply) => {
    if (request.headers.host !== parsed.host) return reply.code(403).send()
    reply.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'; base-uri 'self'",
    })
  })

  preview.post<{ Params: { id: string }; Body: URLSearchParams }>('/open/:id', async (request, reply) => {
    const { id } = request.params
    if (request.headers.origin !== appOrigin) return reply.code(403).send()
    const secret = request.body instanceof URLSearchParams ? request.body.get('ticket') ?? '' : ''
    const ticket = tickets.get(secret)
    const access = previews.get(id)
    if (!ticket || ticket.id !== id || ticket.expires <= Date.now() || !access || !isActive(id)
      || (access.deployment && !options.deployment?.isActive(id))) {
      return reply.code(403).send()
    }
    tickets.delete(secret)
    const secure = parsed.protocol === 'https:' ? '; Secure' : ''
    return reply.header('Set-Cookie',
      `devpilot-preview=${access.session}; Path=/p/${id}/; HttpOnly; SameSite=Lax; Max-Age=1800${secure}`,
    ).redirect(`/p/${id}/`, 303)
  })

  function authenticated(request: Pick<FastifyRequest, 'headers'>, id: string) {
    const access = previews.get(id)
    const session = request.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith('devpilot-preview='))?.slice('devpilot-preview='.length)
    return Boolean(access && isActive(id) && session === access.session && (access.deployment ? options.deployment?.isActive(id) : projectExists(id)))
  }

  let activeTunnels = 0

  function bridge(connected: PreviewConnector, targetPort: number) {
    if (activeTunnels >= 8) throw new Error('Zu viele Vorschauverbindungen.')
    const child = connected(targetPort)
    activeTunnels++
    child.once('close', () => activeTunnels--)
    const input = child.stdin
    const output = child.stdout
    if (!input || !output) throw new Error('Vorschautunnel nicht verfügbar.')
    child.stderr?.resume()
    const stream = Object.assign(Duplex.from({ writable: input, readable: output }), {
      setTimeout() { return this },
    })
    child.once('error', error => stream.destroy(error))
    stream.once('close', () => child.kill())
    child.once('close', () => stream.destroy())
    return stream
  }

  function servicePath(url: string, id: string) {
    return url.slice(('/p/' + id).length) || '/'
  }

  preview.server.on('upgrade', (request, socket, head) => {
    const match = /^\/p\/([a-f0-9-]+)\//u.exec(request.url ?? '')
    const id = match?.[1]
    if (!id || request.headers.host !== parsed.host || request.headers.origin !== origin
      || !authenticated(request, id) || service?.id !== id || !service.connect
      || request.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.destroy()
      return
    }
    let tunnel: Duplex
    try { tunnel = bridge(service.connect, service.port) }
    catch { socket.destroy(); return }
    const headers = ['GET ' + servicePath(request.url ?? '/', id) + ' HTTP/1.1',
      'Host: 127.0.0.1:' + service.port, 'Connection: Upgrade', 'Upgrade: websocket']
    for (const key of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) {
      const value = request.headers[key]
      if (typeof value === 'string') headers.push(key + ': ' + value)
    }
    tunnel.write(headers.join('\r\n') + '\r\n\r\n')
    if (head.length) tunnel.write(head)
    const stop = () => { tunnel.destroy(); socket.destroy() }
    const signal = service.stop.signal
    signal.addEventListener('abort', stop, { once: true })
    tunnel.on('error', stop).on('close', stop)
    socket.on('error', stop).once('close', () => {
      signal.removeEventListener('abort', stop)
      tunnel.destroy()
    })
    socket.pipe(tunnel).pipe(socket)
  })

  preview.route<{ Params: { id: string; '*': string } }>({
    method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], url: '/p/:id/*',
    async handler(request, reply) {
    const { id } = request.params
    const access = previews.get(id)
    if (!access || !authenticated(request, id)) return reply.code(403).send()
    if (service?.id === id && !access.folder) {
      const connect = service.connect
      const targetPort = service.port
      if (!connect) return reply.code(503).send('Die Projektvorschau startet.')
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.origin !== origin) return reply.code(403).send()
      try {
        const upstream = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
          const out = httpRequest({ hostname: '127.0.0.1', port: targetPort, path: servicePath(request.url, id),
            method: request.method, createConnection: () => bridge(connect, targetPort),
            headers: { ...(request.headers['content-type'] ? { 'content-type': request.headers['content-type'] } : {}) },
          }, resolve)
          const timer = setTimeout(() => out.destroy(new Error('Preview timeout')), 8000)
          out.once('response', () => clearTimeout(timer))
          out.once('close', () => clearTimeout(timer))
          out.once('error', reject)
          out.end(Buffer.isBuffer(request.body) ? request.body : undefined)
        })
        const type = upstream.headers['content-type']
        if (type) reply.type(type)
        const location = upstream.headers.location
        if (location?.startsWith('/') && !location.startsWith('//')) reply.header('Location', '/p/' + id + location)
        return reply.code(upstream.statusCode ?? 502).send(upstream)
      } catch {
        return reply.code(502).send('Der Projektdienst ist noch nicht erreichbar.')
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply.code(405).send()
    const path = request.params['*'] || 'index.html'
    const type = assetTypes.get(extname(path).toLowerCase())
    if (!type || path.split('/').some(part => part.startsWith('.'))) return reply.code(404).send()
    try {
      const data = await readProjectBytes(access.deployment ? options.deployment!.directory : directoryFor(id), id,
        access.deployment ? path : `${access.folder}/${path}`, 8 * 1024 * 1024)
      return reply.type(type).send(data)
    } catch {
      return reply.code(404).send()
    }
    },
  })

  await preview.listen({ port, host: options.host ?? '127.0.0.1' })
  app.addHook('preClose', async () => { service?.stop.abort() })
  app.addHook('onClose', async () => preview.close())
}

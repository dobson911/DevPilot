import { randomBytes } from 'node:crypto'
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
  projectExists(id: string): boolean
  port?: number
  host?: string
}) {
  const { origin, appOrigin, directory, projectExists, port = 8081 } = options
  const directoryFor = typeof directory === 'string' ? () => directory : directory
  const previews = new Map<string, { folder: string; session: string; expires: number }>()
  const tickets = new Map<string, { id: string; expires: number }>()
  const isActive = (id: string) => (previews.get(id)?.expires ?? 0) > Date.now()

  app.get<ProjectParams>('/api/projects/:id/preview', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    return { available: Boolean(origin), active: isActive(id) }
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

  app.delete<ProjectParams>('/api/projects/:id/preview', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    previews.delete(id)
    for (const [key, ticket] of tickets) if (ticket.id === id) tickets.delete(key)
    return { available: true, active: false }
  })

  app.post<ProjectParams>('/api/projects/:id/preview/ticket', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id) || !isActive(id)) return reply.code(404).send({ message: 'Vorschau nicht aktiv.' })
    for (const [key, ticket] of tickets) if (ticket.expires <= Date.now() || ticket.id === id) tickets.delete(key)
    const secret = token()
    tickets.set(secret, { id, expires: Date.now() + 60_000 })
    return { action: `${origin}/open/${id}`, ticket: secret }
  })

  const preview = Fastify({ bodyLimit: 1024 })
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
    if (!ticket || ticket.id !== id || ticket.expires <= Date.now() || !access || !isActive(id)) {
      return reply.code(403).send()
    }
    tickets.delete(secret)
    const secure = parsed.protocol === 'https:' ? '; Secure' : ''
    return reply.header('Set-Cookie',
      `devpilot-preview=${access.session}; Path=/p/${id}/; HttpOnly; SameSite=Lax; Max-Age=1800${secure}`,
    ).redirect(`/p/${id}/`, 303)
  })

  preview.get<{ Params: { id: string; '*': string } }>('/p/:id/*', async (request, reply) => {
    const { id } = request.params
    const access = previews.get(id)
    const session = request.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith('devpilot-preview='))?.slice('devpilot-preview='.length)
    if (!access || !isActive(id) || !session || session !== access.session) return reply.code(403).send()
    const path = request.params['*'] || 'index.html'
    const type = assetTypes.get(extname(path).toLowerCase())
    if (!type || path.split('/').some(part => part.startsWith('.'))) return reply.code(404).send()
    try {
      const data = await readProjectBytes(directoryFor(id), id, `${access.folder}/${path}`, 8 * 1024 * 1024)
      return reply.type(type).send(data)
    } catch {
      return reply.code(404).send()
    }
  })

  await preview.listen({ port, host: options.host ?? '127.0.0.1' })
  app.addHook('onClose', async () => preview.close())
}

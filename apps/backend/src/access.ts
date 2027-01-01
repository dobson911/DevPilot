import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'

const sessionAge = 8 * 60 * 60
const cookie = '__Host-devpilot'
const localHosts = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i

export function registerAccess(app: FastifyInstance, options: { origin?: string; password?: string }) {
  const { origin, password } = options
  const required = origin !== undefined || password !== undefined
  if (required && (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://') || !password || [...password].length < 6)) {
    throw new Error('Remote-Zugriff benötigt einen HTTPS-Origin und ein Passwort mit mindestens 6 Zeichen.')
  }

  const sessions = new Map<string, number>()
  const digest = (value: string) => createHash('sha256').update(value).digest()
  const expected = password ? digest(password) : undefined
  let failures = 0
  let retryAfter = 0

  function token(request: FastifyRequest) {
    return request.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith(cookie + '='))?.slice(cookie.length + 1) ?? ''
  }

  function authorized(request: FastifyRequest) {
    return !required || (sessions.get(token(request)) ?? 0) > Date.now()
  }

  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return
    const host = request.headers.host ?? ''
    if (!required && !localHosts.test(host)) {
      return reply.code(403).send({ message: 'Der lokale Zugriff ist auf Loopback beschränkt.' })
    }

    const expectedOrigin = origin ?? `http://${host}`
    const upgrade = request.headers.upgrade?.toLowerCase() === 'websocket'
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    if ((upgrade || (required && mutating) || request.headers.origin) && request.headers.origin !== expectedOrigin) {
      return reply.code(403).send({ message: 'Die Anfrage stammt von einer anderen Herkunft.' })
    }

    reply.header('Cache-Control', 'no-store')
    const route = request.routeOptions.url
    if (route !== '/api/session' && route !== '/api/session/login' && !authorized(request)) {
      return reply.code(401).send({ message: 'Anmeldung erforderlich.' })
    }
  })

  app.get('/api/session', async request => ({ required, authenticated: authorized(request) }))

  app.post<{ Body: { password: string } }>('/api/session/login', {
    schema: { body: { type: 'object', required: ['password'], additionalProperties: false,
      properties: { password: { type: 'string', maxLength: 1024 } } } },
  }, async (request, reply) => {
    if (!expected) return { required, authenticated: true }
    const now = Date.now()
    if (now >= retryAfter) { failures = 0; retryAfter = now + 60_000 }
    if (failures >= 8) return reply.code(429).send({ message: 'Zu viele Anmeldeversuche.' })
    if (!timingSafeEqual(expected, digest(request.body.password))) {
      failures += 1
      return reply.code(401).send({ message: 'Anmeldung fehlgeschlagen.' })
    }

    failures = 0
    sessions.delete(token(request))
    for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id)
    if (sessions.size >= 16) {
      const oldest = sessions.keys().next().value
      if (oldest) sessions.delete(oldest)
    }
    const id = randomBytes(32).toString('base64url')
    sessions.set(id, now + 1000 * sessionAge)
    reply.header('Set-Cookie', `${cookie}=${id}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${sessionAge}`)
    return { required, authenticated: true }
  })

  app.post('/api/session/logout', async (request, reply) => {
    sessions.delete(token(request))
    reply.header('Set-Cookie', `${cookie}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`)
    return { required, authenticated: !required }
  })

  return { authorized }
}

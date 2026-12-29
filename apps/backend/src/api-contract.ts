import type { FastifyInstance } from 'fastify'

const errors: Readonly<Record<number, readonly [string, string]>> = {
  400: ['BAD_REQUEST', 'Die Anfrage ist ungültig.'],
  401: ['AUTH_REQUIRED', 'Anmeldung erforderlich.'],
  403: ['FORBIDDEN', 'Die Aktion ist nicht erlaubt.'],
  404: ['NOT_FOUND', 'Die Ressource wurde nicht gefunden.'],
  409: ['CONFLICT', 'Der Arbeitsstand hat sich geändert.'],
  413: ['PAYLOAD_TOO_LARGE', 'Die Anfrage ist zu groß.'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Das Anfrageformat wird nicht unterstützt.'],
  422: ['UNPROCESSABLE_REQUEST', 'Die Aktion konnte nicht ausgeführt werden.'],
  429: ['RATE_LIMITED', 'Zu viele Anfragen.'],
  500: ['INTERNAL_ERROR', 'Ein interner Fehler ist aufgetreten.'],
  502: ['UPSTREAM_ERROR', 'Der verbundene Dienst konnte die Anfrage nicht bearbeiten.'],
  503: ['SERVICE_UNAVAILABLE', 'Der Dienst ist vorübergehend nicht verfügbar.'],
}

export function registerApiContract(app: FastifyInstance) {
  app.setErrorHandler((error: { statusCode?: number }, request, reply) => {
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500
    const [code, message] = errors[status] ?? ['BAD_REQUEST', 'Die Anfrage ist fehlgeschlagen.']
    return reply.code(status).send({ code, message, requestId: request.id })
  })

  app.setNotFoundHandler((_request, reply) => {
    const [code, message] = errors[404]!
    return reply.code(404).send({ code, message })
  })

  app.addHook('onSend', async (request, reply, payload) => {
    if (!request.url.startsWith('/api/')) return payload
    reply.header('X-Request-ID', request.id)
    if (reply.statusCode < 400 || typeof payload !== 'string' ||
      !String(reply.getHeader('content-type')).startsWith('application/json')) return payload
    const body = JSON.parse(payload) as { code?: string; message?: string }
    const [code, message] = errors[reply.statusCode] ?? ['REQUEST_FAILED', 'Die Anfrage ist fehlgeschlagen.']
    return JSON.stringify({ ...body, code: body.code ?? code, message: body.message ?? message, requestId: request.id })
  })

  app.addHook('onResponse', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return
    const method = request.method
    if (['GET', 'HEAD', 'OPTIONS'].includes(method) && reply.statusCode < 400) return
    request.log.info({
      method, route: request.routeOptions.url, statusCode: reply.statusCode, requestId: request.id,
    }, 'API-Aktion')
  })
}

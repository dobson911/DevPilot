import type { FastifyInstance } from 'fastify'
import { openVersionedStore } from './sqlite-store.js'
import { join } from 'node:path'
import webPush from 'web-push'

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } }
type Vapid = { subject: string; publicKey: string; privateKey: string }
type FinishedRun = { id: string; projectId: string; conversationId?: string; status: string }
const pushOrigins = new Set(['https://fcm.googleapis.com', 'https://updates.push.services.mozilla.com'])
const endpointSchema = { type: 'string', minLength: 1, maxLength: 2048 }

function supportedEndpoint(value: string) {
  try {
    const url = new URL(value)
    return pushOrigins.has(url.origin) && !url.username && !url.password && !url.hash && url.pathname.length > 1
  } catch {
    return false
  }
}

export function registerProjectNotifications(app: FastifyInstance, directory: string, vapid?: Vapid,
  send = webPush.sendNotification) {
  app.get('/api/notifications', async () => ({ publicKey: vapid?.publicKey ?? null }))
  if (!vapid) return undefined

  webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey)
  const db = openVersionedStore(join(directory, 'notifications.sqlite'), [db => db.exec(
    'CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY NOT NULL, keys TEXT NOT NULL) STRICT',
  )])
  const insert = db.prepare('INSERT INTO subscriptions VALUES (?, ?) ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys')
  const remove = db.prepare('DELETE FROM subscriptions WHERE endpoint = ?')
  const lookup = db.prepare('SELECT 1 FROM subscriptions WHERE endpoint = ?')
  const list = db.prepare('SELECT endpoint, keys FROM subscriptions LIMIT 10')
  const count = db.prepare('SELECT COUNT(*) AS count FROM subscriptions')
  let closed = false
  app.addHook('onClose', async () => {
    closed = true
    db.close()
  })

  app.post<{ Body: Subscription }>('/api/notifications/subscription', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['endpoint', 'keys'],
      properties: { endpoint: endpointSchema, keys: { type: 'object', additionalProperties: false,
        required: ['p256dh', 'auth'], properties: {
          p256dh: { type: 'string', pattern: '^[a-zA-Z0-9_-]{87}$' },
          auth: { type: 'string', pattern: '^[a-zA-Z0-9_-]{22}$' },
        } } },
    } },
  }, async (request, reply) => {
    const { endpoint, keys } = request.body
    if (!supportedEndpoint(endpoint)) return reply.code(400).send({ message: 'Dieser Push-Dienst wird nicht unterstützt.' })
    if (!lookup.get(endpoint) && Number(count.get()?.count) >= 10) {
      return reply.code(409).send({ message: 'Es sind bereits zehn Geräte angemeldet.' })
    }
    insert.run(endpoint, JSON.stringify(keys))
    return reply.code(204).send()
  })

  app.delete<{ Body: { endpoint: string } }>('/api/notifications/subscription', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['endpoint'], properties: { endpoint: endpointSchema } } },
  }, async (request, reply) => {
    remove.run(request.body.endpoint)
    return reply.code(204).send()
  })

  return (run: FinishedRun) => {
    const payload = JSON.stringify(run)
    for (const row of list.all()) {
      const endpoint = String(row.endpoint)
      if (!supportedEndpoint(endpoint)) continue
      const keys = JSON.parse(String(row.keys)) as Subscription['keys']
      void send({ endpoint, keys }, payload, { vapidDetails: vapid, TTL: 300, timeout: 5000 }).catch((error: unknown) => {
        if (!closed && error && typeof error === 'object' && 'statusCode' in error
          && (error.statusCode === 404 || error.statusCode === 410)) remove.run(endpoint)
      })
    }
  }
}

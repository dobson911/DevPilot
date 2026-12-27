import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import webPush from 'web-push'
import { registerAccess } from '../apps/backend/dist/access.js'
import { registerProjectNotifications } from '../apps/backend/dist/project-notifications.js'

const data = await mkdtemp(join(tmpdir(), 'devpilot-notifications-'))
const app = Fastify()
const origin = 'https://devpilot.example'
registerAccess(app, { origin, password: 'test-password-for-push-fixture' })
const sent = []
const vapid = { ...webPush.generateVAPIDKeys(), subject: 'mailto:fixture@example.com' }
const notify = registerProjectNotifications(app, data, vapid, async (_subscription, payload) => {
  sent.push(JSON.parse(payload))
})
const url = '/api/notifications/subscription'
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/testing',
  keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) },
}
try {
  assert.equal((await app.inject({ method: 'POST', url, headers: { origin }, payload: subscription })).statusCode, 401)
  const login = await app.inject({ method: 'POST', url: '/api/session/login',
    headers: { origin }, payload: { password: 'test-password-for-push-fixture' } })
  assert.equal(login.statusCode, 200, login.body)
  const cookie = login.headers['set-cookie'].split(';')[0]
  const headers = { origin, cookie }
  const rejected = await app.inject({ method: 'POST', url, headers, payload: { ...subscription, endpoint: 'https://localhost/push' } })
  assert.equal(rejected.statusCode, 400, rejected.body)
  const accepted = await app.inject({ method: 'POST', url, headers, payload: subscription })
  assert.equal(accepted.statusCode, 204, accepted.body)
  const result = { id: 'run', projectId: 'project', status: 'completed', conversationId: 'session' }
  notify(result)
  assert.deepEqual(sent, [result])
  assert.equal((await app.inject({ method: 'DELETE', url, headers, payload: { endpoint: subscription.endpoint } })).statusCode, 204)
  notify(result)
  assert.deepEqual(sent, [result])
  console.log('PASS: authenticated push subscription, restricted endpoints, payload and device removal')
} finally {
  await app.close()
  await rm(data, { force: true, recursive: true })
}

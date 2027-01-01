import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import Fastify from 'fastify'
import { WebSocket, WebSocketServer } from 'ws'
import { registerPreviews } from '../apps/backend/dist/previews.js'

const app = Fastify()
const id = '00000000-0000-4000-8000-000000000001'
const origin = 'http://127.0.0.1:18181'
const appOrigin = 'http://127.0.0.1:5173'
const server = createServer(async (request, response) => {
  const parts = []
  for await (const chunk of request) parts.push(chunk)
  response.setHeader('content-type', 'application/json')
  response.setHeader('set-cookie', 'secret=not-forwarded')
  response.end(JSON.stringify({ url: request.url, body: Buffer.concat(parts).toString(), cookie: request.headers.cookie }))
})
const websocket = new WebSocketServer({ server })
websocket.on('connection', socket => socket.on('message', data => socket.send(data)))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let stopped = false
let memoryBlocked = false

try {
  await registerPreviews(app, {
    checkHostMemory: () => memoryBlocked ? { code: 'HOST_MEMORY_LOW', message: 'Test fixture: low memory' } : undefined,
    origin, appOrigin, port: 18181, directory: '.', projectExists: value => value === id,
    async startService(_id, command, _port, signal, connect) {
      if (command[0] === 'exit-7') return { exitCode: 7, timedOut: false }
      connect(port => spawn(process.execPath, ['infrastructure/docker/preview-tunnel.mjs', String(port)],
        { stdio: ['pipe', 'pipe', 'pipe'] }))
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      stopped = true
    },
  })
  const api = '/api/projects/' + id + '/preview'
  const start = () => app.inject({ method: 'POST', url: api + '/service', payload: { command: ['fixture'], port: server.address().port } })
  memoryBlocked = true
  const refused = await start()
  assert.equal(refused.statusCode, 503)
  assert.equal(refused.json().code, 'HOST_MEMORY_LOW')
  assert.equal((await app.inject(api)).json().active, false)
  memoryBlocked = false
  assert.equal((await start()).statusCode, 202)
  const path = '/p/' + id + '/test?q=one'
  assert.equal((await fetch(origin + path)).status, 403)
  const ticket = (await app.inject({ method: 'POST', url: api + '/ticket' })).json()
  const opened = await fetch(ticket.action, { method: 'POST', headers: { origin: appOrigin },
    body: new URLSearchParams({ ticket: ticket.ticket }), redirect: 'manual' })
  assert.equal(opened.status, 303)
  const cookie = opened.headers.get('set-cookie').split(';')[0]
  const response = await fetch(origin + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: '{"ok":true}' })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal(response.headers.get('set-cookie'), null)
  assert.deepEqual(await response.json(), { url: '/test?q=one', body: '{"ok":true}' })
  const ws = new WebSocket(origin.replace('http:', 'ws:') + path, { origin, headers: { cookie } })
  const echoed = new Promise((resolve, reject) => {
    ws.once('open', () => ws.send('hello'))
    ws.once('message', data => resolve(String(data)))
    ws.once('error', reject)
  })
  assert.equal(await echoed, 'hello')
  await app.inject({ method: 'DELETE', url: api })
  await delay(50)
  assert.equal(stopped, true)
  assert.equal(ws.readyState, WebSocket.CLOSED)
  assert.equal((await fetch(origin + path, { headers: { cookie } })).status, 403)
  assert.equal((await app.inject(api)).json().error, undefined)
  const failed = await app.inject({ method: 'POST', url: api + '/service',
    payload: { command: ['exit-7'], port: server.address().port } })
  assert.equal(failed.statusCode, 202)
  const status = (await app.inject(api)).json()
  assert.equal(status.active, false)
  assert.match(status.error, /Exit-Code 7/)
  assert.match(status.error, /Startkommando/)
  console.log('PASS: protected HTTP and WebSocket preview, filtered cookies and immediate revocation')
} finally {
  for (const client of websocket.clients) client.terminate()
  await app.close()
  websocket.close()
  server.close()
}

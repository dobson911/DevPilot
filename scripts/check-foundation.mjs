import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Writable } from 'node:stream'
import Fastify from 'fastify'
import { registerAccess } from '../apps/backend/dist/access.js'
import { registerApiContract } from '../apps/backend/dist/api-contract.js'
import { openVersionedStore } from '../apps/backend/dist/sqlite-store.js'

const folder = await mkdtemp(join(tmpdir(), 'devpilot-foundation-'))
let logs = ''
const stream = new Writable({
  write(chunk, _encoding, done) { logs += chunk; done() },
})
const app = Fastify({ logger: { stream }, logController: new Fastify.LogController({ disableRequestLogging: true }) })
registerApiContract(app)
app.get('/api/example', async () => ({ status: 'ok' }))
app.post('/api/example', { schema: { body: { type: 'object', required: ['name'],
  properties: { name: { type: 'string' } },
} } }, async (_request, reply) => reply.code(409).send({ message: 'Datei wurde geändert.', version: 'v2' }))
app.get('/api/failure', async () => { throw new Error('private-audit-sentinel') })

const remote = Fastify()
const origin = 'https://devpilot.example'
try {
  assert.throws(() => registerAccess(remote, { origin, password: 'abcde' }), /mindestens 6 Zeichen/)
  assert.throws(() => registerAccess(remote, { origin, password: String.fromCodePoint(0x1f642).repeat(5) }), /mindestens 6 Zeichen/)
  assert.throws(() => registerAccess(remote, { origin: 'http://devpilot.example', password: 'abcdef' }), /HTTPS-Origin/)
  registerAccess(remote, { origin, password: 'abcdef' })
  const login = password => remote.inject({ method: 'POST', url: '/api/session/login', headers: { origin }, payload: { password } })
  assert.equal((await login('abcde')).statusCode, 401)
  const accepted = await login('abcdef')
  assert.equal(accepted.statusCode, 200)
  assert.match(accepted.headers['set-cookie'], /__Host-devpilot=.*; Secure; HttpOnly/)
} finally {
  await remote.close()
}

try {
  const path = join(folder, 'legacy.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec("CREATE TABLE example (name TEXT NOT NULL); INSERT INTO example VALUES ('existing')")
  legacy.close()

  const first = db => db.exec('CREATE TABLE IF NOT EXISTS example (name TEXT NOT NULL)')
  const migration = db => db.exec('ALTER TABLE example ADD COLUMN active INTEGER NOT NULL DEFAULT 1')
  assert.throws(() => openVersionedStore(path, [first, db => {
    migration(db)
    throw new Error('migration fixture')
  }]), /migration fixture/)
  let db = openVersionedStore(path, [first], true)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0)
  assert.equal(db.prepare('PRAGMA table_info(example)').all().length, 1)
  db.close()

  for (let attempt = 0; attempt < 2; attempt++) {
    db = openVersionedStore(path, [first, migration])
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
    assert.equal(db.prepare('SELECT active FROM example WHERE name = ?').get('existing').active, 1)
    db.close()
  }
  for (const readOnly of [false, true]) {
    assert.throws(() => openVersionedStore(path, [first], readOnly), /nicht unterstützt/)
  }

  const healthy = await app.inject('/api/example')
  assert.deepEqual(healthy.json(), { status: 'ok' })
  assert.ok(healthy.headers['x-request-id'])

  const bad = await app.inject({ method: 'POST', url: '/api/example', payload: {} })
  assert.equal(bad.statusCode, 400)
  assert.equal(bad.json().code, 'BAD_REQUEST')
  assert.equal(bad.json().requestId, bad.headers['x-request-id'])

  const conflict = await app.inject({ method: 'POST', url: '/api/example?private-audit-sentinel', payload: { name: 'private-audit-sentinel' } })
  assert.equal(conflict.statusCode, 409)
  assert.deepEqual(conflict.json(), { message: 'Datei wurde geändert.', version: 'v2', code: 'CONFLICT',
    requestId: conflict.headers['x-request-id'] })

  const missing = await app.inject('/api/unknown?private-audit-sentinel')
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.json().code, 'NOT_FOUND')
  assert.ok(!missing.body.includes('private-audit-sentinel'))

  const failed = await app.inject('/api/failure')
  assert.equal(failed.statusCode, 500)
  assert.equal(failed.json().code, 'INTERNAL_ERROR')
  assert.ok(!failed.body.includes('private-audit-sentinel'))
  assert.ok(!logs.includes('private-audit-sentinel'))
  assert.ok(logs.includes(conflict.headers['x-request-id']))
  console.log('PASS: SQLite rollback, upgrade, restart and future-version guard; API errors, request IDs and audit redaction')
} finally {
  await app.close()
  await rm(folder, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import Fastify from 'fastify'
import { createHostMemoryCheck } from '../apps/backend/dist/host-memory.js'
import { createProjectLocks } from '../apps/backend/dist/project-locks.js'
import { registerProjectFiles } from '../apps/backend/dist/project-file-routes.js'
import { registerRunEvents } from '../apps/backend/dist/run-events.js'

const data = await mkdtemp(join(tmpdir(), 'devpilot-sessions-'))
const db = new DatabaseSync(join(data, 'runs.sqlite'))
db.exec(`
  CREATE TABLE conversations (id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
  INSERT INTO conversations VALUES ('legacy', 'alpha', 'Old prompt', '2020-01-01'),
    ('first', 'multi', 'First title', '2020-01-01'), ('second', 'multi', 'Second title', '2020-01-02');
  CREATE TABLE runs (id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
  INSERT INTO runs VALUES ('old-run', 'alpha', 'completed', '2020-01-01');
  CREATE TABLE conversation_runs (run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id), conversation_id TEXT NOT NULL REFERENCES conversations(id)) STRICT;
  INSERT INTO conversation_runs VALUES ('old-run', 'legacy');
  CREATE TABLE conversation_messages (id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), text TEXT NOT NULL) STRICT;
  INSERT INTO conversation_messages VALUES (1, 'legacy', 'user', 'Alpha-only history');
`)
db.close()

const mib = 1024 * 1024
let availableHostRam = 768 * mib
const memoryCheck = createHostMemoryCheck(undefined, () => availableHostRam)
assert.throws(() => createHostMemoryCheck('0'), /positive ganze Zahl/)
assert.equal(createHostMemoryCheck('768', () => undefined)()?.code, 'HOST_MEMORY_UNKNOWN')
assert.equal(memoryCheck(), undefined)
const prompts = []
const attached = new Map()
const agentWorkspaces = []
let snapshot = { head: 'head', entries: [{ path: 'existing.txt', text: 'before', fingerprint: 'old' }] }
const agent = {
  id: 'fixture',
  async run({ projectId, prompt, signal, onReply, writableDirectories, onApproval }) {
    agentWorkspaces.push({ projectId, writableDirectories })
    prompts.push(prompt)
    if (prompt.endsWith('fixture approval')) {
      onReply(await onApproval('node --version', signal) ? 'approved' : 'declined')
      return
    }
    if (prompt.endsWith('wait for cancellation')) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return
    }
    if (prompt === 'Beta-only prompt') {
      snapshot = { head: 'head', entries: [
        { path: 'existing.txt', text: 'after', fingerprint: 'changed' },
        { path: 'new.txt', text: 'new', fingerprint: 'fresh' },
      ] }
    }
    onReply('Fixture reply')
  },
}
function open() {
  const app = Fastify()
  const acquire = createProjectLocks()
  registerProjectFiles(app, id => id === 'alpha', () => data, acquire)
  const scopedAgent = {
    id: 'modes', workModes: true,
    async run({ readOnly, onReply }) { onReply(readOnly ? 'read-only' : 'workspace-write') },
  }
  registerRunEvents(app, data, id => ['alpha', 'beta', 'multi'].includes(id), [agent, scopedAgent], undefined, acquire, async () => snapshot, async (id, name, signal, log) => {
    log(id + ' ' + name)
    if (name === 'build') {
      log('Authorization: Bea', 'stdout')
      log('Diagnostic line\n', 'stderr')
      log('rer synthetic-run-credential\nNormal line\n', 'stdout')
      log('-----BEGIN PRIVATE KEY-----\nsynthetic-private-key-body\n', 'stderr')
      log('-----END PRIVATE KEY-----\n', 'stderr')
      log('password=synthetic-password-without-newline', 'stdout')
      log('{"refresh_token":"synthetic-json-secret"}')
    }
    if (name === 'lint') {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return null
    }
    return name === 'test' ? 0 : 1
  }, projectId => projectId === 'multi' ? { guidance: 'Multi guidance', acceptance: 'Multi acceptance', writableDirectories: ['src'] }
    : { guidance: '', acceptance: '' }, undefined, {
    get: (id, sessionId) => attached.get(id + '/' + sessionId),
    async change(id, sessionId, remove) {
      const key = id + '/' + sessionId
      if (remove) attached.delete(key)
      else attached.set(key, 'fixture-worktree')
    },
  }, undefined, undefined, memoryCheck)
  return app
}

let app
const sessions = '/api/projects/alpha/conversations'
const runs = '/api/projects/alpha/runs'
async function request(method, url, status, payload) {
  const response = await app.inject({ method, url, payload })
  assert.equal(response.statusCode, status, response.body)
  return response.json()
}
const start = (conversationId, prompt, status = 201) =>
  request('POST', runs, status, { agentId: 'fixture', conversationId, prompt })
async function waitForStatus(expected) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { run } = await request('GET', runs + '/latest', 200)
    if (run?.status === expected) return run
    await delay(20)
  }
  assert.fail('Run did not reach status ' + expected)
}

try {
  app = open()
  const legacy = await request('GET', sessions + '/legacy', 200)
  assert.equal(legacy.conversation.title, 'Allgemein')
  assert.equal((await request('GET', '/api/runs', 200)).runs[0].conversationId, 'legacy')
  assert.equal((await request('GET', runs + '/old-run', 200)).run.conversationId, 'legacy')
  await request('GET', '/api/projects/beta/runs/old-run', 404)
  assert.equal(legacy.messages[0].text, 'Alpha-only history')
  assert.equal((await request('GET', runs + '/latest', 200)).run.conversationId, 'legacy')
  assert.deepEqual((await request('GET', '/api/projects/multi/conversations', 200)).conversations.map(item => item.title),
    ['Second title', 'First title'])

  availableHostRam = 768 * mib - 1
  const refusedAgent = await start('legacy', 'Must not start under memory pressure', 503)
  assert.equal(refusedAgent.code, 'HOST_MEMORY_LOW')
  assert.equal((await request('POST', '/api/projects/alpha/checks/test/runs', 503)).code, 'HOST_MEMORY_LOW')
  assert.equal((await request('GET', runs + '/latest', 200)).run.id, 'old-run')
  availableHostRam = 768 * mib
  await request('POST', sessions, 400, { title: '   ' })
  const { conversation: separate } = await request('POST', sessions, 201, { title: 'Separate task' })
  const other = sessions + '/' + separate.id
  await request('PATCH', other, 200, { title: 'Renamed task' })
  await request('GET', '/api/projects/beta/conversations/' + separate.id, 404)
  await request('PATCH', '/api/projects/beta/conversations/' + separate.id, 404, { archived: true })
  await request('POST', '/api/projects/beta/runs', 404, { conversationId: separate.id, agentId: 'fixture', prompt: 'Foreign' })

  await start(separate.id, 'Beta-only prompt')
  const firstRun = await waitForStatus('completed')
  const review = (await request('GET', runs + '/' + firstRun.id + '/review', 200)).review
  assert.deepEqual(review, [
    { path: 'existing.txt', previouslyChanged: true, before: 'before', after: 'after', fingerprint: 'changed' },
    { path: 'new.txt', previouslyChanged: false, after: 'new', fingerprint: 'fresh' },
  ])
  await request('GET', '/api/projects/beta/runs/' + firstRun.id + '/review', 404)
  await start('legacy', 'Follow-up in legacy session')
  await waitForStatus('completed')
  assert.equal(prompts[0], 'Beta-only prompt')
  assert.match(prompts[1], /Alpha-only history/)
  assert.doesNotMatch(prompts[1], /Beta-only prompt/)
  assert.deepEqual((await request('GET', other, 200)).messages.map(message => message.text),
    ['Beta-only prompt', 'Fixture reply'])

  const running = await start(separate.id, 'wait for cancellation')
  await start('legacy', 'Concurrent prompt', 409)
  await request('PATCH', other, 409, { archived: true })
  assert.equal((await request('GET', runs + '/latest', 200)).run.id, running.id)
  assert.equal((await request('GET', runs + '/latest', 200)).run.canCancel, true)
  await request('POST', runs + '/' + running.id + '/cancel', 202)
  await waitForStatus('cancelled')
  await request('PATCH', other, 200, { archived: true })
  await start(separate.id, 'Archived prompt', 409)

  await app.close()
  app = open()
  const persisted = await request('GET', other, 200)
  assert.equal(persisted.conversation.title, 'Renamed task')
  assert.ok(persisted.conversation.archivedAt)
  assert.equal(persisted.messages.length, 3)
  await request('PATCH', other, 200, { archived: false })
  await start(separate.id, 'Restored prompt')
  await waitForStatus('completed')
  assert.match(prompts.at(-1), /Beta-only prompt/)
  assert.doesNotMatch(prompts.at(-1), /Alpha-only history/)
  const checks = '/api/projects/alpha/checks'
  await request('POST', checks + '/other/runs', 404)
  const sourceRun = await request('GET', runs + '/latest', 200)
  await request('POST', checks + '/test/runs', 409, { sourceRunId: sourceRun.run.id, conversationId: 'legacy' })
  const check = await request('POST', checks + '/test/runs', 201, { sourceRunId: sourceRun.run.id, conversationId: separate.id })
  assert.equal((await waitForStatus('completed')).checkName, 'test')
  assert.equal(check.sourceSessionId, separate.id)
  const { verifications } = await request('GET', runs + '/' + sourceRun.run.id + '/review', 200)
  assert.deepEqual(verifications, [{ id: check.id, status: 'completed', name: 'test' }])
  const failedBuild = await request('POST', checks + '/build/runs', 201)
  assert.equal((await waitForStatus('failed')).checkName, 'build')
  const eventDb = new DatabaseSync(join(data, 'runs.sqlite'), { readOnly: true })
  try {
    const logs = eventDb.prepare("SELECT message FROM run_events WHERE run_id = ? AND type = 'log'").all(failedBuild.id)
    const text = logs.map(entry => entry.message).join('\n')
    assert.match(text, /Exit-Code 1/)
    assert.match(text, /Normal line/)
    assert.match(text, /Diagnostic line/)
    assert.match(text, /\[REDACTED\]/)
    assert.doesNotMatch(text, /synthetic-run-credential|synthetic-private-key-body|synthetic-password-without-newline|synthetic-json-secret/)
  } finally { eventDb.close() }
  const lint = await request('POST', checks + '/lint/runs', 201)
  await start('legacy', 'Concurrent check', 409)
  await request('POST', runs + '/' + lint.id + '/cancel', 202)
  await waitForStatus('cancelled')

  const multiSessions = '/api/projects/multi/conversations'
  const worktreeRoute = multiSessions + '/first/worktree'
  await request('POST', '/api/projects/beta/conversations/first/worktree', 404, { remove: false })
  assert.equal((await request('POST', worktreeRoute, 200, { remove: false })).workspaceId, 'fixture-worktree')
  assert.equal((await request('GET', multiSessions, 200)).conversations.find(item => item.id === 'first').workspaceId, 'fixture-worktree')
  const worktreeRun = await request('POST', '/api/projects/multi/runs', 201, {
    agentId: 'fixture', conversationId: 'first', prompt: 'Run in worktree',
  })
  assert.equal(worktreeRun.workspaceId, 'fixture-worktree')
  for (let attempt = 0; attempt < 100 && !prompts.at(-1)?.includes('Run in worktree'); attempt++) await delay(20)
  assert.match(prompts.at(-1), /Multi guidance/)
  assert.match(prompts.at(-1), /Multi acceptance/)
  assert.deepEqual(agentWorkspaces.at(-1), { projectId: 'fixture-worktree', writableDirectories: ['src'] })
  const multiRuns = '/api/projects/multi/runs'
  async function waitForRun(path, status) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await request('GET', path, 200)).run.status === status) return
      await delay(20)
    }
    assert.fail('Unexpected final run status at ' + path)
  }
  await waitForRun(multiRuns + '/' + worktreeRun.id, 'completed')
  const failedVerification = await request('POST', '/api/projects/multi/checks/build/runs', 201, { conversationId: 'first', sourceRunId: worktreeRun.id })
  await waitForRun(multiRuns + '/' + failedVerification.id, 'failed')
  const followUpRequest = { agentId: 'modes', conversationId: 'first', mode: 'repair',
    confirmed: true, failedCheckId: failedVerification.id, prompt: 'Repair only the failed check' }
  await request('POST', multiRuns, 400, { ...followUpRequest, confirmed: false })
  await request('POST', multiRuns, 409, { ...followUpRequest, conversationId: 'second' })
  const followUp = await request('POST', multiRuns, 201, followUpRequest)
  await waitForRun(multiRuns + '/' + followUp.id, 'completed')
  assert.equal((await request('POST', multiRuns, 200, followUpRequest)).id, followUp.id)
  assert.equal((await request('GET', multiRuns + '/' + worktreeRun.id + '/review', 200)).followUp, followUp.id)
  const nested = await request('POST', '/api/projects/multi/checks/build/runs', 201, { conversationId: 'first', sourceRunId: followUp.id })
  await waitForRun(multiRuns + '/' + nested.id, 'failed')
  await request('POST', multiRuns, 409, { ...followUpRequest, failedCheckId: nested.id })
  console.log('PASS: confirmed worktree repair is idempotent and cannot chain')

  const blocker = await start('legacy', 'wait for cancellation')
  const leaseDb = new DatabaseSync(join(data, 'runs.sqlite'), { readOnly: true })
  try {
    assert.equal(leaseDb.prepare('SELECT run_id FROM execution_lease WHERE slot = 1').get().run_id, blocker.id)
  } finally { leaseDb.close() }
  assert.equal(blocker.status, 'running')
  const enqueue = prompt => request('POST', runs, 202, {
    agentId: 'fixture', conversationId: separate.id, prompt, enqueue: true,
  })
  const kept = await enqueue('Persisted queue item')
  const discarded = await enqueue('Discarded queue item')
  await request('PATCH', other, 409, { archived: true })
  await request('POST', runs + '/' + discarded.id + '/cancel', 202)
  const overflow = []
  for (let index = 0; index < 49; index++) overflow.push(await enqueue('Queue capacity probe ' + index))
  await request('POST', runs, 429, { agentId: 'fixture', conversationId: separate.id, prompt: 'Over capacity', enqueue: true })
  for (const queued of overflow) await request('POST', runs + '/' + queued.id + '/cancel', 202)
  await app.close()
  const simulatedCrash = new DatabaseSync(join(data, 'runs.sqlite'))
  simulatedCrash.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(blocker.id)
  simulatedCrash.close()
  app = open()
  assert.equal((await request('GET', runs + '/' + blocker.id, 200)).run.status, 'recovery_required')
  assert.equal((await request('GET', runs + '/latest', 200)).run.id, blocker.id)
  await request('GET', runs + '/' + blocker.id + '/retry-draft', 404)
  const recoveryPath = runs + '/' + blocker.id + '/recovery'
  assert.equal((await request('GET', recoveryPath, 200)).head, 'head')
  await request('POST', recoveryPath, 400, { confirmed: false })
  await delay(550)
  assert.equal((await request('GET', runs + '/' + kept.id, 200)).run.status, 'queued')
  await app.close()
  app = open()
  assert.equal((await request('GET', runs + '/' + blocker.id, 200)).run.status, 'recovery_required')
  availableHostRam = 0
  await request('POST', recoveryPath, 200, { confirmed: true })
  await request('POST', recoveryPath, 409, { confirmed: true })
  assert.equal((await request('GET', runs + '/' + blocker.id + '/retry-draft', 200)).prompt, 'wait for cancellation')
  assert.equal((await request('GET', runs + '/' + kept.id, 200)).run.status, 'queued')
  await delay(1100)
  assert.equal((await request('GET', runs + '/' + kept.id, 200)).run.status, 'queued')
  assert.equal(prompts.some(prompt => prompt.endsWith('Persisted queue item')), false)
  const waitingDb = new DatabaseSync(join(data, 'runs.sqlite'), { readOnly: true })
  try {
    const waiting = waitingDb.prepare("SELECT message FROM run_events WHERE run_id = ? AND type = 'log'").all(kept.id)
    assert.equal(waiting.length, 1)
    assert.match(waiting[0].message, /Host-RAM/)
  } finally { waitingDb.close() }
  availableHostRam = 768 * mib
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await request('GET', runs + '/' + kept.id, 200)).run.status === 'completed') break
    await delay(20)
  }
  assert.equal((await request('GET', runs + '/' + kept.id, 200)).run.status, 'completed')
  assert.equal(prompts.filter(prompt => prompt.endsWith('Persisted queue item')).length, 1)
  assert.equal(prompts.some(prompt => prompt.endsWith('Discarded queue item')), false)

  console.log('PASS: session migration, persistence, context isolation, project ownership, archive and cancellation')
  const project = join(data, 'alpha')
  await mkdir(project)
  await writeFile(join(project, 'example.txt'), 'original')
  const file = '/api/projects/alpha/file?path=example.txt'
  const { version } = await request('GET', file, 200)
  const locked = await start('legacy', 'wait for cancellation')
  await request('PUT', file, 409, { text: 'blocked', version })
  const operation = '/api/projects/alpha/file-operation?path=extra.txt'
  assert.equal((await request('POST', operation, 409, { operation: 'create' })).code, 'WORKSPACE_BUSY')
  await request('POST', runs + '/' + locked.id + '/cancel', 202)
  await waitForStatus('cancelled')
  await request('PUT', file, 200, { text: 'unlocked', version })

  if (process.platform === 'linux') {
    const folder = join(project, 'folder')
    const staged = join(project, 'staged')
    const outside = join(data, 'outside')
    await mkdir(folder)
    await mkdir(outside)
    await writeFile(join(folder, 'example.txt'), 'inside')
    await writeFile(join(outside, 'example.txt'), 'outside')
    const nested = '/api/projects/alpha/file?path=folder%2Fexample.txt'
    const { version: inside } = await request('GET', nested, 200)
    async function swap() {
      for (let attempt = 0; attempt < 30; attempt++) {
        await rename(folder, staged)
        await symlink(outside, folder, 'dir')
        await unlink(folder)
        await rename(staged, folder)
      }
    }
    await Promise.all([
      swap(),
      (async () => {
        for (let attempt = 0; attempt < 30; attempt++) {
          const read = await app.inject({ method: 'GET', url: nested })
          assert.ok([200, 403, 404].includes(read.statusCode), read.body)
          if (read.statusCode === 200) assert.equal(read.json().text, 'inside')
          const write = await app.inject({ method: 'PUT', url: nested, payload: { text: 'inside', version: inside } })
          assert.ok([200, 403, 404, 409].includes(write.statusCode), write.body)
        }
      })(),
    ])
    const outsideText = await readFile(join(outside, 'example.txt'), 'utf8')
    assert.equal(outsideText, 'outside')
  }

  const approvedRun = await start('legacy', 'fixture approval')
  const approvalPath = runs + '/' + approvedRun.id + '/approvals'
  const { approvals } = await request('GET', approvalPath, 200)
  assert.equal(approvals.length, 1)
  const approvalId = approvals[0].id
  assert.equal(approvals[0].command, 'node --version')
  await request('POST', approvalPath.replace('/alpha/', '/beta/') + '/' + approvalId, 404, { accepted: true })
  await request('POST', approvalPath + '/missing', 404, { accepted: true })
  assert.equal((await app.inject({ method: 'POST', url: approvalPath + '/' + approvalId, payload: { accepted: true } })).statusCode, 204)
  await request('POST', approvalPath + '/' + approvalId, 404, { accepted: true })
  await waitForStatus('completed')
  const approvedChat = await request('GET', sessions + '/legacy', 200)
  assert.equal(approvedChat.messages.at(-1).text, 'approved')
  const work = { agentId: 'modes', conversationId: 'legacy', prompt: 'Check work mode' }
  await request('POST', runs, 400, work)
  await request('POST', runs, 400, { ...work, mode: 'develop' })
  for (const [mode, expected] of [['plan', 'read-only'], ['develop', 'workspace-write']]) {
    const started = await request('POST', runs, 201, { ...work, mode, ...(mode === 'develop' ? { confirmed: true } : {}) })
    assert.equal((await waitForStatus('completed')).id, started.id)
    assert.equal((await request('GET', sessions + '/legacy', 200)).messages.at(-1).text, expected)
  }
} finally {
  await app?.close()
  await rm(data, { recursive: true, force: true })
}

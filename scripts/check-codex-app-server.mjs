import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createModelGateway } from '../apps/backend/dist/model-gateway.js'
import { createRunApprovals } from '../apps/backend/dist/run-approvals.js'
import { createCodexAppServer } from '../apps/backend/dist/codex-app-server.js'

const directory = await mkdtemp(join(tmpdir(), 'devpilot-app-server-'))
const fixture = join(directory, 'worker.mjs')
const transcript = join(directory, 'requests.jsonl')
try {
  await writeFile(fixture, `
    import { appendFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const send = value => console.log(JSON.stringify(value))
    const thread = { id: 'thread-1' }
    let turn
    createInterface({ input: process.stdin }).on('line', line => {
      const request = JSON.parse(line)
      appendFileSync('requests.jsonl', line + '\\n')
      const { id, method, params } = request
      if (method === 'initialize') send({ id, result: {} })
      if (method === 'thread/start' || method === 'thread/resume') send({ id, result: { thread, model: 'fixture-model' } })
      if (method === 'model/list') send({ id, result: { data: [
        { model: 'fixture-model', hidden: false },
        { model: 'fixture-model', hidden: false },
        { model: 'fixture-other', hidden: false },
        { model: 'fixture-hidden', hidden: true },
        { model: 'raw secret text', hidden: false },
      ], nextCursor: 'fixture-next-page' } })
      if (method === 'turn/start') {
        turn = { id: 'turn-1' }
        send({ id, result: { turn } })
        if (params.input[0].text === 'crash') process.exit(12)
        const failures = {
          limit: 'usageLimitExceeded',
          'rate-limit': { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
          offline: { responseStreamDisconnected: { httpStatusCode: null } },
          expired: 'unauthorized',
          'upstream-timeout': { httpConnectionFailed: { httpStatusCode: 504 } },
        }
        const failure = failures[params.input[0].text]
        if (failure) {
          send({ method: 'turn/completed', params: { threadId: thread.id,
            turn: { ...turn, status: 'failed', error: { codexErrorInfo: failure, message: 'redaction-fixture-secret' } } } })
          return
        }
        if (params.input[0].text === 'approval') {
          setTimeout(() => send({ id: 'approval-accepted', method: 'item/commandExecution/requestApproval',
            params: { threadId: thread.id, turnId: turn.id, itemId: 'item', command: 'node --version', cwd: process.cwd(), kind: 'command' } }), 25)
        } else if (!['hold', 'timeout'].includes(params.input[0].text)) {
          setTimeout(() => {
          send({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: thread.id, turnId: turn.id } })
          send({ method: 'provider/newEvent', params: { threadId: thread.id, turnId: turn.id, text: 'unknown-event-marker' } })
          send({ id: 'unknown-request', method: 'provider/newApproval', params: { threadId: thread.id, turnId: turn.id } })
          send({ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, item: { type: 'agentMessage', text: 'reply' } } })
          send({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: turn.id,
            tokenUsage: { total: { totalTokens: 42 } } } })
          send({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
          }, 40)
        }
      }
      if (id === 'approval-accepted' && !method) {
        send({ method: 'turn/completed', params: { threadId: thread.id,
          turn: { ...turn, status: request.result?.decision === 'accept' ? 'completed' : 'failed' } } })
      }
      if (method === 'turn/interrupt') {
        send({ id, result: {} })
        send({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'interrupted' } } })
      }
    })
  `)
  const replies = []
  const progress = []
  let threadId
  const adapter = createCodexAppServer(process.execPath, () => directory)
  function run(prompt, signal = new AbortController().signal, onApproval, selectedAdapter = adapter) {
    return selectedAdapter.run({
      projectId: fixture, signal, prompt: 'legacy: ' + prompt,
      onApproval, onProgress(message) { progress.push(message) }, onReply: message => replies.push(message),
      session: { threadId, currentPrompt: prompt, saveThread: id => { threadId = id } },
    })
  }
  assert.equal(adapter.modelCatalog(), undefined)
  await run('first')
  assert.deepEqual(adapter.modelCatalog(), { models: ['fixture-model', 'fixture-other'], more: true })
  await run('second')
  assert.deepEqual(replies, ['reply', 'reply'])
  assert.ok(progress.includes('Codex-Thread-Modell: fixture-model'))
  assert.ok(progress.includes('Codex meldet Token im Thread: 42'))
  await assert.rejects(run('crash'))
  const controller = new AbortController()
  const held = run('hold', controller.signal)
  const rejected = assert.rejects(held, { name: 'AbortError' })
  let started = false
  for (let attempt = 0; attempt < 300; attempt++) {
    if ((await readFile(transcript, 'utf8')).includes('"text":"hold"')) { started = true; break }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  controller.abort()
  await rejected
  assert.equal(started, true)
  await run('approval', undefined, async command => {
    assert.equal(command, 'node --version')
    return true
  })
  const failures = [
    ['limit', /Nutzungs- oder Anfragelimit/],
    ['rate-limit', /Nutzungs- oder Anfragelimit/],
    ['offline', /Codex-Dienst ist gestört/],
    ['expired', /fehlenden Zugriff/],
    ['upstream-timeout', /nicht rechtzeitig geantwortet/],
  ]
  for (const [prompt, expected] of failures) {
    await assert.rejects(run(prompt))
    assert.match(progress.at(-1), expected)
  }
  await assert.rejects(run('timeout', undefined, undefined, createCodexAppServer(process.execPath, () => directory, 1500)))
  assert.match(progress.at(-1), /nicht rechtzeitig geantwortet/)
  assert.ok(progress.every(message => !message.includes('redaction-fixture-secret')))
  const requests = (await readFile(transcript, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(requests.filter(request => request.method === 'thread/start').length, 1)
  assert.deepEqual(requests.find(request => request.method === 'model/list').params, { limit: 30, includeHidden: false })
  assert.equal(requests.filter(request => request.method === 'thread/resume' && request.params.threadId === threadId).length, 10)
  assert.deepEqual(requests.filter(request => request.method === 'turn/start').map(request => request.params.input[0].text),
    ['legacy: first', 'second', 'crash', 'hold', 'approval', ...failures.map(([prompt]) => prompt), 'timeout'])
  assert.deepEqual(requests.find(request => request.method === 'turn/interrupt').params, { threadId, turnId: 'turn-1' })
  assert.equal(requests.filter(request => request.id === 'approval-1' && request.result?.decision === 'decline').length, 2)
  assert.equal(requests.filter(request => request.id === 'approval-accepted' && request.result?.decision === 'accept').length, 1)
  assert.equal(requests.filter(request => request.id === 'unknown-request' && request.error?.code === -32601).length, 2)
  assert.ok(progress.every(message => !message.includes('unknown-event-marker')))
  const expiring = createRunApprovals(10)
  const expires = expiring.ask('project', 'run', 'node --version', new AbortController().signal)
  const expiredId = expiring.list('project', 'run')[0].id
  assert.equal(await expires, false)
  assert.equal(expiring.decide('project', 'run', expiredId, true), false)
  const approvalController = new AbortController()
  const interrupted = expiring.ask('project', 'run', 'node --version', approvalController.signal)
  approvalController.abort()
  assert.equal(await interrupted, false)
  const upstreamRequests = []
  let outcome
  const gateway = createModelGateway({
    apiKey: 'fixture-api-key-not-for-plan',
    chatgptPlan: { model: 'fixture-model', token: async () => {
      if (outcome === 'missing-login') throw new Error('fixture reauthentication required')
      return 'fixture-plan-token'
    } },
    request: async (_url, init) => {
      upstreamRequests.push(init.headers.get('authorization'))
      if (outcome === 'offline') throw new TypeError('fixture connection failed')
      if (outcome === 'timeout') throw new DOMException('fixture timeout', 'TimeoutError')
      return new Response(null, { status: outcome })
    },
  }).listen(0, '127.0.0.1')
  try {
    await once(gateway, 'listening')
    const { port } = gateway.address()
    for (const [failure, expected] of [[401, 401], [403, 403], [429, 429], ['offline', 502], ['timeout', 504], ['missing-login', 502]]) {
      outcome = failure
      const count = upstreamRequests.length
      const response = await fetch('http://127.0.0.1:' + port + '/v1/responses', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'fixture-model', input: [] }),
      })
      assert.equal(response.status, expected)
      assert.equal(upstreamRequests.length - count, outcome === 'missing-login' ? 0 : 1)
    }
    assert.ok(upstreamRequests.every(value => value === 'Bearer fixture-plan-token'))
  } finally {
    await new Promise((resolve, reject) => gateway.close(error => error ? reject(error) : resolve()))
  }
  console.log('PASS: Codex sessions, approvals and recovery; timeout, connection, auth and rate-limit errors without API fallback or turn replay')
} finally {
  await rm(directory, { recursive: true, force: true })
}

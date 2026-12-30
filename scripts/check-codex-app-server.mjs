import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
      if (method === 'turn/start') {
        turn = { id: 'turn-1' }
        send({ id, result: { turn } })
        if (params.input[0].text === 'crash') process.exit(12)
        if (params.input[0].text === 'approval') {
          setTimeout(() => send({ id: 'approval-accepted', method: 'item/commandExecution/requestApproval',
            params: { threadId: thread.id, turnId: turn.id, itemId: 'item', command: 'node --version', cwd: process.cwd(), kind: 'command' } }), 25)
        } else if (params.input[0].text !== 'hold') {
          send({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: thread.id, turnId: turn.id } })
          send({ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, item: { type: 'agentMessage', text: 'reply' } } })
          send({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: turn.id,
            tokenUsage: { total: { totalTokens: 42 } } } })
          send({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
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
  function run(prompt, signal = new AbortController().signal, onApproval) {
    return adapter.run({
      projectId: fixture, signal, prompt: 'legacy: ' + prompt,
      onApproval, onProgress(message) { progress.push(message) }, onReply: message => replies.push(message),
      session: { threadId, currentPrompt: prompt, saveThread: id => { threadId = id } },
    })
  }
  await run('first')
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
  const requests = (await readFile(transcript, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(requests.filter(request => request.method === 'thread/start').length, 1)
  assert.equal(requests.filter(request => request.method === 'thread/resume' && request.params.threadId === threadId).length, 4)
  assert.deepEqual(requests.filter(request => request.method === 'turn/start').map(request => request.params.input[0].text),
    ['legacy: first', 'second', 'crash', 'hold', 'approval'])
  assert.deepEqual(requests.find(request => request.method === 'turn/interrupt').params, { threadId, turnId: 'turn-1' })
  assert.equal(requests.filter(request => request.id === 'approval-1' && request.result?.decision === 'decline').length, 2)
  assert.equal(requests.filter(request => request.id === 'approval-accepted' && request.result?.decision === 'accept').length, 1)
  const expiring = createRunApprovals(10)
  const expires = expiring.ask('project', 'run', 'node --version', new AbortController().signal)
  const expiredId = expiring.list('project', 'run')[0].id
  assert.equal(await expires, false)
  assert.equal(expiring.decide('project', 'run', expiredId, true), false)
  const approvalController = new AbortController()
  const interrupted = expiring.ask('project', 'run', 'node --version', approvalController.signal)
  approvalController.abort()
  assert.equal(await interrupted, false)
  console.log('PASS: Codex stdio, new and resumed threads, explicit interrupt, approval denial and no crash replay')
} finally {
  await rm(directory, { recursive: true, force: true })
}

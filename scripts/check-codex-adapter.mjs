import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createCodexAgent } from '../apps/backend/dist/codex-agent.js'

const projectId = randomUUID()
const controller = new AbortController()
const messages = []
const request = {
  projectId, prompt: 'Create a test file.', signal: controller.signal,
  onProgress: message => messages.push(message),
}
const adapter = createCodexAgent({
  async execute(options) {
    assert.equal(options.projectId, projectId)
    assert.equal(options.input, request.prompt)
    assert.equal(options.command.includes(request.prompt), false)
    assert.equal(options.signal, request.signal)
    options.onOutput('stderr', 'private diagnostic')
    options.onOutput('stdout', '{"type":"thread.')
    options.onOutput('stdout', 'started"}\n{"type":"item.completed","item":{"type":"file_change"}}\n')
    options.onOutput('stdout', '{"type":"turn.completed"}')
    return { exitCode: 0, timedOut: false }
  },
})
await adapter.run(request)
assert.deepEqual(messages, ['Codex-Sitzung gestartet.', 'Codex hat Projektdateien bearbeitet.'])

const failing = createCodexAgent({
  async execute() { return { exitCode: 1, timedOut: false } },
})
await assert.rejects(failing.run(request), /nicht erfolgreich/)

const canceling = createCodexAgent({
  async execute(options) {
    controller.abort()
    options.signal.throwIfAborted()
  },
})
await assert.rejects(canceling.run(request), { name: 'AbortError' })
console.log('Codex adapter: structured events, prompt input, failure and cancellation verified')

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createClaudeAgent } from '../apps/backend/dist/claude-agent.js'

const projectId = randomUUID()
const controller = new AbortController()
const messages = []
const request = {
  projectId, prompt: 'Create a test file.', signal: controller.signal,
  onProgress: message => messages.push(message),
}
const adapter = createClaudeAgent({
  async execute(options) {
    assert.equal(options.projectId, projectId)
    assert.equal(options.input, request.prompt)
    assert.equal(options.signal, request.signal)
    options.onOutput('stdout', '{"type":"system","subtype":"init"}\n{"type":"assi')
    options.onOutput('stdout', 'stant","message":{"content":[{"type":"tool_use","name":"Write"}]}}\n')
    options.onOutput('stdout', '{"type":"result","subtype":"success","is_error":false}')
    return { exitCode: 0, timedOut: false }
  },
})
await adapter.run(request)
assert.deepEqual(messages, ['Claude-Code-Sitzung gestartet.', 'Claude Code bearbeitet Projektdateien.'])

const failing = createClaudeAgent({
  async execute(options) {
    options.onOutput('stdout', '{"type":"result","subtype":"error_during_execution","is_error":true}\n')
    return { exitCode: 0, timedOut: false }
  },
})
await assert.rejects(failing.run(request), /nicht erfolgreich/)

const canceling = createClaudeAgent({
  async execute(options) {
    controller.abort()
    options.signal.throwIfAborted()
  },
})
await assert.rejects(canceling.run(request), { name: 'AbortError' })
console.log('Claude adapter: structured events, prompt input, failure and cancellation verified')

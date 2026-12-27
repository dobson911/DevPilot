import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createProjectRuntime } from '../apps/backend/dist/project-runtime.js'

const base = await mkdtemp(join(tmpdir(), 'devpilot-runtime-'))
const projectId = randomUUID()
const project = join(base, projectId)
await mkdir(project)
await writeFile(join(base, 'outside.txt'), 'outside')

const runtime = createProjectRuntime(base, { uid: process.getuid(), gid: process.getgid() })
let output = ''
const run = await runtime.execute({
  projectId,
  command: ['node', '-e', `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const os = require('node:os')
    assert.equal(process.arch, 'arm64')
    assert.notEqual(process.getuid(), 0)
    assert.equal(fs.existsSync('/var/run/docker.sock'), false)
    assert.equal(fs.existsSync('/outside.txt'), false)
    assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo'])
    assert.throws(() => fs.writeFileSync('/etc/devpilot-check', 'readonly'))
    fs.writeFileSync('test-output.txt', 'ok')
    console.log('container checks passed')
  `],
  onOutput: (_, chunk) => { output += chunk },
})
assert.equal(run.exitCode, 0, output)
assert.match(output, /container checks passed/)
assert.equal(await readFile(join(project, 'test-output.txt'), 'utf8'), 'ok')

const lineInput = new PassThrough()
lineInput.end('cd /workspace\nprintf "%s" terminal > shell-output.txt\nexit\n')
const shell = await runtime.execute({ projectId, command: ['/bin/sh', '-i'], input: lineInput, timeoutSeconds: 10 })
assert.equal(shell.exitCode, 0)
assert.equal(await readFile(join(project, 'shell-output.txt'), 'utf8'), 'terminal')

const timed = await runtime.execute({ projectId, command: ['sleep', '30'], timeoutSeconds: 1 })
assert.equal(timed.timedOut, true)

const cancellation = new AbortController()
const abortable = runtime.execute({
  projectId,
  command: ['node', '-e', 'console.log("ready"); setTimeout(() => {}, 30000)'],
  signal: cancellation.signal,
  onOutput: (_, chunk) => { if (chunk.includes('ready')) cancellation.abort() },
})
await assert.rejects(abortable, { name: 'AbortError' })
const remaining = execFileSync('docker', ['ps', '-aq', '--filter', 'label=devpilot.project=' + projectId], { encoding: 'utf8' })
assert.equal(remaining.trim(), '')
console.log('ARM64: project isolation, write access, timeout, cancellation and cleanup verified')

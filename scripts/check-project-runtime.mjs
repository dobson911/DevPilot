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

const worktreeId = randomUUID()
const runtime = createProjectRuntime(base, { uid: process.getuid(), gid: process.getgid() }, undefined,
  id => id === worktreeId ? { projectId } : undefined)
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

async function git(operation, id = projectId, manageWorktreeId) {
  let text = ''
  const run = await runtime.execute({
    projectId: id, manageWorktreeId,
    command: ['node', '/usr/local/lib/devpilot/git-operations.mjs'],
    input: JSON.stringify(operation),
    onOutput: (stream, chunk) => { if (stream === 'stdout') text += chunk },
  })
  assert.equal(run.exitCode, 0)
  const { result, error } = JSON.parse(text)
  return { ...result, ...(error ? { error } : {}) }
}
assert.equal((await git({ operation: 'init' })).initialized, true)
assert.match((await git({ operation: 'diff', path: 'test-output.txt' })).text, /\+ok/)
assert.ok((await git({ operation: 'commit', paths: ['test-output.txt'], message: 'ARM64 fixture' })).commit)
assert.ok((await git({ operation: 'status' })).changes.some(change => change.path === 'shell-output.txt'))

await mkdir(join(project, 'allowed'))
await writeFile(join(project, 'protected.txt'), 'protected')
const restricted = await runtime.execute({
  projectId, writableDirectories: ['allowed'],
  command: ['node', '-e', `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    fs.writeFileSync('allowed/restricted.txt', 'ok')
    assert.throws(() => fs.writeFileSync('protected.txt', 'failed'))
    fs.symlinkSync('../protected.txt', 'allowed/link')
    assert.throws(() => fs.writeFileSync('allowed/link', 'failed'))
    assert.throws(() => fs.linkSync('protected.txt', 'allowed/hardlink'))
  `],
})
assert.equal(restricted.exitCode, 0)
assert.equal(await readFile(join(project, 'protected.txt'), 'utf8'), 'protected')
assert.equal(await readFile(join(project, 'allowed', 'restricted.txt'), 'utf8'), 'ok')

const pending = await git({ operation: 'snapshot' })
const shellChange = pending.entries.find(entry => entry.path === 'shell-output.txt')
assert.ok(shellChange.fingerprint)
await writeFile(join(project, 'shell-output.txt'), 'stale')
assert.match((await git({ operation: 'commit', paths: ['shell-output.txt'], message: 'stale',
  expected: { 'shell-output.txt': shellChange.fingerprint } })).error, /Arbeitsstand/)
const slot = join(base, '.worktrees', worktreeId)
await mkdir(slot, { recursive: true })
const linked = await git({ operation: 'worktree-add', worktreeId }, projectId, worktreeId)
assert.equal(linked.branch, 'devpilot/' + worktreeId, JSON.stringify(linked))
assert.equal((await git({ operation: 'status' }, worktreeId)).initialized, true)
const worktree = join(slot, worktreeId)
assert.equal(await readFile(join(worktree, 'test-output.txt'), 'utf8'), 'ok')
await writeFile(join(worktree, 'test-output.txt'), 'worktree only')
assert.equal(await readFile(join(project, 'test-output.txt'), 'utf8'), 'ok')
assert.match((await git({ operation: 'worktree-remove', worktreeId }, projectId, worktreeId)).error, /lokale/)
const featureCommit = (await git({ operation: 'commit', paths: ['test-output.txt'], message: 'Separate branch' }, worktreeId)).commit
assert.ok(featureCommit)
const exported = await git({ operation: 'export-branch', commit: featureCommit }, worktreeId)
assert.equal(exported.commit, featureCommit)
assert.equal(exported.branch, 'devpilot/' + worktreeId)
assert.ok(Buffer.from(exported.bundle, 'base64').includes(Buffer.from('bundle')))
assert.equal((await git({ operation: 'worktree-remove', worktreeId }, projectId, worktreeId)).removed, true)
assert.equal(await readFile(join(project, 'shell-output.txt'), 'utf8'), 'stale')
const buildCheckout = await git({ operation: 'release-add', worktreeId, commit: featureCommit }, projectId, worktreeId)
assert.equal(buildCheckout.created, true, JSON.stringify(buildCheckout))
assert.equal(await readFile(join(worktree, 'test-output.txt'), 'utf8'), 'worktree only')
await writeFile(join(worktree, 'generated.html'), 'throwaway output')
assert.equal((await git({ operation: 'release-remove', worktreeId }, projectId, worktreeId)).removed, true)
assert.equal(await readFile(join(project, 'test-output.txt'), 'utf8'), 'ok')

const checkpointId = randomUUID()
assert.equal((await git({ operation: 'checkpoint', runId: checkpointId, phase: 'before' })).saved, true)
await writeFile(join(project, 'test-output.txt'), 'modified')
await writeFile(join(project, 'temporary.txt'), 'new')
assert.equal((await git({ operation: 'checkpoint', runId: checkpointId, phase: 'after' })).saved, true)
await writeFile(join(project, 'test-output.txt'), 'conflict')
assert.match((await git({ operation: 'restore-checkpoint', runId: checkpointId })).error, /seit dem Lauf/)
await writeFile(join(project, 'test-output.txt'), 'modified')
assert.equal((await git({ operation: 'restore-checkpoint', runId: checkpointId })).restored, true)
assert.equal(await readFile(join(project, 'test-output.txt'), 'utf8'), 'ok')
assert.equal(await readFile(join(project, 'shell-output.txt'), 'utf8'), 'stale')

await assert.rejects(readFile(join(project, 'temporary.txt')), { code: 'ENOENT' })

const pythonRuntime = createProjectRuntime(base, { uid: process.getuid(), gid: process.getgid() },
  undefined, undefined, () => 'python311')
const python = await pythonRuntime.execute({
  projectId, command: ['python3', '-c', `
import os, sys
assert sys.version_info[:2] == (3, 11)
assert os.environ['DEVPILOT_TOOLCHAIN'] == 'python311'
assert os.environ['PIP_NO_INDEX'] == '1'
with open('/pkg-cache/test', 'w') as cached:
    cached.write('warm')
`],
})
assert.equal(python.exitCode, 0)
const freshCache = await pythonRuntime.execute({ projectId, command: ['test', '!', '-e', '/pkg-cache/test'] })
assert.equal(freshCache.exitCode, 0)

const previewController = new AbortController()
let previewReady
let connectPreview
const waiting = new Promise(resolve => { previewReady = resolve })
const previewTask = runtime.execute({
  projectId, signal: previewController.signal, onContainer: connect => { connectPreview = connect },
  command: ['node', '-e', `
    require('node:http').createServer((req, res) => res.end('sandbox preview'))
      .listen(4312, '127.0.0.1', () => console.log('ready'))
  `],
  onOutput: (_, chunk) => { if (chunk.includes('ready')) previewReady() },
})
const previewStopped = assert.rejects(previewTask, { name: 'AbortError' })
try {
  await Promise.race([waiting, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('Preview did not start')), 10000)
    timeout.unref()
  })])
  const tunnel = connectPreview(4312)
  let response = ''
  tunnel.stdout.on('data', chunk => { response += chunk })
  tunnel.stdin.end('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')
  await new Promise((resolve, reject) => { tunnel.once('close', resolve); tunnel.once('error', reject) })
  assert.match(response, /sandbox preview/)
} finally {
  previewController.abort()
  await previewStopped
}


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

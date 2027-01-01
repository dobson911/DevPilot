import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { registerGitHub } from '../apps/backend/dist/github-projects.js'

const crashProbe = process.argv[2] === '--crash-during-push'
const directory = crashProbe ? process.argv[3] : await mkdtemp(join(tmpdir(), 'devpilot-github-'))
let app = Fastify()
const commit = 'a'.repeat(40)
const branchName = 'devpilot/00000000-0000-4000-8000-000000000022'
const calls = []
let created = false
let authFailure = 0
let checksForbidden = false
let remoteSha = commit
let pushFailure
let remoteUnavailable = false
let repositoryId = 5
let repositorySlug = 'owner/private'
let pushAllowed = true
let moved = false
let requestsToGitHub = 0
let importCount = 0
let emptyRepository = false
let githubOffline = false
function register(app) {
  registerGitHub(app, {
    directory, token: 'fixture-only', allowed: new Set(['owner/private']),
    projectExists: id => id === 'project' || id === 'other',
    repository: () => ({ slug: 'owner/private', base: 'main', remoteId: 5 }),
    workspace: id => id === 'workspace' ? { projectId: 'project' } : undefined,
    importProject: () => { importCount++; return { id: 'imported' } },
    acquireProject: () => () => {},
    branch: async (_id, expected) => ({ branch: branchName, commit, ...(expected ? { bundle: 'YQ==' } : {}) }),
    runGit: async (_directory, args, token) => {
      calls.push({ args, token })
      if (args[0] === 'ls-remote') {
        assert.equal(token, 'fixture-only')
        if (remoteUnavailable) throw new Error('Remote offline')
        return remoteSha ? remoteSha + '\trefs/heads/' + branchName : ''
      }
      if (args[0] === 'push' && crashProbe) process.kill(process.pid, 'SIGKILL')
      if (args[0] === 'push' && pushFailure) throw new Error(pushFailure)
      return args[0] === 'rev-parse' ? commit : ''
    },
    fetchGitHub: async (url, options) => {
      const link = new URL(String(url))
      requestsToGitHub++
      assert.equal(options.redirect, 'manual')
      assert.equal(link.hostname, 'api.github.com')
      const privateRepo = link.pathname.includes('/private')
      assert.equal(options.headers.Authorization, privateRepo ? 'Bearer fixture-only' : undefined)
      if (githubOffline) throw new TypeError('Fixture DNS/network failure')
      if (authFailure) return new Response('', { status: authFailure })
      if (moved) return new Response(null, { status: 301, headers: { Location: 'https://api.github.com/repos/owner/renamed' } })
      if (link.pathname.endsWith('/branches')) return Response.json(emptyRepository ? [] : [{ name: 'feature', commit: { sha: commit }, protected: true }], { headers: { link: '<https://api.github.com/next>; rel="next"' } })
      if (options.method === 'POST') {
        assert.deepEqual(JSON.parse(options.body), { title: 'Review', head: branchName, base: 'main', draft: true })
        created = true
        return Response.json({ number: 7, head: { sha: commit } })
      }
      if (link.pathname.includes('/git/ref/heads/')) return Response.json({ object: { sha: remoteSha } })
      if (link.pathname.endsWith('/pulls')) return Response.json(created ? [{ number: 7, head: { sha: commit } }] : [])
      if (link.pathname.endsWith('/check-runs')) {
        if (checksForbidden) return new Response(null, { status: 403 })
        assert.match(link.pathname, new RegExp(commit))
        return Response.json({ check_runs: [{ name: 'CI', status: 'completed', conclusion: 'success' }] })
      }
      return Response.json({ id: repositoryId, full_name: privateRepo ? repositorySlug : 'owner/public', private: privateRepo, size: emptyRepository ? 0 : 15, default_branch: 'main', permissions: { push: pushAllowed } })
    },
  })
}
register(app)

if (crashProbe) {
  await app.inject({ method: 'POST', url: '/api/projects/project/github/workspace',
    payload: { action: 'push', branch: branchName, commit, confirmed: true } })
  throw new Error('Crash probe unexpectedly returned')
}

try {
  assert.equal((await app.inject({ method: 'POST', url: '/api/github/import', payload: { repo: 'https://other.invalid/repo' } })).statusCode, 400)
  assert.equal((await app.inject('/api/github/repositories?search=private')).json().repositories[0].id, 5)
  assert.equal((await app.inject('/api/github/repositories/owner/private/branches')).json().hasNext, true)
  const pick = sha => app.inject({ method: 'POST', url: '/api/github/import', payload: { repo: 'owner/private', branch: 'feature', sha, remoteId: 5 } })
  const stale = await pick('b'.repeat(40))
  assert.equal(stale.statusCode, 409)
  assert.equal(stale.json().code, 'GITHUB_STALE_REF')
  assert.equal(importCount, 0)
  assert.ok(calls.every(call => call.args[0] !== 'checkout'))

  const gitCallsBefore = calls.length
  emptyRepository = true
  const empty = await pick(commit)
  assert.equal(empty.statusCode, 422)
  assert.equal(empty.json().code, 'GITHUB_EMPTY_REPOSITORY')
  assert.deepEqual((await app.inject('/api/github/repositories/owner/private/branches')).json().branches, [])
  emptyRepository = false

  githubOffline = true
  const requestsBeforeOffline = requestsToGitHub
  const offline = await pick(commit)
  assert.equal(offline.statusCode, 502)
  assert.equal(offline.json().code, 'GITHUB_UNAVAILABLE')
  assert.equal(requestsToGitHub - requestsBeforeOffline, 1)
  assert.equal(calls.length, gitCallsBefore)
  assert.equal(importCount, 0)
  githubOffline = false
  assert.equal((await pick(commit)).statusCode, 201)
  assert.equal(importCount, 1)
  assert.ok(calls.some(call => call.args.includes('--branch=feature')))
  for (const repo of ['owner/public', 'owner/private']) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/github/import', payload: { repo } })).statusCode, 201)
  }
  assert.equal(calls.find(call => call.args.includes('https://github.com/owner/public.git')).token, undefined)
  assert.equal(calls.find(call => call.args.includes('https://github.com/owner/private.git')).token, 'fixture-only')
  const url = '/api/projects/project/github/workspace'
  const submit = (target, sha = commit) => app.inject({ method: 'POST', url: target,
    payload: { title: 'Review', commit: sha, confirmed: true } })
  assert.equal((await submit('/api/projects/other/github/workspace')).statusCode, 403)
  assert.equal((await submit(url, 'b'.repeat(40))).statusCode, 409)
  const publish = (action, branch = branchName) => app.inject({ method: 'POST', url, payload: { title: 'Review', commit, branch, confirmed: true, action } })
  assert.equal((await publish('push', branchName.replace(/22$/, '33'))).statusCode, 409)
  assert.equal((await publish('push')).json().sha, commit)
  assert.equal(created, false)
  const pushes = calls.filter(call => call.args[0] === 'push').length
  remoteSha = 'b'.repeat(40)
  assert.equal((await publish('draft')).statusCode, 409)
  assert.equal(created, false)
  remoteSha = commit
  assert.equal((await publish('draft')).json().number, 7)
  assert.equal(calls.filter(call => call.args[0] === 'push').length, pushes)
  const push = calls.find(call => call.args[0] === 'push')
  assert.ok(push.args.includes('refs/heads/exported:refs/heads/' + branchName))
  assert.equal((await app.inject(url)).json().checks[0].conclusion, 'success')
  const visible = (await app.inject(url)).json().pull
  assert.ok(visible)
  checksForbidden = true
  const restricted = await app.inject(url)
  assert.equal(restricted.statusCode, 200)
  assert.deepEqual(restricted.json().pull, visible)
  assert.deepEqual(restricted.json().checks, [])
  for (const status of [401, 403, 404, 429]) {
    authFailure = status
    const before = calls.length
    const refused = await publish('push')
    assert.equal(refused.statusCode, status === 429 ? 422 : 403)
    if (status === 429) assert.match(refused.body, /HTTP 429/)
    else assert.equal(refused.json().code, 'GITHUB_ACCESS_CHANGED')
    assert.equal(calls.length, before)
  }
  authFailure = 0

  const writesBefore = calls.length
  for (const change of ['redirect', 'renamed', 'replacement']) {
    moved = change === 'redirect'
    repositorySlug = change === 'renamed' ? 'owner/renamed' : 'owner/private'
    repositoryId = change === 'replacement' ? 99 : 5
    const requestsBefore = requestsToGitHub
    const status = await app.inject(url)
    assert.equal(status.statusCode, 409)
    assert.equal(status.json().code, 'GITHUB_REPOSITORY_CHANGED')
    assert.equal((await publish('push')).json().code, 'GITHUB_REPOSITORY_CHANGED')
    assert.equal((await publish('draft')).json().code, 'GITHUB_REPOSITORY_CHANGED')
    assert.equal(requestsToGitHub - requestsBefore, 3)
    const importAttempt = await pick(commit)
    assert.equal(importAttempt.statusCode, 409)
    assert.equal(calls.length, writesBefore)
  }
  repositoryId = 5
  repositorySlug = 'owner/private'
  pushAllowed = false
  const readOnly = await app.inject(url)
  assert.equal(readOnly.statusCode, 200)
  assert.equal(readOnly.json().writable, false)
  assert.deepEqual(readOnly.json().pull, visible)
  for (const action of ['push', 'draft']) {
    const refused = await publish(action)
    assert.equal(refused.statusCode, 403)
    assert.equal(refused.json().code, 'GITHUB_ACCESS_CHANGED')
  }
  assert.equal(calls.length, writesBefore)
  pushAllowed = true
  assert.equal((await app.inject(url)).json().writable, true)

  const pushCount = () => calls.filter(call => call.args[0] === 'push').length
  for (const [failure, actualHead] of [
    ['non-fast-forward', 'b'.repeat(40)],
    ['protected branch hook declined', null],
    ['connection interrupted after remote write', commit],
  ]) {
    pushFailure = failure
    remoteSha = actualHead
    const before = pushCount()
    assert.equal((await publish('push')).json().code, 'PUSH_RECOVERY_REQUIRED')
    assert.equal(pushCount(), before + 1)
    await app.close()
    app = Fastify()
    register(app)
    assert.equal((await app.inject(url)).json().pendingPush, true)
    assert.equal((await publish('push')).json().code, 'PUSH_RECOVERY_REQUIRED')
    assert.equal((await publish('draft')).json().code, 'PUSH_RECOVERY_REQUIRED')
    remoteUnavailable = true
    assert.equal((await publish('reconcile')).statusCode, 422)
    assert.equal((await app.inject(url)).json().pendingPush, true)
    remoteUnavailable = false
    assert.deepEqual((await publish('reconcile')).json(), { sha: commit, published: actualHead === commit })
    assert.equal((await app.inject(url)).json().pendingPush, undefined)
    assert.equal(pushCount(), before + 1)
  }
  assert.ok(calls.filter(call => call.args[0] === 'push').every(call => !call.args.some(arg => arg.startsWith('--force') || arg.startsWith('+'))))
  const beforeCrash = pushCount()
  await app.close()
  const interrupted = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--crash-during-push', directory], {
    timeout: 10000, stdio: 'pipe',
  })
  assert.ifError(interrupted.error)
  assert.equal(interrupted.stderr.toString(), '')
  if (process.platform === 'win32') assert.equal(interrupted.status, 1)
  else assert.equal(interrupted.signal, 'SIGKILL')
  app = Fastify()
  register(app)
  assert.equal((await app.inject(url)).json().pendingPush, true)
  assert.equal((await publish('push')).json().code, 'PUSH_RECOVERY_REQUIRED')
  assert.deepEqual((await publish('reconcile')).json(), { sha: commit, published: true })
  assert.equal(pushCount(), beforeCrash)
  console.log('PASS: remote rename, replacement and revoked access; protected refs, rate limits and push recovery without replay')
} finally {
  await app.close()
  await rm(directory, { force: true, recursive: true })
}

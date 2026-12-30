import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerGitHub } from '../apps/backend/dist/github-projects.js'

const directory = await mkdtemp(join(tmpdir(), 'devpilot-github-'))
const app = Fastify()
const commit = 'a'.repeat(40)
const branchName = 'devpilot/00000000-0000-4000-8000-000000000022'
const calls = []
let created = false
let expired = false
let checksForbidden = false
let remoteSha = commit
registerGitHub(app, {
  directory, token: 'fixture-only', allowed: new Set(['owner/private']),
  projectExists: id => id === 'project' || id === 'other',
  repository: () => ({ slug: 'owner/private', base: 'main' }),
  workspace: id => id === 'workspace' ? { projectId: 'project' } : undefined,
  importProject: () => ({ id: 'imported' }),
  acquireProject: () => () => {},
  branch: async (_id, expected) => ({ branch: branchName, commit, ...(expected ? { bundle: 'YQ==' } : {}) }),
  runGit: async (_directory, args, token) => {
    calls.push({ args, token })
    return args[0] === 'rev-parse' ? commit : ''
  },
  fetchGitHub: async (url, options) => {
    const link = new URL(String(url))
    assert.equal(link.hostname, 'api.github.com')
    const privateRepo = link.pathname.includes('/private')
    assert.equal(options.headers.Authorization, privateRepo ? 'Bearer fixture-only' : undefined)
    if (expired) return new Response('', { status: 401 })
    if (link.pathname.endsWith('/branches')) return Response.json([{ name: 'feature', commit: { sha: commit }, protected: true }], { headers: { link: '<https://api.github.com/next>; rel="next"' } })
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
    return Response.json({ id: 5, full_name: privateRepo ? 'owner/private' : 'owner/public', private: privateRepo, size: 15, default_branch: 'main' })
  },
})

try {
  assert.equal((await app.inject({ method: 'POST', url: '/api/github/import', payload: { repo: 'https://other.invalid/repo' } })).statusCode, 400)
  assert.equal((await app.inject('/api/github/repositories?search=private')).json().repositories[0].id, 5)
  assert.equal((await app.inject('/api/github/repositories/owner/private/branches')).json().hasNext, true)
  const pick = sha => app.inject({ method: 'POST', url: '/api/github/import', payload: { repo: 'owner/private', branch: 'feature', sha, remoteId: 5 } })
  assert.equal((await pick('b'.repeat(40))).statusCode, 409)
  assert.equal((await pick(commit)).statusCode, 201)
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
  expired = true
  const refused = await app.inject({ method: 'POST', url: '/api/github/import', payload: { repo: 'owner/private' } })
  assert.equal(refused.statusCode, 422)
  assert.match(refused.body, /HTTP 401/)
  console.log('PASS: repository allowlist, import, commit verification, draft PR and checks using a GitHub fixture')
} finally {
  await app.close()
  await rm(directory, { force: true, recursive: true })
}

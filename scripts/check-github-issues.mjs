import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerGitHub } from '../apps/backend/dist/github-projects.js'

const directory = await mkdtemp(join(tmpdir(), 'devpilot-issues-'))
const prefix = '/api/projects/project/github/issues'
const items = [{ number: 1, title: 'Initial issue', body: '', state: 'open', labels: [] },
  { number: 2, title: 'A pull request', body: '', state: 'open', labels: [], pull_request: {} }]
const comments = []
let writes = 0
let lostResponse = true
let remoteId = 7

function open() {
  const app = Fastify()
  registerGitHub(app, {
    directory, issueStateDirectory: directory, token: 'fixture-only', allowed: new Set(['owner/private']),
    projectExists: id => ['project', 'legacy'].includes(id),
    repository: id => ({ slug: 'owner/private', base: 'main', remoteId: id === 'project' ? 7 : undefined }),
    importProject: () => { throw new Error('Unexpected import') },
    acquireProject: () => () => {},
    workspace: () => undefined,
    async fetchGitHub(url, options) {
      const path = new URL(url).pathname.replace('/repos/owner/private', '')
      assert.equal(options.headers.Authorization, 'Bearer fixture-only')
      if (!path) return Response.json({ id: remoteId, full_name: 'owner/private', private: true, size: 12, default_branch: 'main' })
      if (path === '/labels') return Response.json([{ name: 'bug' }])
      if (path === '/issues' && options.method === 'GET') return Response.json(items, { headers: { link: '<https://api.github.com/next>; rel="next"' } })
      if (path === '/issues' && options.method === 'POST') {
        writes++
        const created = { number: items.length + 1, ...JSON.parse(options.body), state: 'open', labels: [] }
        items.push(created)
        if (lostResponse) { lostResponse = false; throw new Error('timeout after acceptance') }
        return Response.json(created)
      }
      const [, number, suffix] = /^\/issues\/(\d+)(\/comments)?$/.exec(path) ?? []
      const issue = items.find(item => item.number === Number(number))
      if (!issue) return new Response(null, { status: 404 })
      if (suffix && options.method === 'GET') return Response.json(comments)
      if (suffix && options.method === 'POST') {
        writes++
        const created = { id: comments.length + 1, ...JSON.parse(options.body), user: { login: 'fixture' }, created_at: '2026-01-01' }
        comments.push(created)
        return Response.json(created)
      }
      if (options.method === 'PATCH') {
        writes++
        const patch = JSON.parse(options.body)
        Object.assign(issue, patch, patch.labels ? { labels: patch.labels.map(name => ({ name })) } : {})
      }
      return Response.json(issue)
    },
  })
  return app
}

let app = open()
const post = (body, route = prefix) => app.inject({ method: 'POST', url: route + '/actions',
  payload: { key: randomUUID(), confirmed: true, ...body } })
try {
  const list = (await app.inject(prefix)).json()
  assert.equal(list.writable, true)
  assert.equal(list.hasNext, true)
  assert.deepEqual(list.issues.map(issue => issue.number), [1])
  assert.equal((await app.inject(prefix + '/2')).statusCode, 404)
  assert.equal((await app.inject(prefix + '/labels')).json().labels[0], 'bug')
  assert.equal((await post({ action: 'close', number: 1, confirmed: false })).statusCode, 400)
  assert.equal((await post({ action: 'close', number: 1 }, prefix.replace('/project/', '/legacy/'))).statusCode, 403)
  const create = { key: randomUUID(), action: 'create', title: 'New fixture' }
  assert.equal((await post(create)).statusCode, 502)
  await app.close()
  app = open()
  assert.deepEqual((await post(create)).json(), { number: 3 })
  assert.equal(writes, 1)
  assert.equal((await post({ ...create, title: 'Changed' })).statusCode, 409)
  assert.equal((await app.inject(prefix + '/3')).json().body, '')
  const comment = { key: randomUUID(), action: 'comment', number: 3, body: 'Test comment' }
  assert.equal((await post(comment)).statusCode, 200)
  assert.equal((await post(comment)).statusCode, 200)
  assert.equal(writes, 2)
  assert.equal((await app.inject(prefix + '/3/comments')).json().comments[0].body, 'Test comment')
  for (const [action, fields] of [['edit', { title: 'Edited', body: 'Text' }], ['close', {}], ['reopen', {}], ['labels', { labels: ['bug'] }]]) {
    assert.equal((await post({ action, number: 3, ...fields })).statusCode, 200)
  }
  assert.deepEqual((await app.inject(prefix + '/3')).json().labels, ['bug'])
  remoteId = 8
  assert.equal((await post({ action: 'close', number: 3 })).statusCode, 403)
  assert.equal(writes, 6)
  console.log('PASS: issue paging, PR filter, permissions, create reconciliation after restart, edits, state, comments and labels')
} finally {
  await app.close()
  await rm(directory, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import Fastify from 'fastify'
import { DeploymentBuildFailure, registerDeployments } from '../apps/backend/dist/project-deployments.js'

const data = await mkdtemp(join(tmpdir(), 'devpilot-release-'))
const first = '1'.repeat(40)
const second = '2'.repeat(40)
const failure = '3'.repeat(40)
let app
let memoryBlocked = false
async function open() {
  app = Fastify()
  return registerDeployments(app, data, {
    checkHostMemory: () => memoryBlocked ? { code: 'HOST_MEMORY_LOW', message: 'Test fixture: low memory' } : undefined,
    projectExists: id => id === 'fixture',
    acquireProject: () => () => {},
    async build(_id, commit, target) {
      await mkdir(target)
      if (commit === failure) throw new DeploymentBuildFailure(7)
      await writeFile(join(target, 'index.html'), commit)
    },
  })
}
const api = '/api/projects/fixture/deployment'
async function publish(commit) {
  const result = await app.inject({ method: 'POST', url: api, payload: { commit } })
  assert.equal(result.statusCode, 202, result.body)
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = (await app.inject(api)).json()
    if (!state.building) return state
    await delay(20)
  }
  assert.fail('Build did not finish')
}
try {
  let deployments = await open()
  assert.equal((await app.inject({ method: 'POST', url: api, payload: { commit: first } })).statusCode, 409)
  for (const sha of [first, second, failure]) deployments.verify('fixture', sha)
  memoryBlocked = true
  const refused = await app.inject({ method: 'POST', url: api, payload: { commit: first } })
  assert.equal(refused.statusCode, 503)
  assert.equal(refused.json().code, 'HOST_MEMORY_LOW')
  assert.equal((await app.inject(api)).json().building, false)
  memoryBlocked = false
  assert.equal((await publish(first)).active.sha, first)
  const updated = await publish(second)
  assert.equal(updated.active.sha, second)
  assert.equal(updated.previous.sha, first)
  const failed = await publish(failure)
  assert.equal(failed.active.sha, second)
  assert.match(failed.error, /Exit-Code 7/)
  assert.match(failed.error, /Build-Schnellaktion/)
  await app.close()
  deployments = await open()
  assert.equal(deployments.active('fixture'), updated.active.id)
  const rolled = await app.inject({ method: 'POST', url: api + '/rollback' })
  assert.equal(rolled.json().active.sha, first)
  assert.equal(deployments.isActive(updated.active.id), false)
  console.log('PASS: verified commits, atomic activation, failed build preservation and persistent rollback')
} finally {
  await app?.close()
  await rm(data, { force: true, recursive: true })
}

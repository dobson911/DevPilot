import type { HostMemoryCheck } from './host-memory.js'
import type { FastifyInstance } from 'fastify'
import type { AcquireProject } from './project-locks.js'
import { openVersionedStore } from './sqlite-store.js'
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listProjectFiles, readProjectBytes } from './project-files.js'

export async function copyBuild(directory: string, workspaceId: string, target: string) {
  await readProjectBytes(directory, workspaceId, 'dist/index.html', 1024 * 1024)
  let files = 0
  let bytes = 0

  async function copy(relative: string, path: string) {
    await mkdir(path)
    const listing = await listProjectFiles(directory, workspaceId, relative)
    if (listing.truncated) throw new Error('Das Veröffentlichungsverzeichnis enthält zu viele Einträge.')
    for (const entry of listing.entries) {
      if (entry.name.startsWith('.')) continue
      const source = `${relative}/${entry.name}`
      const destination = join(path, entry.name)
      if (entry.kind === 'directory') {
        await copy(source, destination)
      } else {
        const content = await readProjectBytes(directory, workspaceId, source, 8 * 1024 * 1024)
        bytes += content.length
        if (++files > 1000 || bytes > 32 * 1024 * 1024) throw new Error('Die Testversion überschreitet das Größenlimit.')
        await writeFile(destination, content, { flag: 'wx' })
      }
    }
  }

  await copy('dist', target)
}

export class DeploymentBuildFailure extends Error {
  readonly exitCode: number

  constructor(exitCode: number) {
    super('Deployment build failed')
    this.exitCode = exitCode
  }
}

export async function registerDeployments(app: FastifyInstance, data: string, options: {
  checkHostMemory?: HostMemoryCheck
  projectExists(id: string): boolean
  acquireProject: AcquireProject
  build?: (id: string, commit: string, target: string) => Promise<void>
}) {
  const directory = join(data, 'deployments')
  await mkdir(directory, { recursive: true })
  const db = openVersionedStore(join(data, 'deployments.sqlite'), [db => db.exec(`
    CREATE TABLE IF NOT EXISTS verified_builds (
      project_id TEXT NOT NULL, sha TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (project_id, sha)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS releases (
      id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, sha TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS deployment_targets (
      project_id TEXT PRIMARY KEY NOT NULL, active TEXT NOT NULL REFERENCES releases(id),
      previous TEXT REFERENCES releases(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deployment_active ON deployment_targets(active);
  `)])
  app.addHook('onClose', async () => db.close())
  const verify = db.prepare('INSERT OR REPLACE INTO verified_builds VALUES (?, ?, ?)')
  const lastVerified = db.prepare('SELECT sha FROM verified_builds WHERE project_id = ? ORDER BY created_at DESC LIMIT 10')
  const insertRelease = db.prepare('INSERT INTO releases VALUES (?, ?, ?, ?)')
  const target = db.prepare('SELECT active, previous FROM deployment_targets WHERE project_id = ?')
  const release = db.prepare('SELECT id, sha, created_at AS createdAt FROM releases WHERE id = ?')
  const updateTarget = db.prepare('INSERT INTO deployment_targets VALUES (?, ?, NULL) ON CONFLICT(project_id) DO UPDATE SET previous = active, active = excluded.active')
  const rollback = db.prepare('UPDATE deployment_targets SET active = previous, previous = active WHERE project_id = ? AND previous IS NOT NULL')
  const active = db.prepare('SELECT 1 FROM deployment_targets WHERE active = ?')
  const releaseCount = db.prepare('SELECT COUNT(*) AS count FROM releases WHERE project_id = ?')
  const background = new Map<string, Promise<void>>()
  app.addHook('preClose', async () => { await Promise.allSettled(background.values()) })
  const errors = new Map<string, string>()
  type ProjectParams = { Params: { id: string } }

  function state(id: string) {
    const row = target.get(id)
    return {
      available: Boolean(options.build), building: background.has(id), error: errors.get(id),
      active: row?.active ? release.get(String(row.active)) : null,
      previous: row?.previous ? release.get(String(row.previous)) : null,
      verified: lastVerified.all(id).map(value => value.sha),
    }
  }

  app.get<ProjectParams>('/api/projects/:id/deployment', async (request, reply) => {
    const { id } = request.params
    return options.projectExists(id) ? state(id) : reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  })
  app.post<ProjectParams & { Body: { commit: string } }>('/api/projects/:id/deployment', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['commit'],
      properties: { commit: { type: 'string', pattern: '^[a-f0-9]{40}$' } } } },
  }, async (request, reply) => {
    const { id } = request.params
    const { commit } = request.body
    const build = options.build
    if (!options.projectExists(id) || !build) return reply.code(404).send({ message: 'Deployment nicht verfügbar.' })
    if (!lastVerified.all(id).some(value => value.sha === commit)) return reply.code(409).send({ message: 'Für diesen Commit fehlt ein erfolgreicher Build.' })
    if (background.size || Number(releaseCount.get(id)?.count) >= 30) return reply.code(409).send({ message: 'Ein Deployment läuft oder das Versionslimit ist erreicht.' })
    const memoryBlock = options.checkHostMemory?.()
    if (memoryBlock) return reply.code(503).send(memoryBlock)
    const unlock = options.acquireProject(id)
    if (!unlock) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
    const releaseId = randomUUID()
    errors.delete(id)
    const job = Promise.resolve().then(async () => {
      const artifact = join(directory, releaseId)
      try {
        await build(id, commit, artifact)
        db.exec('BEGIN IMMEDIATE')
        insertRelease.run(releaseId, id, commit, new Date().toISOString())
        updateTarget.run(id, releaseId)
        db.exec('COMMIT')
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        errors.set(id, error instanceof DeploymentBuildFailure
          ? 'Der Build ist fehlgeschlagen (Exit-Code ' + error.exitCode + '). Prüfe die Build-Schnellaktion und veröffentliche danach erneut.'
          : 'Der Build oder die Veröffentlichung ist fehlgeschlagen. Prüfe die Build-Schnellaktion und den Inhalt von dist/.')
        await rm(artifact, { recursive: true, force: true }).catch(() => undefined)
      } finally {
        background.delete(id)
        unlock()
      }
    })
    background.set(id, job)
    return reply.code(202).send(state(id))
  })
  app.post<ProjectParams>('/api/projects/:id/deployment/rollback', async (request, reply) => {
    const { id } = request.params
    if (!options.projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if (background.has(id) || !rollback.run(id).changes) return reply.code(409).send({ message: 'Kein Versionswechsel verfügbar.' })
    return state(id)
  })

  return {
    active(id: string) { return target.get(id)?.active as string | undefined },
    isActive(id: string) { return Boolean(active.get(id)) },
    verify(id: string, commit: string) { verify.run(id, commit, new Date().toISOString()) },
    directory,
  }
}

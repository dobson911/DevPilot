import { randomUUID } from 'node:crypto'
import { chownSync, mkdirSync, renameSync, readdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { openVersionedStore } from './sqlite-store.js'

export type Project = { id: string; name: string; createdAt: string }

export const projectIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

export function openProjects(dataDirectory: string, owner?: { uid: number; gid: number }) {
  const projectDirectory = join(dataDirectory, 'projects')
  mkdirSync(projectDirectory, { recursive: true })
  const database = openVersionedStore(join(dataDirectory, 'devpilot.sqlite'), [database => database.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS project_workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        session_id TEXT NOT NULL,
        ready INTEGER NOT NULL DEFAULT 0,
        UNIQUE (project_id, session_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS github_projects (
        project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
        slug TEXT NOT NULL, base TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS project_toolchains (
        project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
        profile TEXT NOT NULL CHECK (profile IN ('node24', 'python311'))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS project_rules (
        project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
        rules TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS project_checks (
        project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
        commands TEXT NOT NULL
      ) STRICT;
  `), database => database.exec(`
    ALTER TABLE github_projects ADD COLUMN remote_id INTEGER;
    ALTER TABLE github_projects ADD COLUMN base_sha TEXT;
  `)])

  try {
    database.exec('BEGIN IMMEDIATE')
    const known = new Set(database.prepare('SELECT id FROM projects').all().map(row => row.id))
    // A crash before COMMIT can leave an empty directory. Preserve directories with contents.
    for (const entry of readdirSync(projectDirectory, { withFileTypes: true })) {
      if (entry.isDirectory() && projectIdPattern.test(entry.name) && !known.has(entry.name)) {
        const path = join(projectDirectory, entry.name)
        if (readdirSync(path).length === 0) rmdirSync(path)
      }
    }
    database.exec('COMMIT')
  } catch (error) {
    database.close()
    throw error
  }

  const list = database.prepare('SELECT id, name, created_at AS createdAt FROM projects ORDER BY created_at DESC, id')
  const get = database.prepare('SELECT id, name, created_at AS createdAt FROM projects WHERE id = ?')
  const insert = database.prepare('INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)')

  const getWorkspace = database.prepare('SELECT id, project_id AS projectId FROM project_workspaces WHERE id = ? AND ready = 1')
  const sessionWorkspace = database.prepare('SELECT id, ready FROM project_workspaces WHERE project_id = ? AND session_id = ?')
  const insertWorkspace = database.prepare('INSERT INTO project_workspaces (id, project_id, session_id) VALUES (?, ?, ?)')
  const activateWorkspace = database.prepare('UPDATE project_workspaces SET ready = 1 WHERE id = ?')
  const deleteWorkspace = database.prepare('DELETE FROM project_workspaces WHERE id = ?')
  const gitHubProject = database.prepare('SELECT slug, base, remote_id AS remoteId, base_sha AS baseSha FROM github_projects WHERE project_id = ?')
  const insertGitHub = database.prepare('INSERT INTO github_projects (project_id, slug, base, remote_id, base_sha) VALUES (?, ?, ?, ?, ?)')
  const getToolchain = database.prepare('SELECT profile FROM project_toolchains WHERE project_id = ?')
  const saveToolchain = database.prepare('INSERT INTO project_toolchains VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET profile = excluded.profile')
  const getRules = database.prepare('SELECT rules FROM project_rules WHERE project_id = ?')
  const saveRules = database.prepare('INSERT INTO project_rules VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET rules = excluded.rules')
  const getChecks = database.prepare('SELECT commands FROM project_checks WHERE project_id = ?')
  const saveChecks = database.prepare('INSERT INTO project_checks VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET commands = excluded.commands')

  return {
    workspace(id: string): { id: string; projectId: string } | undefined {
      return getWorkspace.get(id) as { id: string; projectId: string } | undefined
    },
    sessionWorkspace(id: string, sessionId: string): { id: string; ready: number } | undefined {
      return sessionWorkspace.get(id, sessionId) as { id: string; ready: number } | undefined
    },
    prepareWorkspace(id: string, projectId: string, sessionId: string) {
      insertWorkspace.run(id, projectId, sessionId)
    },
    activateWorkspace(id: string) {
      activateWorkspace.run(id)
    },
    deleteWorkspace(id: string) {
      deleteWorkspace.run(id)
    },
    github(id: string): { slug: string; base: string; remoteId?: number; baseSha?: string } | undefined {
      const row = gitHubProject.get(id) as { slug: string; base: string; remoteId: number | null; baseSha: string | null } | undefined
      return row && { slug: row.slug, base: row.base, remoteId: row.remoteId ?? undefined, baseSha: row.baseSha ?? undefined }
    },
    importGitHub(slug: string, branch: string, staged: string, origin?: { remoteId: number; baseSha: string }): Project {
      const project = { id: randomUUID(), name: slug.split('/')[1]!, createdAt: new Date().toISOString() }
      const path = join(projectDirectory, project.id)
      database.exec('BEGIN IMMEDIATE')
      let moved = false
      try {
        insert.run(project.id, project.name, project.createdAt)
        insertGitHub.run(project.id, slug, branch, origin?.remoteId ?? null, origin?.baseSha ?? null)
        renameSync(staged, path)
        moved = true
        database.exec('COMMIT')
        return project
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK')
        if (moved) renameSync(path, staged)
        throw error
      }
    },
    toolchain(id: string): 'node24' | 'python311' {
      return getToolchain.get(id)?.profile === 'python311' ? 'python311' : 'node24'
    },
    saveToolchain(id: string, profile: 'node24' | 'python311') {
      saveToolchain.run(id, profile)
    },
    rules(id: string): { guidance: string; acceptance: string; writableDirectories?: string[] } {
      const row = getRules.get(id)
      return row ? JSON.parse(String(row.rules)) : { guidance: '', acceptance: '' }
    },
    saveRules(id: string, rules: object) {
      saveRules.run(id, JSON.stringify(rules))
    },
    checks(id: string): Record<string, [string, ...string[]]> {
      const row = getChecks.get(id)
      return row ? JSON.parse(String(row.commands)) : {}
    },
    saveChecks(id: string, commands: object) {
      saveChecks.run(id, JSON.stringify(commands))
    },
    directory: projectDirectory,
    list: () => list.all() as Project[],
    get: (id: string) => get.get(id) as Project | undefined,
    create(name: string): Project {
      const project = { id: randomUUID(), name, createdAt: new Date().toISOString() }
      const path = join(projectDirectory, project.id)
      database.exec('BEGIN IMMEDIATE')
      let directoryCreated = false
      try {
        insert.run(project.id, project.name, project.createdAt)
        mkdirSync(path)
        directoryCreated = true
        if (owner) chownSync(path, owner.uid, owner.gid)
        database.exec('COMMIT')
        return project
      } catch (error) {
        try {
          if (directoryCreated) rmdirSync(path)
        } finally {
          if (database.isTransaction) database.exec('ROLLBACK')
        }
        throw error
      }
    },
    close: () => database.close(),
  }
}

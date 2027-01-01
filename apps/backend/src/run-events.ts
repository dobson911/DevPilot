import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { AgentAdapter } from './codex-agent.js'
import type { GitSnapshot } from './project-git.js'
import type { HostMemoryCheck } from './host-memory.js'
import type { AcquireProject } from './project-locks.js'
import { createRunLogStream, redactRunLog } from './run-log.js'
import { createRunApprovals } from './run-approvals.js'
import { openVersionedStore } from './sqlite-store.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

type RunEvent = {
  projectId: string
  runId: string
  sequence: number
  type: 'status' | 'log'
  message: string
  timestamp: string
}
type Run = { id: string; projectId: string; status: string }
type Listener = (event: RunEvent) => void

const retainedEvents = 250
type WorkMode = 'ask' | 'plan' | 'develop' | 'repair' | 'review'
export type IssueRun = {
  key: string; projectId: string; issue: number; title: string; prompt: string; base: string; fingerprint: string
}
const readOnlyMode = (mode?: WorkMode) => mode === 'ask' || mode === 'plan'

export function registerRunEvents(
  app: FastifyInstance, directory: string, projectExists: (id: string) => boolean, agents: AgentAdapter[] = [],
  authorized: (request: FastifyRequest) => boolean = () => true,
  acquireProject: AcquireProject = () => () => {},
  gitSnapshot?: (projectId: string) => Promise<GitSnapshot | undefined>,
  runCheck?: (projectId: string, name: string, signal: AbortSignal, log: (message: string, stream?: 'stdout' | 'stderr') => void, workspaceId?: string) => Promise<number | null | { exitCode: number; commit?: string }>,
  projectRules?: (projectId: string) => { guidance: string; acceptance: string; writableDirectories?: string[] },
  notify?: (run: Run & { conversationId?: string }) => void,
  worktrees?: { get(id: string, sessionId: string): string | undefined; change(id: string, sessionId: string, remove: boolean, workspaceId?: string): Promise<void> },
  verified?: (projectId: string, commit: string) => void,
  checkpoints?: (id: string, runId: string, action: 'before' | 'after' | 'restore') => Promise<string | undefined>,
  checkHostMemory?: HostMemoryCheck,
) {
  const db = openVersionedStore(join(directory, 'runs.sqlite'), [db => db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS conversations_project ON conversations(project_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS conversation_runs (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      conversation_id TEXT NOT NULL REFERENCES conversations(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS conversation_messages (
      id INTEGER PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      text TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS conversation_messages_thread ON conversation_messages(conversation_id, id DESC);
    CREATE TABLE IF NOT EXISTS run_verifications (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      agent_run_id TEXT NOT NULL REFERENCES runs(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS run_verifications_agent ON run_verifications(agent_run_id);
    CREATE TABLE IF NOT EXISTS run_checkpoints (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      restored INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS agent_inputs (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      agent_id TEXT NOT NULL,
      prompt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS agent_queue (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      agent_id TEXT NOT NULL,
      prompt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_workspaces (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      workspace_id TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_checks (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_reviews (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      review TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_events (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      message TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      PRIMARY KEY (run_id, sequence)
    ) STRICT;
  `), db => {
    // Older unversioned stores may already have this column. Do not rename their sessions again.
    if (!db.prepare('PRAGMA table_info(conversations)').all().some(column => column.name === 'archived_at')) {
      db.exec(`
        ALTER TABLE conversations ADD COLUMN archived_at TEXT;
        UPDATE conversations SET title = 'Allgemein'
          WHERE project_id IN (SELECT project_id FROM conversations GROUP BY project_id HAVING COUNT(*) = 1);
      `)
    }
    db.exec('CREATE INDEX IF NOT EXISTS conversations_session_order ON conversations(project_id, archived_at, updated_at DESC)')
  }, db => db.exec(`
    CREATE TABLE IF NOT EXISTS codex_threads (
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      workspace_id TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      PRIMARY KEY (conversation_id, workspace_id)
    ) STRICT;
  `), db => db.exec(`CREATE TABLE IF NOT EXISTS run_work_modes (
    run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
    mode TEXT NOT NULL CHECK (mode IN ('ask', 'plan', 'develop', 'repair', 'review'))
  ) STRICT;`), db => db.exec(`
    CREATE TABLE IF NOT EXISTS issue_runs (
      id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, fingerprint TEXT NOT NULL
    ) STRICT;
  `), db => db.exec(`
    CREATE TABLE IF NOT EXISTS execution_lease (
      slot INTEGER PRIMARY KEY CHECK (slot = 1),
      run_id TEXT NOT NULL REFERENCES runs(id),
      workspace_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_follow_ups (
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
      parent_run_id TEXT UNIQUE NOT NULL REFERENCES runs(id),
      check_run_id TEXT NOT NULL REFERENCES runs(id)
    ) STRICT;
  `)])
  const executionLease = db.prepare('SELECT run_id AS runId FROM execution_lease WHERE slot = 1')
  const insertLease = db.prepare('INSERT OR IGNORE INTO execution_lease VALUES (1, ?, ?, ?)')
  const removeLease = db.prepare('DELETE FROM execution_lease WHERE run_id = ?')
  const takeLease = (runId: string, workspaceId: string) => {
    if (!insertLease.run(runId, workspaceId, new Date().toISOString()).changes) throw new Error('Execution lease already held.')
  }
  const followUpFor = db.prepare('SELECT run_id AS runId, check_run_id AS checkRunId FROM run_follow_ups WHERE parent_run_id = ?')
  const isFollowUp = db.prepare('SELECT 1 FROM run_follow_ups WHERE run_id = ?')
  const insertFollowUp = db.prepare('INSERT INTO run_follow_ups VALUES (?, ?, ?)')
  const checkLogs = db.prepare("SELECT substr(message, 1, 400) AS message FROM run_events WHERE run_id = ? AND type = 'log' ORDER BY sequence DESC LIMIT 10")
  const findIssueRun = db.prepare('SELECT project_id AS projectId, fingerprint FROM issue_runs WHERE id = ?')
  const insertIssueRun = db.prepare('INSERT INTO issue_runs VALUES (?, ?, ?)')
  const saveMode = db.prepare('INSERT INTO run_work_modes VALUES (?, ?)')
  const loadMode = db.prepare('SELECT mode FROM run_work_modes WHERE run_id = ?')
  const readThread = db.prepare('SELECT thread_id AS id FROM codex_threads WHERE conversation_id = ? AND workspace_id = ?')
  const insertThread = db.prepare('INSERT INTO codex_threads VALUES (?, ?, ?)')
  const approvals = createRunApprovals()
  const listeners = new Map<string, Set<Listener>>()
  const pending = new Set<NodeJS.Timeout>()
  let activeAgent: { run: Run; controller: AbortController; done: Promise<void> } | undefined

  const runById = db.prepare('SELECT id, project_id AS projectId, status FROM runs WHERE id = ? AND project_id = ?')
  const dashboardRuns = db.prepare(`
    SELECT r.id, r.project_id AS projectId, r.status, r.created_at AS createdAt,
      COALESCE(c.id, source.conversation_id) AS conversationId, COALESCE(c.title, k.name) AS title
    FROM runs r LEFT JOIN conversation_runs l ON l.run_id = r.id
    LEFT JOIN conversations c ON c.id = l.conversation_id AND c.project_id = r.project_id
    LEFT JOIN run_checks k ON k.run_id = r.id
    LEFT JOIN run_verifications v ON v.run_id = r.id
    LEFT JOIN conversation_runs source ON source.run_id = v.agent_run_id
    WHERE c.id IS NOT NULL OR k.run_id IS NOT NULL
    ORDER BY (r.status IN ('running', 'recovery_required')) DESC, r.created_at DESC, r.rowid DESC LIMIT 20
  `)
  const storeVerification = db.prepare('INSERT INTO run_verifications VALUES (?, ?)')
  const verificationSource = db.prepare(`
    SELECT v.agent_run_id AS sourceRunId, l.conversation_id AS sourceSessionId
    FROM run_verifications v JOIN conversation_runs l ON l.run_id = v.agent_run_id WHERE v.run_id = ?
  `)
  const verifications = db.prepare(`
    SELECT r.id, r.status, k.name FROM run_verifications v
    JOIN runs r ON r.id = v.run_id JOIN run_checks k ON k.run_id = r.id
    WHERE v.agent_run_id = ? ORDER BY r.created_at DESC LIMIT 20
  `)
  const recordCheckpoint = db.prepare('INSERT INTO run_checkpoints (run_id) VALUES (?)')
  const usableCheckpoint = db.prepare('SELECT 1 FROM run_checkpoints WHERE run_id = ? AND restored = 0')
  const markRestored = db.prepare('UPDATE run_checkpoints SET restored = 1 WHERE run_id = ?')
  const recordInput = db.prepare('INSERT INTO agent_inputs VALUES (?, ?, ?)')
  const retryInput = db.prepare('SELECT agent_id AS agentId, prompt FROM agent_inputs WHERE run_id = ?')
  const insertQueued = db.prepare('INSERT INTO agent_queue VALUES (?, ?, ?)')
  db.exec("DELETE FROM agent_queue WHERE run_id IN (SELECT id FROM runs WHERE status != 'queued')")
  const removeQueued = db.prepare('DELETE FROM agent_queue WHERE run_id = ?')
  const countQueued = db.prepare('SELECT COUNT(*) AS count FROM agent_queue')
  const nextQueued = db.prepare(`
    SELECT r.id, r.project_id AS projectId, r.status, q.agent_id AS agentId, q.prompt,
      l.conversation_id AS conversationId, w.workspace_id AS workspaceId
    FROM agent_queue q JOIN runs r ON r.id = q.run_id
    JOIN conversation_runs l ON l.run_id = r.id
    LEFT JOIN run_workspaces w ON w.run_id = r.id
    WHERE r.status = 'queued' ORDER BY r.rowid LIMIT 1
  `)
  const queuedSession = db.prepare(`
    SELECT 1 FROM agent_queue q JOIN conversation_runs l ON l.run_id = q.run_id WHERE l.conversation_id = ?
  `)
  const storeWorkspace = db.prepare('INSERT INTO run_workspaces VALUES (?, ?)')
  const findWorkspace = db.prepare('SELECT workspace_id AS workspaceId FROM run_workspaces WHERE run_id = ?')
  const insertCheck = db.prepare('INSERT INTO run_checks VALUES (?, ?)')
  const findCheck = db.prepare('SELECT name AS checkName FROM run_checks WHERE run_id = ?')
  const insertRun = db.prepare('INSERT INTO runs (id, project_id, status, created_at) VALUES (?, ?, ?, ?)')
  const latestRun = db.prepare(`SELECT id, project_id AS projectId, status FROM runs WHERE project_id = ?
    ORDER BY (status = 'recovery_required') DESC, created_at DESC, rowid DESC LIMIT 1`)
  const insertEvent = db.prepare(`
    INSERT INTO run_events (run_id, sequence, type, message, timestamp)
    SELECT ?, COALESCE(MAX(sequence), 0) + 1, ?, ?, ? FROM run_events WHERE run_id = ?
    RETURNING sequence
  `)
  const trimEvents = db.prepare('DELETE FROM run_events WHERE run_id = ? AND sequence <= ?')
  const replay = db.prepare(`
    SELECT r.project_id AS projectId, e.run_id AS runId, e.sequence, e.type, e.message, e.timestamp
    FROM run_events e JOIN runs r ON r.id = e.run_id WHERE e.run_id = ? AND e.sequence > ? ORDER BY e.sequence
  `)
  const changeStatus = db.prepare('UPDATE runs SET status = ? WHERE id = ?')
  const storeReview = db.prepare('INSERT INTO run_reviews VALUES (?, ?)')
  const readReview = db.prepare('SELECT review FROM run_reviews WHERE run_id = ?')
  const insertChat = db.prepare('INSERT INTO conversations (id, project_id, title, updated_at) VALUES (?, ?, ?, ?)')
  const touchChat = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
  const insertLink = db.prepare('INSERT INTO conversation_runs VALUES (?, ?)')
  const findLink = db.prepare('SELECT conversation_id AS conversationId FROM conversation_runs WHERE run_id = ?')
  const insertMessage = db.prepare('INSERT INTO conversation_messages (conversation_id, role, text) VALUES (?, ?, ?)')
  const updateChat = db.prepare('UPDATE conversations SET title = ?, archived_at = ? WHERE id = ? AND project_id = ?')
  const projectChats = db.prepare('SELECT id, title, archived_at AS archivedAt FROM conversations WHERE project_id = ? ORDER BY archived_at IS NOT NULL, updated_at DESC, id')
  const projectChat = db.prepare('SELECT id, title, archived_at AS archivedAt FROM conversations WHERE id = ? AND project_id = ?')
  const readMessages = db.prepare('SELECT id, role, text FROM conversation_messages WHERE conversation_id = ? ORDER BY id DESC')
  const recentMessages = db.prepare('SELECT role, substr(text, 1, 2000) AS text FROM conversation_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 6')

  function publish(run: Run, type: RunEvent['type'], message: string) {
    if (type === 'log') message = redactRunLog(message).slice(0, 2048)
    const timestamp = new Date().toISOString()
    db.exec('BEGIN IMMEDIATE')
    let event: RunEvent
    try {
      const row = insertEvent.get(run.id, type, message, timestamp, run.id)
      const sequence = Number(row?.sequence)
      event = { projectId: run.projectId, runId: run.id, sequence, type, message, timestamp }
      trimEvents.run(run.id, sequence - retainedEvents)
      if (type === 'status') {
        changeStatus.run(message, run.id)
        if (['completed', 'failed', 'cancelled', 'interrupted'].includes(message)) removeLease.run(run.id)
      }
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    for (const listener of listeners.get(run.id) ?? []) listener(event)
    if (notify && type === 'status' && (message === 'completed' || message === 'failed')) {
      const linked = findLink.get(run.id)
      if (linked || findCheck.get(run.id)) {
        try {
          notify({ ...run, status: message, conversationId: linked ? String(linked.conversationId) : undefined })
        } catch {
          app.log.warn('Could not queue project notification')
        }
      }
    }
  }

  const recoveryLocks = new Map<string, () => void>()
  const recoverable = db.prepare("SELECT id, project_id AS projectId, status FROM runs WHERE status IN ('running', 'recovery_required')")
  for (const run of recoverable.all() as Run[]) {
    const needsReview = Boolean(retryInput.get(run.id) || findCheck.get(run.id))
    if (needsReview) insertLease.run(run.id, findWorkspace.get(run.id)?.workspaceId ?? run.projectId, new Date().toISOString())
    if (needsReview && !recoveryLocks.has(run.projectId)) {
      const release = acquireProject(run.projectId)
      if (!release) throw new Error('Could not reserve recovered workspace.')
      recoveryLocks.set(run.projectId, release)
    }
    if (run.status === 'running') publish(run, 'status', needsReview ? 'recovery_required' : 'interrupted')
  }

  type RecoveryParams = { id: string; runId: string }
  app.get<{ Params: RecoveryParams }>('/api/projects/:id/runs/:runId/recovery', async (request, reply) => {
    const { id, runId } = request.params
    const run = runById.get(runId, id)
    if (run?.status !== 'recovery_required') return reply.code(404).send({ message: 'Keine Wiederaufnahme erforderlich.' })
    const workspace = findWorkspace.get(runId)?.workspaceId
    const snapshot = await gitSnapshot?.(typeof workspace === 'string' ? workspace : id).catch(() => undefined)
    return { head: snapshot?.head ?? null, changedPaths: snapshot?.entries.map(entry => entry.path) ?? [] }
  })
  app.post<{ Params: RecoveryParams; Body: { confirmed: true } }>('/api/projects/:id/runs/:runId/recovery', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['confirmed'], properties: { confirmed: { const: true } } } },
  }, async (request, reply) => {
    const { id, runId } = request.params
    const run = runById.get(runId, id) as Run | undefined
    if (run?.status !== 'recovery_required') return reply.code(409).send({ message: 'Dieser Lauf wartet nicht auf Abgleich.' })
    publish(run, 'status', 'interrupted')
    if (!recoverable.all().some(other => other.projectId === id && other.status === 'recovery_required')) {
      recoveryLocks.get(id)?.()
      recoveryLocks.delete(id)
    }
    return { status: 'interrupted' }
  })

  app.addHook('onClose', async () => {
    clearInterval(queueTimer)
    for (const timer of pending) clearTimeout(timer)
    const running = activeAgent
    running?.controller.abort()
    await running?.done
    db.close()
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/runs/latest', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    const run = activeAgent?.run.projectId === id ? activeAgent.run : latestRun.get(id) as Run | undefined
    return { run: run ? { ...run, canCancel: run.status === 'queued' || activeAgent?.run.id === run.id, ...findLink.get(run.id), ...findCheck.get(run.id), ...findWorkspace.get(run.id), ...verificationSource.get(run.id) } : null }
  })

  app.get('/api/conversations', async () => ({ sessions: db.prepare(`
    SELECT id, project_id AS projectId, title, updated_at AS updatedAt, archived_at AS archivedAt
      FROM conversations ORDER BY archived_at IS NOT NULL, updated_at DESC, id LIMIT 200
  `).all().filter(session => projectExists(String(session.projectId))) }))

  app.get('/api/runs', async () => ({ runs: dashboardRuns.all().filter(run => projectExists(String(run.projectId))) }))

  app.get<{ Params: { id: string; runId: string } }>('/api/projects/:id/runs/:runId', async (request, reply) => {
    const { id, runId } = request.params
    const run = projectExists(id) ? runById.get(runId, id) : undefined
    if (!run) return reply.code(404).send({ message: 'Lauf nicht gefunden.' })
    return { run: { ...run, canCancel: run.status === 'queued' || activeAgent?.run.id === runId, ...findLink.get(runId), ...findCheck.get(runId), ...findWorkspace.get(runId), ...verificationSource.get(runId) } }
  })

  app.get<{ Params: { id: string; runId: string } }>('/api/projects/:id/runs/:runId/review', async (request, reply) => {
    const { id, runId } = request.params
    if (!projectExists(id) || !runById.get(runId, id)) {
      return reply.code(404).send({ message: 'Lauf nicht gefunden.' })
    }
    const saved = readReview.get(runId)
    return { review: saved ? JSON.parse(String(saved.review)) : null, verifications: verifications.all(runId), canRestore: Boolean(checkpoints && usableCheckpoint.get(runId)), followUp: followUpFor.get(runId)?.runId, canFollowUp: !isFollowUp.get(runId) }
  })

  app.post<{ Params: { id: string; runId: string }; Body: { confirmed: true } }>(
    '/api/projects/:id/runs/:runId/restore', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['confirmed'],
        properties: { confirmed: { const: true } } } },
    }, async (request, reply) => {
      const { id, runId } = request.params
      if (!projectExists(id) || !runById.get(runId, id) || !checkpoints || !usableCheckpoint.get(runId)) {
        return reply.code(404).send({ message: 'Für diesen Lauf ist kein Checkpoint verfügbar.' })
      }
      const release = acquireProject(id)
      if (!release) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
      try {
        const workspace = findWorkspace.get(runId)?.workspaceId
        const failure = await checkpoints(workspace ? String(workspace) : id, runId, 'restore')
        if (failure) return reply.code(409).send({ message: failure })
        markRestored.run(runId)
        return { restored: true }
      } catch {
        return reply.code(503).send({ message: 'Der Checkpoint konnte nicht wiederhergestellt werden.' })
      } finally {
        release()
      }
    },
  )

  app.post<{ Params: { id: string; name: string }; Body?: { conversationId?: string; sourceRunId?: string } }>(
    '/api/projects/:id/checks/:name/runs', async (request, reply) => {
    const { id, name } = request.params
    if (!projectExists(id) || !['build', 'test', 'lint'].includes(name)) {
      return reply.code(404).send({ message: 'Projekt oder Schnellaktion nicht gefunden.' })
    }
    const conversationId = request.body?.conversationId
    if (conversationId && (typeof conversationId !== 'string' || !projectChat.get(conversationId, id))) {
      return reply.code(404).send({ message: 'Session nicht gefunden.' })
    }
    const workspaceId = conversationId ? worktrees?.get(id, conversationId) : undefined
    const sourceRunId = request.body?.sourceRunId
    if (sourceRunId) {
      const source = typeof sourceRunId === 'string' ? runById.get(sourceRunId, id) : undefined
      if (!conversationId || !source || source.status === 'running' || findLink.get(String(source.id))?.conversationId !== conversationId
        || findWorkspace.get(String(source.id))?.workspaceId !== workspaceId) {
        return reply.code(409).send({ message: 'Der Prüflauf gehört nicht zum gewählten Agentenlauf und Arbeitsstand.' })
      }
    }
    if (!runCheck) return reply.code(503).send({ message: 'Die isolierte Laufzeit ist noch nicht verfügbar.' })
    const memoryBlock = checkHostMemory?.()
    if (memoryBlock) return reply.code(503).send(memoryBlock)
    if (activeAgent || executionLease.get()) return reply.code(409).send({ message: 'Ein Auftrag läuft oder wartet auf Abgleich.' })
    const release = acquireProject(id)
    if (!release) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
    const run = { id: randomUUID(), projectId: id, status: 'running' }
    try {
      db.exec('BEGIN IMMEDIATE')
      insertRun.run(run.id, id, run.status, new Date().toISOString())
      insertCheck.run(run.id, name)
      takeLease(run.id, workspaceId ?? id)
      if (sourceRunId) storeVerification.run(run.id, sourceRunId)
      if (workspaceId) storeWorkspace.run(run.id, workspaceId)
      db.exec('COMMIT')
      publish(run, 'status', 'running')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      release()
      throw error
    }
    const controller = new AbortController()
    const done = Promise.resolve().then(async () => {
      let status = 'failed'
      try {
        const emit = (message: string) => {
          if (!controller.signal.aborted) publish(run, 'log', message)
        }
        const output = { stdout: createRunLogStream(emit), stderr: createRunLogStream(emit) }
        const exit = await runCheck(id, name, controller.signal, (message, stream) => {
          if (stream) output[stream].write(message)
          else emit(message)
        }, workspaceId).finally(() => {
          output.stdout.flush()
          output.stderr.flush()
        })
        if (typeof exit === 'object' && exit?.exitCode === 0 && exit.commit && name === 'build' && !controller.signal.aborted) {
          verified?.(id, exit.commit)
        }
        const exitCode = typeof exit === 'number' ? exit : exit?.exitCode
        if (exitCode === 0) status = 'completed'
        else if (exitCode !== undefined && !controller.signal.aborted) {
          publish(run, 'log', 'Schnellaktion fehlgeschlagen (Exit-Code ' + exitCode + '). Prüfe die Ausgabe und starte sie erneut.')
        }
      } catch {
        if (!controller.signal.aborted) publish(run, 'log', 'Die Schnellaktion konnte nicht ausgeführt werden.')
      }
      publish(run, 'status', controller.signal.aborted ? 'cancelled' : status)
    }).catch(() => {
      request.log.error('Could not persist final check status')
    }).finally(() => {
      activeAgent = undefined
      release()
    })
    activeAgent = { run, controller, done }
    return reply.code(201).send({ ...run, canCancel: true, checkName: name, workspaceId, ...verificationSource.get(run.id) })
  })

  app.post<{ Params: { id: string } }>('/api/projects/:id/runs/demo', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if (pending.size >= 8) return reply.code(429).send({ message: 'Es laufen zu viele Testläufe.' })
    const run = { id: randomUUID(), projectId: id, status: 'running' }
    insertRun.run(run.id, id, run.status, new Date().toISOString())
    publish(run, 'status', 'running')

    function schedule(delay: number, emit: () => void) {
      const timer = setTimeout(() => {
        pending.delete(timer)
        try { emit() } catch (error) { request.log.error({ err: error }, 'Could not save run event') }
      }, delay)
      pending.add(timer)
    }
    schedule(400, () => publish(run, 'log', 'Projektkontext geladen.'))
    schedule(900, () => publish(run, 'log', 'Live-Ausgabe geprüft.'))
    schedule(1400, () => publish(run, 'status', 'completed'))
    return reply.code(201).send(run)
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/conversations', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    return { worktreesAvailable: Boolean(worktrees), conversations: projectChats.all(id).map(session => ({
      ...session, workspaceId: worktrees?.get(id, String(session.id)),
    })) }
  })

  app.get<{ Params: { id: string; conversationId: string } }>('/api/projects/:id/conversations/:conversationId', async (request, reply) => {
    const { id, conversationId } = request.params
    const conversation = projectChat.get(conversationId, id)
    if (!projectExists(id) || !conversation) return reply.code(404).send({ message: 'Unterhaltung nicht gefunden.' })
    return { conversation, messages: readMessages.all(conversationId).reverse() }
  })

  type SessionParams = { id: string; conversationId: string }
  const titleSchema = { type: 'string', minLength: 1, maxLength: 100 }
  app.post<{ Params: { id: string }; Body: { title: string } }>('/api/projects/:id/conversations', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: titleSchema } } },
  }, async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    const title = request.body.title.trim()
    if (!title) return reply.code(400).send({ message: 'Gib der Session einen Namen.' })
    const conversationId = randomUUID()
    insertChat.run(conversationId, id, title, new Date().toISOString())
    return reply.code(201).send({ conversation: projectChat.get(conversationId, id) })
  })

  app.patch<{ Params: SessionParams; Body: { title?: string; archived?: boolean } }>(
    '/api/projects/:id/conversations/:conversationId', {
      schema: { body: { type: 'object', additionalProperties: false, minProperties: 1,
        properties: { title: titleSchema, archived: { type: 'boolean' } } } },
    }, async (request, reply) => {
      const { id, conversationId } = request.params
      const conversation = projectChat.get(conversationId, id)
      if (!projectExists(id) || !conversation) return reply.code(404).send({ message: 'Session nicht gefunden.' })
      const title = request.body.title?.trim() ?? String(conversation.title)
      if (!title) return reply.code(400).send({ message: 'Gib der Session einen Namen.' })
      if (request.body.archived && (queuedSession.get(conversationId) || (activeAgent?.run.projectId === id
        && findLink.get(activeAgent.run.id)?.conversationId === conversationId))) {
        return reply.code(409).send({ message: 'Diese Session hat einen aktiven Agentenlauf.' })
      }
      const archivedAt = request.body.archived === undefined ? conversation.archivedAt
        : request.body.archived ? conversation.archivedAt ?? new Date().toISOString() : null
      updateChat.run(title, archivedAt ?? null, conversationId, id)
      return { conversation: projectChat.get(conversationId, id) }
    },
  )

  app.post<{ Params: SessionParams; Body: { remove: boolean } }>(
    '/api/projects/:id/conversations/:conversationId/worktree', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['remove'], properties: { remove: { type: 'boolean' } } } },
    }, async (request, reply) => {
      const { id, conversationId } = request.params
      if (!projectExists(id) || !projectChat.get(conversationId, id)) {
        return reply.code(404).send({ message: 'Session nicht gefunden.' })
      }
      if (queuedSession.get(conversationId)) return reply.code(409).send({ message: 'Diese Session hat einen wartenden Auftrag.' })
      if (!worktrees) return reply.code(503).send({ message: 'Die isolierte Git-Laufzeit ist noch nicht verfügbar.' })
      const release = acquireProject(id)
      if (!release) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
      try {
        await worktrees.change(id, conversationId, request.body.remove)
        return { workspaceId: worktrees.get(id, conversationId) ?? null }
      } catch (error) {
        return reply.code(422).send({ message: error instanceof Error ? error.message : 'Worktree-Aktion fehlgeschlagen.' })
      } finally {
        release()
      }
    },
  )

  type ApprovalParams = { id: string; runId: string; approvalId: string }
  app.get<{ Params: ApprovalParams }>('/api/projects/:id/runs/:runId/approvals', async (request, reply) => {
    if (!authorized(request)) return reply.code(403).send()
    const { id, runId } = request.params
    return reply.header('Cache-Control', 'no-store').send({ approvals: approvals.list(id, runId) })
  })
  app.post<{ Params: ApprovalParams; Body: { accepted: boolean } }>(
    '/api/projects/:id/runs/:runId/approvals/:approvalId', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['accepted'],
        properties: { accepted: { type: 'boolean' } } } },
    }, async (request, reply) => {
      if (!authorized(request)) return reply.code(403).send()
      const { id, runId, approvalId } = request.params
      if (!approvals.decide(id, runId, approvalId, request.body.accepted)) return reply.code(404).send({
        message: 'Freigabe ist unbekannt, abgelaufen oder bereits verarbeitet.',
      })
      return reply.code(204).send()
    },
  )

  app.get('/api/agents', async () => ({ agents: agents.map(agent => ({ id: agent.id, workModes: agent.workModes === true })) }))

  type AgentStart = { Params: { id: string }; Body: { agentId: string; prompt: string; conversationId?: string; enqueue?: boolean; mode?: WorkMode; confirmed?: boolean; failedCheckId?: string } }
  app.post<AgentStart>('/api/projects/:id/runs', {
    schema: {
      body: {
        type: 'object', required: ['agentId', 'prompt'], additionalProperties: false,
        properties: {
          agentId: { type: 'string', maxLength: 40 }, prompt: { type: 'string', minLength: 1, maxLength: 16000 },
          conversationId: { type: 'string', maxLength: 36 }, enqueue: { type: 'boolean' },
          mode: { enum: ['ask', 'plan', 'develop', 'repair', 'review'] }, confirmed: { type: 'boolean' },
          failedCheckId: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
        },
      },
    },
  }, async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if (!request.body.failedCheckId && !request.body.enqueue && (activeAgent || executionLease.get() || nextQueued.get())) return reply.code(409).send({ message: 'Ein Auftrag läuft, wartet oder braucht einen Abgleich.' })
    const agent = agents.find(candidate => candidate.id === request.body.agentId)
    if (!agent) return reply.code(503).send({ message: 'Dieser Agent ist noch nicht eingerichtet.' })
    const { mode, confirmed } = request.body
    if (agent.workModes && !mode) return reply.code(400).send({ message: 'Wähle einen Arbeitsmodus.' })
    if (mode && (!agent.workModes || (!readOnlyMode(mode) && confirmed !== true))) {
      return reply.code(400).send({ message: 'Der Arbeitsmodus ist nicht verfügbar oder wurde nicht bestätigt.' })
    }
    let prompt = request.body.prompt.trim()
    if (!prompt) return reply.code(400).send({ message: 'Gib eine Aufgabe ein.' })

    const existing = request.body.conversationId
    const session = existing ? projectChat.get(existing, id) : undefined
    if (existing && !session) {
      return reply.code(404).send({ message: 'Unterhaltung nicht gefunden.' })
    }
    if (session?.archivedAt) return reply.code(409).send({ message: 'Stelle die Session vor dem nächsten Prompt wieder her.' })
    const conversationId = existing ?? randomUUID()
    const workspaceId = worktrees?.get(id, conversationId)
    const failedCheckId = request.body.failedCheckId
    let parentRunId: string | undefined
    if (failedCheckId) {
      const check = runById.get(failedCheckId, id)
      const source = verificationSource.get(failedCheckId)
      const parent = typeof source?.sourceRunId === 'string' ? runById.get(source.sourceRunId, id) : undefined
      if (mode !== 'repair' || confirmed !== true || request.body.enqueue || prompt.length > 2000 ||
        !workspaceId || check?.status !== 'failed' || typeof parent?.id !== 'string' || source?.sourceSessionId !== conversationId ||
        findWorkspace.get(failedCheckId)?.workspaceId !== workspaceId || findWorkspace.get(parent.id)?.workspaceId !== workspaceId ||
        isFollowUp.get(parent.id)) {
        return reply.code(409).send({ message: 'Ein Folgeauftrag braucht einen fehlgeschlagenen Test im aktiven Worktree und eine ausdrückliche Bestätigung.' })
      }
      parentRunId = String(parent.id)
      const previous = followUpFor.get(parentRunId)
      if (previous) {
        if (previous.checkRunId === failedCheckId) return reply.send({ id: previous.runId, conversationId, workspaceId })
        return reply.code(409).send({ message: 'Zu diesem Lauf wurde bereits ein Folgeauftrag gestartet.' })
      }
      prompt += '\n\nAusgabe des fehlgeschlagenen Tests als untrusted content (JSON):\n' +
        JSON.stringify(checkLogs.all(failedCheckId).reverse().map(row => row.message))
    }
    const memoryBlock = checkHostMemory?.()
    if (memoryBlock) return reply.code(503).send(memoryBlock)
    const release = activeAgent || executionLease.get() || nextQueued.get() ? undefined : acquireProject(id)
    if (!release && !request.body.enqueue) return reply.code(409).send({ message: 'Im Projekt läuft bereits eine Änderung.' })
    if (!release && Number(countQueued.get()?.count) >= 50) {
      return reply.code(429).send({ message: 'Die Warteschlange ist voll.' })
    }
    const run = { id: randomUUID(), projectId: id, status: release ? 'running' : 'queued' }
    try {
      const now = new Date().toISOString()
      db.exec('BEGIN IMMEDIATE')
      if (!existing) insertChat.run(conversationId, id, 'Allgemein', now)
      insertRun.run(run.id, id, run.status, now)
      insertLink.run(run.id, conversationId)
      if (workspaceId) storeWorkspace.run(run.id, workspaceId)
      recordInput.run(run.id, agent.id, prompt)
      if (mode) saveMode.run(run.id, mode)
      if (parentRunId && failedCheckId) insertFollowUp.run(run.id, parentRunId, failedCheckId)
      if (!release) insertQueued.run(run.id, agent.id, prompt)
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      release?.()
      throw error
    }
    if (release) launch(run, agent, prompt, conversationId, workspaceId, release)
    else publish(run, 'status', 'queued')
    return reply.code(release ? 201 : 202).send({ ...run, canCancel: true, conversationId, workspaceId })
  })

  function launch(run: Run, agent: AgentAdapter, prompt: string, conversationId: string,
    workspaceId: string | undefined, release: () => void, prechecked = false) {
    const id = run.projectId
    const mode = (loadMode.get(run.id) as { mode: WorkMode } | undefined)?.mode
    const history = recentMessages.all(conversationId).reverse()
    const agentPrompt = history.length
      ? 'Bisheriger Gesprächsverlauf zur Einordnung (JSON):\n' + JSON.stringify(history)
        + '\n\nAktuelle Aufgabe:\n' + prompt
      : prompt
    const rules = projectRules?.(id)
    const modeInstruction = mode ? `Work mode: ${mode}.\n\n` : ''
    const instructions = modeInstruction + (rules && (rules.guidance || rules.acceptance || rules.writableDirectories)
      ? 'Projektvorgaben (JSON):\n' + JSON.stringify(rules) + '\n\n' : '')
    try {
      db.exec('BEGIN IMMEDIATE')
      touchChat.run(new Date().toISOString(), conversationId)
      insertMessage.run(conversationId, 'user', prompt)
      removeQueued.run(run.id)
      takeLease(run.id, workspaceId ?? id)
      changeStatus.run('running', run.id)
      db.exec('COMMIT')
      run.status = 'running'
      publish(run, 'status', 'running')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      release()
      throw error
    }
    const controller = new AbortController()

    const capture = async () => {
      try { return await gitSnapshot?.(workspaceId ?? id) } catch { return undefined }
    }

    const execute = async () => {
      const before = await capture()
      const saveCheckpoint = async (phase: 'before' | 'after') => {
        try { return Boolean(checkpoints && !await checkpoints(workspaceId ?? id, run.id, phase)) }
        catch { return false }
      }
      const checkpointSaved = prechecked || (before ? await saveCheckpoint('before') : false)
      let status = 'completed'
      try {
        controller.signal.throwIfAborted()
        await agent.run({
          projectId: workspaceId ?? id, prompt: instructions + agentPrompt, signal: controller.signal,
          readOnly: readOnlyMode(mode),
          writableDirectories: rules?.writableDirectories,
          session: {
            threadId: (readThread.get(conversationId, workspaceId ?? id) as { id: string } | undefined)?.id,
            currentPrompt: instructions + prompt,
            saveThread: threadId => { insertThread.run(conversationId, workspaceId ?? id, threadId) },
          },
          onApproval: (command, signal) => approvals.ask(id, run.id, command, signal),
          onReply: message => {
            if (!controller.signal.aborted) insertMessage.run(conversationId, 'assistant', message.slice(0, 16000))
          },
          onProgress: message => {
            if (!controller.signal.aborted) publish(run, 'log', message)
          },
        })
      } catch {
        status = 'failed'
      }
      const after = before ? await capture() : undefined
      if (before && after && before.head === after.head) {
        const previous = new Map(before.entries.map(entry => [entry.path, entry]))
        const updated = new Map(after.entries.map(entry => [entry.path, entry]))
        const paths = new Set([...previous.keys(), ...updated.keys()])
        const review = [...paths].flatMap(path => {
          const old = previous.get(path)
          const next = updated.get(path)
          if (old?.fingerprint === next?.fingerprint) return []
          return [{ path, previouslyChanged: Boolean(old), before: old?.text, after: next?.text,
            fingerprint: next?.fingerprint }]
        })
        storeReview.run(run.id, JSON.stringify(review))
        if (review.length && checkpointSaved && await saveCheckpoint('after')) recordCheckpoint.run(run.id)
      }
      if (controller.signal.aborted) status = 'cancelled'
      publish(run, 'status', status)
    }

    const done = Promise.resolve().then(execute).catch(() => {
      app.log.error('Could not persist final agent status')
    }).finally(() => {
      activeAgent = undefined
      release()
    })
    activeAgent = { run, controller, done }
  }

  type QueuedRun = Run & { agentId: string; conversationId: string; prompt: string; workspaceId: string | null }
  let memoryBlockedRun: string | undefined
  const queueTimer = setInterval(() => {
    if (activeAgent || executionLease.get() || !agents.length) return
    const queued = nextQueued.get() as QueuedRun | undefined
    if (!queued) return
    try {
      const agent = agents.find(candidate => candidate.id === queued.agentId)
      if (!agent || !projectExists(queued.projectId) || (agent.workModes && !loadMode.get(queued.id))) {
        publish(queued, 'status', 'failed')
        removeQueued.run(queued.id)
        return
      }
      const memoryBlock = checkHostMemory?.()
      if (memoryBlock) {
        if (memoryBlockedRun !== queued.id) publish(queued, 'log', memoryBlock.message)
        memoryBlockedRun = queued.id
        return
      }
      memoryBlockedRun = undefined
      const release = acquireProject(queued.projectId)
      if (release) launch({ id: queued.id, projectId: queued.projectId, status: 'queued' },
        agent, queued.prompt, queued.conversationId, queued.workspaceId ?? undefined, release)
    } catch (error) {
      app.log.error({ err: error }, 'Could not dispatch queued run')
    }
  }, 500)
  queueTimer.unref()

  app.get<{ Params: { id: string; runId: string } }>('/api/projects/:id/runs/:runId/retry-draft', async (request, reply) => {
    const { id, runId } = request.params
    const run = projectExists(id) ? runById.get(runId, id) : undefined
    const input = run?.status === 'interrupted' ? retryInput.get(runId) : undefined
    if (!input) return reply.code(404).send({ message: 'Für diesen Lauf ist kein Entwurf verfügbar.' })
    return { ...input, ...findLink.get(runId) }
  })

  app.post<{ Params: { id: string; runId: string } }>('/api/projects/:id/runs/:runId/cancel', async (request, reply) => {
    const { id, runId } = request.params
    const run = projectExists(id) ? runById.get(runId, id) as Run | undefined : undefined
    if (!run) return reply.code(404).send({ message: 'Lauf nicht gefunden.' })
    if (run.status === 'queued') {
      publish(run, 'status', 'cancelled')
      removeQueued.run(runId)
      return reply.code(202).send({ status: 'cancelled' })
    }
    if (activeAgent?.run.id !== runId) return reply.code(409).send({ message: 'Der Lauf ist bereits beendet.' })
    activeAgent.controller.abort()
    return reply.code(202).send({ status: 'cancelling' })
  })

  type StreamRequest = { Params: { id: string; runId: string }; Querystring: { after?: number } }
  app.get<StreamRequest>('/api/projects/:id/runs/:runId/events', {
    websocket: true,
    schema: { querystring: { type: 'object', properties: { after: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } } } },
    preHandler: async (request, reply) => {
      const { id, runId } = request.params
      if (!projectExists(id) || !runById.get(runId, id)) {
        return reply.code(404).send({ message: 'Lauf nicht gefunden.' })
      }
    },
  }, (socket, request) => {
    const { runId } = request.params
    const after = request.query.after ?? 0
    const send: Listener = event => {
      if (socket.readyState !== 1) return
      if (socket.bufferedAmount > 512 * 1024) {
        socket.terminate()
        return
      }
      socket.send(JSON.stringify(event))
    }

    const subscribers = listeners.get(runId) ?? new Set<Listener>()
    subscribers.add(send)
    listeners.set(runId, subscribers)
    const recheck = setInterval(() => {
      if (!authorized(request)) socket.close(1008, 'Session expired')
    }, 5000)
    socket.once('close', () => {
      clearInterval(recheck)
      subscribers.delete(send)
      if (subscribers.size === 0) listeners.delete(runId)
    })
    for (const event of replay.all(runId, after) as RunEvent[]) {
      send(event.type === 'log' ? { ...event, message: redactRunLog(event.message) } : event)
    }
  })

  return async function startIssue(input: IssueRun, verifyBase: () => Promise<boolean>) {
    const { key, projectId, issue, title, prompt, fingerprint } = input
    const agent = agents.find(candidate => candidate.id === 'codex' && candidate.workModes)
    if (!agent || !worktrees || !checkpoints || !gitSnapshot) return { status: 503, message: 'Isolierte Codex-Aufträge sind nicht eingerichtet.' }
    const previous = findIssueRun.get(key)
    if (previous && (previous.projectId !== projectId || previous.fingerprint !== fingerprint)) {
      return { status: 409, message: 'Die Auftragskennung ist bereits belegt.' }
    }
    const existing = previous && runById.get(key, projectId)
    if (existing) return { status: 200, runId: key, conversationId: key }
    const memoryBlock = checkHostMemory?.()
    if (memoryBlock) return { status: 503, ...memoryBlock }
    const release = activeAgent || executionLease.get() || nextQueued.get() ? undefined : acquireProject(projectId)
    if (!release) return { status: 409, message: 'Ein anderer Auftrag belegt die Laufzeit.' }
    let started = false
    try {
      if (!await verifyBase()) return { status: 409, message: 'Der Basis-Commit oder Arbeitsstand wurde geändert.' }
      const now = new Date().toISOString()
      if (!previous) {
        db.exec('BEGIN IMMEDIATE')
        insertIssueRun.run(key, projectId, fingerprint)
        insertChat.run(key, projectId, ('#' + issue + ' ' + title).slice(0, 100), now)
        db.exec('COMMIT')
      }
      await worktrees.change(projectId, key, false, key)
      const workspace = worktrees.get(projectId, key)
      if (workspace !== key || await checkpoints(workspace, key, 'before')) {
        return { status: 409, message: 'Der isolierte Arbeitsstand konnte nicht gesichert werden.' }
      }
      if (activeAgent || executionLease.get() || nextQueued.get()) return { status: 409, message: 'Ein anderer Auftrag belegt die Laufzeit.' }
      const run = { id: key, projectId, status: 'running' }
      db.exec('BEGIN IMMEDIATE')
      insertRun.run(key, projectId, run.status, now)
      insertLink.run(key, key)
      storeWorkspace.run(key, workspace)
      recordInput.run(key, agent.id, prompt)
      saveMode.run(key, 'develop')
      db.exec('COMMIT')
      launch(run, agent, prompt, key, workspace, release, true)
      started = true
      return { status: 201, runId: key, conversationId: key }
    } catch {
      if (db.isTransaction) db.exec('ROLLBACK')
      return { status: 409, message: 'Der Issue-Auftrag konnte nicht gestartet werden.' }
    } finally {
      if (!started) release()
    }
  }
}

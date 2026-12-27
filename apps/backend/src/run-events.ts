import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { AgentAdapter } from './codex-agent.js'
import type { AcquireProject } from './project-locks.js'
import { DatabaseSync } from 'node:sqlite'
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

export function registerRunEvents(
  app: FastifyInstance, directory: string, projectExists: (id: string) => boolean, agents: AgentAdapter[] = [],
  authorized: (request: FastifyRequest) => boolean = () => true,
  acquireProject: AcquireProject = () => () => {},
) {
  const db = new DatabaseSync(join(directory, 'runs.sqlite'))
  const listeners = new Map<string, Set<Listener>>()
  const pending = new Set<NodeJS.Timeout>()
  let activeAgent: { run: Run; controller: AbortController; done: Promise<void> } | undefined

  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS run_events (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      message TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      PRIMARY KEY (run_id, sequence)
    ) STRICT;
  `)
  const runById = db.prepare('SELECT id, project_id AS projectId, status FROM runs WHERE id = ? AND project_id = ?')
  const insertRun = db.prepare('INSERT INTO runs (id, project_id, status, created_at) VALUES (?, ?, ?, ?)')
  const latestRun = db.prepare('SELECT id, project_id AS projectId, status FROM runs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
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

  function publish(run: Run, type: RunEvent['type'], message: string) {
    const timestamp = new Date().toISOString()
    db.exec('BEGIN IMMEDIATE')
    let event: RunEvent
    try {
      const row = insertEvent.get(run.id, type, message, timestamp, run.id)
      const sequence = Number(row?.sequence)
      event = { projectId: run.projectId, runId: run.id, sequence, type, message, timestamp }
      trimEvents.run(run.id, sequence - retainedEvents)
      if (type === 'status') changeStatus.run(message, run.id)
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    for (const listener of listeners.get(run.id) ?? []) listener(event)
  }

  for (const run of db.prepare("SELECT id, project_id AS projectId, status FROM runs WHERE status = 'running'").all() as Run[]) {
    publish(run, 'status', 'interrupted')
  }

  app.addHook('onClose', async () => {
    for (const timer of pending) clearTimeout(timer)
    const running = activeAgent
    running?.controller.abort()
    await running?.done
    db.close()
  })

  app.get<{ Params: { id: string } }>('/api/projects/:id/runs/latest', async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    const run = latestRun.get(id) as Run | undefined
    return { run: run ? { ...run, canCancel: activeAgent?.run.id === run.id } : null }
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

  app.get('/api/agents', async () => ({ agents: agents.map(agent => ({ id: agent.id })) }))

  type AgentStart = { Params: { id: string }; Body: { agentId: string; prompt: string } }
  app.post<AgentStart>('/api/projects/:id/runs', {
    schema: {
      body: {
        type: 'object', required: ['agentId', 'prompt'], additionalProperties: false,
        properties: { agentId: { type: 'string', maxLength: 40 }, prompt: { type: 'string', minLength: 1, maxLength: 16000 } },
      },
    },
  }, async (request, reply) => {
    const { id } = request.params
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if (activeAgent) return reply.code(409).send({ message: 'Es läuft bereits ein Agent.' })
    const agent = agents.find(candidate => candidate.id === request.body.agentId)
    if (!agent) return reply.code(503).send({ message: 'Dieser Agent ist noch nicht eingerichtet.' })
    const prompt = request.body.prompt.trim()
    if (!prompt) return reply.code(400).send({ message: 'Gib eine Aufgabe ein.' })

    const release = acquireProject(id)
    if (!release) return reply.code(409).send({ message: 'Im Projekt läuft bereits eine Änderung.' })
    const run = { id: randomUUID(), projectId: id, status: 'running' }
    try {
      insertRun.run(run.id, id, run.status, new Date().toISOString())
      publish(run, 'status', 'running')
    } catch (error) {
      release()
      throw error
    }
    const controller = new AbortController()

    const execute = async () => {
      let status = 'completed'
      try {
        await agent.run({
          projectId: id, prompt, signal: controller.signal,
          onProgress: message => {
            if (!controller.signal.aborted) publish(run, 'log', message.slice(0, 2048))
          },
        })
      } catch {
        status = 'failed'
      }
      if (controller.signal.aborted) status = 'cancelled'
      publish(run, 'status', status)
    }

    const done = Promise.resolve().then(execute).catch(() => {
      request.log.error('Could not persist final agent status')
    }).finally(() => {
      activeAgent = undefined
      release()
    })
    activeAgent = { run, controller, done }
    return reply.code(201).send({ ...run, canCancel: true })
  })

  app.post<{ Params: { id: string; runId: string } }>('/api/projects/:id/runs/:runId/cancel', async (request, reply) => {
    const { id, runId } = request.params
    if (!projectExists(id) || !runById.get(runId, id)) {
      return reply.code(404).send({ message: 'Lauf nicht gefunden.' })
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
    for (const event of replay.all(runId, after) as RunEvent[]) send(event)
  })
}

import type { FastifyInstance } from 'fastify'
import type { AcquireProject } from './project-locks.js'
import type { createProjectRuntime } from './project-runtime.js'

type Runtime = ReturnType<typeof createProjectRuntime>
type Entry = { path: string; text: string; fingerprint: string }
export type GitSnapshot = { head: string; entries: Entry[] }

export async function executeProjectGit(runtime: Runtime, id: string, input: object, manageWorktreeId?: string) {
  let output = ''
  const result = await runtime.execute({
    projectId: id, manageWorktreeId,
    command: ['node', '/usr/local/lib/devpilot/git-operations.mjs'],
    input: JSON.stringify(input),
    timeoutSeconds: 30,
    onOutput: (stream, chunk) => {
      if (stream === 'stdout' && output.length <= 3 * 1024 * 1024) output += chunk
    },
  })
  if (result.exitCode !== 0 || output.length > 3 * 1024 * 1024) throw new Error('Git worker failed')
  return JSON.parse(output) as { result?: object; error?: string }
}

type GitRequest = {
  Params: { id: string }
  Body: { operation: 'status' | 'init' | 'diff' | 'commit' | 'restore'; path?: string; paths?: string[]; message?: string; confirmed?: boolean; expected?: Record<string, string> }
}

export function registerProjectGit(app: FastifyInstance, options: {
  runtime?: ReturnType<typeof createProjectRuntime>
  projectExists(id: string): boolean
  acquireProject: AcquireProject
}) {
  const { runtime, projectExists, acquireProject } = options
  app.get('/api/git', async () => ({ available: Boolean(runtime) }))
  if (!runtime) return

  app.post<GitRequest>('/api/projects/:id/git', {
    schema: {
      body: {
        type: 'object', required: ['operation'], additionalProperties: false,
        properties: {
          operation: { type: 'string', enum: ['status', 'init', 'diff', 'commit', 'restore'] },
          path: { type: 'string', maxLength: 2048 },
          paths: { type: 'array', uniqueItems: true, maxItems: 100, items: { type: 'string', maxLength: 2048 } },
          message: { type: 'string', maxLength: 300 },
          confirmed: { type: 'boolean' },
          expected: { type: 'object', maxProperties: 100, additionalProperties: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
        },
      },
    },
  }, async (request, reply) => {
    const { id } = request.params
    const input = request.body
    if (!projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if ((input.operation === 'commit' && (!input.paths?.length || !input.message?.trim())) ||
        ((input.operation === 'diff' || input.operation === 'restore') && !input.path) ||
        (input.operation === 'restore' && input.confirmed !== true)) {
      return reply.code(400).send({ message: 'Die Git-Aktion ist unvollständig.' })
    }

    const release = acquireProject(id)
    if (!release) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
    try {
      const data = await executeProjectGit(runtime, id, input)
      if (data.error) return reply.code(422).send({ message: data.error })
      return data.result
    } catch {
      return reply.code(503).send({ message: 'Die isolierte Git-Laufzeit ist momentan nicht verfügbar.' })
    } finally {
      release()
    }
  })
}

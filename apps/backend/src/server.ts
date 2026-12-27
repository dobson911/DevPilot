import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import Fastify from "fastify";
import websocket from '@fastify/websocket'
import { registerAccess } from './access.js'
import { openCredentialVault, providers } from './credential-vault.js'
import { registerPreviews } from './previews.js'
import { registerRunEvents } from './run-events.js'
import { createCodexAgent } from './codex-agent.js'
import { createClaudeAgent } from './claude-agent.js'
import { assertRootlessDocker, createProjectRuntime } from './project-runtime.js'
import { openProjects, projectIdPattern } from './projects.js'
import { listProjectFiles, ProjectFileError, readProjectText, writeProjectText } from './project-files.js'
import { createProjectLocks } from './project-locks.js'
import { registerProjectTerminal } from './project-terminal.js'
import { registerProjectNotifications } from './project-notifications.js'
import { executeProjectGit, registerProjectGit, type GitSnapshot } from './project-git.js'

const app = Fastify({
  logger: true
});

await app.register(websocket, { options: { maxPayload: 4096 } })

const bindHost = process.env.DEVPILOT_BIND_HOST ?? '127.0.0.1'
if (!['127.0.0.1', '::1'].includes(bindHost) && !process.env.DEVPILOT_PUBLIC_ORIGIN) {
  throw new Error('Zugriff außerhalb von Loopback benötigt einen HTTPS-Origin.')
}

const access = registerAccess(app, {
  origin: process.env.DEVPILOT_PUBLIC_ORIGIN,
  password: process.env.DEVPILOT_ADMIN_PASSWORD_FILE
    ? readFileSync(process.env.DEVPILOT_ADMIN_PASSWORD_FILE, 'utf8').replace(/[\r\n]+$/u, '')
    : process.env.DEVPILOT_ADMIN_PASSWORD,
})

const credentialDirectory = process.env.DEVPILOT_CREDENTIAL_DIR
const credentialKey = process.env.DEVPILOT_CREDENTIAL_KEY_FILE
if ((credentialDirectory || credentialKey) && (!credentialDirectory || !credentialKey || !process.env.DEVPILOT_PUBLIC_ORIGIN)) {
  throw new Error('Der Schlüsselspeicher benötigt Datenverzeichnis, Schlüsseldatei und geschützten HTTPS-Zugriff.')
}
const vault = credentialDirectory && credentialKey ? openCredentialVault(credentialDirectory, credentialKey) : undefined
if (vault) app.addHook('onClose', async () => vault.close())
const credentials = () => ({
  managed: Boolean(vault),
  providers: providers.map(id => ({ id, configured: vault?.configured(id) ?? false })),
})
app.get('/api/credentials', async () => credentials())

type CredentialRequest = { Params: { provider: string }; Body: { secret: string } }
app.put<CredentialRequest>('/api/credentials/:provider', {
  schema: { body: { type: 'object', required: ['secret'], additionalProperties: false,
    properties: { secret: { type: 'string', minLength: 1, maxLength: 1024 } } } },
}, async (request, reply) => {
  const provider = providers.find(value => value === request.params.provider)
  if (!vault || !provider) return reply.code(404).send({ message: 'Schlüsselspeicher oder Anbieter nicht verfügbar.' })
  const secret = request.body.secret.trim()
  if (!secret || /[^\x21-\x7e]/u.test(secret)) return reply.code(400).send({ message: 'Ungültiger API-Schlüssel.' })
  vault.set(provider, secret)
  return credentials()
})

app.delete<CredentialRequest>('/api/credentials/:provider', async (request, reply) => {
  const provider = providers.find(value => value === request.params.provider)
  if (!vault || !provider) return reply.code(404).send({ message: 'Schlüsselspeicher oder Anbieter nicht verfügbar.' })
  vault.remove(provider)
  return credentials()
})

app.get("/api/health", async () => {
  return {
    status: "ok",
    application: "DevPilot",
    version: "0.1.0",
    timestamp: new Date().toISOString()
  };
});

const dataDirectory = process.env.DEVPILOT_DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url))
const agentNetwork = process.env.DEVPILOT_AGENT_NETWORK
const projectIdentity = {
  uid: Number(process.env.DEVPILOT_PROJECT_UID ?? 1000),
  gid: Number(process.env.DEVPILOT_PROJECT_GID ?? 1000),
}
if (agentNetwork) await assertRootlessDocker()
const projects = openProjects(dataDirectory, agentNetwork ? projectIdentity : undefined)
const agents = agentNetwork ? [createCodexAgent(createProjectRuntime(projects.directory, projectIdentity,
  { kind: 'codex', network: agentNetwork }))] : []
if (agentNetwork && process.env.DEVPILOT_ENABLE_CLAUDE === 'true') {
  agents.push(createClaudeAgent(createProjectRuntime(projects.directory, projectIdentity,
    { kind: 'claude', network: agentNetwork })))
}
const pushFile = process.env.DEVPILOT_PUSH_VAPID_FILE
if (pushFile && !process.env.DEVPILOT_PUBLIC_ORIGIN) throw new Error('Web Push benötigt einen geschützten HTTPS-Zugang.')
const notify = registerProjectNotifications(app, dataDirectory, pushFile ? JSON.parse(readFileSync(pushFile, 'utf8')) : undefined)
const acquireProject = createProjectLocks()
const terminalRuntime = agentNetwork ? createProjectRuntime(projects.directory, projectIdentity) : undefined
registerRunEvents(app, dataDirectory, id => projectIdPattern.test(id) && Boolean(projects.get(id)),
  agents, access.authorized, acquireProject, terminalRuntime ? async id => {
    const snapshot = await executeProjectGit(terminalRuntime, id, { operation: 'snapshot' })
    return snapshot.result as GitSnapshot | undefined
  } : undefined, terminalRuntime ? async (id, name, signal, log) => {
    const command = projects.checks(id)[name]
    if (!command) {
      log('Diese Schnellaktion wurde noch nicht konfiguriert.')
      return null
    }
    const result = await terminalRuntime.execute({
      projectId: id, command, timeoutSeconds: 300, signal, onOutput: (_, chunk) => log(chunk),
    })
    return result.exitCode
  } : undefined, projects.rules, notify)

type RulesRequest = { Params: { id: string }; Body: { guidance: string; acceptance: string; writableDirectories?: string[] } }
app.get<RulesRequest>('/api/projects/:id/rules', async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  return projects.rules(id)
})
app.put<RulesRequest>('/api/projects/:id/rules', {
  schema: { body: { type: 'object', additionalProperties: false, required: ['guidance', 'acceptance'],
    properties: {
      guidance: { type: 'string', maxLength: 4000 },
      acceptance: { type: 'string', maxLength: 4000 },
      writableDirectories: { type: 'array', uniqueItems: true, maxItems: 12,
        items: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$' } },
    },
  } },
}, async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  const release = acquireProject(id)
  if (!release) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
  try {
    projects.saveRules(id, request.body)
    return projects.rules(id)
  } finally {
    release()
  }
})

const checkNames = ['build', 'test', 'lint']
const checkArguments = { type: 'array', minItems: 1, maxItems: 32, items: { type: 'string', maxLength: 300 } }
app.get<{ Params: { id: string } }>('/api/projects/:id/checks', async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  return { commands: projects.checks(id), available: Boolean(terminalRuntime) }
})
app.put<{ Params: { id: string }; Body: Record<string, string[]> }>('/api/projects/:id/checks', {
  schema: { body: { type: 'object', additionalProperties: false,
    properties: Object.fromEntries(checkNames.map(name => [name, checkArguments])) } },
}, async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  if (Object.values(request.body).some(args => !args[0]?.trim() || args.some(arg => arg.includes('\0')))) {
    return reply.code(400).send({ message: 'Jede Schnellaktion benötigt ein ausführbares Programm und gültige Argumente.' })
  }
  projects.saveChecks(id, request.body)
  return { commands: projects.checks(id), available: Boolean(terminalRuntime) }
})

registerProjectTerminal(app, {
  runtime: terminalRuntime, authorized: access.authorized, acquireProject,
  projectExists: id => projectIdPattern.test(id) && Boolean(projects.get(id)),
})
registerProjectGit(app, {
  runtime: terminalRuntime, acquireProject,
  projectExists: id => projectIdPattern.test(id) && Boolean(projects.get(id)),
})
app.addHook('onClose', async () => projects.close())

app.get('/api/projects', async () => projects.list())

app.get<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
  const { id } = request.params
  const project = projectIdPattern.test(id) ? projects.get(id) : undefined
  return project ?? reply.code(404).send({ message: 'Projekt nicht gefunden.' })
})

app.post('/api/projects', async (request, reply) => {
  const body = request.body
  const name = typeof body === 'object' && body !== null && 'name' in body && typeof body.name === 'string'
    ? body.name.trim()
    : ''
  if (name.length === 0 || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name)) {
    return reply.code(400).send({ message: 'Der Projektname muss 1 bis 100 Zeichen enthalten.' })
  }

  const project = projects.create(name)
  return reply.code(201).header('Location', `/api/projects/${project.id}`).send(project)
})

type ProjectFileRequest = { Params: { id: string }; Querystring: { path?: string } }

const pathQuery = {
  type: 'object',
  properties: { path: { type: 'string', maxLength: 4096 } },
} as const

function projectFileRoute<T>(read: (directory: string, id: string, path: string) => Promise<T>) {
  return async (request: import('fastify').FastifyRequest<ProjectFileRequest>, reply: import('fastify').FastifyReply) => {
    const { id } = request.params
    if (!projectIdPattern.test(id) || !projects.get(id)) {
      return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    }

    reply.header('Cache-Control', 'no-store')
    try {
      return await read(projects.directory, id, request.query.path ?? '')
    } catch (error) {
      if (error instanceof ProjectFileError) {
        return reply.code(error.statusCode).send({ message: error.message })
      }
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return reply.code(404).send({ message: 'Datei oder Verzeichnis nicht gefunden.' })
      }
      if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') {
        return reply.code(403).send({ message: 'Dieser Pfad ist im Projekt nicht zugänglich.' })
      }
      request.log.error({ err: error }, 'Project file request failed')
      return reply.code(500).send({ message: 'Der Projektpfad konnte nicht gelesen werden.' })
    }
  }
}

app.get<ProjectFileRequest>('/api/projects/:id/files', { schema: { querystring: pathQuery } }, projectFileRoute(listProjectFiles))
app.get<ProjectFileRequest>('/api/projects/:id/file', { schema: { querystring: pathQuery } }, projectFileRoute(readProjectText))

type ProjectWriteRequest = ProjectFileRequest & { Body: { text: string; version: string } }
app.put<ProjectWriteRequest>('/api/projects/:id/file', {
  schema: {
    querystring: pathQuery,
    body: {
      type: 'object', required: ['text', 'version'], additionalProperties: false,
      properties: { text: { type: 'string' }, version: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
    },
  },
  bodyLimit: 1600000,
}, async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) {
    return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  }
  const release = acquireProject(id)
  if (!release) return reply.code(409).send({ message: 'Im Projekt läuft bereits eine Änderung. Versuche es danach erneut.' })

  try {
    return await writeProjectText(projects.directory, id, request.query.path ?? '', request.body.text, request.body.version)
  } catch (error) {
    if (error instanceof ProjectFileError) {
      return reply.code(error.statusCode).send({
        message: error.message, ...(error.statusCode === 409 ? { code: 'FILE_CHANGED' } : {}),
      })
    }
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return reply.code(404).send({ message: 'Datei nicht gefunden.' })
    if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') {
      return reply.code(403).send({ message: 'Datei kann nicht gespeichert werden.' })
    }
    request.log.error({ err: error }, 'Project file write failed')
    return reply.code(500).send({ message: 'Datei konnte nicht gespeichert werden.' })
  } finally {
    release()
  }
})

await registerPreviews(app, {
  origin: process.env.DEVPILOT_PREVIEW_ORIGIN,
  appOrigin: process.env.DEVPILOT_PUBLIC_ORIGIN ?? 'http://127.0.0.1:5173',
  host: process.env.DEVPILOT_PREVIEW_BIND_HOST,
  directory: projects.directory,
  projectExists: id => projectIdPattern.test(id) && Boolean(projects.get(id)),
})

const start = async () => {
  try {
    await app.listen({
      port: 3000,
      host: bindHost
    });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

function shutdown() {
  void app.close().catch(error => {
    app.log.error(error)
    process.exitCode = 1
  })
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
void start()
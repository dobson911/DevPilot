import { fileURLToPath } from 'node:url'
import { chownSync, mkdirSync, readFileSync, rmdirSync, lstatSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import Fastify from "fastify";
import websocket from '@fastify/websocket'
import { createHostMemoryCheck } from './host-memory.js'
import { inspectConnections } from './connection-diagnostics.js'
import { registerAccess } from './access.js'
import { registerApiContract } from './api-contract.js'
import { openCredentialVault, providers } from './credential-vault.js'
import { registerPreviews } from './previews.js'
import { registerRunEvents } from './run-events.js'
import { createCodexAgent } from './codex-agent.js'
import { createCodexAppServer } from './codex-app-server.js'
import type { AgentAdapter } from './codex-agent.js'
import { createClaudeAgent } from './claude-agent.js'
import { assertRootlessDocker, createProjectRuntime } from './project-runtime.js'
import { openProjects, projectIdPattern } from './projects.js'
import { registerProjectFiles } from './project-file-routes.js'
import { readProjectBytes } from './project-files.js'
import { createProjectLocks } from './project-locks.js'
import { registerProjectTerminal } from './project-terminal.js'
import { registerProjectNotifications } from './project-notifications.js'
import { registerGitHub } from './github-projects.js'
import { copyBuild, DeploymentBuildFailure, registerDeployments } from './project-deployments.js'
import { executeProjectGit, registerProjectGit, type GitSnapshot } from './project-git.js'

const app = Fastify({
  logger: true,
  logController: new Fastify.LogController({ disableRequestLogging: true }),
});

registerApiContract(app)
app.addHook('onRequest', async (request, reply) => {
  const generation = request.headers['x-devpilot-api']
  if (generation !== undefined && generation !== '1' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    return reply.code(409).send({ code: 'CLIENT_UPDATE_REQUIRED', message: 'Lade DevPilot neu, um weiterzuarbeiten.' })
  }
})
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
  chatgptPlan: process.env.DEVPILOT_CHATGPT_PLAN === '1' ? { connected: vault?.configured('chatgpt-plan') ?? false } : undefined,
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

app.get('/api/maintenance/backup', async (_request, reply) => {
  try {
    const status = JSON.parse(readFileSync(join(dataDirectory, 'backup-status.json'), 'utf8')) as {
      state?: unknown; finishedAt?: unknown
    } | null
    if (!status || (status.state !== 'success' && status.state !== 'failed') ||
        typeof status.finishedAt !== 'string' || !Number.isFinite(Date.parse(status.finishedAt))) {
      return reply.code(503).send({ message: 'Der letzte Sicherungsstatus ist ungültig.' })
    }
    return { backup: { state: status.state, finishedAt: new Date(status.finishedAt).toISOString() } }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { backup: null }
    return reply.code(503).send({ message: 'Der Sicherungsstatus konnte nicht gelesen werden.' })
  }
})
const agentNetwork = process.env.DEVPILOT_AGENT_NETWORK
const projectIdentity = {
  uid: Number(process.env.DEVPILOT_PROJECT_UID ?? 1000),
  gid: Number(process.env.DEVPILOT_PROJECT_GID ?? 1000),
}
if (agentNetwork) await assertRootlessDocker()
const checkHostMemory = createHostMemoryCheck(process.env.DEVPILOT_MIN_AVAILABLE_RAM_MIB)
const projects = openProjects(dataDirectory, agentNetwork ? projectIdentity : undefined)
const codexWorker = process.env.DEVPILOT_CODEX_WORKER
const agents: AgentAdapter[] = codexWorker ? [createCodexAppServer(codexWorker, id => join(workspaceBase(id), id))] : agentNetwork ? [createCodexAgent(createProjectRuntime(projects.directory, projectIdentity,
  { kind: 'codex', network: agentNetwork }, projects.workspace, projects.toolchain))] : []
app.get('/api/codex/models', async () => {
  const snapshot = agents.find(agent => agent.id === 'codex')?.modelCatalog?.()
  return snapshot ? { status: 'reported', ...snapshot } : { status: 'unknown', models: [], more: false }
})

if (agentNetwork && process.env.DEVPILOT_ENABLE_CLAUDE === 'true') {
  agents.push(createClaudeAgent(createProjectRuntime(projects.directory, projectIdentity,
    { kind: 'claude', network: agentNetwork }, projects.workspace, projects.toolchain)))
}
const pushFile = process.env.DEVPILOT_PUSH_VAPID_FILE
if (pushFile && !process.env.DEVPILOT_PUBLIC_ORIGIN) throw new Error('Web Push benötigt einen geschützten HTTPS-Zugang.')
const notify = registerProjectNotifications(app, dataDirectory, pushFile ? JSON.parse(readFileSync(pushFile, 'utf8')) : undefined)
const acquireLock = createProjectLocks()
const acquireProject = (id: string) => acquireLock(projects.workspace(id)?.projectId ?? id)
const workspaceExists = (id: string) => projectIdPattern.test(id) && Boolean(projects.get(id) || projects.workspace(id))
const workspaceBase = (id: string) => {
  if (!projects.workspace(id)) return projects.directory
  const root = join(realpathSync(projects.directory), '.worktrees', id)
  if (realpathSync(root) !== root) throw new Error('Ungültiger Worktree-Pfad.')
  return root
}
const terminalRuntime = agentNetwork ? createProjectRuntime(projects.directory, projectIdentity, undefined, projects.workspace, projects.toolchain) : undefined
const issueRevisionRuntime = terminalRuntime ? createProjectRuntime(projects.directory, projectIdentity, undefined, projects.workspace, projects.toolchain) : undefined
const githubStatusRuntime = terminalRuntime ? createProjectRuntime(projects.directory, projectIdentity, { kind: 'offline', readOnly: true }, projects.workspace, projects.toolchain) : undefined
const worktrees = terminalRuntime ? {
  get(id: string, sessionId: string) {
    const workspace = projects.sessionWorkspace(id, sessionId)
    return workspace?.ready ? workspace.id : undefined
  },
  async change(id: string, sessionId: string, remove: boolean, requestedWorkspace?: string) {
    const existing = projects.sessionWorkspace(id, sessionId)
    if (remove && !existing) return
    if (!remove && existing?.ready) return
    const workspaceId = existing?.id ?? requestedWorkspace ?? randomUUID()
    const base = join(realpathSync(projects.directory), '.worktrees')
    try {
      mkdirSync(base, { recursive: true, mode: 0o750 })
      if (realpathSync(base) !== base) throw new Error()
      const slot = join(base, workspaceId)
      try {
        mkdirSync(slot, { mode: 0o750 })
        chownSync(slot, projectIdentity.uid, projectIdentity.gid)
      } catch (error) {
        if (!existing || !(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error
      }
      if (!lstatSync(slot).isDirectory() || realpathSync(slot) !== slot) throw new Error()
      if (!existing) projects.prepareWorkspace(workspaceId, id, sessionId)
      const operation = remove ? 'worktree-remove' : 'worktree-add'
      const result = await executeProjectGit(terminalRuntime, id, { operation, worktreeId: workspaceId }, workspaceId)
      if (result.error) {
        if (!existing?.ready && !remove) {
          try { rmdirSync(slot); projects.deleteWorkspace(workspaceId) } catch { /* Retain an interrupted checkout for retry. */ }
        }
        return result.error
      }
      if (remove) {
        projects.deleteWorkspace(workspaceId)
        try { rmdirSync(slot) } catch { /* Preserve any unexpected data. */ }
      } else {
        projects.activateWorkspace(workspaceId)
      }
    } catch {
      return 'Der Git-Worktree konnte nicht verwaltet werden.'
    }
  },
} : undefined
const deployment = await registerDeployments(app, dataDirectory, {
  checkHostMemory,
  projectExists: id => projectIdPattern.test(id) && Boolean(projects.get(id)),
  acquireProject,
  build: terminalRuntime && process.env.DEVPILOT_PREVIEW_ORIGIN ? async (id, commit, artifact) => {
    const command = projects.checks(id).build
    if (!command) throw new Error('Build-Schnellaktion fehlt.')
    const workspaceId = randomUUID()
    const base = join(realpathSync(projects.directory), '.worktrees')
    mkdirSync(base, { recursive: true, mode: 0o750 })
    if (realpathSync(base) !== base) throw new Error('Ungültiger Worktree-Stamm.')
    const slot = join(base, workspaceId)
    mkdirSync(slot, { mode: 0o750 })
    chownSync(slot, projectIdentity.uid, projectIdentity.gid)
    projects.prepareWorkspace(workspaceId, id, 'release:' + workspaceId)
    try {
      const created = await executeProjectGit(terminalRuntime, id, { operation: 'release-add', worktreeId: workspaceId, commit }, workspaceId)
      if (!created.result || created.error) throw new Error('Der Build-Worktree konnte nicht erstellt werden.')
      projects.activateWorkspace(workspaceId)
      const result = await terminalRuntime.execute({ projectId: workspaceId, command, timeoutSeconds: 300 })
      if (result.exitCode !== 0) throw new DeploymentBuildFailure(result.exitCode)
      await copyBuild(workspaceBase(workspaceId), workspaceId, artifact)
    } finally {
      try {
        const removed = await executeProjectGit(terminalRuntime, id, { operation: 'release-remove', worktreeId: workspaceId }, workspaceId)
        if (removed.result && !removed.error) {
          projects.deleteWorkspace(workspaceId)
          rmdirSync(slot)
        }
      } catch { app.log.warn('Release worktree cleanup failed') }
    }
  } : undefined,
})

const startIssueRun = registerRunEvents(app, dataDirectory, id => projectIdPattern.test(id) && Boolean(projects.get(id)),
  agents, access.authorized, acquireProject, terminalRuntime ? async id => {
    const snapshot = await executeProjectGit(terminalRuntime, id, { operation: 'snapshot' })
    return snapshot.result as GitSnapshot | undefined
  } : undefined, terminalRuntime ? async (id, name, signal, log, workspaceId) => {
    const command = projects.checks(id)[name]
    if (!command) {
      log('Diese Schnellaktion wurde noch nicht konfiguriert.')
      return null
    }
    const revision = name === 'build' ? await executeProjectGit(terminalRuntime, workspaceId ?? id, { operation: 'revision' }) : undefined
    const result = await terminalRuntime.execute({
      projectId: workspaceId ?? id, command, timeoutSeconds: 300, signal, onOutput: (stream, chunk) => log(chunk, stream),
    })
    const commit = (revision?.result as { commit?: string } | undefined)?.commit
    return { exitCode: result.exitCode, commit }
  } : undefined, projects.rules, notify, worktrees ? {
    get: worktrees.get,
    async change(id, sessionId, remove, workspaceId) {
      const error = await worktrees.change(id, sessionId, remove, workspaceId)
      if (error) throw new Error(error)
    },
  } : undefined, deployment.verify, terminalRuntime ? async (id, runId, action) => {
    const result = await executeProjectGit(terminalRuntime, id, action === 'restore'
      ? { operation: 'restore-checkpoint', runId }
      : { operation: 'checkpoint', phase: action, runId })
    return result.error
  } : undefined, checkHostMemory)

type ToolchainRequest = { Params: { id: string }; Body: { profile: 'node24' | 'python311' } }
app.get<ToolchainRequest>('/api/projects/:id/toolchain', async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  return { profile: projects.toolchain(id) }
})
app.put<ToolchainRequest>('/api/projects/:id/toolchain', {
  schema: { body: { type: 'object', additionalProperties: false, required: ['profile'],
    properties: { profile: { type: 'string', enum: ['node24', 'python311'] } } } },
}, async (request, reply) => {
  const { id } = request.params
  if (!projectIdPattern.test(id) || !projects.get(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
  const release = acquireProject(id)
  if (!release) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
  try {
    projects.saveToolchain(id, request.body.profile)
    return { profile: projects.toolchain(id) }
  } finally { release() }
})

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
  const commands = projects.checks(id)
  const suggestions: Record<string, string[]> = {}
  if (projects.toolchain(id) === 'node24' && checkNames.some(name => !commands[name])) {
    try {
      const file = await readProjectBytes(projects.directory, id, 'package.json', 64 * 1024)
      const manifest: unknown = JSON.parse(file.toString('utf8'))
      if (manifest && typeof manifest === 'object' && 'scripts' in manifest &&
          (!('packageManager' in manifest) || (typeof manifest.packageManager === 'string' && manifest.packageManager.startsWith('npm@')))) {
        const scripts = manifest.scripts
        if (scripts && typeof scripts === 'object' && !Array.isArray(scripts)) {
          for (const name of checkNames) {
            const script = (scripts as Record<string, unknown>)[name]
            if (!commands[name] && typeof script === 'string' && script.trim()) suggestions[name] = ['npm', 'run', name]
          }
        }
      }
    } catch { /* Missing, invalid or inaccessible manifests do not provide suggestions. */ }
  }
  return { commands, suggestions, available: Boolean(terminalRuntime) }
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
  runtime: terminalRuntime, authorized: access.authorized, acquireProject, checkHostMemory,
  projectExists: workspaceExists,
})
registerProjectGit(app, {
  runtime: terminalRuntime, acquireProject,
  projectExists: workspaceExists,
})
app.addHook('onClose', async () => projects.close())

const githubTokenFile = process.env.DEVPILOT_GITHUB_TOKEN_FILE
if (githubTokenFile && !process.env.DEVPILOT_PUBLIC_ORIGIN) throw new Error('Private GitHub-Zugänge benötigen HTTPS.')
let runningDiagnostics: ReturnType<typeof inspectConnections> | undefined
app.get('/api/diagnostics/connections', async (_request, reply) => {
  let planExpiresAt: number | undefined
  try {
    const plan = vault?.get('chatgpt-plan')
    if (plan) planExpiresAt = (JSON.parse(plan) as { expiresAt?: number }).expiresAt
  } catch { /* Report the connection as unavailable. */ }
  runningDiagnostics ??= inspectConnections({
    directory: dataDirectory, origin: process.env.DEVPILOT_PUBLIC_ORIGIN,
    workerConfigured: agents.some(agent => agent.id === 'codex'),
    planEnabled: process.env.DEVPILOT_CHATGPT_PLAN === '1', planExpiresAt,
    githubRepo: process.env.DEVPILOT_GITHUB_REPOSITORIES?.split(',')[0]?.trim(),
    githubToken: githubTokenFile ? readFileSync(githubTokenFile, 'utf8').trim() : undefined,
  }).finally(() => { runningDiagnostics = undefined })
  return reply.header('Cache-Control', 'no-store').send(await runningDiagnostics)
})
registerGitHub(app, {
  directory: projects.directory,
  issueStateDirectory: dataDirectory,
  issueRun: issueRevisionRuntime ? {
    async revision(id) {
      const result = await executeProjectGit(issueRevisionRuntime, id, { operation: 'revision' })
      return (result.result as { commit?: string } | undefined)?.commit
    },
    start: startIssueRun,
  } : undefined,
  token: githubTokenFile ? readFileSync(githubTokenFile, 'utf8').trim() : undefined,
  allowed: new Set((process.env.DEVPILOT_GITHUB_REPOSITORIES ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean)),
  owner: agentNetwork ? projectIdentity : undefined,
  projectExists: id => projectIdPattern.test(id) && Boolean(projects.get(id)),
  repository: projects.github, importProject: projects.importGitHub, acquireProject, workspace: projects.workspace,
  branch: terminalRuntime && githubStatusRuntime ? async (id, commit) => {
    const result = await executeProjectGit(commit ? terminalRuntime : githubStatusRuntime, id,
      commit ? { operation: 'export-branch', commit } : { operation: 'branch' })
    if (!result.result) throw new Error('Git-Branch konnte nicht gelesen werden.')
    return result.result as { branch: string; commit: string; bundle?: string }
  } : undefined,
})
app.get('/api/projects', async () => projects.list())

app.get<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
  const { id } = request.params
  const project = projectIdPattern.test(id) ? projects.get(id) : undefined
  return project ? { ...project, repository: projects.github(id) } : reply.code(404).send({ message: 'Projekt nicht gefunden.' })
})

app.post<{ Body: { name?: unknown } }>('/api/projects', async (request, reply) => {
  const name = typeof request.body?.name === 'string' ? request.body.name.trim() : ''
  if (name.length === 0 || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name)) {
    return reply.code(400).send({ message: 'Der Projektname muss 1 bis 100 Zeichen enthalten.' })
  }

  const project = projects.create(name)
  return reply.code(201).header('Location', `/api/projects/${project.id}`).send(project)
})

registerProjectFiles(app, workspaceExists, workspaceBase, acquireProject)

const previewRuntime = agentNetwork ? createProjectRuntime(projects.directory, projectIdentity, undefined, projects.workspace, projects.toolchain) : undefined
await registerPreviews(app, {
  checkHostMemory,
  deployment,
  origin: process.env.DEVPILOT_PREVIEW_ORIGIN,
  startService: previewRuntime ? async (id, command, _port, signal, connect) => {
    return previewRuntime.execute({ projectId: id, command, signal, timeoutSeconds: 900, onContainer: connect })
  } : undefined,
  appOrigin: process.env.DEVPILOT_PUBLIC_ORIGIN ?? 'http://127.0.0.1:5173',
  host: process.env.DEVPILOT_PREVIEW_BIND_HOST,
  directory: workspaceBase,
  projectExists: workspaceExists,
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
import type { FastifyInstance } from 'fastify'
import type { AcquireProject } from './project-locks.js'
import { execFile } from 'node:child_process'
import { chown, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const runFile = promisify(execFile)
const slugPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,60}$/iu
const shaPattern = /^[a-f0-9]{40}$/u
const branchPattern = /^devpilot\/[a-f0-9-]{36}$/u
type Repository = { slug: string; base: string }
type Draft = { number: number; head: { sha: string }; html_url: string }

export function registerGitHub(app: FastifyInstance, options: {
  directory: string
  token?: string
  allowed: Set<string>
  owner?: { uid: number; gid: number }
  projectExists(id: string): boolean
  repository(id: string): Repository | undefined
  importProject(slug: string, branch: string, staged: string): { id: string }
  acquireProject: AcquireProject
  workspace(id: string): { projectId: string } | undefined
  branch?: (id: string, commit?: string) => Promise<{ branch: string; commit: string; bundle?: string }>
  fetchGitHub?: typeof fetch
  runGit?: (directory: string, args: string[], token?: string, owner?: { uid: number; gid: number }) => Promise<string>
}) {
  const { directory, token, allowed } = options
  const fetchGitHub = options.fetchGitHub ?? fetch
  let importActive = false

  const runGit = options.runGit ?? (async (cwd, args, secret, identity) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)))
    const config = [
      ['credential.helper', ''], ['core.hooksPath', '/dev/null'], ['http.followRedirects', 'false'],
      ['protocol.ext.allow', 'never'], ['protocol.ssh.allow', 'never'], ['core.fsmonitor', 'false'],
    ]
    if (secret) config.push(['http.https://github.com/.extraHeader',
      'Authorization: Basic ' + Buffer.from('x-access-token:' + secret).toString('base64')])
    for (const [index, [key, value]] of config.entries()) {
      env['GIT_CONFIG_KEY_' + index] = key
      env['GIT_CONFIG_VALUE_' + index] = value
    }
    const result = await runFile('git', args, {
      cwd, windowsHide: true, timeout: 60000, maxBuffer: 128 * 1024, ...identity,
      env: { ...env, GIT_CONFIG_COUNT: String(config.length), GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0' },
    })
    return result.stdout.trim()
  })

  function credential(slug: string) { return allowed.has(slug.toLowerCase()) ? token : undefined }

  async function github<T>(slug: string, path = '', body?: object): Promise<T> {
    const secret = credential(slug)
    const result = await fetchGitHub(`https://api.github.com/repos/${slug}${path}`, {
      redirect: 'error', signal: AbortSignal.timeout(10000), method: body ? 'POST' : 'GET',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'DevPilot', ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!result.ok) throw new Error('GitHub antwortete mit HTTP ' + result.status + '.')
    return await result.json() as T
  }

  app.post<{ Body: { repo: string } }>('/api/github/import', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['repo'],
      properties: { repo: { type: 'string', maxLength: 100 } } } },
  }, async (request, reply) => {
    const slug = request.body.repo.trim()
    if (!slugPattern.test(slug) || /\/\.{1,2}$/u.test(slug)) return reply.code(400).send({ message: 'Gib owner/repository an.' })
    if (importActive) return reply.code(409).send({ message: 'Es läuft bereits ein Import.' })
    importActive = true
    let temp: string | undefined
    try {
      const repository = await github<{ size: number; default_branch: string }>(slug)
      if (!Number.isSafeInteger(repository.size) || repository.size > 20000 || !repository.default_branch) {
        return reply.code(422).send({ message: 'Dieses Repository überschreitet das Importlimit oder ist leer.' })
      }
      temp = await mkdtemp(join(directory, '.github-import-'))
      if (options.owner) await chown(temp, options.owner.uid, options.owner.gid)
      await mkdir(join(temp, 'template'))
      await runGit(temp, ['clone', '--no-checkout', '--no-recurse-submodules', '--template=' + join(temp, 'template'),
        '--', `https://github.com/${slug}.git`, 'repo'], credential(slug), options.owner)
      const tree = await runGit(join(temp, 'repo'), ['ls-tree', '-r', '-l', 'HEAD'], undefined, options.owner)
      const size = tree.split('\n').reduce((sum, line) => sum + Number(/^\d+ blob [a-f0-9]+\s+(\d+)/u.exec(line)?.[1] ?? 0), 0)
      if (size > 32 * 1024 * 1024) return reply.code(422).send({ message: 'Der Arbeitsbaum überschreitet das Importlimit.' })
      await runGit(join(temp, 'repo'), ['checkout', '--force'], undefined, options.owner)
      reply.code(201)
      return options.importProject(slug, repository.default_branch, join(temp, 'repo'))
    } catch (error) {
      return reply.code(422).send({ message: error instanceof Error && /^GitHub antwortete mit HTTP \d{3}\.$/u.test(error.message)
        ? error.message : 'GitHub-Import fehlgeschlagen.' })
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined)
      importActive = false
    }
  })

  type Params = { Params: { id: string; workspace: string } }
  function context(id: string, workspace: string) {
    if (!options.projectExists(id)) return undefined
    const repository = options.repository(id)
    return repository && options.workspace(workspace)?.projectId === id ? repository : undefined
  }

  async function pullFor(slug: string, branch: string) {
    const query = new URLSearchParams({ state: 'open', head: slug.split('/')[0] + ':' + branch })
    return (await github<Draft[]>(slug, '/pulls?' + query.toString()))[0]
  }

  app.get<{ Params: { id: string } }>('/api/projects/:id/github', async (request, reply) => {
    const { id } = request.params
    if (!options.projectExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    const repo = options.repository(id)
    return { repository: repo, writable: Boolean(repo && credential(repo.slug) && options.branch) }
  })

  app.get<Params>('/api/projects/:id/github/:workspace', async (request, reply) => {
    const { id, workspace } = request.params
    const repo = context(id, workspace)
    if (!repo || !options.branch) return reply.code(404).send({ message: 'GitHub-Worktree nicht gefunden.' })
    try {
      const branch = await options.branch(workspace)
      if (!branchPattern.test(branch.branch) || !shaPattern.test(branch.commit)) throw new Error()
      const pull = await pullFor(repo.slug, branch.branch)
      if (!pull || !shaPattern.test(pull.head.sha)) return { ...branch, pull: null, checks: [] }
      const result = await github<{ check_runs: { name: string; status: string; conclusion: string | null }[] }>(
        repo.slug, '/commits/' + pull.head.sha + '/check-runs?per_page=30')
      return { ...branch, pull: { number: pull.number, sha: pull.head.sha }, checks: result.check_runs.map(
        ({ name, status, conclusion }) => ({ name, status, conclusion })) }
    } catch {
      return reply.code(502).send({ message: 'GitHub-Status konnte nicht geladen werden.' })
    }
  })

  app.post<Params & { Body: { title: string; commit: string; confirmed: true } }>('/api/projects/:id/github/:workspace', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['title', 'commit', 'confirmed'],
      properties: { title: { type: 'string', minLength: 1, maxLength: 140 },
        commit: { type: 'string', pattern: '^[a-f0-9]{40}$' }, confirmed: { const: true } } } },
  }, async (request, reply) => {
    const { id, workspace } = request.params
    const repo = context(id, workspace)
    const inspect = options.branch
    const secret = repo && credential(repo.slug)
    if (!repo || !inspect || !secret) return reply.code(403).send({ message: 'Dieses Repository ist für GitHub-Schreibaktionen nicht freigegeben.' })
    const title = request.body.title.trim()
    if (!title) return reply.code(400).send({ message: 'Gib dem Pull Request einen Titel.' })
    const unlock = options.acquireProject(id)
    if (!unlock) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
    let temp: string | undefined
    try {
      const { branch, commit, bundle } = await inspect(workspace, request.body.commit)
      if (!branchPattern.test(branch) || commit !== request.body.commit || !bundle || bundle.length > 700000) {
        return reply.code(409).send({ message: 'Der Commit hat sich geändert oder der Branch überschreitet das Exportlimit.' })
      }
      temp = await mkdtemp(join(directory, '.github-push-'))
      const file = join(temp, 'commits.bundle')
      await writeFile(file, Buffer.from(bundle, 'base64'), { flag: 'wx' })
      await mkdir(join(temp, 'template'))
      await runGit(temp, ['init', '--bare', '--template=' + join(temp, 'template')])
      await runGit(temp, ['fetch', '--no-tags', file, 'HEAD:refs/heads/exported'])
      if (await runGit(temp, ['rev-parse', 'refs/heads/exported']) !== commit) {
        return reply.code(409).send({ message: 'Der exportierte Commit stimmt nicht mit der Freigabe überein.' })
      }
      await runGit(temp, ['push', '--', `https://github.com/${repo.slug}.git`,
        `refs/heads/exported:refs/heads/${branch}`], secret)
      const pull = await pullFor(repo.slug, branch) ?? await github<Draft>(repo.slug, '/pulls', {
        title, head: branch, base: repo.base, draft: true,
      })
      return { number: pull.number, sha: commit }
    } catch (error) {
      return reply.code(422).send({ message: error instanceof Error && /^GitHub antwortete mit HTTP \d{3}\.$/u.test(error.message)
        ? error.message : 'Branch oder Pull Request konnte nicht veröffentlicht werden.' })
    } finally {
      unlock()
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    }
  })
}

import type { FastifyInstance } from 'fastify'
import type { AcquireProject } from './project-locks.js'
import { openVersionedStore } from './sqlite-store.js'
import { GitHubFailure, registerGitHubIssues } from './github-issues.js'
import { execFile } from 'node:child_process'
import { chown, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const runFile = promisify(execFile)
const slugPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,60}$/iu
const shaPattern = /^[a-f0-9]{40}$/u
const branchPattern = /^devpilot\/[a-f0-9-]{36}$/u
type Repository = { slug: string; base: string; remoteId?: number; baseSha?: string }
type Remote = { id: number; full_name: string; default_branch: string; size: number; private: boolean; permissions?: { push?: boolean } }
type RemoteBranch = { name: string; commit: { sha: string }; protected: boolean }
const pageSize = 12
const pageQuery = { type: 'integer', minimum: 1, maximum: 100 } as const
type Draft = { number: number; head: { sha: string }; html_url: string }

export function registerGitHub(app: FastifyInstance, options: {
  directory: string
  issueStateDirectory?: string
  issueRun?: Parameters<typeof registerGitHubIssues>[1]['issueRun']
  token?: string
  allowed: Set<string>
  owner?: { uid: number; gid: number }
  projectExists(id: string): boolean
  repository(id: string): Repository | undefined
  importProject(slug: string, branch: string, staged: string, origin?: { remoteId: number; baseSha: string }): { id: string }
  acquireProject: AcquireProject
  workspace(id: string): { projectId: string } | undefined
  branch?: (id: string, commit?: string) => Promise<{ branch: string; commit: string; bundle?: string }>
  fetchGitHub?: typeof fetch
  runGit?: (directory: string, args: string[], token?: string, owner?: { uid: number; gid: number }) => Promise<string>
}) {
  const { directory, token, allowed } = options
  const fetchGitHub = options.fetchGitHub ?? fetch
  let importActive = false
  const pushes = openVersionedStore(join(options.issueStateDirectory ?? directory, 'github-pushes.sqlite'), [db => db.exec(
    'CREATE TABLE github_pushes (project_id TEXT NOT NULL, workspace_id TEXT NOT NULL, slug TEXT NOT NULL, branch TEXT NOT NULL, sha TEXT NOT NULL, PRIMARY KEY (project_id, workspace_id)) STRICT',
  )])
  app.addHook('onClose', async () => pushes.close())
  const pendingPush = pushes.prepare('SELECT slug, branch, sha FROM github_pushes WHERE project_id = ? AND workspace_id = ?')
  const reservePush = pushes.prepare('INSERT OR IGNORE INTO github_pushes VALUES (?, ?, ?, ?, ?)')
  const finishPush = pushes.prepare('DELETE FROM github_pushes WHERE project_id = ? AND workspace_id = ? AND sha = ?')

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

  async function remoteRequest(slug: string, path = '', body?: object, method?: string) {
    const secret = credential(slug)
    const result = await fetchGitHub(`https://api.github.com/repos/${slug}${path}`, {
      redirect: 'manual', signal: AbortSignal.timeout(10000), method: method ?? (body ? 'POST' : 'GET'),
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'DevPilot', ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => { throw new GitHubFailure(502) })
    if (!result.ok) throw new GitHubFailure(result.status)
    return result
  }

  async function github<T>(slug: string, path = '', body?: object, method?: string): Promise<T> {
    return await (await remoteRequest(slug, path, body, method)).json() as T
  }

  function validSlug(slug: string) { return slugPattern.test(slug) && !/\/\.{1,2}$/u.test(slug) }

  async function remoteMetadata(slug: string) {
    const data = await github<Remote>(slug)
    if (!Number.isSafeInteger(data.id) || data.id <= 0 || !validSlug(data.full_name ?? '') ||
      !Number.isSafeInteger(data.size) ||
      typeof data.default_branch !== 'string' || typeof data.private !== 'boolean') {
      throw new Error('GitHub-Repository konnte nicht eindeutig zugeordnet werden.')
    }
    if (data.full_name.toLowerCase() !== slug.toLowerCase()) throw new GitHubFailure(409)
    return data
  }

  async function verifyRepository(repo: Repository) {
    const remote = await remoteMetadata(repo.slug)
    if (repo.remoteId && remote.id !== repo.remoteId) throw new GitHubFailure(409)
    return remote
  }

  function repositoryFailure(error: unknown) {
    if (!(error instanceof GitHubFailure)) return undefined
    if ([301, 302, 303, 307, 308, 409].includes(error.status)) {
      return { status: 409, code: 'GITHUB_REPOSITORY_CHANGED',
        message: 'Das GitHub-Repository wurde verschoben oder geändert. Prüfe die Freigabe und importiere es bei Bedarf neu.' }
    }
    if ([502, 503, 504].includes(error.status)) {
      return { status: 502, code: 'GITHUB_UNAVAILABLE',
        message: 'GitHub ist momentan nicht erreichbar. Prüfe die Verbindung und versuche es erneut.' }
    }
    if ([401, 403, 404].includes(error.status)) {
      return { status: 403, code: 'GITHUB_ACCESS_CHANGED',
        message: 'Der Zugriff auf GitHub konnte nicht bestätigt werden. Prüfe die Repository-Freigabe und die Berechtigungen.' }
    }
  }

  if (options.issueStateDirectory) registerGitHubIssues(app, {
    directory: options.issueStateDirectory,
    issueRun: options.issueRun,
    request: remoteRequest,
    async repository(id) {
      const repo = options.projectExists(id) ? options.repository(id) : undefined
      if (!repo) return undefined
      const remote = await remoteMetadata(repo.slug)
      if (repo.remoteId && remote.id !== repo.remoteId) throw new GitHubFailure(403)
      return { ...repo, credential: Boolean(repo.remoteId && credential(repo.slug)) }
    },
  })

  app.get<{ Querystring: { page?: number; search?: string } }>('/api/github/repositories', {
    schema: { querystring: { type: 'object', properties: {
      page: pageQuery, search: { type: 'string', maxLength: 100 },
    } } },
  }, async (request, reply) => {
    const page = request.query.page ?? 1
    const search = request.query.search?.trim().toLowerCase() ?? ''
    const available = [...allowed].filter(slug => validSlug(slug) && slug.includes(search)).sort()
    const pageSlugs = available.slice((page - 1) * pageSize, page * pageSize)
    const result = await Promise.allSettled(pageSlugs.map(slug => remoteMetadata(slug)))
    const repositories = result.flatMap(item => item.status === 'fulfilled'
      ? [{ id: item.value.id, slug: item.value.full_name, defaultBranch: item.value.default_branch, private: item.value.private }] : [])
    if (pageSlugs.length && !repositories.length) {
      return reply.code(502).send({ message: 'Freigegebene GitHub-Repositories sind momentan nicht erreichbar.' })
    }
    return { repositories, hasNext: page * pageSize < available.length, unavailable: pageSlugs.length - repositories.length }
  })

  app.get<{ Params: { owner: string; repo: string }; Querystring: { page?: number } }>(
    '/api/github/repositories/:owner/:repo/branches', { schema: { querystring: { type: 'object', properties: { page: pageQuery } } } },
    async (request, reply) => {
      const slug = request.params.owner + '/' + request.params.repo
      if (!validSlug(slug)) return reply.code(400).send({ message: 'Gib owner/repository an.' })
      try {
        const repository = await remoteMetadata(slug)
        const branchResponse = await remoteRequest(slug, '/branches?per_page=30&page=' + (request.query.page ?? 1))
        const data = await branchResponse.json() as RemoteBranch[]
        const branches = data.filter(branch => typeof branch.name === 'string' && shaPattern.test(branch.commit?.sha))
          .map(branch => ({ name: branch.name, sha: branch.commit.sha, protected: branch.protected === true }))
        return { id: repository.id, defaultBranch: repository.default_branch, branches,
          hasNext: /rel="next"/u.test(branchResponse.headers.get('link') ?? '') }
      } catch (error) {
        const problem = repositoryFailure(error)
        if (problem) return reply.code(problem.status).send({ code: problem.code, message: problem.message })
        return reply.code(502).send({ message: 'GitHub-Branches konnten nicht geladen werden.' })
      }
    },
  )

  app.post<{ Body: { repo: string; branch?: string; sha?: string; remoteId?: number } }>('/api/github/import', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['repo'],
      properties: { repo: { type: 'string', maxLength: 100 }, branch: { type: 'string', minLength: 1, maxLength: 255 },
        sha: { type: 'string', pattern: '^[a-f0-9]{40}$' }, remoteId: { type: 'integer', minimum: 1 } } } },
  }, async (request, reply) => {
    const slug = request.body.repo.trim()
    if (!validSlug(slug)) return reply.code(400).send({ message: 'Gib owner/repository an.' })
    const { branch: selected, sha, remoteId } = request.body
    if ((selected || sha || remoteId) && (!selected || !sha || !remoteId || selected.startsWith('-') || /[\s\u0000-\u001f]/u.test(selected))) {
      return reply.code(400).send({ message: 'Die Branch-Auswahl ist ungültig oder unvollständig.' })
    }
    if (importActive) return reply.code(409).send({ message: 'Es läuft bereits ein Import.' })
    importActive = true
    let temp: string | undefined
    try {
      const repository = await remoteMetadata(slug)
      if (remoteId && remoteId !== repository.id) return reply.code(409).send({ message: 'Das GitHub-Repository hat sich geändert.' })
      const branch = selected ?? repository.default_branch
      if (repository.size > 20000) {
        return reply.code(422).send({ message: 'Dieses Repository überschreitet das Importlimit.' })
      }
      if (!repository.default_branch || (repository.size === 0 &&
          (await github<RemoteBranch[]>(slug, '/branches?per_page=1')).length === 0)) {
        return reply.code(422).send({ code: 'GITHUB_EMPTY_REPOSITORY',
          message: 'Das GitHub-Repository ist leer. Lege zuerst einen Commit auf GitHub an.' })
      }
      temp = await mkdtemp(join(directory, '.github-import-'))
      if (options.owner) await chown(temp, options.owner.uid, options.owner.gid)
      await mkdir(join(temp, 'template'))
      await runGit(temp, ['clone', '--no-checkout', '--no-recurse-submodules', '--template=' + join(temp, 'template'),
        '--branch=' + branch, '--', `https://github.com/${slug}.git`, 'repo'], credential(slug), options.owner)
      const checkout = join(temp, 'repo')
      const baseSha = await runGit(checkout, ['rev-parse', 'HEAD'], undefined, options.owner)
      if (!shaPattern.test(baseSha) || (sha && sha !== baseSha)) {
        reply.code(409)
        return { code: 'GITHUB_STALE_REF',
          message: 'Der Branch hat sich geändert. Lade die Branches neu und wähle den Branch erneut.' }
      }
      const tree = await runGit(checkout, ['ls-tree', '-r', '-l', 'HEAD'], undefined, options.owner)
      const size = tree.split('\n').reduce((sum, line) => sum + Number(/^\d+ blob [a-f0-9]+\s+(\d+)/u.exec(line)?.[1] ?? 0), 0)
      if (size > 32 * 1024 * 1024) {
        reply.code(422)
        return { message: 'Der Arbeitsbaum überschreitet das Importlimit.' }
      }
      await runGit(join(temp, 'repo'), ['checkout', '--force'], undefined, options.owner)
      reply.code(201)
      return options.importProject(repository.full_name, branch, checkout, { remoteId: repository.id, baseSha })
    } catch (error) {
      const problem = repositoryFailure(error)
      if (problem) return reply.code(problem.status).send({ code: problem.code, message: problem.message })
      reply.code(422)
      return { message: error instanceof Error && /^GitHub antwortete mit HTTP \d{3}\.$/u.test(error.message)
        ? error.message : 'GitHub-Import fehlgeschlagen.' }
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

  async function pullFor(slug: string, branch: string, base?: string) {
    const query = new URLSearchParams({ state: 'open', head: slug.split('/')[0] + ':' + branch, ...(base ? { base } : {}) })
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
      const remote = await verifyRepository(repo)
      const writable = remote.permissions?.push !== false && Boolean(credential(repo.slug))
      const pending = pendingPush.get(id, workspace)
      if (pending) return { branch: pending.branch, commit: pending.sha, pendingPush: true, writable, pull: null, checks: [] }
      const branch = await options.branch(workspace)
      if (!branchPattern.test(branch.branch) || !shaPattern.test(branch.commit)) throw new Error()
      const pull = await pullFor(repo.slug, branch.branch, repo.base)
      if (!pull || !shaPattern.test(pull.head.sha)) return { ...branch, writable, pull: null, checks: [] }
      const result = await github<{ check_runs: { name: string; status: string; conclusion: string | null }[] }>(
        repo.slug, '/commits/' + pull.head.sha + '/check-runs?per_page=30').catch(() => undefined)
      return { ...branch, writable, pull: { number: pull.number, sha: pull.head.sha }, checks: (result?.check_runs ?? []).map(
        ({ name, status, conclusion }) => ({ name, status, conclusion })) }
    } catch (error) {
      const problem = repositoryFailure(error)
      if (problem) return reply.code(problem.status).send({ code: problem.code, message: problem.message })
      return reply.code(502).send({ message: 'GitHub-Status konnte nicht geladen werden.' })
    }
  })

  app.post<Params & { Body: { title?: string; commit: string; branch?: string; confirmed: true; action?: 'push' | 'draft' | 'reconcile' } }>('/api/projects/:id/github/:workspace', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['commit', 'confirmed'],
      properties: { action: { enum: ['push', 'draft', 'reconcile'] }, branch: { type: 'string', maxLength: 60 }, title: { type: 'string', minLength: 1, maxLength: 140 },
        commit: { type: 'string', pattern: '^[a-f0-9]{40}$' }, confirmed: { const: true } } } },
  }, async (request, reply) => {
    const { id, workspace } = request.params
    const repo = context(id, workspace)
    const inspect = options.branch
    const secret = repo && credential(repo.slug)
    if (!repo || !inspect || !secret) return reply.code(403).send({ message: 'Dieses Repository ist für GitHub-Schreibaktionen nicht freigegeben.' })
    const httpsRemote = `https://github.com/${repo.slug}.git`
    const action = request.body.action
    const title = request.body.title?.trim()
    if (action !== 'push' && action !== 'reconcile' && !title) return reply.code(400).send({ message: 'Gib dem Pull Request einen Titel.' })
    const unlock = options.acquireProject(id)
    if (!unlock) return reply.code(409).send({ message: 'Das Projekt wird gerade bearbeitet.' })
    let temp: string | undefined
    try {
      const remote = await verifyRepository(repo)
      if (action !== 'reconcile' && remote.permissions?.push === false) {
        return reply.code(403).send({ code: 'GITHUB_ACCESS_CHANGED',
          message: 'Schreibzugriff auf GitHub fehlt. Prüfe deine Berechtigungen für dieses Repository.' })
      }
      const pending = pendingPush.get(id, workspace)
      if (action === 'reconcile') {
        if (!pending || pending.slug !== repo.slug || pending.branch !== request.body.branch || pending.sha !== request.body.commit) {
          return reply.code(409).send({ message: 'Der abzugleichende Push hat sich geändert. Aktualisiere den GitHub-Status.' })
        }
        const ref = 'refs/heads/' + pending.branch
        const remote = await runGit(directory, ['ls-remote', '--refs', '--', httpsRemote, ref], secret)
        const [remoteSha, remoteRef, extra] = remote.split('\t')
        if (remote && (!remoteSha || !shaPattern.test(remoteSha) || remoteRef !== ref || extra !== undefined)) {
          throw new Error('Ungültiger GitHub-Branchstatus.')
        }
        finishPush.run(id, workspace, request.body.commit)
        return { sha: request.body.commit, published: remote === request.body.commit + '\t' + ref }
      }
      if (pending) {
        return reply.code(409).send({ code: 'PUSH_RECOVERY_REQUIRED', message: 'Der bisherige Push muss zuerst mit GitHub abgeglichen werden.' })
      }
      const { branch, commit, bundle } = await inspect(workspace, request.body.commit)
      if (!branchPattern.test(branch) || (action && branch !== request.body.branch) || commit !== request.body.commit || (action !== 'draft' && (!bundle || bundle.length > 700000))) {
        return reply.code(409).send({ message: 'Der Commit hat sich geändert oder der Branch überschreitet das Exportlimit.' })
      }
      if (action === 'draft') {
        const ref = await github<{ object?: { sha?: string } }>(repo.slug,
          '/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/'))
        if (ref.object?.sha !== commit) return reply.code(409).send({ message: 'Der Zielbranch hat einen anderen Commit.' })
      } else {
        temp = await mkdtemp(join(directory, '.github-push-'))
        const file = join(temp, 'commits.bundle')
        await writeFile(file, Buffer.from(bundle!, 'base64'), { flag: 'wx' })
        await mkdir(join(temp, 'template'))
        await runGit(temp, ['init', '--bare', '--template=' + join(temp, 'template')])
        await runGit(temp, ['fetch', '--no-tags', file, 'HEAD:refs/heads/exported'])
        if (await runGit(temp, ['rev-parse', 'refs/heads/exported']) !== commit) {
          return reply.code(409).send({ message: 'Der exportierte Commit stimmt nicht mit der Freigabe überein.' })
        }
        if (!reservePush.run(id, workspace, repo.slug, branch, commit).changes) {
          return reply.code(409).send({ code: 'PUSH_RECOVERY_REQUIRED', message: 'Ein Push ist bereits zum Abgleich vorgemerkt.' })
        }
        try {
          await runGit(temp, ['push', '--', httpsRemote, `refs/heads/exported:refs/heads/${branch}`], secret)
        } catch {
          return reply.code(409).send({ code: 'PUSH_RECOVERY_REQUIRED', message: 'GitHub hat den Push nicht bestätigt. Gleiche zuerst den Branchstatus ab.' })
        }
        finishPush.run(id, workspace, commit)
        if (action === 'push') return { sha: commit }
      }
      const pull = await pullFor(repo.slug, branch, repo.base) ?? await github<Draft>(repo.slug, '/pulls', {
        title, head: branch, base: repo.base, draft: true,
      })
      if (pull.head.sha !== commit) return reply.code(409).send({ message: 'Der Pull Request zeigt auf einen anderen Commit.' })
      return { number: pull.number, sha: commit }
    } catch (error) {
      const problem = repositoryFailure(error)
      if (problem) return reply.code(problem.status).send({ code: problem.code, message: problem.message })
      return reply.code(422).send({ message: error instanceof Error && /^GitHub antwortete mit HTTP \d{3}\.$/u.test(error.message)
        ? error.message : 'Branch oder Pull Request konnte nicht veröffentlicht werden.' })
    } finally {
      unlock()
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    }
  })
}

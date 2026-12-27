import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' }
const limit = 512 * 1024

function git(args, accepted = [0], options = {}) {
  const command = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'user.name=DevPilot', '-c', 'user.email=devpilot@users.noreply.github.com', ...args]
  try {
    return execFileSync('git', command, { env: { ...env, ...options.env }, input: options.input, encoding: options.binary ? 'buffer' : 'utf8', stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], maxBuffer: limit })
  } catch (error) {
    if (accepted.includes(error.status)) return String(error.stdout ?? '')
    throw new Error('Git konnte die Aktion nicht abschließen.')
  }
}

function validPath(path) {
  return typeof path === 'string' && path.length <= 2048 &&
    !/[\\\u0000-\u001f\u007f]/u.test(path) && !path.includes(':') &&
    path.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}

function changes() {
  const output = git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=all'])
  return output.split('\0').filter(Boolean).map(line => ({ status: line.slice(0, 2), path: line.slice(3) }))
    .filter(change => validPath(change.path))
}

function headExists() {
  return Boolean(git(['rev-parse', '--verify', 'HEAD'], [0, 128]).trim())
}

function diffFor(change) {
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--binary']
  if (change.status === '??') return git([...diff, '--no-index', '--', '/dev/null', './' + change.path], [0, 1])
  return headExists() ? git([...diff, 'HEAD', '--', change.path]) : git([...diff, '--cached', '--', change.path])
}

function fingerprint(change, text) {
  return createHash('sha256').update(change.status).update('\0').update(text).digest('hex')
}

function snapshot() {
  const files = changes()
  if (files.length > 100) throw new Error('Zu viele Änderungen für einen Laufbericht.')
  let bytes = 0
  const entries = files.map(change => {
    const text = diffFor(change)
    bytes += Buffer.byteLength(text)
    if (bytes > 512 * 1024) throw new Error('Die Änderungen sind für einen Laufbericht zu groß.')
    return { ...change, text, fingerprint: fingerprint(change, text) }
  })
  return { head: git(['rev-parse', '--verify', 'HEAD'], [0, 128]).trim(), entries }
}

function worktreeTree() {
  snapshot()
  const directory = mkdtempSync(join(tmpdir(), 'devpilot-checkpoint-'))
  const options = { env: { GIT_INDEX_FILE: join(directory, 'index') } }
  try {
    if (headExists()) git(['read-tree', 'HEAD'], [0], options)
    git(['add', '-A', '--', '.'], [0], options)
    return git(['write-tree'], [0], options).trim()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function checkpoint(input) {
  const { runId } = input
  if (typeof runId !== 'string' || !/^[a-f0-9-]{36}$/u.test(runId)) throw new Error('Ungültiger Lauf.')
  const base = 'refs/devpilot/checkpoints/' + runId
  if (input.operation === 'checkpoint') {
    if (input.phase !== 'before' && input.phase !== 'after') throw new Error('Ungültiger Checkpoint.')
    git(['update-ref', base + '/' + input.phase, worktreeTree()])
    return { saved: true }
  }
  const before = git(['rev-parse', '--verify', base + '/before'], [0, 128]).trim()
  const after = git(['rev-parse', '--verify', base + '/after'], [0, 128]).trim()
  if (!before || !after) throw new Error('Für diesen Lauf ist kein Checkpoint verfügbar.')
  if (after !== worktreeTree()) throw new Error('Die Projektdateien wurden seit dem Lauf geändert.')
  const patch = git(['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', after, before], [0], { binary: true })
  if (patch.length) {
    git(['apply', '--check', '--whitespace=nowarn', '-'], [0], { input: patch })
    git(['apply', '--whitespace=nowarn', '-'], [0], { input: patch })
  }
  return { restored: true }
}

function commitSelected(paths, message, expected) {
  const pending = new Map(changes().map(change => [change.path, change.status]))
  if (!paths.length || paths.length > 100 || !paths.every(path => validPath(path) && pending.has(path))) {
    throw new Error('Wähle vorhandene Änderungen aus.')
  }
  if (typeof message !== 'string' || !message.trim() || message.length > 300) throw new Error('Gib eine Commit-Nachricht ein.')
  if (expected && !paths.every(path => {
    const change = { path, status: pending.get(path) }
    return Object.hasOwn(expected, path) && expected[path] === fingerprint(change, diffFor(change))
  })) throw new Error('Der Arbeitsstand wurde seit dem Agentenlauf geändert.')
  const newPaths = paths.filter(path => pending.get(path) === '??')
  const index = process.env.DEVPILOT_LINKED_WORKTREE === '1' ? git(['rev-parse', '--git-path', 'index']).trim() : join('.git', 'index')
  const backup = newPaths.length && existsSync(index) ? readFileSync(index) : undefined
  try {
    if (newPaths.length) git(['add', '--intent-to-add', '--', ...newPaths])
    git(['commit', '--only', '--no-verify', '--no-gpg-sign', '-m', message.trim(), '--', ...paths])
  } catch (error) {
    if (newPaths.length) {
      if (backup) {
        const temporary = `${index}.devpilot-${randomUUID()}`
        writeFileSync(temporary, backup, { flag: 'wx' })
        renameSync(temporary, index)
      } else if (existsSync(index)) {
        unlinkSync(index)
      }
    }
    throw error
  }
  return { commit: git(['rev-parse', 'HEAD']).trim() }
}

function operate(input) {
  const gitEntry = '.git'
  const initialized = existsSync(gitEntry) && (lstatSync(gitEntry).isDirectory()
    || (process.env.DEVPILOT_LINKED_WORKTREE === '1' && lstatSync(gitEntry).isFile()))
  if (input.operation === 'status') return { initialized, changes: initialized ? changes() : [] }
  if (input.operation === 'init') {
    if (existsSync(gitEntry) && !initialized) throw new Error('Ungültiges Git-Verzeichnis.')
    git(['init', '--initial-branch=main'])
    return { initialized: true, changes: changes() }
  }
  if (!initialized) throw new Error('Git ist für dieses Projekt noch nicht eingerichtet.')

  if (input.operation === 'export-branch') {
    const branch = git(['branch', '--show-current']).trim()
    const commit = git(['rev-parse', '--verify', 'HEAD']).trim()
    if (!/^devpilot\/[a-f0-9-]{36}$/u.test(branch) || input.commit !== commit) {
      throw new Error('Bestätige den aktuellen Commit eines Session-Worktrees.')
    }
    const pack = git(['bundle', 'create', '-', 'HEAD'], [0], { binary: true })
    return { branch, commit, bundle: pack.toString('base64') }
  }
  if (input.operation === 'branch') return { branch: git(['branch', '--show-current']).trim(),
    commit: headExists() ? git(['rev-parse', 'HEAD']).trim() : null }
  if (input.operation === 'revision') return { commit: headExists() && changes().length === 0 ? git(['rev-parse', 'HEAD']).trim() : null }
  if (['worktree-add', 'worktree-remove', 'release-add', 'release-remove'].includes(input.operation)) {
    const id = input.worktreeId
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || process.cwd() !== '/repository') {
      throw new Error('Ungültiger Worktree.')
    }
    const target = `/worktrees/${id}/${id}`
    const branch = `devpilot/${id}`
    if (input.operation === 'release-add') {
      if (typeof input.commit !== 'string' || !/^[a-f0-9]{40}$/u.test(input.commit)) throw new Error('Ungültiger Commit.')
      git(['worktree', 'add', '--detach', target, input.commit])
      return { created: true }
    }
    if (input.operation === 'release-remove') {
      if (existsSync(target)) git(['worktree', 'remove', '--force', target])
      return { removed: true }
    }
    if (input.operation === 'worktree-add') {
      if (!headExists()) throw new Error('Erstelle zuerst einen Git-Commit im Hauptarbeitsstand.')
      if (existsSync(target)) {
        const actual = git(['-C', target, 'branch', '--show-current']).trim()
        if (actual !== branch) throw new Error('Der vorhandene Worktree passt nicht zu dieser Session.')
      } else {
        git(['worktree', 'add', '-b', branch, target, 'HEAD'])
      }
      return { branch }
    }
    if (existsSync(target)) {
      if (git(['-C', target, 'status', '--porcelain', '--untracked-files=all', '--ignored']).trim()) {
        throw new Error('Der Worktree enthält lokale oder ignorierte Dateien. Räume sie vor dem Entfernen auf.')
      }
      git(['worktree', 'remove', target])
    }
    return { removed: true }
  }
  if (input.operation === 'checkpoint' || input.operation === 'restore-checkpoint') return checkpoint(input)
  if (input.operation === 'snapshot') return snapshot()
  if (input.operation === 'commit') return commitSelected(input.paths, input.message, input.expected)
  const { path } = input
  if (!validPath(path)) throw new Error('Ungültiger Projektpfad.')
  const change = changes().find(candidate => candidate.path === path)
  if (!change) throw new Error('Für diese Datei gibt es keine Änderung.')

  if (input.operation === 'diff') {
    const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color']
    if (change.status === '??') return { text: git([...diff, '--no-index', '--', '/dev/null', './' + path], [0, 1]) }
    return { text: headExists() ? git([...diff, 'HEAD', '--', path]) : git([...diff, '--cached', '--', path]) }
  }
  if (input.operation === 'restore') {
    if (!headExists() || !git(['ls-tree', '--name-only', 'HEAD', '--', path]).trim()) {
      throw new Error('Für diese Datei gibt es keine Version im letzten Commit.')
    }
    git(['restore', '--source=HEAD', '--worktree', '--', path])
    return { restored: true }
  }
  throw new Error('Unbekannte Git-Aktion.')
}

try {
  const request = JSON.parse(readFileSync(0, 'utf8'))
  console.log(JSON.stringify({ result: operate(request) }))
} catch (error) {
  console.log(JSON.stringify({ error: error.message }))
}

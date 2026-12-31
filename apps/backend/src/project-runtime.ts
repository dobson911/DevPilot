import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Readable } from 'node:stream'
import { projectIdPattern } from './projects.js'

const docker = promisify(execFile)
type RuntimeProfile = { kind: 'offline'; readOnly?: boolean } | { kind: 'codex' | 'claude'; network: string }
const controlTimeout = 15000

export async function assertRootlessDocker() {
  const { stdout } = await docker('docker', ['info', '--format', '{{json .SecurityOptions}}'], {
    timeout: controlTimeout, windowsHide: true,
  })
  const options = JSON.parse(stdout) as string[] | null
  if (!options?.some(option => option.split(',').includes('name=rootless'))) {
    throw new Error('Der Agentenbetrieb benötigt einen separaten Rootless-Docker-Daemon.')
  }
}

async function writableMounts(project: string, directories: string[], workdir: string) {
  const mounts: string[] = []
  let inspected = 0

  async function inspect(directory: string) {
    for await (const entry of await opendir(directory)) {
      if (++inspected > 10000) throw new Error('Zu viele Einträge in den freigegebenen Schreibordnern.')
      const child = join(directory, entry.name)
      const stat = await lstat(child)
      if (stat.isDirectory()) await inspect(child)
      if (stat.isFile() && stat.nlink > 1) throw new Error('Datei mit Hardlinks im Schreibordner.')
    }
  }

  for (const directory of directories) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(directory)) throw new Error('Ungültiger Schreibordner.')
    const path = join(project, directory)
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('Schreibordner fehlt oder ist verlinkt.')
    await inspect(path)
    mounts.push('--mount', `type=bind,"source=${path.replaceAll('"', '""')}",target=${workdir}/${directory},bind-recursive=disabled`)
  }
  return mounts
}

export type PreviewConnector = (port: number) => ReturnType<typeof spawn>

type RunOptions = {
  projectId: string
  writableDirectories?: string[]
  manageWorktreeId?: string
  onContainer?(connect: PreviewConnector): void
  command: readonly [string, ...string[]]
  input?: string | Readable
  timeoutSeconds?: number
  signal?: AbortSignal
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
}

export function createProjectRuntime(
  projectsDirectory: string,
  identity: { uid: number; gid: number },
  profile: RuntimeProfile = { kind: 'offline' },
  resolveWorkspace: (id: string) => { projectId: string } | undefined = () => undefined,
  toolchain: (id: string) => 'node24' | 'python311' = () => 'node24',
) {
  if (!Number.isSafeInteger(identity.uid) || identity.uid <= 0 ||
      !Number.isSafeInteger(identity.gid) || identity.gid <= 0) {
    throw new Error('Die Projektlaufzeit benötigt eine Nicht-Root-UID und -GID.')
  }
  let active = false

  return {
    async execute(options: RunOptions) {
      const { projectId, command, input, timeoutSeconds = 120, signal, onOutput } = options
      if (!projectIdPattern.test(projectId)) throw new Error('Ungültige Projekt-ID.')
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 900) {
        throw new Error('Laufzeit muss zwischen 1 und 900 Sekunden liegen.')
      }
      signal?.throwIfAborted()
      if (active) throw new Error('Die Projektlaufzeit ist bereits belegt.')
      active = true
      const name = `devpilot-run-${randomUUID()}`
      let created = false

      try {
        const base = await realpath(projectsDirectory)
        const owner = resolveWorkspace(projectId)
        const manage = options.manageWorktreeId
        const readOnly = profile.kind === 'offline' && profile.readOnly === true
        if (readOnly && (manage || options.writableDirectories)) throw new Error('Nur-Lese-Laufzeit erlaubt keine Schreibmounts.')
        if (manage && (!projectIdPattern.test(manage) || owner || profile.kind !== 'offline')) {
          throw new Error('Ungültiger Worktree-Auftrag.')
        }
        const worktreeId = owner ? projectId : manage
        const worktreeSlot = worktreeId ? join(base, '.worktrees', worktreeId) : undefined
        const path = owner && worktreeSlot ? join(worktreeSlot, projectId) : join(base, projectId)
        async function verifyDirectory(directory: string) {
          if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) {
            throw new Error('Das Projektverzeichnis ist kein regulärer Ordner.')
          }
        }
        await verifyDirectory(path)
        if (worktreeSlot) await verifyDirectory(worktreeSlot)
        const workdir = owner ? `/worktrees/${projectId}/${projectId}` : manage ? '/repository' : '/workspace'
        const extraMounts: string[] = []
        if (owner) {
          const gitDirectory = join(base, owner.projectId, '.git')
          await verifyDirectory(gitDirectory)
          extraMounts.push('--mount', `type=bind,"source=${gitDirectory.replaceAll('"', '""')}",target=/repository/.git,bind-recursive=disabled${profile.kind !== 'offline' || readOnly || options.writableDirectories ? ',readonly' : ''}`)
        }
        if (manage && worktreeSlot) {
          extraMounts.push('--mount', `type=bind,"source=${worktreeSlot.replaceAll('"', '""')}",target=/worktrees/${manage},bind-recursive=disabled`)
        }
        const directories = options.writableDirectories
        const writable = directories ? await writableMounts(path, directories, workdir) : []
        const source = '"source=' + path.replaceAll('"', '""') + '"'
        const image = profile.kind === 'offline' ? 'devpilot-project:local' : `devpilot-${profile.kind}:local`
        const selectedToolchain = toolchain(owner?.projectId ?? projectId)
        const cacheEnvironment = [
          '--env', 'DEVPILOT_TOOLCHAIN=' + selectedToolchain,
          '--env', 'npm_config_cache=/pkg-cache/npm', '--env', 'npm_config_offline=true',
          '--env', 'PIP_CACHE_DIR=/pkg-cache/pip', '--env', 'PIP_NO_INDEX=1',
        ]
        const network = profile.kind === 'offline' ? 'none' : profile.network
        const gatewayEnvironment = profile.kind === 'codex' ? [
          '--env', 'OPENAI_BASE_URL=http://devpilot-model-gateway:8080/v1',
          '--env', 'OPENAI_API_KEY=devpilot-gateway',
        ] : profile.kind === 'claude' ? [
          '--env', 'ANTHROPIC_BASE_URL=http://devpilot-model-gateway:8080/anthropic',
          '--env', 'ANTHROPIC_API_KEY=devpilot-gateway',
          '--env', 'DISABLE_AUTOUPDATER=1',
        ] : []
        if (profile.kind !== 'offline') {
          const { stdout } = await docker('docker', ['network', 'inspect', '--format', '{{.Internal}}', '--', network], {
            timeout: controlTimeout, windowsHide: true,
          })
          if (stdout.trim() !== 'true') throw new Error('Der Agent benötigt ein internes Docker-Netzwerk.')
        }

        await docker('docker', [
          'create', '--pull=never', '--name', name, '--label', 'devpilot.project=' + projectId,
          '--user', `${identity.uid}:${identity.gid}`, '--init', '--read-only',
          '--cap-drop=ALL', '--security-opt=no-new-privileges', '--network', network,
          '--cpus=1', '--memory=512m', '--memory-swap=512m', '--pids-limit=96',
          '--log-driver=none', '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
          '--tmpfs', `/pkg-cache:rw,nosuid,nodev,noexec,size=48m,mode=0700,uid=${identity.uid},gid=${identity.gid}`,
          '--env', 'HOME=/tmp', ...cacheEnvironment, ...gatewayEnvironment, ...(owner ? ['--env', 'DEVPILOT_LINKED_WORKTREE=1'] : []), '--workdir', workdir,
          '--mount', `type=bind,${source},target=${workdir}${readOnly || directories ? ',readonly,bind-recursive=disabled' : ''}`, ...extraMounts, ...writable,
          ...(input === undefined ? [] : ['--interactive']), '--entrypoint', '/usr/bin/timeout', image, '--kill-after=2s', `${timeoutSeconds}s`, ...command,
        ], { timeout: controlTimeout, windowsHide: true })
        created = true
        options.onContainer?.(port => {
          if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Ungültiger Vorschauport.')
          return spawn('docker', ['exec', '--interactive', name, 'node', '/usr/local/lib/devpilot/preview-tunnel.mjs', String(port)],
            { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
        })
        signal?.throwIfAborted()

        const controller = new AbortController()
        const abort = () => controller.abort(signal?.reason)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
        const timer = setTimeout(() => controller.abort(new Error('Laufzeit überschritten.')), (timeoutSeconds + 8) * 1000)
        try {
          const exitCode = await new Promise<number>((resolve, reject) => {
            const attach = ['start', '--attach', ...(input === undefined ? [] : ['--interactive']), name]
            const child = spawn('docker', attach, {
              stdio: ['pipe', 'pipe', 'pipe'],
              signal: controller.signal,
              windowsHide: true,
            })
            child.stdout.setEncoding('utf8').on('data', chunk => onOutput?.('stdout', chunk))
            child.stderr.setEncoding('utf8').on('data', chunk => onOutput?.('stderr', chunk))
            child.once('error', reject)
            child.stdin.on('error', error => {
              if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error)
            })
            if (typeof input === 'object') {
              input.pipe(child.stdin)
              child.once('close', () => input.unpipe(child.stdin))
            } else {
              child.stdin.end(input)
            }
            child.once('close', code => resolve(code ?? 1))
          })
          controller.signal.throwIfAborted()
          return { exitCode, timedOut: exitCode === 124 || exitCode === 137 }
        } finally {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
        }
      } finally {
        try {
          if (created) await docker('docker', ['rm', '--force', name], { timeout: controlTimeout, windowsHide: true })
        } finally {
          active = false
        }
      }
    },
  }
}

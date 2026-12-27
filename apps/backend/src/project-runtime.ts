import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { projectIdPattern } from './projects.js'

const docker = promisify(execFile)
const image = 'devpilot-project:local'
const controlTimeout = 15000

type RunOptions = {
  projectId: string
  command: readonly [string, ...string[]]
  timeoutSeconds?: number
  signal?: AbortSignal
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
}

export function createProjectRuntime(projectsDirectory: string, identity: { uid: number; gid: number }) {
  if (!Number.isSafeInteger(identity.uid) || identity.uid <= 0 ||
      !Number.isSafeInteger(identity.gid) || identity.gid <= 0) {
    throw new Error('Die Projektlaufzeit benötigt eine Nicht-Root-UID und -GID.')
  }
  let active = false

  return {
    async execute(options: RunOptions) {
      const { projectId, command, timeoutSeconds = 120, signal, onOutput } = options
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
        const path = join(await realpath(projectsDirectory), projectId)
        if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) {
          throw new Error('Das Projektverzeichnis ist kein regulärer Ordner.')
        }
        const source = '"source=' + path.replaceAll('"', '""') + '"'
        await docker('docker', [
          'create', '--pull=never', '--name', name, '--label', 'devpilot.project=' + projectId,
          '--user', `${identity.uid}:${identity.gid}`, '--init', '--read-only',
          '--cap-drop=ALL', '--security-opt=no-new-privileges', '--network=none',
          '--cpus=1', '--memory=512m', '--memory-swap=512m', '--pids-limit=96',
          '--log-driver=none', '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
          '--env', 'HOME=/tmp', '--workdir', '/workspace',
          '--mount', `type=bind,${source},target=/workspace`,
          '--entrypoint', '/usr/bin/timeout', image, '--kill-after=2s', `${timeoutSeconds}s`, ...command,
        ], { timeout: controlTimeout, windowsHide: true })
        created = true
        signal?.throwIfAborted()

        const controller = new AbortController()
        const abort = () => controller.abort(signal?.reason)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
        const timer = setTimeout(() => controller.abort(new Error('Laufzeit überschritten.')), (timeoutSeconds + 8) * 1000)
        try {
          const exitCode = await new Promise<number>((resolve, reject) => {
            const child = spawn('docker', ['start', '--attach', name], {
              stdio: ['ignore', 'pipe', 'pipe'],
              signal: controller.signal,
              windowsHide: true,
            })
            child.stdout.setEncoding('utf8').on('data', chunk => onOutput?.('stdout', chunk))
            child.stderr.setEncoding('utf8').on('data', chunk => onOutput?.('stderr', chunk))
            child.once('error', reject)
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

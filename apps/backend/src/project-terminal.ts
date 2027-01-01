import type { HostMemoryCheck } from './host-memory.js'
import { PassThrough } from 'node:stream'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { AcquireProject } from './project-locks.js'
import type { createProjectRuntime } from './project-runtime.js'

type TerminalOptions = {
  runtime?: ReturnType<typeof createProjectRuntime>
  checkHostMemory?: HostMemoryCheck
  projectExists(id: string): boolean
  authorized(request: FastifyRequest): boolean
  acquireProject: AcquireProject
}
type TerminalParams = { Params: { id: string } }

export function registerProjectTerminal(app: FastifyInstance, options: TerminalOptions) {
  const { runtime, projectExists, authorized, acquireProject } = options
  app.get('/api/terminal', async () => ({ available: Boolean(runtime) }))
  if (!runtime) return
  const active = new Set<Promise<void>>()
  app.addHook('onClose', async () => { await Promise.all(active) })

  app.get<TerminalParams>('/api/projects/:id/terminal', {
    websocket: true,
    preHandler: async (request, reply) => {
      if (!projectExists(request.params.id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    },
  }, (socket, request) => {
    const { id } = request.params
    const memoryBlock = options.checkHostMemory?.()
    if (memoryBlock) {
      socket.send(JSON.stringify({ kind: 'output', text: memoryBlock.message + '\n' }))
      socket.close(1013, 'Host memory unavailable')
      return
    }
    const release = acquireProject(id)
    if (!release) {
      socket.close(1008, 'Projekt ist belegt.')
      return
    }

    const controller = new AbortController()
    const input = new PassThrough({ highWaterMark: 8192 })
    const authorizedTimer = setInterval(() => {
      if (!authorized(request)) socket.close(1008, 'Sitzung abgelaufen.')
    }, 5000)

    function output(chunk: string) {
      if (socket.readyState !== 1) return
      if (socket.bufferedAmount > 512 * 1024) {
        socket.terminate()
        return
      }
      socket.send(JSON.stringify({ kind: 'output', text: chunk }))
    }

    socket.on('message', (message, binary) => {
      if (binary || input.writableLength > 16384) {
        socket.close(1008, 'Ungültige Terminal-Eingabe.')
        return
      }
      input.write(message.toString())
    })
    socket.once('close', () => controller.abort())
    socket.once('error', () => controller.abort())

    const task = runtime.execute({
      projectId: id,
      command: ['/bin/sh', '-i'],
      input,
      signal: controller.signal,
      timeoutSeconds: 300,
      onOutput: (_, chunk) => output(chunk),
    }).then(({ exitCode, timedOut }) => {
      output(timedOut ? '\nZeitlimit erreicht.\n' : `\nTerminal beendet (${exitCode}).\n`)
    }).catch(() => {
      if (!controller.signal.aborted) output('\nProjektterminal konnte nicht ausgeführt werden.\n')
    }).finally(() => {
      clearInterval(authorizedTimer)
      input.destroy()
      release()
      socket.close(1000)
      active.delete(task)
    })
    active.add(task)
  })
}

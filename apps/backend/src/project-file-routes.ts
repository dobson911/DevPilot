import type { FastifyInstance } from 'fastify'
import type { AcquireProject } from './project-locks.js'
import { changeProjectFile, listProjectFiles, ProjectFileError, readProjectText, writeProjectText } from './project-files.js'

type ProjectFileRequest = { Params: { id: string }; Querystring: { path?: string } }

const pathQuery = {
  type: 'object',
  properties: { path: { type: 'string', maxLength: 4096 } },
} as const

export function registerProjectFiles(
  app: FastifyInstance, workspaceExists: (id: string) => boolean, workspaceBase: (id: string) => string,
  acquireProject: AcquireProject,
) {
  function projectFileRoute<T>(read: (directory: string, id: string, path: string) => Promise<T>) {
    return async (request: import('fastify').FastifyRequest<ProjectFileRequest>, reply: import('fastify').FastifyReply) => {
      const { id } = request.params
      if (!workspaceExists(id)) {
        return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
      }

      reply.header('Cache-Control', 'no-store')
      try {
        return await read(workspaceBase(id), id, request.query.path ?? '')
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
    if (!workspaceExists(id)) {
      return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    }
    const release = acquireProject(id)
    if (!release) return reply.code(409).send({ message: 'Im Projekt läuft bereits eine Änderung. Versuche es danach erneut.' })

    try {
      return await writeProjectText(workspaceBase(id), id, request.query.path ?? '', request.body.text, request.body.version)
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


  app.post<ProjectFileRequest & { Body: {
    operation: 'create' | 'rename' | 'delete'; destination?: string; version?: string; confirmed?: boolean
  } }>('/api/projects/:id/file-operation', {
    schema: {
      querystring: pathQuery,
      body: {
        type: 'object', additionalProperties: false, required: ['operation'],
        properties: {
          operation: { enum: ['create', 'rename', 'delete'] },
          destination: { type: 'string', maxLength: 4096 },
          version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          confirmed: { type: 'boolean' },
        },
      },
    },
  }, async (request, reply) => {
    const { id } = request.params
    const { operation, version, destination, confirmed } = request.body
    if (!workspaceExists(id)) return reply.code(404).send({ message: 'Projekt nicht gefunden.' })
    if ((operation !== 'create' && !version) || (operation === 'rename' && !destination) ||
        (operation === 'delete' && confirmed !== true)) {
      return reply.code(400).send({ message: 'Dateioperation benötigt Dateiversion, Ziel oder Bestätigung.' })
    }
    const release = acquireProject(id)
    if (!release) return reply.code(409).send({ code: 'WORKSPACE_BUSY', message: 'Im Projekt läuft bereits eine Änderung.' })
    try {
      return await changeProjectFile(workspaceBase(id), id, request.query.path ?? '', operation, version, destination)
    } catch (error) {
      if (error instanceof ProjectFileError) return reply.code(error.statusCode).send({ message: error.message })
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') return reply.code(409).send({ message: 'Die Zieldatei existiert bereits.' })
      if (code === 'ENOENT' || code === 'ENOTDIR') return reply.code(404).send({ message: 'Projektpfad nicht gefunden.' })
      if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') return reply.code(403).send({ message: 'Projektpfad ist geschützt.' })
      throw error
    } finally {
      release()
    }
  })
}

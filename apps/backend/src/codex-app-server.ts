import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { jsonLines } from './agent-output.js'
import type { AgentAdapter } from './codex-agent.js'

type Message = {
  id?: number | string
  method?: string
  error?: unknown
  result?: Record<string, unknown>
  params?: Record<string, unknown>
}
type Pending = { resolve(value: Record<string, unknown>): void; reject(error: Error): void }

function entity(value: unknown) {
  if (!value || typeof value !== 'object' || !('id' in value) ||
      typeof value.id !== 'string' || !value.id || value.id.length > 128) {
    throw new Error('Invalid Codex entity.')
  }
  return value.id
}

const connectionFailures = [
  'httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts',
] as const

function turnFailure(error: unknown) {
  const info = error && typeof error === 'object' && 'codexErrorInfo' in error ? error.codexErrorInfo : undefined
  const cause = info && typeof info === 'object'
    ? connectionFailures.map(key => (info as Record<string, unknown>)[key]).find(value => value && typeof value === 'object')
    : undefined
  const status = cause && typeof cause === 'object' && 'httpStatusCode' in cause ? cause.httpStatusCode : undefined
  if (info === 'usageLimitExceeded' || info === 'rateLimitExceeded' || status === 429) {
    return 'Codex meldet ein Nutzungs- oder Anfragelimit. Prüfe dein Kontingent oder versuche es später erneut.'
  }
  if (info === 'unauthorized' || status === 401 || status === 403) {
    return 'Codex meldet fehlenden Zugriff. Prüfe die Codex-Verbindung in den Einstellungen.'
  }
  if (status === 408 || status === 504) return 'Codex hat nicht rechtzeitig geantwortet. Prüfe die Verbindung vor einem neuen Lauf.'
  if (cause || info === 'serverOverloaded') {
    return 'Die Verbindung zum Codex-Dienst ist gestört. Prüfe die Verbindung vor einem neuen Lauf.'
  }
  return 'Codex konnte den Lauf nicht abschließen. Prüfe die Verbindung und den Projektstand.'
}

export function createCodexAppServer(
  launcher: string,
  cwd: (projectId: string) => string,
  timeoutMs = 300000,
): AgentAdapter {
  if (!isAbsolute(launcher)) throw new Error('Codex worker launcher must have an absolute path.')
  const catalogTtl = 5 * 60 * 1000
  const modelName = /^[a-z0-9._:/-]{1,100}$/iu
  let catalog: { models: string[]; more: boolean; expiresAt: number } | undefined
  return {
    id: 'codex',
    workModes: true,
    modelCatalog() {
      if (!catalog || catalog.expiresAt <= Date.now()) return undefined
      return { models: catalog.models, more: catalog.more }
    },
    async run(request) {
      const session = request.session
      if (!session) throw new Error('Codex requires a persistent session.')
      request.signal.throwIfAborted()
      if (request.writableDirectories?.length) throw new Error('Custom write boundaries require worker support.')
      const workspace = cwd(request.projectId)
      const child = spawn(launcher, [request.projectId], {
        cwd: workspace, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      })
      const pending = new Map<number, Pending>()
      const approvalLifetime = new AbortController()
      const requestsSeen = new Set<number | string>()
      const lifetime = new AbortController()
      let sequence = 0
      let threadId: string | undefined
      let turnId: string | undefined
      let reply = ''
      let usage: { turnId: string; total: number } | undefined
      let terminal: { id: string; status: unknown; error?: unknown } | undefined
      let interruptSent = false
      let interruptAck: Promise<Record<string, unknown>> | undefined
      let resolveTerminal: () => void = () => {}
      const completed = new Promise<void>(resolve => { resolveTerminal = resolve })
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
      const stop = () => {
        approvalLifetime.abort()
        lifetime.abort(new Error('Codex worker stopped.'))
        for (const waiter of pending.values()) waiter.reject(new Error('Codex connection closed.'))
        pending.clear()
        resolveTerminal()
      }
      child.once('close', stop)
      child.once('error', stop)
      child.stdin.on('error', stop)
      const send = (message: Message) => {
        lifetime.signal.throwIfAborted()
        child.stdin.write(JSON.stringify(message) + '\n')
      }
      function call(method: string, params: Record<string, unknown>) {
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          lifetime.signal.throwIfAborted()
          const id = ++sequence
          pending.set(id, { resolve, reject })
          send({ method, id, params })
        })
      }

      let interruptDeadline: NodeJS.Timeout | undefined
      function interrupt() {
        approvalLifetime.abort()
        interruptDeadline ??= setTimeout(() => { stop(); child.kill('SIGKILL') }, 8000)
        if (!threadId || !turnId || interruptSent || terminal?.id === turnId) return
        interruptSent = true
        interruptAck = call('turn/interrupt', { threadId, turnId })
        void interruptAck.catch(() => { stop(); child.kill('SIGKILL') })
      }

      const output = jsonLines(value => {
        if (lifetime.signal.aborted) return
        const { method, id, params, result, error } = value as Message
        if (!method && typeof id === 'number') {
          const waiter = pending.get(id)
          pending.delete(id)
          if (error || !result) waiter?.reject(new Error('Codex RPC rejected.'))
          else waiter?.resolve(result)
          return
        }
        if (method && (typeof id === 'number' || typeof id === 'string')) {
          if (requestsSeen.has(id)) return
          if (requestsSeen.size >= 128) { stop(); child.kill('SIGKILL'); return }
          requestsSeen.add(id)
          if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
            const command = params?.command
            const eligible = !request.readOnly && method === 'item/commandExecution/requestApproval' && request.onApproval && params &&
              params.threadId === threadId && params.turnId === turnId && Boolean(turnId) &&
              typeof params.itemId === 'string' && params.cwd === workspace &&
              (params.kind == null || params.kind === 'command') && typeof command === 'string' &&
              command.length > 0 && command.length <= 4096 && !params.additionalPermissions &&
              !params.networkApprovalContext && !params.proposedNetworkPolicyAmendments && !params.proposedExecpolicyAmendment
            if (eligible && typeof command === 'string' && request.onApproval) {
              void request.onApproval(command, approvalLifetime.signal).then(accepted => {
                if (!lifetime.signal.aborted) send({ id, result: { decision: accepted && !approvalLifetime.signal.aborted ? 'accept' : 'decline' } })
              }).catch(() => { stop(); child.kill('SIGKILL') })
            } else send({ id, result: { decision: 'decline' } })
          } else {
            send({ id, error: { code: -32601, message: 'Approval unavailable.' } })
          }
          return
        }
        if (!threadId || params?.threadId !== threadId) return
        if (method === 'thread/tokenUsage/updated' && typeof params.turnId === 'string') {
          const totals = (params.tokenUsage as { total?: { totalTokens?: unknown } } | undefined)?.total
          const total = totals?.totalTokens
          if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 0) {
            usage = { turnId: params.turnId, total }
          }
        }
        if (method === 'turn/completed') {
          const turn = params.turn
          if (!turn || typeof turn !== 'object' || !('status' in turn)) return
          const id = entity(turn)
          if (turnId && turnId !== id) return
          approvalLifetime.abort()
          terminal = { id, status: turn.status, error: 'error' in turn ? turn.error : undefined }
          resolveTerminal()
        }
        if (method === 'item/completed' && (!turnId || params.turnId === turnId)) {
          const item = params.item
          if (item && typeof item === 'object' && 'type' in item && item.type === 'agentMessage' &&
              'text' in item && typeof item.text === 'string') reply = item.text.slice(0, 16000)
        }
      })
      child.stdout.setEncoding('utf8').on('data', chunk => {
        try { output.push(chunk) } catch { stop(); child.kill('SIGKILL') }
      })
      let timedOut = false
      const timeout = setTimeout(() => {
        timedOut = true
        stop()
        child.kill('SIGKILL')
      }, timeoutMs)
      request.signal.addEventListener('abort', interrupt, { once: true })
      if (request.signal.aborted) interrupt()
      try {
        await call('initialize', { clientInfo: { name: 'devpilot', version: '2.0.0' } })
        send({ method: 'initialized' })
        request.signal.throwIfAborted()
        const configuration = { cwd: workspace, approvalPolicy: !request.readOnly && request.onApproval ? 'on-request' : 'never', sandbox: request.readOnly ? 'read-only' : 'workspace-write' }
        const thread = session.threadId
          ? await call('thread/resume', { ...configuration, threadId: session.threadId, excludeTurns: true })
          : await call('thread/start', { ...configuration, ephemeral: false })
        threadId = entity(thread.thread)
        if (typeof thread.model === 'string' && modelName.test(thread.model)) {
          request.onProgress('Codex-Thread-Modell: ' + thread.model)
        }
        if (session.threadId && session.threadId !== threadId) throw new Error('Unexpected Codex thread.')
        if (!session.threadId) session.saveThread(threadId)
        request.onProgress(session.threadId ? 'Codex-Sitzung fortgesetzt.' : 'Codex-Sitzung gestartet.')
        request.signal.throwIfAborted()
        const turn = await call('turn/start', {
          threadId, input: [{ type: 'text', text: session.threadId ? session.currentPrompt : request.prompt, text_elements: [] }],
        })
        turnId = entity(turn.turn)
        if (!request.signal.aborted && (!catalog || catalog.expiresAt <= Date.now())) {
          void call('model/list', { limit: 30, includeHidden: false }).then(result => {
            if (request.signal.aborted || !Array.isArray(result.data)) return
            const models = result.data.slice(0, 30).flatMap(entry =>
              entry && entry.hidden === false && typeof entry.model === 'string' && modelName.test(entry.model) ? [entry.model] : [])
            catalog = { models: [...new Set<string>(models)], more: Boolean(result.nextCursor), expiresAt: Date.now() + catalogTtl }
          }).catch(() => { /* An unsupported catalog must not interrupt the active turn. */ })
        }
        if (request.signal.aborted) interrupt()
        await completed
        lifetime.signal.throwIfAborted()
        if (interruptAck) await interruptAck
        request.signal.throwIfAborted()
        if (terminal?.id !== turnId || terminal.status !== 'completed') throw new Error('Codex turn failed.')
        if (usage?.turnId === turnId) request.onProgress('Codex meldet Token im Thread: ' + usage.total)
        if (reply) request.onReply?.(reply)
      } catch (error) {
        if (!request.signal.aborted) {
          const message = timedOut
            ? 'Codex hat nicht rechtzeitig geantwortet. Prüfe die Verbindung vor einem neuen Lauf.'
            : lifetime.signal.aborted
              ? 'Die Verbindung zum Codex-Worker wurde unterbrochen. Prüfe den Projektstand vor einem neuen Lauf.'
              : turnFailure(terminal?.error)
          request.onProgress(message)
        }
        throw error
      } finally {
        clearTimeout(timeout)
        clearTimeout(interruptDeadline)
        request.signal.removeEventListener('abort', interrupt)
        stop()
        child.stdin.end()
        const kill = setTimeout(() => child.kill('SIGKILL'), 1500)
        await closed
        clearTimeout(kill)
      }
    },
  }
}

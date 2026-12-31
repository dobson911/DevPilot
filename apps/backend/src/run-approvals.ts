import { randomUUID } from 'node:crypto'

export function createRunApprovals(timeoutMs = 60_000) {
  type Approval = { id: string; projectId: string; runId: string; command: string; expiresAt: number }
  const pending = new Map<string, { approval: Approval; finish(accepted: boolean): void }>()

  return {
    ask(projectId: string, runId: string, command: string, signal: AbortSignal) {
      if (signal.aborted || pending.size >= 16) return Promise.resolve(false)
      return new Promise<boolean>(resolve => {
        const id = randomUUID()
        const approval = { id, projectId, runId, command, expiresAt: Date.now() + timeoutMs }
        const decline = () => finish(false)
        const timer = setTimeout(decline, timeoutMs)
        function finish(accepted: boolean) {
          if (!pending.delete(id)) return
          clearTimeout(timer)
          signal.removeEventListener('abort', decline)
          resolve(accepted)
        }
        pending.set(id, { approval, finish })
        signal.addEventListener('abort', decline, { once: true })
      })
    },
    list(projectId: string, runId: string) {
      return Array.from(pending.values(), ({ approval }) => approval)
        .filter(approval => approval.projectId === projectId && approval.runId === runId && approval.expiresAt > Date.now())
    },
    decide(projectId: string, runId: string, id: string, accepted: boolean) {
      const entry = pending.get(id)
      if (!entry || entry.approval.projectId !== projectId || entry.approval.runId !== runId) return false
      if (entry.approval.expiresAt <= Date.now()) {
        entry.finish(false)
        return false
      }
      entry.finish(accepted)
      return true
    },
  }
}

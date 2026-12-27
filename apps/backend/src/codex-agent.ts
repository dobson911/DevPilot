import type { createProjectRuntime } from './project-runtime.js'

export interface AgentRequest {
  projectId: string
  prompt: string
  signal: AbortSignal
  onProgress(message: string): void
}

export interface AgentAdapter {
  readonly id: string
  run(request: AgentRequest): Promise<void>
}

type Executor = ReturnType<typeof createProjectRuntime>
const lineLimit = 64 * 1024

export function createCodexAgent(runtime: Executor): AgentAdapter {
  return {
    id: 'codex',
    async run({ projectId, prompt, signal, onProgress }) {
      let partial = ''
      let discard = false
      let completed = false

      function accept(line: string) {
        let event: { type?: string; item?: { type?: string } }
        try {
          const value: unknown = JSON.parse(line)
          if (typeof value !== 'object' || value === null) return
          event = value
        } catch {
          return
        }

        // Do not surface raw tool output, prompts or CLI diagnostic text in run events.
        if (event.type === 'thread.started') onProgress('Codex-Sitzung gestartet.')
        if (event.type === 'item.started' && event.item?.type === 'command_execution') {
          onProgress('Codex führt einen Projektbefehl aus.')
        }
        if (event.type === 'item.completed' && event.item?.type === 'file_change') {
          onProgress('Codex hat Projektdateien bearbeitet.')
        }
        if (event.type === 'turn.completed') completed = true
      }

      const result = await runtime.execute({
        projectId,
        command: [
          'codex', '--ask-for-approval', 'never', 'exec', '--json', '--ephemeral', '--ignore-user-config',
          '--skip-git-repo-check', '--sandbox', 'workspace-write', '-',
        ],
        input: prompt,
        timeoutSeconds: 300,
        signal,
        onOutput(stream, chunk) {
          if (stream !== 'stdout') return
          const lines = chunk.split('\n')
          for (const [index, line] of lines.entries()) {
            if (partial.length + line.length > lineLimit) discard = true
            if (!discard) partial += line
            if (index < lines.length - 1) {
              if (!discard && partial) accept(partial)
              partial = ''
              discard = false
            }
          }
        },
      })
      signal.throwIfAborted()
      if (!discard && partial) accept(partial)
      if (result.timedOut) throw new Error('Das Zeitlimit für Codex wurde erreicht.')
      if (result.exitCode !== 0 || !completed) throw new Error('Codex hat den Lauf nicht erfolgreich abgeschlossen.')
    },
  }
}

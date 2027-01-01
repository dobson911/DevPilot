import type { createProjectRuntime } from './project-runtime.js'
import { jsonLines } from './agent-output.js'

export interface AgentRequest {
  projectId: string
  readOnly?: boolean
  session?: { threadId?: string; currentPrompt: string; saveThread(id: string): void }
  writableDirectories?: string[]
  prompt: string
  signal: AbortSignal
  onApproval?(command: string, signal: AbortSignal): Promise<boolean>
  onProgress(message: string): void
  onReply?(message: string): void
}

export interface AgentAdapter {
  readonly id: string
  readonly workModes?: boolean
  modelCatalog?(): { models: readonly string[]; more: boolean } | undefined
  run(request: AgentRequest): Promise<void>
}

type Executor = ReturnType<typeof createProjectRuntime>


export function createCodexAgent(runtime: Executor): AgentAdapter {
  return {
    id: 'codex',
    workModes: true,
    async run({ projectId, prompt, signal, onProgress, onReply, writableDirectories, readOnly }) {
      let completed = false
      let reply = ''
      const output = jsonLines(value => {
        const event = value as { type?: string; item?: { type?: string; text?: string } }

        // Do not surface raw tool output, prompts or CLI diagnostic text in run events.
        if (event.type === 'thread.started') onProgress('Codex-Sitzung gestartet.')
        if (event.type === 'item.started' && event.item?.type === 'command_execution') {
          onProgress('Codex führt einen Projektbefehl aus.')
        }
        if (event.type === 'item.completed' && event.item?.type === 'file_change') {
          onProgress('Codex hat Projektdateien bearbeitet.')
        }
        if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
          reply = event.item.text.slice(0, 16000)
        }
        if (event.type === 'turn.completed') completed = true
      })

      const result = await runtime.execute({
        projectId, writableDirectories,
        command: [
          'codex', '--ask-for-approval', 'never', 'exec', '--json', '--ephemeral', '--ignore-user-config',
          '--skip-git-repo-check', '--sandbox', readOnly ? 'read-only' : 'workspace-write', '-',
        ],
        input: prompt,
        timeoutSeconds: 300,
        signal,
        onOutput: (stream, chunk) => { if (stream === 'stdout') output.push(chunk) },
      })
      signal.throwIfAborted()
      output.finish()
      if (result.timedOut) throw new Error('Das Zeitlimit für Codex wurde erreicht.')
      if (result.exitCode !== 0 || !completed) throw new Error('Codex hat den Lauf nicht erfolgreich abgeschlossen.')
      if (reply) onReply?.(reply)
    },
  }
}

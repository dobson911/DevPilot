import type { AgentAdapter } from './codex-agent.js'
import { jsonLines } from './agent-output.js'
import type { createProjectRuntime } from './project-runtime.js'

export function createClaudeAgent(runtime: ReturnType<typeof createProjectRuntime>): AgentAdapter {
  return {
    id: 'claude',
    async run({ projectId, prompt, signal, onProgress }) {
      let completed = false
      let failed = false
      const output = jsonLines(value => {
        const event = value as { type?: string; subtype?: string; is_error?: boolean; message?: { content?: unknown } }
        if (event.type === 'system' && event.subtype === 'init') onProgress('Claude-Code-Sitzung gestartet.')
        if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
          for (const item of event.message.content) {
            if (item?.type !== 'tool_use') continue
            if (item.name === 'Bash') onProgress('Claude Code führt einen Projektbefehl aus.')
            if (item.name === 'Edit' || item.name === 'Write') onProgress('Claude Code bearbeitet Projektdateien.')
          }
        }
        if (event.type === 'result') {
          completed = event.subtype === 'success' && !event.is_error
          failed = !completed
        }
      })

      const result = await runtime.execute({
        projectId, input: prompt, signal, timeoutSeconds: 300,
        command: [
          'claude', '--print', '--input-format', 'text', '--output-format', 'stream-json', '--verbose',
          '--permission-mode', 'acceptEdits', '--setting-sources', '', '--strict-mcp-config',
          '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence',
          '--tools', 'Read,Edit,Write,Glob,Grep,Bash', '--allowedTools', 'Bash',
        ],
        onOutput: (stream, chunk) => { if (stream === 'stdout') output.push(chunk) },
      })
      signal.throwIfAborted()
      output.finish()
      if (result.timedOut) throw new Error('Das Zeitlimit für Claude Code wurde erreicht.')
      if (result.exitCode !== 0 || !completed || failed) throw new Error('Claude Code hat den Lauf nicht erfolgreich abgeschlossen.')
    },
  }
}

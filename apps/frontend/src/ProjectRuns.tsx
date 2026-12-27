import { useEffect, useRef, useState } from 'react'

type Run = { id: string; status: string; canCancel?: boolean }
type RunEvent = { sequence: number; type: 'status' | 'log'; message: string }
const statusLabels: Record<string, string> = {
  running: 'Läuft', completed: 'Abgeschlossen', interrupted: 'Unterbrochen', failed: 'Fehlgeschlagen', cancelled: 'Abgebrochen',
}

function RunOutput({ projectId, run }: { projectId: string; run: Run }) {
  const [events, setEvents] = useState<RunEvent[]>([])
  const [connection, setConnection] = useState('Verbindung wird aufgebaut …')
  const cursor = useRef(0)
  const [cancel, setCancel] = useState('')

  useEffect(() => {
    let socket: WebSocket
    let retry: number | undefined
    let stopped = false
    let delay = 500

    function connect() {
      const url = new URL(`/api/projects/${projectId}/runs/${run.id}/events`, window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('after', String(cursor.current))
      socket = new WebSocket(url)
      socket.onopen = () => {
        if (stopped) return
        setConnection('Live verbunden')
        delay = 500
      }
      socket.onmessage = ({ data }) => {
        if (stopped) return
        const event = JSON.parse(String(data)) as RunEvent
        if (event.sequence <= cursor.current) return
        cursor.current = event.sequence
        setEvents(previous => [...previous.slice(-249), event])
      }
      socket.onclose = () => {
        if (stopped) return
        setConnection('Verbindung unterbrochen. Neuer Versuch …')
        retry = window.setTimeout(connect, delay)
        delay = Math.min(delay * 2, 8000)
      }
    }

    connect()
    return () => {
      stopped = true
      window.clearTimeout(retry)
      socket?.close()
    }
  }, [projectId, run.id])

  const status = events.findLast(event => event.type === 'status')?.message ?? run.status
  async function cancelRun() {
    setCancel('Abbruch angefordert …')
    try {
      const response = await fetch(`/api/projects/${projectId}/runs/${run.id}/cancel`, { method: 'POST' })
      if (!response.ok) throw new Error('Cancel failed')
    } catch {
      setCancel('Abbruch konnte nicht bestätigt werden.')
    }
  }

  return (
    <>
      <p role="status">{statusLabels[status] ?? status} · {connection}</p>
      {status === 'running' && run.canCancel && (
        <>
          <button className="action" type="button" disabled={cancel === 'Abbruch angefordert …'} onClick={cancelRun}>Abbrechen</button>
          {cancel && <p role="status">{cancel}</p>}
        </>
      )}
      {events.length > 0 && (
        <ol className="run-events" aria-label="Ereignisse">
          {events.map(event => (
            <li key={event.sequence}>{event.type === 'status' ? (statusLabels[event.message] ?? event.message) : event.message}</li>
          ))}
        </ol>
      )}
    </>
  )
}

export default function ProjectRuns({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<Run | null>(null)
  const [agents, setAgents] = useState<{ id: string }[]>([])
  const [agentId, setAgentId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const route = `/api/projects/${projectId}/runs`

  useEffect(() => {
    const controller = new AbortController()

    async function readLatest() {
      try {
        const [response, agentResponse] = await Promise.all([
          fetch(`${route}/latest`, { signal: controller.signal, cache: 'no-store' }),
          fetch('/api/agents', { signal: controller.signal, cache: 'no-store' }),
        ])
        if (!response.ok || !agentResponse.ok) throw new Error('Could not read runs')
        const result = await response.json() as { run: Run | null }
        const providers = await agentResponse.json() as { agents: { id: string }[] }
        if (!controller.signal.aborted) {
          setRun(result.run)
          setAgents(providers.agents)
          setAgentId(providers.agents[0]?.id ?? '')
        }
      } catch {
        if (!controller.signal.aborted) setError('Der letzte Lauf konnte nicht geladen werden.')
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    }

    void readLatest()
    return () => {
      controller.abort()
      pending.current?.abort()
    }
  }, [route])

  async function start(kind: 'agent' | 'demo') {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')

    try {
      const response = await fetch(kind === 'demo' ? `${route}/demo` : route, {
        method: 'POST',
        signal: controller.signal,
        ...(kind === 'agent' ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId, prompt }),
        } : {}),
      })
      if (!response.ok) {
        const error = await response.json() as { message?: string }
        if (!controller.signal.aborted) setError(error.message ?? 'Der Lauf konnte nicht gestartet werden.')
        return
      }
      const next = await response.json() as Run
      if (!controller.signal.aborted) {
        setRun(next)
        if (kind === 'agent') setPrompt('')
      }
    } catch {
      if (!controller.signal.aborted) setError('Der Lauf konnte nicht gestartet werden.')
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <section className="panel" aria-labelledby="run-output-heading">
      <h2 id="run-output-heading">Live-Ausgabe</h2>
      {agents.length > 0 ? (
        <form className="project-form" onSubmit={event => {
          event.preventDefault()
          void start('agent')
        }}>
          <label htmlFor="agent-model">KI-Agent</label>
          <select id="agent-model" value={agentId} onChange={event => setAgentId(event.target.value)} required>
            {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.id === 'codex' ? 'Codex' : agent.id === 'claude' ? 'Claude Code' : agent.id}</option>)}
          </select>
          <label htmlFor="agent-prompt">Aufgabe</label>
          <textarea id="agent-prompt" rows={4} maxLength={16000}
            value={prompt} onChange={event => setPrompt(event.target.value)} required />
          <button type="submit" className="action" disabled={busy || !prompt.trim()}>Agent starten</button>
        </form>
      ) : !busy && <p>Es ist noch kein KI-Agent eingerichtet.</p>}
      <button type="button" className="action" disabled={busy} onClick={() => start('demo')}>Testlauf starten</button>
      {error && <p role="alert">{error}</p>}
      {run ? <RunOutput key={run.id} projectId={projectId} run={run} />
        : !busy && !error && <p>Es gibt noch keinen Lauf.</p>}
    </section>
  )
}

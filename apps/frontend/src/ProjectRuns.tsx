import { useEffect, useRef, useState } from 'react'

type Run = { id: string; status: string }
type RunEvent = { sequence: number; type: 'status' | 'log'; message: string }
const statusLabels: Record<string, string> = {
  running: 'Läuft', completed: 'Abgeschlossen', interrupted: 'Unterbrochen',
}

function RunOutput({ projectId, run }: { projectId: string; run: Run }) {
  const [events, setEvents] = useState<RunEvent[]>([])
  const [connection, setConnection] = useState('Verbindung wird aufgebaut …')
  const cursor = useRef(0)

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
  return (
    <>
      <p role="status">{statusLabels[status] ?? status} · {connection}</p>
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
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const route = `/api/projects/${projectId}/runs`

  useEffect(() => {
    const controller = new AbortController()

    async function readLatest() {
      try {
        const response = await fetch(`${route}/latest`, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Could not read runs')
        const result = await response.json() as { run: Run | null }
        if (!controller.signal.aborted) setRun(result.run)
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

  async function startDemo() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')

    try {
      const response = await fetch(`${route}/demo`, { method: 'POST', signal: controller.signal })
      if (!response.ok) throw new Error('Could not start run')
      const next = await response.json() as Run
      if (!controller.signal.aborted) setRun(next)
    } catch {
      if (!controller.signal.aborted) setError('Der Testlauf konnte nicht gestartet werden.')
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <section className="panel" aria-labelledby="run-output-heading">
      <h2 id="run-output-heading">Live-Ausgabe</h2>
      <button type="button" className="action" disabled={busy} onClick={startDemo}>Testlauf starten</button>
      {error && <p role="alert">{error}</p>}
      {run ? <RunOutput key={run.id} projectId={projectId} run={run} />
        : !busy && !error && <p>Es gibt noch keinen Lauf.</p>}
    </section>
  )
}

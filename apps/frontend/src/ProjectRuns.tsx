import RunRecovery from './RunRecovery'
import RunApprovals from './RunApprovals'
import { useCallback, useEffect, useRef, useState } from 'react'
import { runStatusLabels } from './runStatusLabels'
import ProjectChecks from './ProjectChecks'
import RunReview from './RunReview'
import ProjectChatHistory, { type ChatSession } from './ProjectChatHistory'

type Run = { id: string; status: string; canCancel?: boolean; conversationId?: string; checkName?: string; workspaceId?: string; sourceRunId?: string; sourceSessionId?: string }
type RunEvent = { sequence: number; type: 'status' | 'log'; message: string }


function RunOutput({ projectId, run, showEvents, onStatus }: {
  projectId: string; run: Run; showEvents: boolean; onStatus(runId: string, status: string): void
}) {
  const [events, setEvents] = useState<RunEvent[]>([])
  const [connection, setConnection] = useState('Verbindung wird aufgebaut …')
  const cursor = useRef(0)
  const currentStatus = useRef(run.status)
  useEffect(() => { currentStatus.current = run.status }, [run.status])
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
        if (event.type === 'status' && event.message !== currentStatus.current) {
          const isActive = currentStatus.current === 'queued' || currentStatus.current === 'running'
          // Replayed events must not move an already finished run back to an active state.
          if (!isActive && (event.message === 'queued' || event.message === 'running')) return
          currentStatus.current = event.message
          onStatus(run.id, event.message)
        }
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
  }, [projectId, run.id, onStatus])

  const status = run.status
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
      <p role="status">{runStatusLabels[status] ?? status} · {connection}</p>
      {(status === 'running' || status === 'queued') && run.canCancel && (
        <>
          <button className="action" type="button" disabled={cancel === 'Abbruch angefordert …'} onClick={cancelRun}>Abbrechen</button>
          {cancel && <p role="status">{cancel}</p>}
        </>
      )}
      {showEvents && events.length > 0 && (
        <ol className="run-events" aria-label="Ereignisse">
          {events.map(event => (
            <li key={event.sequence}>{event.type === 'status' ? (runStatusLabels[event.message] ?? event.message) : event.message}</li>
          ))}
        </ol>
      )}
    </>
  )
}

export default function ProjectRuns({ projectId, initialRunId, initialSessionId, onWorkspace, dirty, codeContext, clearContext, visible, setupCodex }: {
  projectId: string; initialRunId?: string; initialSessionId?: string; onWorkspace(id?: string): void
  dirty?: boolean; codeContext?: string; clearContext?(): void; visible: boolean; setupCodex?: boolean
}) {
  const [run, setRun] = useState<Run | null>(null)
  const [agents, setAgents] = useState<{ id: string; workModes?: boolean }[]>([])
  const [agentId, setAgentId] = useState('')
  const [modelCatalog, setModelCatalog] = useState<{ status: 'reported' | 'unknown'; models: string[]; more: boolean }>()
  const runStatus = run?.status
  useEffect(() => {
    if (!visible || agentId !== 'codex') return
    const controller = new AbortController()
    void fetch('/api/codex/models', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Codex catalog unavailable')
      const result = await response.json() as { status: 'reported' | 'unknown'; models: string[]; more: boolean }
      if (!controller.signal.aborted) setModelCatalog(result)
    }).catch(() => {
      if (!controller.signal.aborted) setModelCatalog(undefined)
    })
    return () => controller.abort()
  }, [agentId, runStatus, visible])
  const [planConnected, setPlanConnected] = useState<boolean>()
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/credentials', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) return
      const status = await response.json() as { chatgptPlan?: { connected?: boolean } }
      if (!controller.signal.aborted) setPlanConnected(status.chatgptPlan?.connected)
    }).catch(() => {})
    return () => controller.abort()
  }, [])
  const [mode, setMode] = useState('ask')
  const [confirmed, setConfirmed] = useState(false)
  const hasModes = agents.some(agent => agent.id === agentId && agent.workModes)
  const writes = mode !== 'ask' && mode !== 'plan'
  const [prompt, setPrompt] = useState('')
  const [session, setSession] = useState<ChatSession | null | undefined>(undefined)
  const [promptSession, setPromptSession] = useState<string>()
  const conversation = session?.id
  useEffect(() => onWorkspace(session?.workspaceId), [onWorkspace, session?.workspaceId])
  const draft = promptSession === conversation ? prompt : ''
  const [chatRevision, setChatRevision] = useState(0)
  const refreshChat = useCallback(() => setChatRevision(previous => previous + 1), [])
  const updateRun = useCallback((runId: string, status: string) => {
    setRun(previous => previous?.id === runId ? { ...previous, status } : previous)
    if (status !== 'queued' && status !== 'running') refreshChat()
  }, [refreshChat])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const route = `/api/projects/${projectId}/runs`

  useEffect(() => {
    const controller = new AbortController()

    async function readLatest() {
      try {
        const [response, agentResponse] = await Promise.all([
          fetch(`${route}/${initialRunId ?? 'latest'}`, { signal: controller.signal, cache: 'no-store' }),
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
  }, [route, initialRunId])

  async function readRetryDraft(runId: string) {
    setError('')
    try {
      const response = await fetch(`${route}/${runId}/retry-draft`, { cache: 'no-store' })
      if (!response.ok) throw new Error()
      const data = await response.json() as { prompt: string; agentId: string; conversationId: string }
      setPrompt(data.prompt)
      setPromptSession(data.conversationId)
      setAgentId(data.agentId)
      document.getElementById('agent-prompt')?.focus()
    } catch { setError('Der Entwurf konnte nicht geladen werden.') }
  }

  async function start(kind: 'agent' | 'demo' | 'build' | 'test' | 'lint') {
    if (pending.current || (kind === 'agent' && (session === undefined || session?.archivedAt))) return
    if (kind === 'agent' && dirty) {
      setError('Speichere oder verwirf deine Dateientwürfe vor dem Agentenstart.')
      return
    }
    const agentPrompt = codeContext ? draft + '\n\nAusgewählter Code-Kontext:\n' + codeContext : draft
    if (kind === 'agent' && agentPrompt.length > 16000) {
      setError('Aufgabe und Code-Kontext dürfen zusammen maximal 16.000 Zeichen enthalten.')
      return
    }
    if (kind === 'agent') setConfirmed(false)
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')

    try {
      const response = await fetch(kind === 'demo' ? `${route}/demo` : kind === 'agent' ? route : `/api/projects/${projectId}/checks/${kind}/runs`, {
        method: 'POST',
        signal: controller.signal,
        ...(kind === 'agent' ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId, prompt: agentPrompt, enqueue: true, ...(hasModes ? { mode, confirmed } : {}), ...(conversation ? { conversationId: conversation } : {}) }),
        } : kind !== 'demo' && conversation ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: conversation,
            sourceRunId: run?.workspaceId === session?.workspaceId && (run?.conversationId ?? run?.sourceSessionId) === conversation
              ? run?.sourceRunId ?? run?.id : undefined,
          }),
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
        if (kind === 'agent') {
          setPrompt('')
          if (!conversation && next.conversationId) {
            window.localStorage.setItem(`devpilot.chat.${projectId}`, next.conversationId)
          }
          refreshChat()
        }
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
      <ProjectChatHistory projectId={projectId} initialSessionId={initialSessionId} session={session ?? null} disabled={busy} onSelect={setSession} revision={chatRevision} />
      {setupCodex && <section aria-label="Erster Codex-Abo-Test">
        <h3>Erster Codex-Abo-Test</h3>
        <p>Übernimm eine kurze Leseanfrage und starte sie anschließend mit „Agent starten“. Codex ändert dabei keine Projektdateien.</p>
        {planConnected === false && <p>Verbinde zuerst das ChatGPT-Abo in den <a href="#/einstellungen">Einstellungen</a>.</p>}
        <button type="button" className="action"
          disabled={busy || planConnected !== true || session === undefined || Boolean(session?.archivedAt) ||
            Boolean(draft.trim()) || !agents.some(agent => agent.id === 'codex' && agent.workModes)}
          onClick={() => {
            setAgentId('codex')
            setMode('ask')
            setConfirmed(false)
            setPromptSession(conversation)
            setPrompt('Antworte nur mit DEVPILOT_ABO_OK. Verwende keine Werkzeuge und ändere keine Dateien.')
            document.getElementById('agent-prompt')?.focus()
          }}>Abo-Testprompt übernehmen</button>
      </section>}
      {agents.length > 0 ? (
        <form className="project-form" onSubmit={event => {
          event.preventDefault()
          void start('agent')
        }}>
          <label htmlFor="agent-model">KI-Agent</label>
          <select id="agent-model" value={agentId} onChange={event => setAgentId(event.target.value)} required>
            {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.id === 'codex' ? 'Codex' : agent.id === 'claude' ? 'Claude Code' : agent.id}</option>)}
          </select>
          {hasModes && <>
            <label htmlFor="agent-mode">Arbeitsmodus</label>
            <select id="agent-mode" value={mode} onChange={event => {
              setMode(event.target.value)
              setConfirmed(false)
            }}>
              <option value="ask">Fragen (nur lesen)</option>
              <option value="plan">Planen (nur lesen)</option>
              <option value="develop">Entwickeln</option>
              <option value="repair">Reparieren</option>
              <option value="review">Review</option>
            </select>
            {writes && <label><input type="checkbox" checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)} /> Schreibzugriff für diesen Lauf erlauben</label>}
            {planConnected === false && <p>ChatGPT-Abo nicht verbunden. <a href="#/einstellungen">Verbindung einrichten</a></p>}
            {planConnected === true && <p>Eine ChatGPT-Abo-Verbindung ist gespeichert.</p>}
            <p>Restkontingent unbekannt. Das gemeldete Thread-Modell und die Token-Anzahl erscheinen in der Live-Ausgabe.</p>
            {agentId === 'codex' && <details>
              <summary>Codex-Modellkatalog</summary>
              {modelCatalog?.status === 'reported' ? <>
                {modelCatalog.models.length ? <ul>
                  {modelCatalog.models.map(model => <li key={model}><code>{model}</code></li>)}
                </ul> : <p>Der App-Server meldet keine sichtbaren Modelle.</p>}
                {modelCatalog.more && <p>Es wird die erste Seite des Katalogs angezeigt.</p>}
                <p>Der Katalog bestätigt keine Abo-Berechtigungen. Für den Lauf gilt das serverseitig konfigurierte Modell.</p>
              </> : <p>Der Modellkatalog ist derzeit nicht verfügbar. Starte einen Codex-Lauf, um ihn abzurufen.</p>}
            </details>}
          </>}
          {codeContext && <details open>
            <summary>Code-Kontext für diesen Lauf</summary>
            <pre className="text-preview">{codeContext}</pre>
            <button type="button" className="action" onClick={clearContext}>Kontext entfernen</button>
          </details>}
          <label htmlFor="agent-prompt">Aufgabe</label>
          <textarea id="agent-prompt" rows={4} maxLength={16000}
            value={draft} onChange={event => {
              setPromptSession(conversation)
              setPrompt(event.target.value)
            }} disabled={Boolean(session?.archivedAt)} required />
          <button type="submit" className="action" disabled={busy || session === undefined || Boolean(session?.archivedAt) || !draft.trim() || (hasModes && writes && !confirmed)}>Agent starten</button>
        </form>
      ) : !busy && <p>Es ist noch kein KI-Agent eingerichtet.</p>}
      {run?.status === 'running' && !run.checkName &&
        <RunApprovals key={run.id} projectId={projectId} runId={run.id} />}
      <button type="button" className="action" disabled={busy || run?.status === 'running'} onClick={() => start('demo')}>Testlauf starten</button>
      <ProjectChecks projectId={projectId} busy={busy || run?.status === 'running'} onStart={start} />
      {error && <p role="alert">{error}</p>}
      {run && (run.status === 'running' || run.status === 'recovery_required' || !run.conversationId || run.conversationId === conversation) && (
        <section aria-label="Projektlauf">
          <h3>{run.status === 'running' ? 'Aktiver Projektlauf' : 'Letzter Lauf'}{run.checkName ? ' · ' + run.checkName : ''}</h3>
          {run.conversationId && run.conversationId !== conversation && <p>Der Agent arbeitet in einer anderen Chat-Session.</p>}
          <RunOutput key={'output:' + run.id} projectId={projectId} run={run} showEvents={!run.conversationId || run.conversationId === conversation} onStatus={updateRun} />
          {run.status === 'recovery_required' && <RunRecovery key={'recovery:' + run.id} projectId={projectId} runId={run.id}
            onResolved={() => updateRun(run.id, 'interrupted')} />}
          {run.status === 'interrupted' && run.conversationId && <button className="action" type="button"
            onClick={() => void readRetryDraft(run.id)}>Unterbrochenen Auftrag als Entwurf laden</button>}
          {run.sourceRunId && <a className="action" href={`#/projekte/${projectId}/laeufe/${run.sourceRunId}${run.sourceSessionId ? '?session=' + run.sourceSessionId : ''}`}>Zum Agentenlauf</a>}
          {run.conversationId && run.status !== 'running' && run.status !== 'queued' && run.status !== 'recovery_required' && <RunReview key={'review:' + run.id} projectId={projectId} workspaceId={run.workspaceId ?? projectId} runId={run.id} sessionId={run.conversationId}
            dirty={dirty} visible={visible} verify={!busy && conversation === run.conversationId && !run.checkName ? () => { void start('test') } : undefined} />}
        </section>
      )}
      {!run && !busy && !error && <p>Es gibt noch keinen Lauf.</p>}
    </section>
  )
}

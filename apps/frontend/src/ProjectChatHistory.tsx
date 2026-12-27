import { useEffect, useState } from 'react'

export type ChatSession = { id: string; title: string; archivedAt: string | null; workspaceId?: string }
type Message = { id: number; role: 'user' | 'assistant'; text: string }

export default function ProjectChatHistory({ projectId, initialSessionId, session, disabled, onSelect, revision }: {
  projectId: string
  initialSessionId?: string
  session: ChatSession | null
  disabled: boolean
  onSelect(session: ChatSession | null): void
  revision: number
}) {
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [history, setHistory] = useState<{ id: string; messages: Message[] }>()
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [mode, setMode] = useState<'new' | 'rename'>()
  const [title, setTitle] = useState('')
  const [worktreesAvailable, setWorktreesAvailable] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const route = `/api/projects/${projectId}/conversations`
  const storageKey = `devpilot.chat.${projectId}`
  const selectedId = session?.id
  const controlsDisabled = disabled || saving

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const listing = await response.json() as { conversations: ChatSession[]; worktreesAvailable: boolean }
        if (controller.signal.aborted) return
        const preferred = selectedId ?? initialSessionId ?? window.localStorage.getItem(storageKey)
        const selected = listing.conversations.find(item => item.id === preferred)
          ?? listing.conversations.find(item => !item.archivedAt) ?? null
        setSessions(listing.conversations)
        setWorktreesAvailable(listing.worktreesAvailable)
        onSelect(selected)
        if (selected) {
          window.localStorage.setItem(storageKey, selected.id)
          const detail = await fetch(`${route}/${selected.id}`, { signal: controller.signal, cache: 'no-store' })
          if (!detail.ok) throw new Error()
          const { messages } = await detail.json() as { messages: Message[] }
          if (!controller.signal.aborted) setHistory({ id: selected.id, messages })
        }
        if (!controller.signal.aborted) setLoadError('')
      } catch {
        if (!controller.signal.aborted) setLoadError('Sessions konnten nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [selectedId, initialSessionId, onSelect, route, storageKey, revision, refresh])

  function select(next: ChatSession) {
    window.localStorage.setItem(storageKey, next.id)
    onSelect(next)
    setMode(undefined)
    setConfirmRemoval(false)
    setActionError('')
  }

  async function save(change: { title: string } | { archived: boolean }, create = false) {
    setSaving(true)
    setActionError('')
    try {
      const response = await fetch(create ? route : `${route}/${selectedId}`, {
        method: create ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      })
      const result = await response.json() as { conversation?: ChatSession; message?: string }
      if (!response.ok || !result.conversation) throw new Error(result.message ?? 'Session konnte nicht gespeichert werden.')
      const updated = { ...result.conversation, workspaceId: create ? undefined : session?.workspaceId }
      setSessions(previous => [...previous.filter(item => item.id !== updated.id), updated])
      select(updated)
      setRefresh(previous => previous + 1)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Session konnte nicht gespeichert werden.')
    } finally {
      setSaving(false)
    }
  }

  async function changeWorktree(remove: boolean) {
    if (!session) return
    setSaving(true)
    setActionError('')
    try {
      const response = await fetch(`${route}/${session.id}/worktree`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remove }),
      })
      const data = await response.json() as { workspaceId: string | null; message?: string }
      if (!response.ok) throw new Error(data.message ?? 'Worktree-Aktion fehlgeschlagen.')
      select({ ...session, workspaceId: data.workspaceId ?? undefined })
      setRefresh(previous => previous + 1)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Worktree-Aktion fehlgeschlagen.')
    } finally {
      setSaving(false)
    }
  }

  const active = sessions.filter(item => !item.archivedAt)
  const archived = sessions.filter(item => item.archivedAt)

  return (
    <div className="project-form">
      <label htmlFor="project-conversation">Chat-Session</label>
      <select id="project-conversation" value={selectedId ?? ''} disabled={controlsDisabled} onChange={event => {
        const next = sessions.find(item => item.id === event.target.value)
        if (next) select(next)
      }}>
        {!selectedId && <option value="" disabled>{archived.length ? 'Session auswählen' : 'Allgemein (beim ersten Prompt)'}</option>}
        {active.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        {archived.length > 0 && <optgroup label="Archivierte Sessions">
          {archived.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </optgroup>}
      </select>
      <div className="session-actions">
        <button type="button" className="action" disabled={controlsDisabled} onClick={() => {
          setTitle('')
          setMode('new')
        }}>Neue Session</button>
        {session && <>
          <button type="button" className="action" disabled={controlsDisabled} onClick={() => {
            setTitle(session.title)
            setMode('rename')
          }}>Umbenennen</button>
          <button type="button" className="action" disabled={controlsDisabled}
            onClick={() => void save({ archived: !session.archivedAt })}>
            {session.archivedAt ? 'Wiederherstellen' : 'Archivieren'}
          </button>
        </>}
      </div>
      {session && worktreesAvailable && <div className="project-form">
        <p>{session.workspaceId ? 'Branch devpilot/' + session.workspaceId : 'Gemeinsamer Arbeitsstand des Projekts'}</p>
        <div className="session-actions">
          {session.workspaceId ? (
            <button type="button" className="action" disabled={controlsDisabled}
              onClick={() => setConfirmRemoval(true)}>Worktree entfernen</button>
          ) : (
            <button type="button" className="action" disabled={controlsDisabled}
              onClick={() => void changeWorktree(false)}>Worktree aus letztem Commit anlegen</button>
          )}
        </div>
        {confirmRemoval && <div className="project-form">
          <p>Der Git-Branch bleibt erhalten. Der Worktree muss frei von lokalen und ignorierten Dateien sein.</p>
          <div className="session-actions">
            <button type="button" className="action" disabled={controlsDisabled}
              onClick={() => void changeWorktree(true)}>Entfernen bestätigen</button>
            <button type="button" className="action" disabled={controlsDisabled}
              onClick={() => setConfirmRemoval(false)}>Abbrechen</button>
          </div>
        </div>}
      </div>}
      {mode && <form className="project-form" onSubmit={event => {
        event.preventDefault()
        if (!controlsDisabled) void save({ title: title.trim() }, mode === 'new')
      }}>
        <label htmlFor="session-title">Sessionname</label>
        <input id="session-title" value={title} onChange={event => setTitle(event.target.value)} required maxLength={100} />
        <div className="session-actions">
          <button type="submit" className="action" disabled={controlsDisabled || !title.trim()}>Session speichern</button>
          <button type="button" className="action" disabled={controlsDisabled} onClick={() => setMode(undefined)}>Schließen</button>
        </div>
      </form>}
      {session?.archivedAt && <p>Diese Session ist archiviert. Stelle sie wieder her, um einen Prompt zu senden.</p>}
      {loadError && <p role="alert">{loadError}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      {history && history.id === selectedId && history.messages.length > 0 && (
        <ol className="chat-messages" aria-label="Gesprächsverlauf">
          {history.messages.map(message => (
            <li key={message.id}>
              <strong>{message.role === 'user' ? 'Du' : 'Agent'}</strong>
              <p>{message.text}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

import ProjectGitHub from './ProjectGitHub'
import { projectLink } from './project-navigation'
import { useEffect, useState } from 'react'
import { runStatusLabels } from './runStatusLabels'

type Change = { path: string; previouslyChanged: boolean; before?: string; after?: string; fingerprint?: string }

export default function RunReview({ projectId, workspaceId, runId, sessionId, dirty, verify, visible }: { projectId: string; workspaceId: string; runId: string; sessionId: string; dirty?: boolean; verify?(): void; visible: boolean }) {
  const [review, setReview] = useState<Change[] | null>()
  const [verifications, setVerifications] = useState<{ id: string; name: string; status: string }[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [committed, setCommitted] = useState<{ sha: string; title: string }>()
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [canRestore, setCanRestore] = useState(false)
  const [canFollowUp, setCanFollowUp] = useState(false)
  const [followUp, setFollowUp] = useState<string>()
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const response = await fetch(`/api/projects/${projectId}/runs/${runId}/review`, {
          signal: controller.signal, cache: 'no-store',
        })
        if (!response.ok) throw new Error()
        const result = await response.json() as { review: Change[] | null; verifications: typeof verifications; canRestore: boolean; canFollowUp?: boolean; followUp?: string }
        if (!controller.signal.aborted) {
          setReview(result.review)
          setVerifications(result.verifications)
          setCanRestore(result.canRestore)
          setCanFollowUp(result.canFollowUp === true)
          setFollowUp(result.followUp)
        }
      } catch {
        if (!controller.signal.aborted) setError('Änderungsbericht konnte nicht geladen werden.')
      }
    }

    void load()
    return () => controller.abort()
  }, [projectId, runId])

  async function commit() {
    if (dirty || busy) return
    setBusy(true)
    setError('')
    try {
      const expected = Object.fromEntries((review ?? []).filter(change => selected.includes(change.path))
        .map(change => [change.path, change.fingerprint]))
      const response = await fetch(`/api/projects/${workspaceId}/git`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'commit', paths: selected, expected, message }),
      })
      const result = await response.json() as { commit?: string; message?: string }
      if (!response.ok || !result.commit) throw new Error(result.message ?? 'Commit fehlgeschlagen.')
      setCommitted({
        sha: result.commit,
        title: selected.length === 1 ? ('Update ' + selected[0]).slice(0, 140) : 'Update ' + selected.length + ' files from agent run',
      })
      setNotice(`Commit ${result.commit.slice(0, 7)} erstellt.`)
      setSelected([])
      setMessage('')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Commit fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    if (dirty || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/projects/${projectId}/runs/${runId}/restore`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }),
      })
      const data = await response.json() as { message?: string }
      if (!response.ok) throw new Error(data.message ?? 'Wiederherstellung fehlgeschlagen.')
      setCanRestore(false)
      setSelected([])
      setNotice('Projektdateien auf den Stand vor dem Lauf zurückgesetzt.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Wiederherstellung fehlgeschlagen.')
    } finally {
      setBusy(false)
      setConfirmRestore(false)
    }
  }

  const failedCheck = verifications.find(check => check.status === 'failed')

  async function repairFailedCheck(checkId: string) {
    if (busy || dirty || followUp || workspaceId === projectId ||
      !window.confirm('Einen Reparaturauftrag für diesen fehlgeschlagenen Test im Session-Worktree starten?')) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/projects/${projectId}/runs`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'codex', conversationId: sessionId, mode: 'repair', confirmed: true, failedCheckId: checkId,
          prompt: 'Untersuche den fehlgeschlagenen Prüflauf und behebe nur die dazugehörige Ursache in diesem Worktree. Kein Commit und keine Remote-Aktion.',
        }),
      })
      const result = await response.json() as { id?: string; message?: string }
      if (!response.ok || !result.id) throw new Error(result.message ?? 'Folgeauftrag konnte nicht gestartet werden.')
      setFollowUp(result.id)
      window.location.hash = `/projekte/${projectId}/laeufe/${result.id}?session=${sessionId}`
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Folgeauftrag konnte nicht gestartet werden.')
    } finally { setBusy(false) }
  }

  return (
    <section aria-label="Änderungen aus dem Lauf" className="project-form">
      <h3>Änderungen aus dem Lauf</h3>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {review === null && <p>Für diesen Lauf ist kein Git-Bericht verfügbar.</p>}
      {review?.length === 0 && <p>Der Lauf hat keine Änderungen am Git-Arbeitsstand hinterlassen.</p>}
      {review?.map(change => (
        <div key={change.path}>
          {!change.previouslyChanged && change.fingerprint && !notice && <label>
            <input type="checkbox" checked={selected.includes(change.path)} disabled={busy}
              onChange={event => {
                const checked = event.target.checked
                setSelected(previous => checked ? [...previous, change.path] : previous.filter(path => path !== change.path))
              }} /> Für Commit auswählen
          </label>}
          <details>
            <summary>{change.path}{change.previouslyChanged ? ' · bereits vorher geändert' : ''}</summary>
            {change.before && <><h4>Vor dem Lauf</h4><pre className="text-preview">{change.before}</pre></>}
            <h4>Nach dem Lauf</h4>
            {change.after ? <pre className="text-preview">{change.after}</pre> : <p>Keine verbleibende Änderung.</p>}
          </details>
        </div>
      ))}
      <div className="editor-actions">
        {verify && <button type="button" className="action" disabled={busy || dirty} onClick={verify}>Tests starten</button>}
        <a className="action" href={projectLink(projectId, 'vorschau', sessionId)}>Vorschau der Session</a>
      </div>
      {dirty && <p>Speichere oder verwirf deine Dateientwürfe vor einer Git-Aktion.</p>}
      {verifications.length > 0 && <>
        <h4>Prüfergebnisse</h4>
        <ul className="chat-messages">
          {verifications.map(check => <li key={check.id}>
            <a href={`#/projekte/${projectId}/laeufe/${check.id}?session=${sessionId}`}>
              {check.name} · {runStatusLabels[check.status] ?? check.status}
            </a>
          </li>)}
        </ul>
      </>}
      {followUp && <a className="action" href={`#/projekte/${projectId}/laeufe/${followUp}?session=${sessionId}`}>Zum Reparaturauftrag</a>}
      {canFollowUp && !followUp && failedCheck && workspaceId !== projectId &&
        <button type="button" className="action" disabled={busy || dirty}
          onClick={() => void repairFailedCheck(failedCheck.id)}>Testfehler reparieren lassen</button>}
      {canRestore && <div className="project-form">
        {confirmRestore ? <>
          <p>Projektdateien auf den Stand vor diesem Agentenlauf zurücksetzen?</p>
          <div className="session-actions">
            <button type="button" className="action" disabled={busy || dirty} onClick={() => void restore()}>Wiederherstellung bestätigen</button>
            <button type="button" className="action" disabled={busy} onClick={() => setConfirmRestore(false)}>Abbrechen</button>
          </div>
        </> : <button type="button" className="action" disabled={busy}
          onClick={() => setConfirmRestore(true)}>Änderungen dieses Laufs rückgängig machen</button>}
      </div>}
      {selected.length > 0 && <form className="project-form" onSubmit={event => {
        event.preventDefault()
        if (!busy && !dirty && message.trim()) void commit()
      }}>
        <label htmlFor="run-commit-message">Commit-Nachricht</label>
        <input id="run-commit-message" value={message} maxLength={300} onChange={event => setMessage(event.target.value)} />
        {!message && <button type="button" className="action" onClick={() =>
          setMessage(selected.length === 1 ? ('Update ' + selected[0]).slice(0, 300) :
            'Update ' + selected.length + ' files from agent run')
        }>Commit-Vorschlag einsetzen</button>}
        <button className="action" disabled={busy || dirty || !message.trim()}>Auswahl committen</button>
      </form>}
      {workspaceId !== projectId && <ProjectGitHub projectId={projectId} workspaceId={workspaceId}
        updateKey={committed?.sha} draftSuggestion={committed} disabled={dirty || busy} visible={visible} />}
    </section>
  )
}

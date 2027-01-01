import { useState } from 'react'

type Change = { status: string; path: string }
const mergeConflicts = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

type GitStatus = { initialized: boolean; changes: Change[] }

export default function ProjectGit({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<GitStatus>()
  const [selected, setSelected] = useState<string[]>([])
  const [diff, setDiff] = useState<{ path: string; text: string }>()
  const [restore, setRestore] = useState<string>()
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const route = `/api/projects/${projectId}/git`

  async function send<T>(input: object): Promise<T> {
    const response = await fetch(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    if (response.status === 404) throw new Error('Die isolierte Git-Laufzeit ist noch nicht eingerichtet.')
    const result = await response.json()
    if (!response.ok) throw new Error(result.message ?? 'Git-Aktion fehlgeschlagen.')
    return result as T
  }

  async function action(run: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try { await run() }
    catch (error) { setError(error instanceof Error ? error.message : 'Git-Aktion fehlgeschlagen.') }
    finally { setBusy(false) }
  }

  async function refresh() {
    const result = await send<GitStatus>({ operation: 'status' })
    setStatus(result)
    setSelected(previous => previous.filter(path => result.changes.some(change => change.path === path)))
  }

  return (
    <section className="panel" aria-labelledby="git-heading">
      <h2 id="git-heading">Git</h2>
      <button type="button" className="action" disabled={busy} onClick={() => action(refresh)}>Änderungen laden</button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {status && !status.initialized && (
        <button type="button" className="action" disabled={busy}
          onClick={() => action(async () => setStatus(await send<GitStatus>({ operation: 'init' })))}>
          Git initialisieren
        </button>
      )}
      {status?.initialized && (
        <>
          {status.changes.length === 0 && <p>Es gibt keine Änderungen.</p>}
          <ul className="git-changes">
            {status.changes.map(change => (
              <li key={change.path}>
                <label>
                  <input type="checkbox" checked={selected.includes(change.path)} onChange={event => {
                    const checked = event.target.checked
                    setSelected(previous => checked ? [...previous, change.path] : previous.filter(path => path !== change.path))
                  }} />
                  <code>{change.status}</code> {change.path}
                  {mergeConflicts.has(change.status) && <strong> · Merge-Konflikt</strong>}
                </label>
                <div className="editor-actions">
                  <button type="button" className="action" disabled={busy} onClick={() => action(async () => {
                    const result = await send<{ text: string }>({ operation: 'diff', path: change.path })
                    setDiff({ path: change.path, text: result.text })
                  })}>Diff</button>
                  {change.status !== '??' && (
                    <button type="button" className="action" disabled={busy} onClick={() => setRestore(change.path)}>
                      Wiederherstellen
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {status.changes.some(change => mergeConflicts.has(change.status)) && (
            <p role="alert">Öffne den Diff der betroffenen Dateien und löse die Konflikte, bevor du den Merge abschließt.</p>
          )}
          {diff && <pre className="text-preview" tabIndex={0} aria-label={`Diff für ${diff.path}`}>{diff.text || 'Kein Diff verfügbar.'}</pre>}
          {restore && (
            <div className="panel">
              <p>Arbeitsdatei <strong>{restore}</strong> aus dem letzten Commit wiederherstellen?</p>
              <div className="editor-actions">
                <button type="button" className="action" disabled={busy} onClick={() => action(async () => {
                  await send({ operation: 'restore', path: restore, confirmed: true })
                  setRestore(undefined)
                  setDiff(undefined)
                  await refresh()
                })}>Wiederherstellen bestätigen</button>
                <button type="button" className="action" onClick={() => setRestore(undefined)}>Abbrechen</button>
              </div>
            </div>
          )}
          {status.changes.length > 0 && (
            <form className="project-form" onSubmit={event => {
              event.preventDefault()
              void action(async () => {
                const result = await send<{ commit: string }>({ operation: 'commit', paths: selected, message })
                setMessage('')
                setSelected([])
                setDiff(undefined)
                setNotice(`Commit ${result.commit.slice(0, 8)} erstellt.`)
                await refresh()
              })
            }}>
              <label htmlFor="git-message">Commit-Nachricht</label>
              <input id="git-message" value={message} maxLength={300} onChange={event => setMessage(event.target.value)} />
              <button type="submit" className="action" disabled={busy || !message.trim() || !selected.length}>
                Ausgewählte Dateien committen
              </button>
            </form>
          )}
        </>
      )}
    </section>
  )
}

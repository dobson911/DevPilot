import { useEffect, useState } from 'react'

type Backup = { state: 'success' | 'failed'; finishedAt: string }
type State = { kind: 'loading' | 'error' } | { kind: 'ready'; backup: Backup | null }

export default function BackupStatus() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch('/api/maintenance/backup', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error('Backup status unavailable')
        const { backup } = await response.json() as { backup: Backup | null }
        if (!controller.signal.aborted) setState({ kind: 'ready', backup })
      } catch {
        if (!controller.signal.aborted) setState({ kind: 'error' })
      }
    }

    void read()
    return () => controller.abort()
  }, [attempt])

  const backup = state.kind === 'ready' ? state.backup : null
  return <section className="panel" aria-labelledby="backup-status-heading">
    <h2 id="backup-status-heading">Datensicherung</h2>
    {state.kind === 'loading' && <p role="status">Sicherungsstatus wird geladen …</p>}
    {state.kind === 'error' && <p role="alert">Sicherungsstatus konnte nicht geladen werden.</p>}
    {state.kind === 'ready' && !backup && <p>Es liegt noch kein Sicherungsstatus vor.</p>}
    {backup && <p role={backup.state === 'failed' ? 'alert' : 'status'}>
      {backup.state === 'failed' ? 'Letzte Sicherung fehlgeschlagen. Prüfe den Backup-Lauf auf dem Pi.' : 'Letzte Sicherung erfolgreich.'}
      {' '}<time dateTime={backup.finishedAt}>{new Date(backup.finishedAt).toLocaleString('de-DE')}</time>
    </p>}
    <button className="action" disabled={state.kind === 'loading'} onClick={() => {
      setState({ kind: 'loading' })
      setAttempt(value => value + 1)
    }}>Sicherungsstatus aktualisieren</button>
  </section>
}

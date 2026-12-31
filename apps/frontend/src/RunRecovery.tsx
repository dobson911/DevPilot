import { useState } from 'react'

type Report = { head: string | null; changedPaths: string[] }

export default function RunRecovery({ projectId, runId, onResolved }: {
  projectId: string; runId: string; onResolved(): void
}) {
  const [report, setReport] = useState<Report>()
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const url = '/api/projects/' + projectId + '/runs/' + runId + '/recovery'

  async function recover(apply: boolean) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(url, apply ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      } : { cache: 'no-store' })
      if (!response.ok) throw new Error()
      if (apply) onResolved()
      else setReport(await response.json() as Report)
    } catch { setError('Der Abgleich ist fehlgeschlagen.') }
    finally { setBusy(false) }
  }

  return <section aria-label="Lauf abgleichen" className="project-form">
    <p>Der bisherige Lauf ist nach einem Neustart unklar. Der Arbeitsstand bleibt bis zum Abgleich gesperrt.</p>
    <button className="action" type="button" disabled={busy} onClick={() => void recover(false)}>Arbeitsstand abfragen</button>
    {report && <>
      {report.head ? <>
        <p>Aktueller Commit <code>{report.head}</code></p>
        <ul>{report.changedPaths.map(path => <li key={path}>{path}</li>)}</ul>
      </> : <p>Git-Arbeitsstand konnte nicht ermittelt werden.</p>}
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        Ich habe den Arbeitsstand geprüft und der alte Worker ist beendet.
      </label>
      <button className="action" type="button" disabled={busy || !confirmed}
        onClick={() => void recover(true)}>Abgleich bestätigen</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}

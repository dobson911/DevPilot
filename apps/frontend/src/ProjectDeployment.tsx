import { useEffect, useState } from 'react'

type Version = { id: string; sha: string; createdAt: string }
type Status = { available: boolean; building: boolean; error?: string; verified: string[]; active: Version | null; previous: Version | null }

export default function ProjectDeployment({ projectId }: { projectId: string }) {
  const route = `/api/projects/${projectId}/deployment`
  const [status, setStatus] = useState<Status>()
  const [commit, setCommit] = useState('')
  const [ticket, setTicket] = useState<{ action: string; ticket: string }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const data = await response.json() as Status
        if (!controller.signal.aborted) setStatus(data)
      } catch {
        if (!controller.signal.aborted) setError('Deployment-Status konnte nicht geladen werden.')
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(read, 5000)
      }
    }
    void read()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [route])

  async function send(action: '' | '/rollback' | '/ticket') {
    setBusy(true)
    setError('')
    setTicket(undefined)
    try {
      const response = await fetch(route + action, {
        method: 'POST', ...(action === '' ? {
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commit }),
        } : {}),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message ?? 'Deployment-Aktion fehlgeschlagen.')
      if (action === '/ticket') setTicket(data)
      else setStatus(data)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Deployment-Aktion fehlgeschlagen.')
    } finally { setBusy(false) }
  }

  return (
    <section className="panel project-form" aria-labelledby="deployment-heading">
      <h2 id="deployment-heading">Interne Testversion</h2>
      {status && !status.available && <p>Benötigt die isolierte Projektlaufzeit und eine Vorschau-Adresse.</p>}
      {status?.available && <>
        <p>{status.active ? 'Aktiver Commit: ' + status.active.sha.slice(0, 12) : 'Es wurde noch keine Version veröffentlicht.'}</p>
        {status.building && <p role="status">Die Testversion wird gebaut …</p>}
        {status.verified.length === 0 && <p>Führe die Build-Schnellaktion aus einem sauberen Git-Arbeitsstand aus.</p>}
        {status.verified.length > 0 && <>
          <label htmlFor="deploy-commit">Geprüfter Commit</label>
          <select id="deploy-commit" value={commit} onChange={event => setCommit(event.target.value)} disabled={busy || status.building}>
            <option value="">Commit auswählen</option>
            {status.verified.map(sha => <option key={sha} value={sha}>{sha.slice(0, 12)}</option>)}
          </select>
          <button type="button" className="action" disabled={busy || status.building || !commit}
            onClick={() => void send('')}>Testversion veröffentlichen</button>
        </>}
        {status.previous && <button type="button" className="action" disabled={busy || status.building}
          onClick={() => void send('/rollback')}>Zu {status.previous?.sha.slice(0, 12)} wechseln</button>}
        {status.active && <button type="button" className="action" disabled={busy}
          onClick={() => void send('/ticket')}>Testversion freigeben</button>}
        {ticket && <form action={ticket.action} method="post" target="_blank" rel="noopener">
          <input type="hidden" name="ticket" value={ticket.ticket} />
          <button type="submit" className="action">Testversion öffnen</button>
        </form>}
      </>}
      {(error || status?.error) && <p role="alert">{error || status?.error}</p>}
    </section>
  )
}

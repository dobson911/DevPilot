import { useEffect, useState } from 'react'

type Preview = { available: boolean; active: boolean }
type Ticket = { action: string; ticket: string }

export default function ProjectPreview({ projectId }: { projectId: string }) {
  const route = `/api/projects/${projectId}/preview`
  const [preview, setPreview] = useState<Preview>()
  const [ticket, setTicket] = useState<Ticket>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const result = await response.json() as Preview
        if (!controller.signal.aborted) setPreview(result)
      } catch {
        if (!controller.signal.aborted) setError('Vorschau-Status konnte nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [route])

  async function change(action: 'start' | 'stop' | 'ticket') {
    setBusy(true)
    setError('')
    setTicket(undefined)
    try {
      const response = await fetch(action === 'ticket' ? `${route}/ticket` : route, {
        method: action === 'stop' ? 'DELETE' : 'POST',
      })
      const data = await response.json()
      if (!response.ok) {
        setError(data.message ?? 'Aktion fehlgeschlagen.')
        return
      }
      if (action === 'ticket') setTicket(data as Ticket)
      else setPreview(data as Preview)
    } catch {
      setError('Die Vorschau ist momentan nicht erreichbar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel" aria-labelledby="preview-heading">
      <h2 id="preview-heading">Vorschau</h2>
      {!preview && !error && <p role="status">Vorschau-Status wird geladen …</p>}
      {preview && !preview.available && <p>Die Vorschau ist auf diesem Server noch nicht eingerichtet.</p>}
      {preview?.available && (
        preview.active ? (
          <div className="preview-actions">
            <button type="button" className="action" disabled={busy} onClick={() => change('ticket')}>Vorschau freigeben</button>
            <button type="button" className="action" disabled={busy} onClick={() => change('stop')}>Vorschau stoppen</button>
            {ticket && (
              <form action={ticket.action} method="post" target="_blank" rel="noopener"
                onSubmit={() => window.setTimeout(() => setTicket(undefined), 0)}>
                <input type="hidden" name="ticket" value={ticket.ticket} />
                <button type="submit" className="action">Vorschau öffnen</button>
              </form>
            )}
          </div>
        ) : (
          <button type="button" className="action" disabled={busy} onClick={() => change('start')}>Vorschau starten</button>
        )
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

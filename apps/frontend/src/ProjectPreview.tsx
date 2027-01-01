import { useEffect, useState } from 'react'

type Preview = { available: boolean; active: boolean; dynamicAvailable?: boolean; error?: string }
type Ticket = { action: string; ticket: string }

export default function ProjectPreview({ projectId }: { projectId: string }) {
  const route = `/api/projects/${projectId}/preview`
  const [preview, setPreview] = useState<Preview>()
  const [ticket, setTicket] = useState<Ticket>()
  const [command, setCommand] = useState('')
  const [port, setPort] = useState(3000)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const active = preview?.active === true

  useEffect(() => {
    const controller = new AbortController()

    let timer: number | undefined

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const result = await response.json() as Preview
        if (!controller.signal.aborted) setPreview(result)
      } catch {
        if (!controller.signal.aborted) setError('Vorschau-Status konnte nicht geladen werden.')
      } finally {
        if (active && !controller.signal.aborted) timer = window.setTimeout(read, 2000)
      }
    }

    void read()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [active, route])

  async function change(action: 'start' | 'stop' | 'ticket' | 'service') {
    setBusy(true)
    setError('')
    setTicket(undefined)
    try {
      const response = await fetch(action === 'ticket' ? `${route}/ticket` : action === 'service' ? route + '/service' : route, {
        method: action === 'stop' ? 'DELETE' : 'POST',
        ...(action === 'service' ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port, command: command.split('\n').map(line => line.trim()).filter(Boolean) }),
        } : {}),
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
      {preview?.available && preview.dynamicAvailable && !preview.active && <details>
        <summary>Dynamische Vorschau</summary>
        <form className="project-form" onSubmit={event => {
          event.preventDefault()
          if (!busy && command.trim()) void change('service')
        }}>
          <label htmlFor="preview-command">Startkommando, Programm und Argumente je Zeile</label>
          <textarea id="preview-command" rows={3} value={command} onChange={event => setCommand(event.target.value)} />
          <label htmlFor="preview-port">Port im Projektcontainer</label>
          <input id="preview-port" type="number" min={1024} max={65535} value={port} required
            onChange={event => setPort(Number(event.target.value))} />
          <button type="submit" className="action" disabled={busy || !command.trim()}>Projektdienst starten</button>
        </form>
      </details>}
      {(error || preview?.error) && <p role="alert">{error || preview?.error}</p>}
    </section>
  )
}

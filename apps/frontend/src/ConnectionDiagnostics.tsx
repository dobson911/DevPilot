import { useState } from 'react'

type Report = {
  service: string
  privateUrl?: string
  disk: { status: string; availableBytes?: number }
  github: { status: string }
  codex: { worker: string; plan: string }
}

const gitStatus: Record<string, string> = {
  authorized: 'Konfiguriertes Repository lesbar', reachable: 'GitHub per HTTPS erreichbar',
  access: 'Repository-Zugriff oder Token prüfen', dns: 'GitHub-DNS konnte nicht aufgelöst werden',
  https: 'GitHub-HTTPS-Verbindung fehlgeschlagen', limited: 'GitHub meldet ein Anfragelimit',
  upstream: 'GitHub antwortet mit einem Fehler',
}

const planStatus: Record<string, string> = {
  inactive: 'Abo-Modus inaktiv', connect: 'Abo-Verbindung fehlt',
  refresh: 'Gespeicherte Anmeldung abgelaufen. Aktualisierung beim nächsten Abo-Aufruf.',
  stored: 'Abo-Anmeldung gespeichert',
}

export default function ConnectionDiagnostics() {
  const [report, setReport] = useState<Report>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  async function check() {
    setBusy(true)
    setError(false)
    try {
      const response = await fetch('/api/diagnostics/connections', { cache: 'no-store' })
      if (!response.ok) throw new Error()
      setReport(await response.json() as Report)
    } catch { setError(true) }
    finally { setBusy(false) }
  }

  return <section className="panel" aria-labelledby="connections-heading">
    <h2 id="connections-heading">Verbindungen</h2>
    <button type="button" className="action" disabled={busy} onClick={() => void check()}>
      {busy ? 'Prüfung läuft' : 'Verbindungen prüfen'}
    </button>
    {error && <p role="alert">Die Diagnose konnte nicht geladen werden.</p>}
    {report && <ul>
      <li>DevPilot-Dienst erreichbar</li>
      <li>Speicher {report.disk.availableBytes === undefined ? 'unbekannt' :
        (report.disk.availableBytes / 1024 ** 3).toFixed(1) + ' GiB frei'}</li>
      <li>{gitStatus[report.github.status] ?? 'GitHub-Status unbekannt'}</li>
      <li>{report.codex.worker === 'configured' ? 'Codex-Laufzeit konfiguriert' : 'Codex-Laufzeit inaktiv'}</li>
      <li>{planStatus[report.codex.plan]}</li>
      {report.privateUrl && <li><a href={report.privateUrl}>Private Tailscale-Adresse</a></li>}
    </ul>}
  </section>
}

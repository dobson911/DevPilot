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
  const [pairing, setPairing] = useState<{ url: string; code?: string }>()
  const [error, setError] = useState(false)

  async function check() {
    setBusy(true)
    setError(false)
    setReport(undefined)
    setPairing(undefined)
    try {
      const response = await fetch('/api/diagnostics/connections', { cache: 'no-store' })
      if (!response.ok) throw new Error()
      const report = await response.json() as Report
      setReport(report)
      if (report.privateUrl) {
        const url = new URL(report.privateUrl)
        if (url.protocol === 'https:' && url.hostname.endsWith('.ts.net') && url.origin === report.privateUrl) {
          setPairing({ url: url.origin })
          const code = await import('qrcode').then(({ toDataURL }) =>
            toDataURL(url.origin, { width: 192, margin: 3 })).catch(() => undefined)
          if (code) setPairing({ url: url.origin, code })
        }
      }
    } catch { setError(true) }
    finally { setBusy(false) }
  }

  return <section className="panel" aria-labelledby="connections-heading">
    <h2 id="connections-heading">DevPilot einrichten</h2>
    <ol>
      <li>Pi-Verbindungen prüfen. Auf dem Smartphone Tailscale verbinden und die private Adresse öffnen.</li>
      <li>Mit dem DevPilot-Passwort anmelden. Für private Repositories den GitHub-Zugriff am Server prüfen.</li>
      <li>Bei Bedarf unter KI-Anbieter die Abo-Verbindung einrichten. Ein Testauftrag startet erst im Projekt.</li>
    </ol>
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
      {pairing && <li><a href={pairing.url}>Private Tailscale-Adresse</a></li>}
    </ul>}
    {pairing?.code && <img src={pairing.code} width={192} height={192} alt="QR-Code der privaten DevPilot-Adresse" />}
    {report?.codex.worker === 'configured' && ['stored', 'refresh'].includes(report.codex.plan) &&
      <a className="action" href="#/projekte?setup=codex">Ersten Codex-Test vorbereiten</a>}
    <a className="action" href="#/projekte">Zu den Projekten</a>
  </section>
}

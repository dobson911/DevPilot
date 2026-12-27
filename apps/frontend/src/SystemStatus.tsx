import { useEffect, useState } from 'react'

type Health = { status: 'ok'; application: 'DevPilot'; version: string; timestamp: string }
type Status = { kind: 'loading' | 'error' } | { kind: 'ready'; health: Health }

function isHealth(value: unknown): value is Health {
  if (typeof value !== 'object' || value === null) return false
  const health = value as Partial<Health>
  return health.status === 'ok' && health.application === 'DevPilot'
    && typeof health.version === 'string' && health.version.trim().length > 0
    && typeof health.timestamp === 'string' && Number.isFinite(Date.parse(health.timestamp))
}

export default function SystemStatus() {
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function check() {
      try {
        const response = await fetch('/api/health', {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) throw new Error('Health check failed')
        const health: unknown = await response.json()
        if (!isHealth(health)) throw new Error('Invalid health response')
        if (!controller.signal.aborted) setStatus({ kind: 'ready', health })
      } catch {
        if (!controller.signal.aborted) setStatus({ kind: 'error' })
      }
    }

    void check()
    return () => controller.abort()
  }, [attempt])

  function refresh() {
    if (status.kind === 'loading') return
    setStatus({ kind: 'loading' })
    setAttempt((previous) => previous + 1)
  }

  return (
    <section className="panel" aria-labelledby="status-heading">
      <h2 id="status-heading">Systemstatus</h2>
      <div role="status" className="status-result">
        {status.kind === 'loading' && <p className="status"><span aria-hidden="true" />Backend wird geprüft …</p>}
        {status.kind === 'ready' && (
          <>
            <p className="status status-ready"><span aria-hidden="true" />Backend erreichbar</p>
            <p>Version {status.health.version} · Geprüft um{' '}
              <time dateTime={status.health.timestamp}>
                {new Date(status.health.timestamp).toLocaleTimeString('de-DE')}
              </time>
            </p>
          </>
        )}
        {status.kind === 'error' && <p className="status status-error"><span aria-hidden="true" />Backend nicht erreichbar</p>}
      </div>
      <button className="action" type="button" aria-disabled={status.kind === 'loading'} onClick={refresh}>
        {status.kind === 'error' ? 'Erneut versuchen' : 'Status aktualisieren'}
      </button>
    </section>
  )
}

import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

const logoutKey = 'devpilot:logout'

type Session = { required: boolean; authenticated: boolean }

export default function SessionGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function readSession() {
      try {
        const response = await fetch('/api/session', { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Session request failed')
        const next = await response.json() as Session
        if (!controller.signal.aborted) {
          setSession(next)
          setError('')
        }
      } catch {
        if (!controller.signal.aborted) setError('DevPilot ist momentan nicht erreichbar.')
      }
    }

    void readSession()
    return () => controller.abort()
  }, [attempt])

  useEffect(() => {
    function clear(event: StorageEvent) {
      if (event.key === logoutKey && event.newValue) {
        setSession({ required: true, authenticated: false })
        setPassword('')
      }
    }
    function recheck(event: PageTransitionEvent) {
      if (event.persisted) {
        setSession(undefined)
        setAttempt(previous => previous + 1)
      }
    }
    window.addEventListener('storage', clear)
    window.addEventListener('pageshow', recheck)
    return () => {
      window.removeEventListener('storage', clear)
      window.removeEventListener('pageshow', recheck)
    }
  }, [])

  async function changeSession(event: FormEvent<HTMLFormElement>, mode: 'login' | 'logout') {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')

    try {
      const response = await fetch(`/api/session/${mode}`, {
        method: 'POST',
        ...(mode === 'login' ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        } : {}),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(result.message ?? 'Die Anfrage konnte nicht abgeschlossen werden.')
        return
      }
      setSession(result as Session)
      if (mode === 'logout') {
        try { localStorage.setItem(logoutKey, String(Date.now())) } catch { /* The server session is already revoked. */ }
      }
    } catch {
      setError('DevPilot ist momentan nicht erreichbar.')
    } finally {
      setPassword('')
      setBusy(false)
    }
  }

  const localDev = import.meta.env.DEV && ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)
  if (session?.authenticated || (!session && localDev)) return (
    <>
      {children}
      {session?.required && (
        <footer className="session-footer">
          <form onSubmit={event => changeSession(event, 'logout')}>
            <button type="submit" className="action" disabled={busy}>Abmelden</button>
            {error && <p role="alert">{error}</p>}
          </form>
        </footer>
      )}
    </>
  )

  return (
    <main className="session-gate">
      <section className="panel" aria-labelledby="session-heading">
        <h1 id="session-heading">DevPilot</h1>
        {session ? (
          <form className="project-form" onSubmit={event => changeSession(event, 'login')}>
            <label htmlFor="admin-password">Passwort</label>
            <input id="admin-password" type="password" autoComplete="current-password"
              value={password} onChange={event => setPassword(event.target.value)} required maxLength={1024} />
            <button type="submit" className="action" disabled={busy}>Anmelden</button>
          </form>
        ) : error ? (
          <button type="button" className="action" onClick={() => {
            setError('')
            setAttempt(previous => previous + 1)
          }}>Erneut versuchen</button>
        ) : <p role="status">Verbindung wird geprüft …</p>}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  )
}

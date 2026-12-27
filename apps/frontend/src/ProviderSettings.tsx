import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'

type Provider = { id: 'openai' | 'anthropic'; configured: boolean }
type Settings = { managed: boolean; providers: Provider[]; chatgptPlan?: { connected: boolean } }

export default function ProviderSettings() {
  const [settings, setSettings] = useState<Settings>()
  const [provider, setProvider] = useState<Provider['id']>('openai')
  const [secret, setSecret] = useState('')
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch('/api/credentials', { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const result = await response.json() as Settings
        if (!controller.signal.aborted) setSettings(result)
      } catch {
        if (!controller.signal.aborted) setError('Anbieter-Einstellungen konnten nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [])

  async function change(method: 'PUT' | 'DELETE') {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/credentials/${provider}`, {
        method,
        ...(method === 'PUT' ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret }),
        } : {}),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(data.message ?? 'Die Einstellung konnte nicht gespeichert werden.')
        return
      }
      setSettings(data as Settings)
      setNotice(method === 'PUT' ? 'Zugangsdaten gespeichert.' : 'Zugangsdaten entfernt.')
      setConfirmRemoval(false)
    } catch {
      setError('Die Einstellung konnte nicht gespeichert werden.')
    } finally {
      setSecret('')
      setBusy(false)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void change('PUT')
  }

  return (
    <section className="panel" aria-labelledby="providers-heading">
      <h2 id="providers-heading">KI-Anbieter</h2>
      {!settings && !error && <p role="status">Einstellungen werden geladen …</p>}
      {settings && !settings.managed && <p>Der verschlüsselte Schlüsselspeicher ist noch nicht eingerichtet.</p>}
      {settings?.chatgptPlan && (
        <p>Codex verwendet das ChatGPT-Abo. {settings.chatgptPlan.connected
          ? 'ChatGPT-Konto verbunden.'
          : 'Verbinde das ChatGPT-Konto über die Einrichtung auf dem Raspberry Pi.'}</p>
      )}
      {settings?.managed && (
        <>
          <ul>
            {settings.providers.map(entry => <li key={entry.id}>
              {entry.id === 'openai' ? 'OpenAI' : 'Anthropic'} · {entry.configured ? 'Eingerichtet' : 'Kein Schlüssel gespeichert'}
            </li>)}
          </ul>
          <form className="project-form" onSubmit={save}>
            <label htmlFor="credential-provider">Anbieter</label>
            <select id="credential-provider" value={provider} onChange={event => {
              setProvider(event.target.value as Provider['id'])
              setSecret('')
              setConfirmRemoval(false)
            }}>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
            </select>
            <label htmlFor="provider-secret">Neuer API-Schlüssel</label>
            <input id="provider-secret" type="password" autoComplete="new-password" value={secret}
              onChange={event => setSecret(event.target.value)} required maxLength={1024} />
            <button type="submit" className="action" disabled={busy || !secret.trim()}>Schlüssel speichern</button>
          </form>
          {settings.providers.some(entry => entry.id === provider && entry.configured) && (
            confirmRemoval ? (
              <div className="editor-actions">
                <button type="button" className="action" disabled={busy} onClick={() => change('DELETE')}>Entfernen bestätigen</button>
                <button type="button" className="action" onClick={() => setConfirmRemoval(false)}>Abbrechen</button>
              </div>
            ) : <button type="button" className="action" disabled={busy} onClick={() => setConfirmRemoval(true)}>Schlüssel entfernen</button>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

import { useEffect, useState } from 'react'

const labels = { build: 'Build', test: 'Tests', lint: 'Lint' }
type Check = keyof typeof labels
const checks = Object.keys(labels) as Check[]

export default function ProjectChecks({ projectId, busy, onStart }: {
  projectId: string; busy: boolean; onStart(name: Check): void
}) {
  const [commands, setCommands] = useState<Partial<Record<Check, string[]>>>()
  const [available, setAvailable] = useState(false)
  const [suggestions, setSuggestions] = useState<Partial<Record<Check, string[]>>>({})
  const [draft, setDraft] = useState<Partial<Record<Check, string>>>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const route = `/api/projects/${projectId}/checks`

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const result = await response.json() as { commands: Partial<Record<Check, string[]>>; suggestions?: Partial<Record<Check, string[]>>; available: boolean }
        if (controller.signal.aborted) return
        setCommands(result.commands)
        setDraft(Object.fromEntries(checks.map(name => [name, result.commands[name]?.join('\n') ?? ''])))
        setAvailable(result.available)
        setSuggestions(result.suggestions ?? {})
      } catch {
        if (!controller.signal.aborted) setError('Schnellaktionen konnten nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [route])

  async function save() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const body = Object.fromEntries(checks.flatMap(name => {
        const value = draft[name]?.trim()
        return value ? [[name, value.split('\n')]] : []
      }))
      const response = await fetch(route, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const data = await response.json() as { commands: Partial<Record<Check, string[]>>; message?: string }
      if (!response.ok) throw new Error(data.message ?? 'Schnellaktionen konnten nicht gespeichert werden.')
      setCommands(data.commands)
      setNotice('Schnellaktionen gespeichert.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Schnellaktionen konnten nicht gespeichert werden.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label="Schnellaktionen" className="project-form">
      <h3>Schnellaktionen</h3>
      {error && <p role="alert">{error}</p>}
      {commands && !available && <p>Zum Ausführen ist die isolierte Projektlaufzeit erforderlich.</p>}
      {commands && <div className="session-actions">
        {checks.filter(name => commands[name]).map(name => (
          <button key={name} type="button" className="action" disabled={busy || !available || saving}
            onClick={() => onStart(name)}>{labels[name]} starten</button>
        ))}
      </div>}
      {commands && <details>
        <summary>Schnellaktionen konfigurieren</summary>
        <form className="project-form" onSubmit={event => {
          event.preventDefault()
          if (!saving) void save()
        }}>
          <p>Erste Zeile: Programm, danach je ein Argument pro Zeile. Beispiel: npm, run, build auf drei Zeilen.</p>
          {checks.map(name => <div key={name}>
            <label>
              {labels[name]}
              <textarea rows={3} value={draft[name] ?? ''} disabled={saving}
                onChange={event => setDraft(previous => ({ ...previous, [name]: event.target.value }))} />
            </label>
            {suggestions[name] && !commands[name] && !draft[name]?.trim() && <>
              <p>Vorschlag aus package.json: <code>{suggestions[name].join(' ')}</code></p>
              <button type="button" className="action" disabled={saving}
                onClick={() => setDraft(previous => ({ ...previous, [name]: suggestions[name]?.join('\n') }))}>
                {labels[name]}-Vorschlag übernehmen
              </button>
            </>}
          </div>)}
          <button className="action" disabled={saving}>Schnellaktionen speichern</button>
          {notice && <p role="status">{notice}</p>}
        </form>
      </details>}
    </section>
  )
}

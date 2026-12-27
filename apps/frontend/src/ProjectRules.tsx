import { useEffect, useState } from 'react'

type Rules = { guidance: string; acceptance: string; writableDirectories?: string[] }

export default function ProjectRules({ projectId }: { projectId: string }) {
  const [rules, setRules] = useState<Rules>()
  const [directories, setDirectories] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const route = `/api/projects/${projectId}/rules`

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const result = await response.json() as Rules
        if (!controller.signal.aborted) {
          setRules(result)
          setDirectories(result.writableDirectories?.join('\n') ?? '')
        }
      } catch {
        if (!controller.signal.aborted) setError('Projektregeln konnten nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [route])

  async function save(draft: Rules) {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const response = await fetch(route, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guidance: draft.guidance, acceptance: draft.acceptance,
          writableDirectories: draft.writableDirectories ? directories.split('\n').map(line => line.trim()).filter(Boolean) : undefined }),
      })
      const data = await response.json() as Rules & { message?: string }
      if (!response.ok) throw new Error(data.message ?? 'Projektregeln konnten nicht gespeichert werden.')
      setRules(data)
      setNotice('Projektregeln gespeichert.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Projektregeln konnten nicht gespeichert werden.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="panel">
      <summary>Projektregeln für KI-Agenten</summary>
      {error && <p role="alert">{error}</p>}
      {rules && <form className="project-form" onSubmit={event => {
        event.preventDefault()
        if (!saving) void save(rules)
      }}>
        <label htmlFor="project-guidance">Projektvorgaben</label>
        <textarea id="project-guidance" rows={4} maxLength={4000} value={rules.guidance} disabled={saving}
          onChange={event => setRules({ ...rules, guidance: event.target.value })} />
        <label htmlFor="project-acceptance">Abnahmekriterien</label>
        <textarea id="project-acceptance" rows={4} maxLength={4000} value={rules.acceptance} disabled={saving}
          onChange={event => setRules({ ...rules, acceptance: event.target.value })} />
        <label><input type="checkbox" checked={Boolean(rules.writableDirectories)} disabled={saving}
          onChange={event => setRules({ ...rules, writableDirectories: event.target.checked ? [] : undefined })} />
          Agenten auf Schreibordner beschränken
        </label>
        {rules.writableDirectories && <>
          <label htmlFor="project-write-directories">Vorhandene Ordner im Projektstamm, einer pro Zeile</label>
          <textarea id="project-write-directories" rows={3} value={directories} disabled={saving}
            onChange={event => setDirectories(event.target.value)} />
          <p>Bei leerer Liste ist das Projekt für Agenten schreibgeschützt.</p>
        </>}
        <button className="action" disabled={saving}>Projektregeln speichern</button>
        {notice && <p role="status">{notice}</p>}
      </form>}
    </details>
  )
}

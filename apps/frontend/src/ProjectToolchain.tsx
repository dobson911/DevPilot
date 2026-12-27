import { useEffect, useState } from 'react'

type Profile = 'node24' | 'python311'

export default function ProjectToolchain({ projectId }: { projectId: string }) {
  const [profile, setProfile] = useState<Profile>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const route = `/api/projects/${projectId}/toolchain`

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const data = await response.json() as { profile: Profile }
        if (!controller.signal.aborted) setProfile(data.profile)
      } catch {
        if (!controller.signal.aborted) setError('Das Laufzeitprofil konnte nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [route])

  async function save(next: Profile) {
    setSaving(true)
    setError('')
    try {
      const response = await fetch(route, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: next }) })
      if (!response.ok) throw new Error()
      setProfile(next)
    } catch {
      setError('Das Laufzeitprofil konnte nicht gespeichert werden. Prüfe, ob ein Auftrag läuft.')
    } finally { setSaving(false) }
  }

  return (
    <section className="panel project-form" aria-labelledby="toolchain-heading">
      <h2 id="toolchain-heading">Projektlaufzeit</h2>
      {profile && <>
        <label htmlFor="toolchain-profile">Laufzeitprofil</label>
        <select id="toolchain-profile" value={profile} disabled={saving}
          onChange={event => void save(event.target.value as Profile)}>
          <option value="node24">Node.js 24</option>
          <option value="python311">Python 3.11</option>
        </select>
        <p>{profile === 'node24' ? 'Node-Projekte können lokale npm-Archive aus dem Projekt verwenden.'
          : 'Python-Projekte können Wheels aus dem Projekt in eine virtuelle Umgebung installieren.'}</p>
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

import { useEffect, useState } from 'react'

type Branch = { branch: string; commit: string; pull: { number: number; sha: string } | null;
  checks: { name: string; status: string; conclusion: string | null }[] }

export function GitHubImport({ onImport }: { onImport(id: string): void }) {
  const [repo, setRepo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/github/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repo }),
      })
      const data = await response.json() as { id?: string; message?: string }
      if (!response.ok || !data.id) throw new Error(data.message ?? 'GitHub-Import fehlgeschlagen.')
      onImport(data.id)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'GitHub-Import fehlgeschlagen.')
    } finally { setBusy(false) }
  }

  return <section className="panel" aria-labelledby="github-import-heading">
    <h2 id="github-import-heading">GitHub-Repository importieren</h2>
    <form className="project-form" onSubmit={event => {
      event.preventDefault()
      if (!busy && repo.trim()) void submit()
    }}>
      <label htmlFor="github-import-slug">GitHub-Repository (owner/repository)</label>
      <input id="github-import-slug" maxLength={100} value={repo} onChange={event => setRepo(event.target.value)} />
      <button className="action" disabled={busy || !repo.trim()}>{busy ? 'Wird importiert …' : 'Von GitHub importieren'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </section>
}

export default function ProjectGitHub({ projectId, workspaceId }: { projectId: string; workspaceId?: string }) {
  const [repository, setRepository] = useState<{ slug: string; base: string }>()
  const [writable, setWritable] = useState(false)
  const [branch, setBranch] = useState<Branch>()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const route = `/api/projects/${projectId}/github`

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const data = await response.json() as { repository?: typeof repository; writable: boolean }
        if (controller.signal.aborted) return
        setRepository(data.repository)
        setWritable(data.writable)
        if (!data.repository || !workspaceId) return
        const remote = await fetch(route + '/' + workspaceId, { signal: controller.signal, cache: 'no-store' })
        if (!remote.ok) throw new Error()
        const details = await remote.json() as Branch
        if (!controller.signal.aborted) { setBranch(details); setError('') }
      } catch {
        if (!controller.signal.aborted) setError('GitHub-Status konnte nicht geladen werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [route, workspaceId, refresh])

  async function openPull(commit: string) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(route + '/' + workspaceId, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, commit, confirmed: true }),
      })
      const result = await response.json() as { message?: string }
      if (!response.ok) throw new Error(result.message ?? 'Pull Request konnte nicht erstellt werden.')
      setTitle('')
      setRefresh(value => value + 1)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Pull Request konnte nicht erstellt werden.')
    } finally { setBusy(false) }
  }

  if (!repository) return null
  return <section className="panel project-form" aria-labelledby="github-heading">
    <h2 id="github-heading">GitHub</h2>
    <p>{repository.slug}</p>
    {!workspaceId && <p>Wähle eine Chat-Session mit Git-Worktree, um einen Pull Request zu öffnen.</p>}
    {workspaceId && <button type="button" className="action" disabled={busy}
      onClick={() => setRefresh(value => value + 1)}>GitHub-Status aktualisieren</button>}
    {branch?.pull && <>
      <a href={`https://github.com/${repository.slug}/pull/${branch.pull.number}`} target="_blank" rel="noreferrer">
        Pull Request #{branch.pull.number}
      </a>
      {branch.checks.length > 0 && <ul>
        {branch.checks.map((check, index) => <li key={check.name + index}>{check.name} · {check.conclusion ?? check.status}</li>)}
      </ul>}
    </>}
    {branch && workspaceId && writable && <form className="project-form" onSubmit={event => {
      event.preventDefault()
      if (!busy && title.trim()) void openPull(branch.commit)
    }}>
      <label htmlFor="github-pr-title">Titel des Pull Requests</label>
      <input id="github-pr-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={140} />
      <button className="action" disabled={busy || !title.trim()}>
        {branch.commit.slice(0, 12)} pushen und Entwurfs-PR öffnen
      </button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </section>
}

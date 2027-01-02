import { useEffect, useState } from 'react'

type Branch = { branch: string; commit: string; pendingPush?: boolean; pull: { number: number; sha: string } | null;
  checks: { name: string; status: string; conclusion: string | null }[] }

type RepositoryOption = { id: number; slug: string; defaultBranch: string; private: boolean }
type BranchOption = { name: string; sha: string; protected: boolean }
type Catalog = { repositories: RepositoryOption[]; hasNext: boolean }
type Branches = { id: number; defaultBranch: string; branches: BranchOption[]; hasNext: boolean }

class GitHubRequestError extends Error {
  readonly code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

async function githubJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...init })
  const payload = await response.json() as T & { message?: string; code?: string }
  if (!response.ok) throw new GitHubRequestError(payload.message ?? 'GitHub-Anfrage fehlgeschlagen.', payload.code)
  return payload
}

function readFavorites(): number[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('devpilot.github.favorites') ?? '[]')
    return Array.isArray(saved) ? saved.filter(id => Number.isSafeInteger(id)) : []
  } catch { return [] }
}

export function GitHubImport({ onImport }: { onImport(id: string): void }) {
  const [repo, setRepo] = useState('')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState({ search: '', page: 1 })
  const [catalog, setCatalog] = useState<Catalog>()
  const [catalogError, setCatalogError] = useState(false)
  const [selection, setSelection] = useState<{ repo: RepositoryOption; page: number; chooseBranch?: boolean }>()
  const [branches, setBranches] = useState<Branches>()
  const [branchName, setBranchName] = useState('')
  const [branchError, setBranchError] = useState('')
  const [favorites, setFavorites] = useState(readFavorites)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const branch = branches?.branches.find(item => item.name === branchName)

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ search: query.search, page: String(query.page) })
    void githubJson<Catalog>('/api/github/repositories?' + params, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setCatalog(result) })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true) })
    return () => controller.abort()
  }, [query])

  useEffect(() => {
    if (!selection) return
    const controller = new AbortController()
    const slug = selection.repo.slug.split('/').map(encodeURIComponent).join('/')
    void githubJson<Branches>('/api/github/repositories/' + slug + '/branches?page=' + selection.page,
      { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        if (result.id !== selection.repo.id) throw new GitHubRequestError('Das GitHub-Repository hat sich geändert. Wähle es in der Repositoryliste erneut aus.')
        setBranches(result)
        setBranchName(!selection.chooseBranch && result.branches.some(item => item.name === result.defaultBranch) ? result.defaultBranch : '')
      })
      .catch(error => {
        if (!controller.signal.aborted) setBranchError(error instanceof GitHubRequestError
          ? error.message : 'Branches konnten nicht geladen werden. Prüfe die Verbindung.')
      })
    return () => controller.abort()
  }, [selection])

  function browse(page: number, term = query.search) {
    setCatalog(undefined)
    setCatalogError(false)
    setQuery({ search: term, page })
  }

  function select(next?: typeof selection) {
    setSelection(next)
    setBranches(undefined)
    setBranchName('')
    setBranchError('')
    setError('')
  }

  function favorite(id: number) {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id]
    setFavorites(next)
    try { localStorage.setItem('devpilot.github.favorites', JSON.stringify(next)) } catch { /* Optional storage. */ }
  }

  async function submit() {
    setBusy(true)
    setError('')
    try {
      const result = await githubJson<{ id: string }>('/api/github/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection && branch ? { repo, branch: branch.name, sha: branch.sha, remoteId: selection.repo.id } : { repo }),
      })
      onImport(result.id)
    } catch (error) {
      if (selection && error instanceof GitHubRequestError && error.code === 'GITHUB_STALE_REF') {
        setBranches(undefined)
        setBranchName('')
        setBranchError(error.message)
      } else {
        setError(error instanceof GitHubRequestError ? error.message : 'GitHub-Import fehlgeschlagen. Prüfe die Verbindung und versuche es erneut.')
      }
    } finally { setBusy(false) }
  }

  return <section className="panel" aria-labelledby="github-import-heading">
    <h2 id="github-import-heading">GitHub-Repository importieren</h2>
    <form className="project-form" onSubmit={event => { event.preventDefault(); browse(1, search.trim()) }}>
      <label htmlFor="github-search">Freigegebene Repositories suchen</label>
      <input id="github-search" value={search} maxLength={100} onChange={event => setSearch(event.target.value)} />
      <button className="action">Suchen</button>
    </form>
    {catalogError ? <><p role="alert">Repositoryliste konnte nicht geladen werden.</p>
      <button className="action" onClick={() => browse(query.page)}>Erneut versuchen</button></>
      : !catalog ? <p role="status">GitHub-Repositories werden geladen …</p>
      : !catalog.repositories.length ? <p>Keine freigegebenen Repositories gefunden.</p>
      : <ul className="project-list">{[...catalog.repositories]
        .sort((a, b) => Number(favorites.includes(b.id)) - Number(favorites.includes(a.id)))
        .map(item => <li key={item.id}>
          <button type="button" className="action" disabled={busy}
            onClick={() => { setRepo(item.slug); select({ repo: item, page: 1 }) }}>{item.slug}</button>
          <button type="button" className="action" aria-pressed={favorites.includes(item.id)}
            aria-label={'Favorit: ' + item.slug} onClick={() => favorite(item.id)}>☆</button>
        </li>)}</ul>}
    {query.page > 1 && <button className="action" onClick={() => browse(query.page - 1)}>Vorherige Repositories</button>}
    {catalog?.hasNext && <button className="action" onClick={() => browse(query.page + 1)}>Weitere Repositories</button>}
    <form className="project-form" onSubmit={event => {
      event.preventDefault()
      if (!busy && repo.trim() && (!selection || branch)) void submit()
    }}>
      <label htmlFor="github-import-slug">GitHub-Repository (owner/repository)</label>
      <input id="github-import-slug" maxLength={100} value={repo} disabled={busy}
        onChange={event => { setRepo(event.target.value); select() }} />
      {selection && (branchError ? <><p role="alert">{branchError}</p>
        <button type="button" className="action" onClick={() => select({ ...selection, chooseBranch: true })}>Branches erneut laden</button></>
        : !branches ? <p role="status">Branches werden geladen …</p> : <>
          {!branches.branches.length && !branches.hasNext && selection.page === 1 &&
            <p role="status">Das GitHub-Repository hat keine Branches. Lege zuerst einen Commit auf GitHub an.</p>}
          <label htmlFor="github-branch">Branch (Standard: {branches.defaultBranch})</label>
          <select id="github-branch" value={branchName} disabled={busy} onChange={event => setBranchName(event.target.value)}>
            <option value="">{branches.branches.length ? 'Branch auswählen' : 'Keine Branches verfügbar'}</option>
            {branches.branches.map(item => <option key={item.name} value={item.name}>{item.name}{item.protected ? ' (geschützt)' : ''}</option>)}
          </select>
          {branch && <p>Basis-Commit <code>{branch.sha}</code></p>}
          {selection.page > 1 && <button type="button" className="action"
            onClick={() => select({ ...selection, page: selection.page - 1 })}>Vorherige Branches</button>}
          {branches.hasNext && <button type="button" className="action"
            onClick={() => select({ ...selection, page: selection.page + 1 })}>Weitere Branches</button>}
        </>)}
      <button className="action" disabled={busy || !repo.trim() || Boolean(selection && !branch)}>
        {busy ? 'Wird importiert …' : 'Von GitHub importieren'}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  </section>
}

export default function ProjectGitHub({ projectId, workspaceId, updateKey, draftSuggestion, disabled, visible = true }: { projectId: string; workspaceId?: string; updateKey?: string; draftSuggestion?: { sha: string; title: string }; disabled?: boolean; visible?: boolean }) {
  const [repository, setRepository] = useState<{ slug: string; base: string }>()
  const [writable, setWritable] = useState(false)
  const [branch, setBranch] = useState<Branch>()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [pushed, setPushed] = useState<string>()
  const [reconciled, setReconciled] = useState(false)
  const [confirmation, setConfirmation] = useState<{ action: 'push' | 'draft'; commit: string; branch: string }>()
  const route = `/api/projects/${projectId}/github`

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const data = await response.json() as { repository?: typeof repository; writable: boolean }
        if (controller.signal.aborted) return
        setRepository(data.repository)
        setWritable(false)
        if (!data.repository || !workspaceId) return
        const remote = await fetch(route + '/' + workspaceId, { signal: controller.signal, cache: 'no-store' })
        const details = await remote.json() as Branch & { writable?: boolean; message?: string }
        if (!remote.ok) throw new Error(details.message ?? 'GitHub-Status konnte nicht geladen werden.')
        if (!controller.signal.aborted) {
          setBranch(details)
          setWritable(data.writable && details.writable !== false)
          setError(data.writable && details.writable === false ? 'GitHub-Schreibzugriff fehlt. Prüfe die Berechtigungen.' : '')
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setBranch(undefined)
          setWritable(false)
          setConfirmation(undefined)
          setError(error instanceof Error ? error.message : 'GitHub-Status konnte nicht geladen werden.')
        }
      }
    }

    void read()
    return () => controller.abort()
  }, [route, workspaceId, refresh, updateKey, visible])

  async function publish(action: 'push' | 'draft' | 'reconcile', commit: string) {
    if (disabled || busy || branch?.commit !== commit) return
    setBusy(true)
    setError('')
    setReconciled(false)
    try {
      const response = await fetch(route + '/' + workspaceId, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, branch: branch.branch, ...(action === 'draft' ? { title } : {}), commit, confirmed: true }),
      })
      const result = await response.json() as { message?: string; number?: number; sha?: string; code?: string; published?: boolean }
      if (result.code === 'GITHUB_REPOSITORY_CHANGED' || result.code === 'GITHUB_ACCESS_CHANGED') {
        setBranch(undefined)
        setConfirmation(undefined)
        setWritable(false)
      }
      if (result.code === 'PUSH_RECOVERY_REQUIRED') {
        setConfirmation(undefined)
        setRefresh(value => value + 1)
      }
      if (!response.ok) throw new Error(result.message ?? 'Pull Request konnte nicht erstellt werden.')
      if (action === 'reconcile') {
        setReconciled(true)
        setPushed(result.published && result.sha === commit ? commit : undefined)
      }
      const { number, sha } = result
      if (action === 'push' && sha === commit) setPushed(commit)
      if (typeof number === 'number' && Number.isSafeInteger(number) && number > 0 && sha === commit) {
        setBranch(previous => previous?.commit === commit ? { ...previous, pull: { number, sha } } : previous)
      }
      if (action === 'draft') setTitle('')
      setConfirmation(undefined)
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
    {branch?.pendingPush && workspaceId && writable && <div className="project-form">
      <p role="status">Der Push für <code>{branch.branch}</code> mit Commit <code>{branch.commit}</code> muss mit GitHub abgeglichen werden.</p>
      <button type="button" className="action" disabled={disabled || busy}
        onClick={() => void publish('reconcile', branch.commit)}>Push mit GitHub abgleichen</button>
    </div>}
    {reconciled && !pushed && <p role="status">Der bestätigte Commit steht nicht auf dem Zielbranch. Prüfe den Branch vor einem neuen Push.</p>}
    {branch && !branch.pendingPush && workspaceId && writable && <div className="project-form">
      <p>Zielbranch <code>{branch.branch}</code> ? PR-Basis <code>{repository.base}</code></p>
      <p>Commit <code>{branch.commit}</code></p>
      <button type="button" className="action" disabled={disabled || busy}
        onClick={() => setConfirmation({ action: 'push', commit: branch.commit, branch: branch.branch })}>Push vorbereiten</button>
      {pushed === branch.commit && <p role="status">Push bestätigt.</p>}
      <label htmlFor="github-pr-title">Titel des Pull Requests</label>
      <input id="github-pr-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={140} />
      {!title && draftSuggestion && draftSuggestion.sha === branch.commit && <button type="button" className="action" disabled={disabled || busy}
        onClick={() => setTitle(draftSuggestion.title)}>PR-Titelvorschlag einsetzen</button>}
      <button type="button" className="action" disabled={disabled || busy || !title.trim()}
        onClick={() => setConfirmation({ action: 'draft', commit: branch.commit, branch: branch.branch })}>Entwurfs-PR vorbereiten</button>
      {confirmation && <section aria-label="GitHub-Bestätigung">
        <p>{repository.slug} · {confirmation.branch} · <code>{confirmation.commit}</code></p>
        <button type="button" className="action" disabled={disabled || busy || confirmation.commit !== branch.commit ||
          confirmation.branch !== branch.branch || (confirmation.action === 'draft' && !title.trim())}
          onClick={() => void publish(confirmation.action, confirmation.commit)}>
          {confirmation.action === 'push' ? 'Push bestätigen' : 'Entwurfs-PR bestätigen'}
        </button>
        <button type="button" className="action" disabled={busy} onClick={() => setConfirmation(undefined)}>Abbrechen</button>
      </section>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}

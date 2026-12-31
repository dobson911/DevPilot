import { useEffect, useState } from 'react'

type Issue = { number: number; title: string; body: string; state: 'open' | 'closed'; labels: string[] }
type RunPreview = { key: string; fingerprint: string; repository: string; issue: number; title: string; body: string; base: string; branch: string }
type Comment = { id: number; body: string; author: string; createdAt: string }
type Listing = { available: boolean; writable: boolean; issues: Issue[]; hasNext: boolean }
type Action = { action: 'create' | 'edit' | 'close' | 'reopen' | 'comment' | 'labels';
  number?: number; title?: string; body?: string; labels?: string[] }

class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init })
  const data = await response.json() as T & { message?: string }
  if (!response.ok) throw new ApiError(response.status, data.message ?? 'GitHub-Anfrage fehlgeschlagen.')
  return data
}

type Page<T> = { data?: T; error?: string }
function usePage<T>(path: string | undefined, revision: number) {
  const [result, setResult] = useState<{ path: string; revision: number; result: Page<T> }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    void api<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ path, revision, result: { data } })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ path, revision, result: { error: error instanceof Error ? error.message : 'Laden fehlgeschlagen.' } })
    })
    return () => controller.abort()
  }, [path, revision])
  return result && result.path === path && result.revision === revision ? result.result : {}
}

export default function ProjectIssues({ projectId, visible, dirty }: { projectId: string; visible: boolean; dirty: boolean }) {
  const route = '/api/projects/' + encodeURIComponent(projectId) + '/github/issues'
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState('open')
  const [selected, setSelected] = useState<number>()
  const [commentPage, setCommentPage] = useState(1)
  const [labelPage, setLabelPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<'create' | 'edit'>()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [comment, setComment] = useState('')
  const [labels, setLabels] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [runPreview, setRunPreview] = useState<RunPreview>()
  const [preparingRun, setPreparingRun] = useState(false)
  const [pending, setPending] = useState<{ key: string; action: Action }>()
  const listing = usePage<Listing>(visible ? route + '?state=' + filter + '&page=' + page : undefined, revision)
  const details = usePage<Issue>(visible && selected ? route + '/' + selected : undefined, revision)
  const comments = usePage<{ comments: Comment[]; hasNext: boolean }>(
    visible && selected ? route + '/' + selected + '/comments?page=' + commentPage : undefined, revision)
  const labelOptions = usePage<{ labels: string[]; hasNext: boolean }>(
    selected && listing.data?.writable ? route + '/labels?page=' + labelPage : undefined, revision)
  const issue = details.data
  const writable = Boolean(listing.data?.writable)
  const chosenLabels = labels ?? issue?.labels ?? []

  function showIssue(number?: number) {
    if (preparingRun) return
    setRunPreview(undefined)
    setSelected(number)
    setCommentPage(1)
    setLabelPage(1)
    setLabels(undefined)
    setEditing(undefined)
    setComment('')
  }

  async function prepareRun(issueNumber: number) {
    setPreparingRun(true)
    setError('')
    try {
      setRunPreview(await api<RunPreview>(route + '/' + issueNumber + '/run-preview'))
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Vorschau konnte nicht geladen werden.')
    } finally { setPreparingRun(false) }
  }

  async function confirmRun(preview: RunPreview) {
    if (dirty || preparingRun) return
    setPreparingRun(true)
    setError('')
    const { issue, key, base, fingerprint } = preview
    try {
      const result = await api<{ runId: string; conversationId: string }>(route + '/' + issue + '/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, base, fingerprint, confirmed: true }),
      })
      setRunPreview(undefined)
      window.location.hash = '/projekte/' + projectId + '/laeufe/' + result.runId + '?session=' + result.conversationId
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Codex-Auftrag konnte nicht gestartet werden.')
    } finally { setPreparingRun(false) }
  }

  async function send(operation?: Action) {
    if (busy) return
    let job = pending
    if (operation) {
      if (job || !window.confirm('GitHub-Aktion für dieses Projekt bestätigen?')) return
      job = { key: crypto.randomUUID(), action: operation }
      setPending(job)
    }
    if (!job) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await api<{ number: number }>(route + '/actions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...job.action, key: job.key, confirmed: true }),
      })
      setPending(undefined)
      showIssue(result.number)
      setNotice('GitHub-Aktion bestätigt.')
      setRevision(value => value + 1)
    } catch (error) {
      if (error instanceof ApiError && error.status < 500 && error.status !== 409) setPending(undefined)
      setError(error instanceof Error ? error.message : 'Das Ergebnis ist unklar.')
    } finally { setBusy(false) }
  }

  function edit(mode: 'create' | 'edit') {
    setEditing(mode)
    setTitle(mode === 'edit' ? issue?.title ?? '' : '')
    setBody(mode === 'edit' ? issue?.body ?? '' : '')
  }

  const locked = busy || Boolean(pending)
  return <section className="panel project-form" aria-labelledby="github-issues-heading">
    <h2 id="github-issues-heading">GitHub-Issues</h2>
    {!listing.data && !listing.error && <p role="status">Issues werden geladen …</p>}
    {listing.error && <p role="alert">{listing.error}</p>}
    {listing.data?.available === false && <p>Dieses Projekt ist keinem GitHub-Repository zugeordnet.</p>}
    {(listing.error || listing.data?.available) && <button className="action" disabled={busy}
      onClick={() => setRevision(value => value + 1)}>Issues aktualisieren</button>}
    {listing.data?.available && <>
      {!writable && <p>Nur Lesen. Für Änderungen brauchst du einen verifizierten Import und GitHub-Schreibrechte.</p>}
      <label htmlFor="issue-filter">Issue-Status</label>
      <select id="issue-filter" value={filter} onChange={event => { setFilter(event.target.value); setPage(1); showIssue() }}>
        <option value="open">Offen</option><option value="closed">Geschlossen</option><option value="all">Alle</option>
      </select>
      {writable && <button className="action" disabled={locked} onClick={() => edit('create')}>Neues Issue</button>}
      {listing.data.issues.length ? <ul className="project-list">
        {listing.data.issues.map(item => <li key={item.number}>
          <button type="button" className="action" aria-pressed={selected === item.number}
            onClick={() => showIssue(item.number)}>#{item.number} · {item.title}</button>
        </li>)}
      </ul> : <p>Keine Issues auf dieser Seite.</p>}
      {page > 1 && <button className="action" onClick={() => setPage(value => value - 1)}>Vorherige Issues</button>}
      {listing.data.hasNext && <button className="action" onClick={() => setPage(value => value + 1)}>Weitere Issues</button>}
    </>}
    {editing && writable && <form className="project-form" onSubmit={event => {
      event.preventDefault()
      if (title.trim()) void send({ action: editing, number: editing === 'edit' ? issue?.number : undefined, title, body })
    }}>
      <label htmlFor="issue-title">Issue-Titel</label>
      <input id="issue-title" value={title} required maxLength={256} onChange={event => setTitle(event.target.value)} />
      <label htmlFor="issue-body">Beschreibung</label>
      <textarea id="issue-body" value={body} maxLength={12000} onChange={event => setBody(event.target.value)} />
      <button className="action" disabled={locked || !title.trim()}>{editing === 'create' ? 'Issue auf GitHub erstellen' : 'Issue auf GitHub speichern'}</button>
      <button type="button" className="action" disabled={busy} onClick={() => setEditing(undefined)}>Abbrechen</button>
    </form>}
    {selected && !issue && !details.error && <p role="status">Issue wird geladen …</p>}
    {details.error && <p role="alert">{details.error}</p>}
    {issue && <section className="project-form" aria-label="Issue-Details">
      <h3>#{issue.number} · {issue.title}</h3>
      <p>{issue.state === 'open' ? 'Offen' : 'Geschlossen'}</p>
      {issue.body && <p className="issue-text">{issue.body}</p>}
      {issue.state === 'open' && <button className="action" disabled={preparingRun}
        onClick={() => { void prepareRun(issue.number) }}>Codex-Auftrag ansehen</button>}
      {runPreview && <section className="issue-run-preview" aria-label="Codex-Auftrag">
        <h4>Isolierter Codex-Auftrag</h4>
        <p>{runPreview.repository} #{runPreview.issue} · {runPreview.title}</p>
        <p>Basis <code>{runPreview.base}</code></p>
        <p>Lokaler Branch <code>{runPreview.branch}</code></p>
        {runPreview.body && <pre className="text-preview">{runPreview.body}</pre>}
        {dirty && <p>Speichere oder verwirf deine Dateientwürfe vor dem Start.</p>}
        <button className="action" disabled={preparingRun || dirty}
          onClick={() => { void confirmRun(runPreview) }}>Lokalen Schreibauftrag bestätigen</button>
        <button className="action" disabled={preparingRun}
          onClick={() => setRunPreview(undefined)}>Abbrechen</button>
      </section>}
      {issue.labels.length > 0 && <p>Labels · {issue.labels.join(', ')}</p>}
      {writable && <>
        <button className="action" disabled={locked} onClick={() => edit('edit')}>Issue bearbeiten</button>
        <button className="action" disabled={locked} onClick={() => void send({
          action: issue.state === 'open' ? 'close' : 'reopen', number: issue.number,
        })}>{issue.state === 'open' ? 'Issue schließen' : 'Issue wieder öffnen'}</button>
        <details><summary>Labels bearbeiten</summary>
          {labelOptions.error && <p role="alert">{labelOptions.error}</p>}
          {[...new Set([...chosenLabels, ...(labelOptions.data?.labels ?? [])])].map(label => <label key={label}>
            <input type="checkbox" checked={chosenLabels.includes(label)} disabled={locked} onChange={event =>
              setLabels(event.target.checked ? [...chosenLabels, label] : chosenLabels.filter(item => item !== label))} /> {label}
          </label>)}
          {labelPage > 1 && <button className="action" onClick={() => setLabelPage(value => value - 1)}>Vorherige Labels</button>}
          {labelOptions.data?.hasNext && <button className="action" onClick={() => setLabelPage(value => value + 1)}>Weitere Labels</button>}
          <button className="action" disabled={locked || !labels} onClick={() => void send({
            action: 'labels', number: issue.number, labels: chosenLabels,
          })}>Labels auf GitHub speichern</button>
        </details>
      </>}
      <h4>Kommentare</h4>
      {comments.error && <p role="alert">{comments.error}</p>}
      {comments.data?.comments.map(item => <article key={item.id}>
        <strong>{item.author}</strong> <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString('de-DE')}</time>
        <p className="issue-text">{item.body}</p>
      </article>)}
      {comments.data?.comments.length === 0 && <p>Keine Kommentare.</p>}
      {commentPage > 1 && <button className="action" onClick={() => setCommentPage(value => value - 1)}>Vorherige Kommentare</button>}
      {comments.data?.hasNext && <button className="action" onClick={() => setCommentPage(value => value + 1)}>Weitere Kommentare</button>}
      {writable && <form className="project-form" onSubmit={event => {
        event.preventDefault()
        if (comment.trim()) void send({ action: 'comment', number: issue.number, body: comment })
      }}>
        <label htmlFor="issue-comment">Kommentar</label>
        <textarea id="issue-comment" value={comment} maxLength={12000} onChange={event => setComment(event.target.value)} />
        <button className="action" disabled={locked || !comment.trim()}>Kommentar auf GitHub senden</button>
      </form>}
    </section>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {pending && !busy && <button className="action" onClick={() => void send()}>Ergebnis auf GitHub prüfen</button>}
  </section>
}

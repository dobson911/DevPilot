import { lazy, Suspense } from 'react'
import { useEffect, useState } from 'react'

const CodeEditor = lazy(() => import('./CodeEditor'))

type Entry = { name: string; kind: 'directory' | 'file' }
type DirectoryContents = { entries: Entry[]; truncated: boolean }
type Result<T> = { kind: 'loading' } | { kind: 'ready'; value: T } | { kind: 'error'; message: string }
type FileSelection = { path: string; name: string }

function useProjectFile<T>(projectId: string, endpoint: 'files' | 'file', path: string) {
  const [result, setResult] = useState<Result<T>>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const query = new URLSearchParams({ path })
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/${endpoint}?${query}`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok) {
          const error = await response.json() as { message?: string }
          throw new Error(error.message || 'Die Projektdaten konnten nicht geladen werden.')
        }
        const value = await response.json() as T
        if (!controller.signal.aborted) setResult({ kind: 'ready', value })
      } catch (error) {
        if (controller.signal.aborted) return
        setResult({
          kind: 'error',
          message: error instanceof Error && error.name === 'Error'
            ? error.message
            : 'Die Projektdaten konnten nicht geladen werden.',
        })
      }
    }

    void load()
    return () => controller.abort()
  }, [projectId, endpoint, path, attempt])

  function retry() {
    setResult({ kind: 'loading' })
    setAttempt(previous => previous + 1)
  }

  return { result, retry }
}

type DirectoryProps = {
  projectId: string
  path: string
  selectedPath: string | undefined
  onSelect: (file: FileSelection) => void
}

function Directory({ projectId, path, selectedPath, onSelect }: DirectoryProps) {
  const { result, retry } = useProjectFile<DirectoryContents>(projectId, 'files', path)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())

  function toggle(path: string) {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  if (result.kind === 'loading') return <p role="status">Verzeichnis wird geladen …</p>
  if (result.kind === 'error') return (
    <div>
      <p role="alert">{result.message}</p>
      <button className="action" type="button" onClick={retry}>Erneut versuchen</button>
    </div>
  )
  if (result.value.entries.length === 0) return <p>Dieses Verzeichnis ist leer.</p>

  return (
    <>
      {result.value.truncated && <p>Die Ansicht ist auf 1.000 Einträge begrenzt.</p>}
      <ul className="file-tree">
        {result.value.entries.map(entry => {
          const entryPath = path ? `${path}/${entry.name}` : entry.name
          const isDirectory = entry.kind === 'directory'
          return (
            <li key={entryPath}>
              <button type="button" className="file-entry"
                aria-expanded={isDirectory ? expanded.has(entryPath) : undefined}
                aria-pressed={isDirectory ? undefined : selectedPath === entryPath}
                onClick={() => isDirectory ? toggle(entryPath) : onSelect({ path: entryPath, name: entry.name })}>
                <span aria-hidden="true">{isDirectory ? (expanded.has(entryPath) ? '▾' : '▸') : '·'}</span>
                {entry.name}
              </button>
              {isDirectory && expanded.has(entryPath) && (
                <Directory projectId={projectId} path={entryPath} selectedPath={selectedPath} onSelect={onSelect} />
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

type TextDocument = { text: string; version: string }

function TextEditor({
  projectId, file, initial, reload,
}: { projectId: string; file: FileSelection; initial: TextDocument; reload(): void }) {
  const [document, setDocument] = useState(initial)
  const [draft, setDraft] = useState(initial.text)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [failed, setFailed] = useState(false)
  const [comparison, setComparison] = useState<TextDocument>()

  async function save() {
    if (saving || conflict || draft === document.text) return
    setSaving(true)
    setMessage('')
    setFailed(false)

    try {
      const usesCrLf = document.text.includes('\r\n') && !document.text.replaceAll('\r\n', '').includes('\n')
      const text = usesCrLf ? draft.replace(/\r?\n/g, '\r\n') : draft
      const query = new URLSearchParams({ path: file.path })
      const response = await fetch(`/api/projects/${projectId}/file?${query}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, version: document.version }),
      })
      const result = await response.json()
      if (!response.ok) {
        const changed = response.status === 409 && result.code === 'FILE_CHANGED'
        setConflict(changed)
        if (changed) {
          const latest = await fetch(`/api/projects/${projectId}/file?${query}`, { cache: 'no-store' })
          if (latest.ok) setComparison(await latest.json() as TextDocument)
        }
        setFailed(true)
        setMessage(result.message ?? 'Die Datei konnte nicht gespeichert werden.')
        return
      }
      setDocument(result as TextDocument)
      setDraft(result.text)
      setEditing(false)
      setMessage('Datei gespeichert.')
    } catch {
      setFailed(true)
      setMessage('Speichern konnte nicht bestätigt werden. Prüfe den Dateistand vor einem erneuten Versuch.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {message && <p role={failed ? 'alert' : 'status'}>{message}</p>}
      {comparison && <details>
        <summary>Entwurf mit aktueller Datei vergleichen</summary>
        <h4>Aktuelle Datei</h4>
        <pre className="text-preview">{comparison.text}</pre>
        <h4>Dein Entwurf</h4>
        <pre className="text-preview">{draft}</pre>
      </details>}
      {editing ? (
        <form className="project-form" onSubmit={event => {
          event.preventDefault()
          void save()
        }}>
          <Suspense fallback={<p role="status">Editor wird geladen …</p>}>
            <CodeEditor initial={draft} disabled={saving} onChange={setDraft} />
          </Suspense>
          <div className="editor-actions">
            <button type="submit" className="action" disabled={saving || conflict || draft === document.text}>Speichern</button>
            {conflict ? <button type="button" className="action" onClick={reload}>Entwurf verwerfen und neu laden</button>
              : <button type="button" className="action" disabled={saving} onClick={() => {
                setDraft(document.text)
                setMessage('')
                setEditing(false)
              }}>Abbrechen</button>}
          </div>
        </form>
      ) : (
        <>
          {document.text ? <pre className="text-preview" tabIndex={0}><code>{document.text}</code></pre>
            : <p>Diese Datei ist leer.</p>}
          <button type="button" className="action" onClick={() => {
            setMessage('')
            setEditing(true)
          }}>Datei bearbeiten</button>
        </>
      )}
    </>
  )
}

function TextPreview({ projectId, file }: { projectId: string; file: FileSelection }) {
  const { result, retry } = useProjectFile<TextDocument>(projectId, 'file', file.path)

  return (
    <>
      <h3>{file.name}</h3>
      {result.kind === 'loading' && <p role="status">Datei wird geladen …</p>}
      {result.kind === 'error' && (
        <>
          <p role="alert">{result.message}</p>
          <button type="button" className="action" onClick={retry}>Erneut versuchen</button>
        </>
      )}
      {result.kind === 'ready' && (
        <TextEditor projectId={projectId} file={file} initial={result.value} reload={retry} />
      )}
    </>
  )
}

export default function ProjectFiles({ projectId }: { projectId: string }) {
  const [selected, setSelected] = useState<FileSelection>()
  const [openFiles, setOpenFiles] = useState<FileSelection[]>([])

  function openFile(file: FileSelection) {
    setOpenFiles(previous => previous.some(entry => entry.path === file.path) ? previous : [...previous, file])
    setSelected(file)
  }

  return (
    <div className="project-files">
      <section className="panel" aria-labelledby="file-tree-heading">
        <h2 id="file-tree-heading">Projektdateien</h2>
        <Directory projectId={projectId} path="" selectedPath={selected?.path} onSelect={openFile} />
      </section>
      <section className="panel" aria-labelledby="file-preview-heading">
        <h2 id="file-preview-heading">Textvorschau</h2>
        {openFiles.length > 0 && <nav aria-label="Offene Dateien" className="editor-actions">
          {openFiles.map(file => <button key={file.path} className="action" type="button"
            aria-pressed={selected?.path === file.path} title={file.path} onClick={() => setSelected(file)}>
            {file.path}
          </button>)}
        </nav>}
        {selected ? openFiles.map(file => <div key={file.path} hidden={file.path !== selected.path}>
          <TextPreview file={file} projectId={projectId} />
        </div>)
          : <p>Wähle eine Textdatei aus.</p>}
      </section>
    </div>
  )
}

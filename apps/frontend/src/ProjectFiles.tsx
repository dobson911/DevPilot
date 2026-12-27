import { useEffect, useState } from 'react'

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

function TextPreview({ projectId, file }: { projectId: string; file: FileSelection }) {
  const { result, retry } = useProjectFile<{ text: string }>(projectId, 'file', file.path)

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
        result.value.text ? <pre className="text-preview" tabIndex={0}><code>{result.value.text}</code></pre>
          : <p>Diese Datei ist leer.</p>
      )}
    </>
  )
}

export default function ProjectFiles({ projectId }: { projectId: string }) {
  const [selected, setSelected] = useState<FileSelection>()

  return (
    <div className="project-files">
      <section className="panel" aria-labelledby="file-tree-heading">
        <h2 id="file-tree-heading">Projektdateien</h2>
        <Directory projectId={projectId} path="" selectedPath={selected?.path} onSelect={setSelected} />
      </section>
      <section className="panel" aria-labelledby="file-preview-heading">
        <h2 id="file-preview-heading">Textvorschau</h2>
        {selected ? <TextPreview key={selected.path} file={selected} projectId={projectId} />
          : <p>Wähle eine Textdatei aus.</p>}
      </section>
    </div>
  )
}

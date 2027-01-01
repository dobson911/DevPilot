import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import ProjectFiles from './ProjectFiles'
import ProjectToolchain from './ProjectToolchain'
import ProjectRules from './ProjectRules'
import ProjectRuns from './ProjectRuns'
import ProjectDeployment from './ProjectDeployment'
import ProjectPreview from './ProjectPreview'
import ProjectTerminal from './ProjectTerminal'
import ProjectGitHub, { GitHubImport } from './ProjectGitHub'
import ProjectGit from './ProjectGit'
import ProjectIssues from './ProjectIssues'
import { projectTabs, projectTools, projectLink, type ProjectTab } from './project-navigation'

type Project = { id: string; name: string; createdAt: string; repository?: { slug: string; base: string; baseSha?: string } }
type LoadState = { kind: 'loading' | 'error' | 'missing' } | { kind: 'ready'; projects: Project[] }

function projectDate(project: Project) {
  return <time dateTime={project.createdAt}>{new Date(project.createdAt).toLocaleString('de-DE')}</time>
}

export default function Projects({ projectId, runId, sessionId, tab, onDirtyChange, setupCodex }: {
  projectId: string | null; runId?: string; sessionId?: string; setupCodex?: boolean; tab: ProjectTab; onDirtyChange(dirty: boolean): void
}) {
  const [workspaceId, setWorkspaceId] = useState<string>()
  const workingProject = workspaceId ?? projectId
  const [codeContext, setCodeContext] = useState<{ workspace: string | null; text: string }>()
  const [dirtyPaths, setDirtyPaths] = useState<Set<string>>(() => new Set())
  const hasDrafts = dirtyPaths.size > 0
  useEffect(() => {
    onDirtyChange(hasDrafts)
    return () => onDirtyChange(false)
  }, [hasDrafts, onDirtyChange])
  const onDirty = useCallback((path: string, dirty: boolean) => {
    setDirtyPaths(previous => {
      const next = new Set(previous)
      if (dirty) next.add(path)
      else next.delete(path)
      return next
    })
  }, [])
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [name, setName] = useState(setupCodex ? 'DevPilot Abo-Test' : '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    async function readProjects() {
      try {
        const route = projectId ? `/api/projects/${encodeURIComponent(projectId)}` : '/api/projects'
        const response = await fetch(route, { signal: controller.signal, cache: 'no-store' })
        if (response.status === 404 && projectId) {
          if (!controller.signal.aborted) setLoad({ kind: 'missing' })
          return
        }
        if (!response.ok) throw new Error('Project request failed')
        const result = await response.json() as Project | Project[]
        if (!controller.signal.aborted) {
          setLoad({ kind: 'ready', projects: Array.isArray(result) ? result : [result] })
        }
      } catch {
        if (!controller.signal.aborted) setLoad({ kind: 'error' })
      }
    }

    void readProjects()
    return () => controller.abort()
  }, [projectId, attempt])

  useEffect(() => () => pending.current?.abort(), [])

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const trimmed = name.trim()
    if (!trimmed) {
      setSaveError('Gib einen Projektnamen ein.')
      return
    }

    const controller = new AbortController()
    pending.current = controller
    setSaving(true)
    setSaveError('')
    try {
      const response = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error('Project creation failed')
      const project = await response.json() as Project
      if (!controller.signal.aborted) window.location.hash = `/projekte/${project.id}` + (setupCodex ? '?setup=codex' : '')
    } catch {
      if (!controller.signal.aborted) setSaveError('Das Ergebnis konnte nicht bestätigt werden. Prüfe die Projektliste, bevor du es erneut versuchst.')
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return (
    <div className="project-view">
      {!projectId && !setupCodex && <GitHubImport onImport={id => { window.location.hash = '#/projekte/' + id }} />}
      {projectId ? <a className="action" href="#/projekte">← Alle Projekte</a> : (
        <section className="panel" aria-labelledby="create-heading">
          <h2 id="create-heading">{setupCodex ? 'Lokales Codex-Testprojekt' : 'Neues Projekt'}</h2>
          {setupCodex && <p>Lege ein separates Projekt für den Abo-Test an. Der Test benötigt kein GitHub-Repository.</p>}
          <form className="project-form" onSubmit={createProject}>
            <label htmlFor="project-name">Projektname</label>
            <input id="project-name" name="name" required maxLength={100}
              value={name} onChange={(event) => setName(event.target.value)} />
            <button type="submit" className="action" disabled={saving}>
              {saving ? 'Wird angelegt …' : 'Projekt anlegen'}
            </button>
            {saveError && <p role="alert">{saveError}</p>}
          </form>
        </section>
      )}
      <section className="panel" aria-labelledby="project-list-heading">
        <h2 id="project-list-heading">{projectId ? 'Projektdetails' : 'Alle Projekte'}</h2>
        {load.kind === 'loading' && <p role="status">Projektdaten werden geladen …</p>}
        {load.kind === 'missing' && <p role="status">Dieses Projekt wurde nicht gefunden.</p>}
        {load.kind === 'error' && (
          <>
            <p role="alert">Projektdaten konnten nicht geladen werden.</p>
            <button className="action" onClick={() => {
              setLoad({ kind: 'loading' })
              setAttempt((previous) => previous + 1)
            }}>Erneut versuchen</button>
          </>
        )}
        {load.kind === 'ready' && (
          projectId ? load.projects.map(project => (
            <div key={project.id} className="project-detail">
              <h3>{project.name}</h3>
              <p>Angelegt am {projectDate(project)}</p>
              {project.repository && <p>{project.repository.slug} · Basisbranch <strong>{project.repository.base}</strong>
                {project.repository.baseSha && <> · <code>{project.repository.baseSha.slice(0, 12)}</code></>}
              </p>}
            </div>
          )) : load.projects.length === 0 ? <p>Es gibt noch keine Projekte.</p> : (
            <ul className="project-list">
              {load.projects.map(project => (
                <li key={project.id}>
                  <a href={`#/projekte/${project.id}`}>
                    <strong>{project.name}</strong>
                    {projectDate(project)}
                  </a>
                </li>
              ))}
            </ul>
          )
        )}
      </section>
      {projectId && load.kind === 'ready' && (
        <>
          <nav className="project-tabs" aria-label="Projektbereiche">
            {projectTabs.map(({ id, label }) => <a key={id} href={projectLink(projectId, id, sessionId)}
              aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
          </nav>
          <details className="project-tools">
            <summary>Projektwerkzeuge</summary>
            <nav className="project-tabs" aria-label="Projektwerkzeuge">
              {projectTools.map(({ id, label }) => <a key={id} href={projectLink(projectId, id, sessionId)}
                aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
            </nav>
          </details>
          <div hidden={tab !== 'arbeit'}>
            <ProjectRuns key={runId ?? sessionId ?? projectId} projectId={projectId} visible={tab === 'arbeit'} setupCodex={setupCodex}
              initialRunId={runId} initialSessionId={sessionId} onWorkspace={setWorkspaceId} dirty={dirtyPaths.size > 0}
              codeContext={codeContext?.workspace === workingProject ? codeContext?.text : undefined}
              clearContext={() => setCodeContext(undefined)} />
          </div>
          <div hidden={tab !== 'dateien'}><ProjectFiles key={workingProject} projectId={workingProject ?? projectId}
            onDirty={onDirty} onContext={text => { setCodeContext({ workspace: workingProject, text }); window.location.hash = projectLink(projectId, 'arbeit', sessionId) }} /></div>
          <div hidden={tab !== 'issues'}><ProjectIssues projectId={projectId} visible={tab === 'issues'} dirty={dirtyPaths.size > 0} /></div>
          {tab === 'git' && <>
            <ProjectGit key={'git:' + (workingProject)} projectId={workingProject ?? projectId} />
            <ProjectGitHub key={'github:' + (workspaceId ?? projectId)} projectId={projectId} workspaceId={workspaceId} />
          </>}
          {tab === 'profile' && <ProjectToolchain projectId={projectId} />}
          {tab === 'regeln' && <ProjectRules projectId={projectId} />}
          {tab === 'deployment' && <ProjectDeployment projectId={projectId} />}
          {tab === 'vorschau' && <ProjectPreview key={'preview:' + (workingProject)} projectId={workingProject ?? projectId} />}
          {tab === 'terminal' && <ProjectTerminal key={'terminal:' + (workingProject)} projectId={workingProject ?? projectId} />}
        </>
      )}
    </div>
  )
}

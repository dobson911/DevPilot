import { useEffect, useState } from 'react'
import { projectLink } from './project-navigation'

type Session = { id: string; projectId: string; title: string; archivedAt: string | null }
type Directory = { sessions: Session[]; names: Map<string, string> }

export default function Sessions() {
  const [directory, setDirectory] = useState<Directory>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      try {
        const [sessions, projects] = await Promise.all(['/api/conversations', '/api/projects']
          .map(path => fetch(path, { signal: controller.signal, cache: 'no-store' })))
        if (!sessions.ok || !projects.ok) throw new Error()
        const data = await sessions.json() as { sessions: Session[] }
        const list = await projects.json() as { id: string; name: string }[]
        if (!controller.signal.aborted) setDirectory({ sessions: data.sessions, names: new Map(list.map(p => [p.id, p.name])) })
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      }
    }
    void read()
    return () => controller.abort()
  }, [attempt])

  return <section className="panel" aria-label="Projekt-Sessions">
    {failed ? <>
      <p role="alert">Sessions konnten nicht geladen werden.</p>
      <button className="action" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>Erneut versuchen</button>
    </> : !directory ? <p role="status">Sessions werden geladen …</p> :
      directory.sessions.length === 0 ? <p>Noch keine Sessions vorhanden.</p> :
      <ul className="project-list">{directory.sessions.map(session => <li key={session.id}>
        <a href={projectLink(session.projectId, 'arbeit', session.id)}>
          {directory.names.get(session.projectId) ?? 'Projekt'} · {session.title}
          {session.archivedAt && <span>Archiviert</span>}
        </a>
      </li>)}</ul>}
  </section>
}

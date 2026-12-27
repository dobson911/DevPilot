import { useEffect, useState } from 'react'
import { runStatusLabels } from './runStatusLabels'

type Activity = { id: string; projectId: string; conversationId: string | null; status: string; createdAt: string; title: string }

export default function RecentRuns() {
  const [runs, setRuns] = useState<Activity[]>()
  const [projects, setProjects] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined

    async function refresh() {
      try {
        const [activity, projectList] = await Promise.all(['/api/runs', '/api/projects'].map(url =>
          fetch(url, { signal: controller.signal, cache: 'no-store' })))
        if (!activity.ok || !projectList.ok) throw new Error()
        const listing = await activity.json() as { runs: Activity[] }
        const names = await projectList.json() as { id: string; name: string }[]
        if (controller.signal.aborted) return
        setRuns(listing.runs)
        setProjects(Object.fromEntries(names.map(project => [project.id, project.name])))
        setFailed(false)
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 15000)
      }
    }

    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [attempt])

  return (
    <section className="panel" aria-labelledby="activity-heading">
      <h2 id="activity-heading">Projektläufe</h2>
      {failed && <>
        <p role="alert">Projektläufe konnten nicht aktualisiert werden.</p>
        <button type="button" className="action" onClick={() => setAttempt(value => value + 1)}>Erneut versuchen</button>
      </>}
      {!runs && !failed && <p role="status">Projektläufe werden geladen …</p>}
      {runs?.length === 0 && !failed && <p>Es gibt noch keine Projektläufe.</p>}
      {runs && runs.length > 0 && <ul className="chat-messages">
        {runs.map(run => <li key={run.id}>
          <a href={`#/projekte/${run.projectId}/laeufe/${run.id}${run.conversationId ? '?session=' + run.conversationId : ''}`}>
            {projects[run.projectId] ?? 'Projekt'} · {run.title}
          </a>
          <p>{runStatusLabels[run.status] ?? run.status} · <time dateTime={run.createdAt}>
            {new Date(run.createdAt).toLocaleString('de-DE')}
          </time></p>
        </li>)}
      </ul>}
    </section>
  )
}

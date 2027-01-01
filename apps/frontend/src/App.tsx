import { useEffect, useState } from 'react'
import AppUpdates from './AppUpdates'
import SystemStatus from './SystemStatus'
import ProjectNotifications from './ProjectNotifications'
import ConnectionDiagnostics from './ConnectionDiagnostics'
import BackupStatus from './BackupStatus'
import ProviderSettings from './ProviderSettings'
import Projects from './Projects'
import RecentRuns from './RecentRuns'
import Sessions from './Sessions'
import { projectTab } from './project-navigation'
import './App.css'

const pages = [
  { path: '#/', title: 'Start', icon: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z' },
  { path: '#/projekte', title: 'Projekte', icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' },
  { path: '#/sessions', title: 'Sessions', icon: 'M4 5h16v11H9l-5 4z M8 9h8 M8 12h6' },
  { path: '#/einstellungen', title: 'Einstellungen', icon: 'M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-6 0v6' },
] as const

function currentPage() {
  const [hash, query] = window.location.hash.split('?', 2)
  const detail = /^#\/projekte\/([a-zA-Z0-9-]+)(?:\/laeufe\/([a-zA-Z0-9-]+))?$/.exec(hash)
  const page = pages.find(({ path }) => path === (detail ? '#/projekte' : hash)) ?? pages[0]
  const params = new URLSearchParams(query)
  return { ...page, projectId: detail?.[1] ?? null, runId: detail?.[2],
    setupCodex: params.get('setup') === 'codex' && !detail?.[2],
    sessionId: params.get('session') ?? undefined, tab: detail?.[2] ? 'arbeit' as const : projectTab(params.get('tab')) }
}

function Dashboard() {
  return (
    <div className="dashboard">
      <section className="panel projects-panel" aria-labelledby="projects-heading">
        <h2 id="projects-heading">Projektübersicht</h2>
        <p>Öffne ein bestehendes Projekt oder lege ein neues an.</p>
        <a className="action" href="#/projekte">Zu den Projekten <span aria-hidden="true">→</span></a>
      </section>
      <RecentRuns />
      <SystemStatus />
    </div>
  )
}

function App() {
  const [page, setPage] = useState(currentPage)
  const [dirty, setDirty] = useState(false)

  useEffect(() => {
    function onNavigate() {
      setPage(currentPage())
      document.getElementById('main-content')?.focus()
      window.scrollTo(0, 0)
    }

    window.addEventListener('hashchange', onNavigate)
    return () => window.removeEventListener('hashchange', onNavigate)
  }, [])

  useEffect(() => {
    document.title = `${page.title} · DevPilot`
  }, [page])

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault()
        document.getElementById('main-content')?.focus()
      }}>Zum Inhalt</a>
      <header className="brand">
        <img src="/devpilot.svg" alt="" width="34" height="34" />
        <span>DevPilot</span>
      </header>
      <nav className="navigation" aria-label="Hauptnavigation">
        {pages.map(({ path, title, icon }) => (
          <a key={path} href={path} aria-current={page.path === path ? 'page' : undefined}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
            {title}
          </a>
        ))}
      </nav>
      <main id="main-content" tabIndex={-1}>
        <h1>{page.title}</h1>
        <AppUpdates dirty={dirty} />
        {page.path === '#/' && <Dashboard />}
        {page.path === '#/projekte' && <Projects key={page.projectId ?? (page.setupCodex ? 'setup-list' : 'list')} projectId={page.projectId} setupCodex={page.setupCodex} runId={page.runId} sessionId={page.sessionId} tab={page.tab} onDirtyChange={setDirty} />}
        {page.path === '#/sessions' && <Sessions />}
        {page.path === '#/einstellungen' && <><section className="panel"><h2>App installieren</h2><p>Auf Android in Chrome das Menü öffnen und App installieren oder Zum Startbildschirm hinzufügen wählen.</p></section><ConnectionDiagnostics /><BackupStatus /><ProviderSettings /><ProjectNotifications /></>}
      </main>
    </div>
  )
}

export default App

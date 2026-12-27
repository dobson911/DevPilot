import { useEffect, useState } from 'react'
import SystemStatus from './SystemStatus'
import Projects from './Projects'
import './App.css'

const pages = [
  { path: '#/', title: 'Dashboard', icon: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z' },
  { path: '#/projekte', title: 'Projekte', icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' },
  { path: '#/einstellungen', title: 'Einstellungen', icon: 'M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-6 0v6' },
] as const

function currentPage() {
  const hash = window.location.hash
  const detail = /^#\/projekte\/([a-zA-Z0-9-]+)$/.exec(hash)
  const page = pages.find(({ path }) => path === (detail ? '#/projekte' : hash)) ?? pages[0]
  return { ...page, projectId: detail?.[1] ?? null }
}

function Dashboard() {
  return (
    <div className="dashboard">
      <section className="panel projects-panel" aria-labelledby="projects-heading">
        <h2 id="projects-heading">Projektübersicht</h2>
        <p>Öffne ein bestehendes Projekt oder lege ein neues an.</p>
        <a className="action" href="#/projekte">Zu den Projekten <span aria-hidden="true">→</span></a>
      </section>
      <section className="panel" aria-labelledby="activity-heading">
        <h2 id="activity-heading">Letzte Aktivität</h2>
        <p>Es wurden noch keine Aktivitäten erfasst.</p>
      </section>
      <SystemStatus />
    </div>
  )
}

function App() {
  const [page, setPage] = useState(currentPage)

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
        {page.path === '#/' && <Dashboard />}
        {page.path === '#/projekte' && <Projects key={page.projectId ?? 'list'} projectId={page.projectId} />}
        {page.path === '#/einstellungen' && (
          <section className="panel">
            <h2>Konfiguration noch nicht verfügbar</h2>
            <p>Hier kannst du später KI-Anbieter und Systemeinstellungen verwalten.</p>
          </section>
        )}
      </main>
    </div>
  )
}

export default App

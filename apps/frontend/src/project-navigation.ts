export const projectTabs = [
  { id: 'arbeit', label: 'Arbeit' },
  { id: 'issues', label: 'Issues' },
  { id: 'dateien', label: 'Dateien' },
  { id: 'git', label: 'Git' },
] as const

export const projectTools = [
  { id: 'profile', label: 'Laufzeitprofil' },
  { id: 'regeln', label: 'Projektregeln' },
  { id: 'vorschau', label: 'Vorschau' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'deployment', label: 'Deployment' },
] as const

export type ProjectTab = typeof projectTabs[number]['id'] | typeof projectTools[number]['id']

export function projectTab(value: string | null): ProjectTab {
  return [...projectTabs, ...projectTools].find(tab => tab.id === value)?.id ?? 'arbeit'
}

export function projectLink(id: string, tab: ProjectTab, session?: string) {
  const params = new URLSearchParams()
  if (tab !== 'arbeit') params.set('tab', tab)
  if (session) params.set('session', session)
  return '#/projekte/' + encodeURIComponent(id) + (params.size ? '?' + params : '')
}

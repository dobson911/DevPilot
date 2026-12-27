export function createProjectLocks() {
  const active = new Set<string>()
  return (projectId: string) => {
    if (active.has(projectId)) return
    active.add(projectId)
    return () => { active.delete(projectId) }
  }
}

export type AcquireProject = ReturnType<typeof createProjectLocks>

import { useEffect, useState } from 'react'

type Approval = { id: string; command: string; expiresAt: number }

export default function RunApprovals({ projectId, runId }: { projectId: string; runId: string }) {
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [pending, setPending] = useState<string>()
  const [message, setMessage] = useState('')
  const url = '/api/projects/' + encodeURIComponent(projectId) + '/runs/' + encodeURIComponent(runId) + '/approvals'

  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
        if (response.ok) {
          const result = await response.json() as { approvals: Approval[] }
          if (!controller.signal.aborted) setApprovals(result.approvals)
        }
      } catch { /* Retry on the next poll. */ }
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 1500)
    return () => { controller.abort(); clearInterval(timer) }
  }, [url])

  async function decide(id: string, accepted: boolean) {
    setPending(id)
    setMessage('')
    try {
      const response = await fetch(url + '/' + encodeURIComponent(id), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accepted }),
      })
      if (response.ok || response.status === 404) setApprovals(current => current.filter(approval => approval.id !== id))
      if (!response.ok) setMessage('Die Entscheidung konnte nicht angewendet werden.')
    } catch { setMessage('Die Entscheidung konnte nicht bestätigt werden.') }
    finally { setPending(undefined) }
  }

  return <>
    {message && <p role="alert">{message}</p>}
    {approvals.map(approval => <section key={approval.id} aria-label="Codex-Befehlsfreigabe">
      <h3>Codex-Befehlsfreigabe</h3>
      <pre className="text-preview">{approval.command}</pre>
      <p>Gültig bis {new Date(approval.expiresAt).toLocaleTimeString()}</p>
      <div className="editor-actions">
        <button type="button" className="action" disabled={pending !== undefined} onClick={() => { void decide(approval.id, true) }}>Einmal erlauben</button>
        <button type="button" className="action" disabled={pending !== undefined} onClick={() => { void decide(approval.id, false) }}>Ablehnen</button>
      </div>
    </section>)}
  </>
}

import { useEffect, useState } from 'react'

type Thread = { id: string; title: string }
type Message = { id: number; role: 'user' | 'assistant'; text: string }

export default function ProjectChatHistory({ projectId, conversation, onSelect, revision }: {
  projectId: string
  conversation: string
  onSelect(id: string): void
  revision: number
}) {
  const [threads, setThreads] = useState<Thread[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [error, setError] = useState('')
  const route = `/api/projects/${projectId}/conversations`

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const responses = await Promise.all([
          fetch(route, { signal: controller.signal, cache: 'no-store' }),
          conversation ? fetch(`${route}/${encodeURIComponent(conversation)}`, {
            signal: controller.signal, cache: 'no-store',
          }) : Promise.resolve(null),
        ])
        if (!responses[0].ok || (responses[1] && !responses[1].ok)) throw new Error()
        const listing = await responses[0].json() as { conversations: Thread[] }
        const detail = await responses[1]?.json() as { messages: Message[] } | undefined
        if (!controller.signal.aborted) {
          setThreads(listing.conversations)
          setMessages(detail?.messages ?? [])
          setError('')
        }
      } catch {
        if (!controller.signal.aborted) {
          setMessages([])
          setError('Unterhaltungen konnten nicht geladen werden.')
        }
      }
    }

    void read()
    return () => controller.abort()
  }, [conversation, route, revision])

  return (
    <div className="project-form">
      <label htmlFor="project-conversation">Unterhaltung</label>
      <select id="project-conversation" value={conversation} onChange={event => {
        setMessages([])
        onSelect(event.target.value)
      }}>
        <option value="">Neue Unterhaltung</option>
        {threads.some(thread => thread.id === conversation) || !conversation ? null
          : <option value={conversation}>Aktuelle Unterhaltung</option>}
        {threads.map(thread => <option key={thread.id} value={thread.id}>{thread.title}</option>)}
      </select>
      {error && <p role="alert">{error}</p>}
      {conversation && messages.length > 0 && (
        <ol className="chat-messages" aria-label="Gesprächsverlauf">
          {messages.map(message => (
            <li key={message.id}>
              <strong>{message.role === 'user' ? 'Du' : 'Agent'}</strong>
              <p>{message.text}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

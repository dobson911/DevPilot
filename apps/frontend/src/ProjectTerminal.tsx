import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

export default function ProjectTerminal({ projectId }: { projectId: string }) {
  const [available, setAvailable] = useState<boolean>()
  const [connection, setConnection] = useState<'idle' | 'connecting' | 'open'>('idle')
  const [output, setOutput] = useState('')
  const [command, setCommand] = useState('')
  const socket = useRef<WebSocket | null>(null)
  const screen = useRef<HTMLPreElement>(null)

  useEffect(() => {
    const controller = new AbortController()

    async function readAvailability() {
      try {
        const response = await fetch('/api/terminal', { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) return
        const result = await response.json() as { available: boolean }
        if (!controller.signal.aborted) setAvailable(result.available)
      } catch {
        // Other project views stay usable when the terminal capability is unavailable.
      }
    }

    void readAvailability()
    return () => {
      controller.abort()
      const current = socket.current
      socket.current = null
      current?.close()
    }
  }, [])

  useEffect(() => {
    if (screen.current) screen.current.scrollTop = screen.current.scrollHeight
  }, [output])

  function append(text: string) {
    setOutput(previous => (previous + text).slice(-60000))
  }

  function start() {
    if (socket.current) return
    const address = new URL(`/api/projects/${projectId}/terminal`, window.location.href)
    address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:'
    const client = new WebSocket(address)
    socket.current = client
    setOutput('')
    setConnection('connecting')
    client.onopen = () => { if (socket.current === client) setConnection('open') }
    client.onmessage = event => {
      if (socket.current !== client) return
      const result = JSON.parse(String(event.data)) as { kind?: string; text?: string }
      if (result.kind === 'output' && typeof result.text === 'string') append(result.text)
    }
    client.onclose = event => {
      if (socket.current !== client) return
      socket.current = null
      setConnection('idle')
      if (event.reason) append(`\n${event.reason}\n`)
      else if (!event.wasClean) append('\nTerminalverbindung unterbrochen.\n')
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const client = socket.current
    if (client?.readyState !== WebSocket.OPEN || !command.trim()) return
    if (new TextEncoder().encode(command).length > 4095) {
      append('\nDer Befehl ist zu lang.\n')
      return
    }
    client.send(command + '\n')
    append(`> ${command}\n`)
    setCommand('')
  }

  return (
    <section className="panel" aria-labelledby="terminal-heading">
      <h2 id="terminal-heading">Projektterminal</h2>
      {available === false && <p>Die isolierte Terminal-Laufzeit ist auf diesem Server noch nicht eingerichtet.</p>}
      {available === undefined && <p>Terminal-Verfügbarkeit konnte noch nicht bestätigt werden.</p>}
      {available && (
        connection === 'idle'
          ? <button type="button" className="action" onClick={start}>Terminal öffnen</button>
          : <button type="button" className="action" onClick={() => socket.current?.close()}>Terminal beenden</button>
      )}
      {connection === 'connecting' && <p role="status">Terminalverbindung wird aufgebaut …</p>}
      {output && <pre ref={screen} className="text-preview" tabIndex={0} aria-label="Terminalausgabe">{output}</pre>}
      {connection === 'open' && (
        <form className="project-form" onSubmit={send}>
          <label htmlFor="terminal-command">Shell-Befehl</label>
          <input id="terminal-command" value={command} onChange={event => setCommand(event.target.value)} />
          <button type="submit" className="action">Ausführen</button>
        </form>
      )}
    </section>
  )
}

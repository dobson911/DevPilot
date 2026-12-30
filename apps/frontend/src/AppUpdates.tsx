import { useEffect, useState } from 'react'

export default function AppUpdates({ dirty }: { dirty: boolean }) {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [switching, setSwitching] = useState(false)

  useEffect(() => {
    const changed = () => setOffline(!navigator.onLine)
    window.addEventListener('online', changed)
    window.addEventListener('offline', changed)
    return () => {
      window.removeEventListener('online', changed)
      window.removeEventListener('offline', changed)
    }
  }, [])

  useEffect(() => {
    if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return
    let disposed = false
    const controller = new AbortController()

    void navigator.serviceWorker.register('/notifications-sw.js').then(registration => {
      if (disposed) return
      const observe = () => {
        const installing = registration.installing
        installing?.addEventListener('statechange', () => {
          if (!disposed) setWaiting(registration.waiting)
        }, { signal: controller.signal })
      }
      setWaiting(registration.waiting)
      observe()
      registration.addEventListener('updatefound', observe, { signal: controller.signal })
    }).catch(() => {})
    return () => { disposed = true; controller.abort() }
  }, [])

  function applyUpdate() {
    if (dirty || offline || !waiting || switching) return
    setSwitching(true)
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true })
    waiting.postMessage({ type: 'activate-devpilot-update' })
  }

  return <>
    {offline && <p role="status">Offline. Projektaktionen brauchen eine Verbindung zu DevPilot.</p>}
    {waiting && <div role="status">
      <p>{dirty ? 'Update bereit. Speichere oder verwirf deine Dateientwürfe.' : 'DevPilot-Update bereit.'}</p>
      <button type="button" className="action" disabled={dirty || offline || switching}
        onClick={applyUpdate}>Update laden</button>
    </div>}
  </>
}

import { useEffect, useState } from 'react'

export default function ProjectNotifications() {
  const [publicKey, setPublicKey] = useState<string | null>()
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>()
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const supported = window.isSecureContext && 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator

  useEffect(() => {
    const controller = new AbortController()

    async function read() {
      try {
        const response = await fetch('/api/notifications', { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error()
        const data = await response.json() as { publicKey: string | null }
        if (controller.signal.aborted) return
        setPublicKey(data.publicKey)
        if (!supported || !data.publicKey) return
        await navigator.serviceWorker.register('/notifications-sw.js')
        const worker = await navigator.serviceWorker.ready
        const subscription = await worker.pushManager.getSubscription()
        if (!controller.signal.aborted) {
          setRegistration(worker)
          setEnabled(Boolean(subscription))
        }
      } catch {
        if (!controller.signal.aborted) setError('Benachrichtigungen konnten nicht vorbereitet werden.')
      }
    }

    void read()
    return () => controller.abort()
  }, [supported])

  async function toggle(worker: ServiceWorkerRegistration, key: string) {
    setBusy(true)
    setError('')
    let created: PushSubscription | undefined
    try {
      if (!enabled) {
        const permission = await Notification.requestPermission()
        if (permission !== 'granted') throw new Error('Der Browser hat keine Benachrichtigungen erlaubt.')
      }
      const existing = await worker.pushManager.getSubscription()
      const subscription = enabled ? existing : existing ?? await worker.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: key,
      })
      if (!enabled && !existing && subscription) created = subscription
      if (subscription) {
        const response = await fetch('/api/notifications/subscription', {
          method: enabled ? 'DELETE' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(enabled ? { endpoint: subscription.endpoint } : {
            endpoint: subscription.endpoint, keys: subscription.toJSON().keys,
          }),
        })
        if (!response.ok) throw new Error('Die Einstellung konnte auf dem Server nicht gespeichert werden.')
        if (enabled) await subscription.unsubscribe()
      }
      setEnabled(!enabled)
    } catch (error) {
      await created?.unsubscribe().catch(() => undefined)
      setError(error instanceof Error ? error.message : 'Benachrichtigungen konnten nicht geändert werden.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel" aria-labelledby="notifications-heading">
      <h2 id="notifications-heading">Benachrichtigungen</h2>
      {publicKey === null && <p>Web Push ist auf dem Server noch nicht eingerichtet.</p>}
      {publicKey && !supported && <p>Dieser Browser unterstützt hier keine Push-Benachrichtigungen.</p>}
      {error && <p role="alert">{error}</p>}
      {registration && publicKey && <button className="action" disabled={busy}
        onClick={() => void toggle(registration, publicKey)}>
        {enabled ? 'Benachrichtigungen deaktivieren' : 'Benachrichtigungen für dieses Gerät aktivieren'}
      </button>}
    </section>
  )
}

self.addEventListener('push', event => {
  const run = event.data?.json()
  const messages = { completed: 'Ein Projektlauf ist abgeschlossen.', failed: 'Ein Projektlauf ist fehlgeschlagen.' }
  if (!run || !Object.hasOwn(messages, run.status) || !/^[a-f0-9-]{36}$/.test(run.projectId)
      || !/^[a-f0-9-]{36}$/.test(run.id)) return
  const path = '/#/projekte/' + run.projectId + '/laeufe/' + run.id
  const session = /^[a-f0-9-]{36}$/.test(run.conversationId ?? '') ? '?session=' + run.conversationId : ''
  event.waitUntil(self.registration.showNotification('DevPilot', {
    body: messages[run.status], tag: run.id, data: { path: path + session },
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = new URL(event.notification.data.path, self.location.origin)
  if (target.origin !== self.location.origin) return
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async windows => {
    const current = windows.find(client => client.url === target.href)
    if (current) return current.focus()
    return self.clients.openWindow(target.href)
  }))
})

const staticCache = 'devpilot-static-1'
const apiGeneration = '1'

self.addEventListener('message', event => {
  if (event.source?.url && new URL(event.source.url).origin === self.location.origin &&
      event.data?.type === 'activate-devpilot-update') event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith('devpilot-static-') && name !== staticCache)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  if (url.pathname.startsWith('/api/')) {
    const headers = new Headers(request.headers)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) headers.set('X-DevPilot-API', apiGeneration)
    event.respondWith(fetch(request, { cache: 'no-store', headers }).catch(() =>
      new Response(JSON.stringify({ code: 'OFFLINE', message: 'Keine Verbindung zu DevPilot.' }), {
        status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      })))
    return
  }

  if (request.method !== 'GET') return
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() =>
      new Response('<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DevPilot offline</title><h1>DevPilot ist offline</h1><p>Verbinde Tailscale und lade die Seite erneut.</p><a href="/">Erneut versuchen</a>', {
        status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      })))
    return
  }

  if (!/^\/assets\/[a-z\d_.-]+-[a-z\d_-]{6,}\.(?:js|css)$/iu.test(url.pathname) || url.search) return
  event.respondWith((async () => {
    const cache = await caches.open(staticCache)
    const saved = await cache.match(request)
    if (saved) return saved
    const response = await fetch(request)
    const content = response.headers.get('Content-Type') ?? ''
    if (response.ok && response.type === 'basic' && !response.redirected &&
        /^(?:text\/css|(?:application|text)\/javascript)\b/iu.test(content)) {
      try { await cache.put(request, response.clone()) } catch { /* Storage is optional. */ }
    }
    return response
  })())
})

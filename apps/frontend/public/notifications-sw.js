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

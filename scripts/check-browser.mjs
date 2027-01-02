import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from 'playwright'

const data = await mkdtemp(join(tmpdir(), 'devpilot-browser-'))
const origin = 'http://127.0.0.1:5173'
const services = []
let browser

function service(args, env = process.env) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const record = { child, output: '' }
  const collect = chunk => { record.output = (record.output + chunk).slice(-6000) }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  services.push(record)
  return child
}

async function ready(url, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error('DevPilot process exited before readiness: ' + url)
    try { if ((await fetch(url)).ok) return } catch { /* Wait for the process to listen. */ }
    await delay(100)
  }
  throw new Error('DevPilot process not ready: ' + url)
}

try {
  const vite = service(['node_modules/vite/bin/vite.js', 'apps/frontend', '--config', 'apps/frontend/vite.config.ts',
    '--host', '127.0.0.1', '--port', '5173', '--strictPort'])
  await ready(origin, vite)
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const status = page.getByRole('region', { name: 'Systemstatus' })

  await page.goto(origin)
  await status.getByText('Backend nicht erreichbar', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)

  const backend = service(['apps/backend/dist/server.js'], {
    ...process.env,
    DEVPILOT_DATA_DIR: data,
    DEVPILOT_PREVIEW_ORIGIN: 'http://127.0.0.1:8081',
  })
  await ready(origin + '/api/health', backend)
  await status.getByRole('button', { name: 'Erneut versuchen' }).tap()
  await status.getByText('Backend erreichbar', { exact: true }).waitFor()

  const navigation = page.getByRole('navigation', { name: 'Hauptnavigation' })
  await navigation.getByRole('link', { name: 'Einstellungen' }).tap()
  await page.getByRole('heading', { name: 'KI-Anbieter' }).waitFor()
  await page.route('**/api/diagnostics/connections', route => route.fulfill({ json: {
    service: 'ok', privateUrl: 'https://fixture.ts.net:18445', disk: { status: 'ok' },
    github: { status: 'authorized' }, codex: { worker: 'configured', plan: 'stored' },
  } }))
  await page.getByRole('button', { name: 'Verbindungen prüfen' }).tap()
  const pairing = page.getByRole('img', { name: 'QR-Code der privaten DevPilot-Adresse' })
  await pairing.waitFor()
  assert.match(await pairing.getAttribute('src'), /^data:image\/png;base64,/)
  assert.equal(await page.getByRole('link', { name: 'Private Tailscale-Adresse' }).getAttribute('href'), 'https://fixture.ts.net:18445')
  await page.route('**/api/credentials', route => route.fulfill({ json: { chatgptPlan: { connected: true } } }))
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [{ id: 'codex', workModes: true }] } }))
  const setupRuns = []
  await page.route('**/api/projects/*/runs', route => {
    setupRuns.push(route.request().postDataJSON())
    return route.fulfill({ status: 201, json: { id: 'setup-fixture', status: 'completed' } })
  })
  await page.getByRole('link', { name: 'Ersten Codex-Test vorbereiten' }).tap()
  await page.getByRole('heading', { name: 'Lokales Codex-Testprojekt' }).waitFor()
  assert.equal(await page.getByLabel('Projektname').inputValue(), 'DevPilot Abo-Test')
  await page.getByRole('button', { name: 'Projekt anlegen' }).tap()
  await page.waitForURL(/\?setup=codex$/)
  const setup = page.getByRole('region', { name: 'Erster Codex-Abo-Test' })
  await setup.getByRole('button', { name: 'Abo-Testprompt übernehmen' }).tap()
  assert.equal(await page.getByLabel('Arbeitsmodus').inputValue(), 'ask')
  assert.match(await page.getByLabel('Aufgabe').inputValue(), /DEVPILOT_ABO_OK/u)
  assert.deepEqual(setupRuns, [])
  const setupStarted = page.waitForResponse(response => response.url().endsWith('/runs') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Agent starten' }).tap()
  assert.equal((await setupStarted).status(), 201)
  assert.equal(setupRuns.length, 1)
  assert.equal(setupRuns[0].agentId, 'codex')
  assert.equal(setupRuns[0].mode, 'ask')
  assert.equal(setupRuns[0].confirmed, false)
  await page.unroute('**/api/credentials')
  await page.unroute('**/api/agents')
  await page.unroute('**/api/projects/*/runs')
  await navigation.getByRole('link', { name: 'Projekte' }).tap()
  await page.getByLabel('Projektname').fill('Browser-Abnahme')
  await page.getByRole('button', { name: 'Projekt anlegen' }).tap()
  await page.getByRole('heading', { name: 'Browser-Abnahme' }).waitFor()
  const unknownCatalog = await (await page.request.get(origin + '/api/codex/models')).json()
  assert.deepEqual(unknownCatalog, { status: 'unknown', models: [], more: false })
  await page.route('**/api/agents', route => route.fulfill({ json: { agents: [{ id: 'codex', workModes: true }] } }))
  await page.route('**/api/codex/models', route => route.fulfill({ json: {
    status: 'reported', models: ['browser-model-reported-by-codex'], more: true,
  } }))
  await page.reload()
  await page.getByText('Codex-Modellkatalog', { exact: true }).tap()
  await page.getByText('browser-model-reported-by-codex', { exact: true }).waitFor()
  await page.getByText('Es wird die erste Seite des Katalogs angezeigt.', { exact: true }).waitFor()
  assert.equal(await page.getByRole('combobox', { name: 'Codex-Modell', exact: true }).count(), 0)

  await page.unroute('**/api/codex/models')

  const id = page.url().split('/').at(-1)
  assert.match(id, /^[a-f0-9-]{36}$/)
  const publicFolder = join(data, 'projects', id, 'public')
  await mkdir(publicFolder)
  const index = join(publicFolder, 'index.html')
  await writeFile(index, '<!doctype html><title>Fixture</title><p>First version</p>')
  await writeFile(join(publicFolder, 'app.js'), 'document.body.dataset.loaded = "yes"')

  await writeFile(join(publicFolder, '.env.local'), 'FIXTURE=hidden')
  const blocked = await page.request.get(origin + '/api/projects/' + id + '/file?path=public%2F.env.local')
  assert.equal(blocked.status(), 403)
  const traversal = await page.request.get(origin + '/api/projects/' + id + '/file?path=public%2F..%2F.outside')
  assert.equal(traversal.status(), 403)
  if (process.platform !== 'win32') {
    await symlink(publicFolder, join(publicFolder, 'linked'), 'dir')
    const linked = await page.request.get(origin + '/api/projects/' + id + '/file?path=public%2Flinked%2Findex.html')
    assert.equal(linked.status(), 403)
  }
  const operation = (path, data) => page.request.post(
    origin + '/api/projects/' + id + '/file-operation?' + new URLSearchParams({ path }), { data })
  assert.equal((await operation('public/created.txt', { operation: 'create' })).status(), 200)
  assert.equal((await operation('public/created.txt', { operation: 'create' })).status(), 409)
  const created = await (await page.request.get(origin + '/api/projects/' + id + '/file?path=public%2Fcreated.txt')).json()
  assert.equal((await operation('public/created.txt', { operation: 'rename', destination: 'public/renamed.txt', version: '0'.repeat(64) })).status(), 409)
  assert.equal((await operation('public/created.txt', { operation: 'rename', destination: 'public/renamed.txt', version: created.version })).status(), 200)
  assert.equal((await operation('public/renamed.txt', { operation: 'delete', version: created.version })).status(), 400)
  assert.equal((await operation('public/renamed.txt', { operation: 'delete', version: created.version, confirmed: true })).status(), 200)


  await page.reload()
  const projectTabs = page.getByRole('navigation', { name: 'Projektbereiche' })
  await projectTabs.getByRole('link', { name: 'Dateien' }).tap()
  const files = page.getByRole('region', { name: 'Projektdateien' })
  const preview = page.getByRole('region', { name: 'Textvorschau' })
  await files.getByRole('button', { name: 'public', exact: true }).tap()
  await files.getByRole('button', { name: 'index.html' }).tap()
  assert.equal(await files.getByRole('button', { name: '.env.local' }).count(), 0)
  await preview.getByText('First version', { exact: false }).waitFor()
  await preview.getByRole('button', { name: 'Datei bearbeiten' }).tap()
  await preview.locator('.cm-content:visible').fill('<p>Stale text</p>')
  await files.getByRole('button', { name: 'app.js' }).tap()
  const openFiles = preview.getByRole('navigation', { name: 'Offene Dateien' })
  await openFiles.getByRole('button', { name: 'public/index.html' }).tap()
  assert.equal(await preview.locator('.cm-content:visible').textContent(), '<p>Stale text</p>')
  await writeFile(index, '<!doctype html><title>Fixture</title><p>Concurrent update</p>')
  const conflictResponse = page.waitForResponse(response => response.request().method() === 'PUT'
    && new URL(response.url()).pathname === '/api/projects/' + id + '/file')
  await preview.getByRole('button', { name: 'Speichern' }).tap()

  const conflict = await conflictResponse
  const conflictBody = await conflict.json()
  assert.equal(conflict.status(), 409)
  assert.equal(conflictBody.code, 'FILE_CHANGED')
  assert.ok(conflictBody.requestId)
  assert.equal(conflictBody.requestId, conflict.headers()['x-request-id'])
  assert.match(await readFile(index, 'utf8'), /Concurrent update/)
  await preview.getByRole('alert').getByText('Die Datei wurde geändert.', { exact: false }).waitFor()
  await preview.getByRole('button', { name: 'Entwurf verwerfen und neu laden' }).tap()
  await preview.getByText('Concurrent update', { exact: false }).waitFor()
  await preview.getByRole('button', { name: 'Datei bearbeiten' }).tap()
  await preview.locator('.cm-content:visible').fill('<!doctype html><title>Fixture</title><body>Edited preview<script src="app.js"></script></body>')
  await preview.getByRole('button', { name: 'Speichern' }).tap()
  await preview.getByText('Datei gespeichert.').waitFor()

  const search = files.getByLabel('Dateiname suchen')
  await search.fill('app.js')
  await files.getByRole('button', { name: 'Suchen', exact: true }).tap()
  await files.getByRole('button', { name: 'public/app.js', exact: true }).tap()
  await preview.getByText('document.body.dataset.loaded', { exact: false }).waitFor()
  await preview.getByRole('button', { name: 'Datei bearbeiten' }).tap()
  await preview.locator('.cm-content:visible .cm-line span').first().waitFor()
  await preview.locator('.cm-content:visible').press('ControlOrMeta+a')
  await preview.getByRole('button', { name: 'Markierung als Kontext ansehen' }).tap()
  const contextPreview = page.getByRole('region', { name: 'Code-Kontext', exact: true })
  await contextPreview.getByText(/public\/app\.js:1-/).waitFor()
  assert.match(await contextPreview.textContent(), /document\.body\.dataset\.loaded/)
  assert.doesNotMatch(await contextPreview.textContent(), /FIXTURE=hidden/)
  await contextPreview.getByRole('button', { name: /Kontext/ }).tap()
  await page.getByText(/Code-Kontext f.r diesen Lauf/).waitFor()
  const sentContext = []
  const contextRoute = '**/api/projects/' + id + '/runs'
  await page.route(contextRoute, route => {
    sentContext.push(route.request().postDataJSON())
    return route.fulfill({ status: 201, json: { id: 'context-fixture', status: 'completed' } })
  })
  await page.getByLabel('Arbeitsmodus').selectOption('ask')
  await page.getByLabel('Aufgabe').fill('Review the selected lines.')
  assert.deepEqual(sentContext, [])
  const contextSent = page.waitForResponse(response => response.url().endsWith('/runs') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Agent starten' }).tap()
  assert.equal((await contextSent).status(), 201)
  assert.equal(sentContext.length, 1)
  assert.match(sentContext[0].prompt, /Review the selected lines\.[\s\S]*public\/app\.js:1-[\s\S]*document\.body\.dataset\.loaded/)
  assert.doesNotMatch(sentContext[0].prompt, /FIXTURE=hidden|\.env\.local/)
  await page.unroute(contextRoute)
  await page.unroute('**/api/agents')
  await projectTabs.getByRole('link', { name: 'Dateien' }).tap()
  await preview.getByRole('button', { name: 'Abbrechen', exact: true }).tap()

  await files.getByLabel('Relativer Pfad der neuen Datei').fill('public/browser-created.txt')
  await files.getByRole('button', { name: 'Datei erstellen', exact: true }).tap()
  await preview.getByText('Diese Datei ist leer.').waitFor()
  page.once('dialog', dialog => dialog.accept('public/browser-renamed.txt'))
  await preview.getByRole('button', { name: 'Umbenennen', exact: true }).tap()
  await openFiles.getByRole('button', { name: 'public/browser-renamed.txt' }).waitFor()
  assert.equal(await openFiles.getByRole('button', { name: 'public/browser-created.txt' }).count(), 0)
  const removeFile = preview.getByRole('button', { name: 'Löschen', exact: true })
  page.once('dialog', dialog => dialog.dismiss())
  await removeFile.tap()
  assert.equal((await page.request.get(origin + '/api/projects/' + id + '/file?path=public%2Fbrowser-renamed.txt')).status(), 200)
  page.once('dialog', dialog => dialog.accept())
  await removeFile.tap()
  await openFiles.getByRole('button', { name: 'public/browser-renamed.txt' }).waitFor({ state: 'detached' })
  assert.equal((await page.request.get(origin + '/api/projects/' + id + '/file?path=public%2Fbrowser-renamed.txt')).status(), 404)
  console.log('PASS: editor search, syntax tokens, file tabs, save conflict, create, rename and confirmed deletion')

  const runs = page.getByRole('region', { name: 'Live-Ausgabe' })
  const tools = page.getByRole('navigation', { name: 'Projektwerkzeuge' })
  await page.getByText('Projektwerkzeuge', { exact: true }).tap()
  await tools.getByRole('link', { name: 'Projektregeln' }).tap()
  await page.getByText('Projektregeln für KI-Agenten', { exact: true }).tap()
  await page.getByLabel('Projektvorgaben').fill('Browser fixture guidance')
  await page.getByLabel('Abnahmekriterien').fill('Browser fixture criteria')
  await page.getByRole('button', { name: 'Projektregeln speichern' }).tap()
  await page.getByText('Projektregeln gespeichert.').waitFor()
  await projectTabs.getByRole('link', { name: 'Arbeit' }).tap()
  await runs.getByText('Schnellaktionen konfigurieren', { exact: true }).tap()
  const manifestPath = join(data, 'projects', id, 'package.json')
  const checkPath = origin + '/api/projects/' + id + '/checks'
  await writeFile(manifestPath, '{"scripts":')
  assert.deepEqual((await (await page.request.get(checkPath)).json()).suggestions, {})
  await writeFile(manifestPath, JSON.stringify({ packageManager: 'pnpm@10.0.0', scripts: { build: 'fixture' } }))
  assert.deepEqual((await (await page.request.get(checkPath)).json()).suggestions, {})
  await writeFile(manifestPath, JSON.stringify({
    packageManager: 'npm@11.0.0',
    scripts: { build: 'private-script-body', test: 'fixture-test', lint: '', deploy: 'do-not-suggest' },
  }))
  const profiles = await (await page.request.get(checkPath)).json()
  assert.deepEqual(profiles.commands, {})
  assert.deepEqual(profiles.suggestions, { build: ['npm', 'run', 'build'], test: ['npm', 'run', 'test'] })
  assert.ok(!JSON.stringify(profiles).includes('private-script-body'))
  await page.reload()
  await runs.getByText('Schnellaktionen konfigurieren', { exact: true }).tap()
  await runs.getByRole('button', { name: 'Build-Vorschlag übernehmen' }).tap()
  assert.equal(await runs.getByRole('textbox', { name: 'Build', exact: true }).inputValue(), 'npm\nrun\nbuild')
  assert.equal(await runs.getByRole('button', { name: 'Build starten' }).count(), 0)
  assert.deepEqual((await (await page.request.get(checkPath)).json()).commands, {})
  await runs.getByRole('button', { name: 'Schnellaktionen speichern' }).tap()
  await runs.getByText('Schnellaktionen gespeichert.').waitFor()
  const saved = await (await page.request.get(checkPath)).json()
  assert.deepEqual(saved.commands, { build: ['npm', 'run', 'build'] })
  assert.deepEqual(saved.suggestions, { test: ['npm', 'run', 'test'] })
  await runs.getByRole('button', { name: 'Build starten' }).waitFor()
  const sessionSelect = runs.getByLabel('Chat-Session')
  await runs.getByRole('button', { name: 'Neue Session' }).tap()
  await runs.getByLabel('Sessionname').fill('Dashboard')
  await runs.getByRole('button', { name: 'Session speichern' }).tap()
  await sessionSelect.locator('option', { hasText: 'Dashboard' }).waitFor({ state: 'attached' })
  const dashboardSession = await sessionSelect.inputValue()
  assert.ok(dashboardSession)
  await runs.getByRole('button', { name: 'Neue Session' }).tap()
  await runs.getByLabel('Sessionname').fill('Fehlersuche')
  await runs.getByRole('button', { name: 'Session speichern' }).tap()
  const secondSession = sessionSelect.locator('option', { hasText: 'Fehlersuche' })
  await secondSession.waitFor({ state: 'attached' })
  const troubleshooting = await secondSession.getAttribute('value')
  await sessionSelect.selectOption(dashboardSession)
  await runs.getByRole('button', { name: 'Umbenennen' }).tap()
  await runs.getByLabel('Sessionname').fill('Dashboard mobil')
  await runs.getByRole('button', { name: 'Session speichern' }).tap()
  await sessionSelect.locator('option', { hasText: 'Dashboard mobil' }).waitFor({ state: 'attached' })
  await runs.getByRole('button', { name: 'Archivieren', exact: true }).tap()
  await runs.getByRole('button', { name: 'Wiederherstellen' }).waitFor()
  assert.ok(troubleshooting)
  await sessionSelect.selectOption(troubleshooting)
  await page.reload()
  await sessionSelect.locator('option', { hasText: 'Fehlersuche' }).waitFor({ state: 'attached' })
  assert.equal(await sessionSelect.inputValue(), troubleshooting)
  await sessionSelect.selectOption(dashboardSession)
  await runs.getByRole('button', { name: 'Wiederherstellen' }).tap()
  await runs.getByRole('button', { name: 'Archivieren', exact: true }).waitFor()
  await runs.getByRole('button', { name: 'Testlauf starten' }).tap()
  await runs.getByText('Live-Ausgabe geprüft.').waitFor()
  await runs.getByRole('status').filter({ hasText: 'Abgeschlossen' }).waitFor()
  await page.reload()
  await runs.getByText('Live-Ausgabe geprüft.').waitFor()

  await page.getByText('Projektwerkzeuge', { exact: true }).tap()
  await tools.getByRole('link', { name: 'Vorschau' }).tap()
  const site = page.getByRole('region', { name: 'Vorschau', exact: true })
  await site.getByRole('button', { name: 'Vorschau starten' }).tap()
  await site.getByRole('button', { name: 'Vorschau freigeben' }).tap()
  const opened = context.waitForEvent('page')
  await site.getByRole('button', { name: 'Vorschau öffnen' }).tap()
  const popup = await opened
  await popup.getByText('Edited preview').waitFor()
  await popup.waitForFunction(() => document.body.dataset.loaded === 'yes')
  await site.getByRole('button', { name: 'Vorschau stoppen' }).tap()
  await site.getByRole('button', { name: 'Vorschau starten' }).waitFor()
  assert.equal((await popup.reload()).status(), 403)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  const previewRoute = '**/api/projects/' + id + '/preview'
  await page.route(previewRoute, route => route.fulfill({ json: {
    available: true, active: false, dynamicAvailable: true,
    ...(dynamicStarted ? { error: 'Dynamische Vorschau beendet (Exit-Code 7).' } : {}),
  } }))
  let dynamicStarted = false
  await page.route(previewRoute + '/service', route => {
    dynamicStarted = true
    assert.deepEqual(route.request().postDataJSON().command, ['node', '-e', 'process.exit(7)'])
    return route.fulfill({ status: 202, json: { available: true, active: true, dynamicAvailable: true } })
  })
  await page.reload()
  await site.getByText('Dynamische Vorschau', { exact: true }).tap()
  await site.getByLabel('Startkommando, Programm und Argumente je Zeile').fill('node\n-e\nprocess.exit(7)')
  await site.getByRole('button', { name: 'Projektdienst starten' }).tap()
  await site.getByRole('alert').getByText(/Exit-Code 7/).waitFor()
  await site.getByRole('button', { name: 'Vorschau starten', exact: true }).waitFor()
  await page.unroute(previewRoute)
  await page.unroute(previewRoute + '/service')

  await page.route('**/api/projects/' + id + '/deployment', route => route.fulfill({ json: {
    available: true, building: false, error: 'Build fehlgeschlagen (Exit-Code 7).',
    verified: [], active: { sha: 'a'.repeat(40) }, previous: null,
  } }))
  await page.goto(origin + '/#/projekte/' + id + '?tab=deployment')
  const deployment = page.getByRole('region', { name: 'Interne Testversion' })
  await deployment.getByRole('alert').getByText(/Exit-Code 7/).waitFor()
  await deployment.getByText(/Aktiver Commit: a{12}/).waitFor()
  await page.unroute('**/api/projects/' + id + '/deployment')

  await page.route('**/api/projects/' + id + '/git', route => route.fulfill({ json: {
    initialized: true, changes: [{ path: 'public/index.html', status: 'UU' }],
  } }))
  await page.goto(origin + '/#/projekte/' + id + '?tab=git')
  const gitPanel = page.getByRole('region', { name: 'Git', exact: true })
  await gitPanel.getByRole('button', { name: 'Änderungen laden' }).tap()
  await gitPanel.getByText('Merge-Konflikt', { exact: false }).waitFor()
  await gitPanel.getByRole('alert').getByText(/Öffne den Diff/).waitFor()
  await page.unroute('**/api/projects/' + id + '/git')

  const reviewWorkspace = '7ba61bfb-ea85-4541-91be-1636f28265bf'
  const fixture = new DatabaseSync(join(data, 'runs.sqlite'), { timeout: 5000 })
  try {
    fixture.prepare('INSERT INTO runs VALUES (?, ?, ?, ?)').run('dashboard-fixture', id, 'completed', new Date().toISOString())
    fixture.prepare('INSERT INTO conversation_runs VALUES (?, ?)').run('dashboard-fixture', dashboardSession)
    fixture.prepare('INSERT INTO run_workspaces VALUES (?, ?)').run('dashboard-fixture', reviewWorkspace)
    const event = fixture.prepare('INSERT INTO run_events (run_id, sequence, type, message, timestamp) VALUES (?, ?, ?, ?, ?)')
    event.run('dashboard-fixture', 1, 'status', 'running', new Date().toISOString())
    event.run('dashboard-fixture', 2, 'status', 'completed', new Date().toISOString())
    fixture.prepare('UPDATE conversations SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), dashboardSession)
  } finally {
    fixture.close()
  }
  await navigation.getByRole('link', { name: 'Sessions', exact: true }).tap()
  await page.getByRole('link', { name: 'Browser-Abnahme · Fehlersuche' }).tap()
  await sessionSelect.locator('option', { hasText: 'Fehlersuche' }).waitFor({ state: 'attached' })
  assert.equal(await sessionSelect.inputValue(), troubleshooting)
  await navigation.getByRole('link', { name: 'Start', exact: true }).tap()
  let reviewSockets = 0
  const observeReview = socket => { if (socket.url().includes('/dashboard-fixture/events')) reviewSockets++ }
  page.on('websocket', observeReview)
  const reviewCommit = 'a'.repeat(40)
  await page.route('**/api/projects/' + id + '/github', route => route.fulfill({ json: {
    repository: { slug: 'fixture/private', base: 'main' }, writable: true,
  } }))
  const reviewPath = 'public/index.html'
  const reviewFingerprint = 'review-fingerprint'
  await page.route('**/api/projects/' + id + '/runs/dashboard-fixture/review', route => route.fulfill({ json: {
    review: [{ path: reviewPath, previouslyChanged: false, after: '+Updated markup', fingerprint: reviewFingerprint }],
    verifications: [], canRestore: false,
  } }))
  const commits = []
  await page.route('**/api/projects/' + reviewWorkspace + '/git', route => {
    commits.push(route.request().postDataJSON())
    return route.fulfill({ json: { commit: reviewCommit } })
  })
  let pushPending = false
  let githubAccess = 'ok'
  const publications = []
  await page.route('**/api/projects/' + id + '/github/' + reviewWorkspace, route => {
    if (route.request().method() === 'POST') {
      const { action } = route.request().postDataJSON()
      publications.push(action)
      pushPending = action === 'push'
      return pushPending
        ? route.fulfill({ status: 409, json: { code: 'PUSH_RECOVERY_REQUIRED' } })
        : route.fulfill({ json: { sha: reviewCommit, published: true } })
    }
    if (githubAccess === 'renamed') {
      return route.fulfill({ status: 409, json: {
        code: 'GITHUB_REPOSITORY_CHANGED', message: 'Das GitHub-Repository wurde verschoben oder geändert.',
      } })
    }
    return route.fulfill({ json: {
      branch: 'devpilot/' + reviewWorkspace, commit: reviewCommit, pendingPush: pushPending, pull: null, checks: [],
      writable: githubAccess === 'ok',
    } })
  })
  await page.getByRole('link', { name: 'Browser-Abnahme · Dashboard mobil' }).tap()
  await runs.getByRole('button', { name: 'Wiederherstellen' }).waitFor()
  assert.match(page.url(), /\/laeufe\/dashboard-fixture/)
  assert.equal(await sessionSelect.inputValue(), dashboardSession)
  await runs.getByText('Live verbunden', { exact: false }).waitFor()
  await page.waitForTimeout(500)
  // The development server's StrictMode may open the initial socket twice.
  assert.ok(reviewSockets >= 1 && reviewSockets <= 2, 'Unexpected run replay reconnect loop')
  page.off('websocket', observeReview)
  await runs.getByText(reviewCommit, { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= visualViewport.width), true)
  await navigation.getByRole('link', { name: 'Einstellungen' }).tap()
  await page.goBack()
  await runs.getByText(reviewCommit, { exact: true }).waitFor()

  await runs.getByRole('button', { name: 'Push vorbereiten' }).tap()
  await runs.getByRole('button', { name: 'Push bestätigen' }).tap()
  const reconcile = runs.getByRole('button', { name: 'Push mit GitHub abgleichen' })
  await reconcile.waitFor()
  assert.equal(await runs.getByRole('button', { name: 'Push vorbereiten' }).count(), 0)
  await page.reload()
  await reconcile.tap()
  await runs.getByText('Push bestätigt.', { exact: true }).waitFor()
  assert.deepEqual(publications, ['push', 'reconcile'])
  const refreshGithub = runs.getByRole('button', { name: 'GitHub-Status aktualisieren' })
  githubAccess = 'read-only'
  await refreshGithub.tap()
  await runs.getByRole('alert').getByText(/GitHub-Schreibzugriff fehlt/).waitFor()
  assert.equal(await runs.getByRole('button', { name: 'Push vorbereiten' }).count(), 0)
  githubAccess = 'renamed'
  await refreshGithub.tap()
  await runs.getByRole('alert').getByText(/Das GitHub-Repository wurde verschoben/).waitFor()
  assert.equal(await runs.getByText(reviewCommit, { exact: true }).count(), 0)
  githubAccess = 'ok'
  await refreshGithub.tap()
  await runs.getByRole('button', { name: 'Push vorbereiten' }).waitFor()
  assert.deepEqual(publications, ['push', 'reconcile'])

  await runs.getByRole('checkbox', { name: /Commit/ }).check()
  await runs.getByRole('button', { name: 'Commit-Vorschlag einsetzen' }).tap()
  await runs.getByRole('button', { name: 'Auswahl committen' }).tap()
  await runs.getByRole('button', { name: 'PR-Titelvorschlag einsetzen' }).tap()
  assert.deepEqual(commits, [{
    operation: 'commit', paths: [reviewPath], expected: { [reviewPath]: reviewFingerprint }, message: 'Update ' + reviewPath,
  }])
  assert.equal(await runs.locator('#github-pr-title').inputValue(), 'Update ' + reviewPath)
  await runs.getByRole('button', { name: /Entwurfs-PR vorbereiten/ }).tap()
  assert.deepEqual(publications, ['push', 'reconcile'])
  await runs.getByRole('button', { name: /Entwurfs-PR best/ }).tap()
  await runs.getByRole('button', { name: /Entwurfs-PR best/ }).waitFor({ state: 'hidden' })
  assert.deepEqual(publications, ['push', 'reconcile', 'draft'])
  await page.setViewportSize({ width: 390, height: 800 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await projectTabs.getByRole('link', { name: 'Git', exact: true }).tap()
  await page.goBack()
  await runs.getByRole('heading', { name: 'Live-Ausgabe' }).waitFor()

  const linkedDirectory = join(data, 'projects', '.worktrees', reviewWorkspace, reviewWorkspace)
  await mkdir(join(linkedDirectory, 'public'), { recursive: true })
  await writeFile(join(linkedDirectory, 'public', 'index.html'), 'Linked workspace version')
  const workspaceDb = new DatabaseSync(join(data, 'devpilot.sqlite'), { timeout: 5000 })
  try {
    workspaceDb.prepare('INSERT INTO project_workspaces (id, project_id, session_id, ready) VALUES (?, ?, ?, 1)')
      .run(reviewWorkspace, id, troubleshooting)
  } finally { workspaceDb.close() }
  const conversationsPath = '**/api/projects/' + id + '/conversations'
  await page.route(conversationsPath, async route => {
    const response = await route.fetch()
    const listing = await response.json()
    const conversations = listing.conversations.map(session => session.id === troubleshooting
      ? { ...session, workspaceId: reviewWorkspace } : session)
    return route.fulfill({ response, json: { worktreesAvailable: true, conversations } })
  })
  const projectPath = origin + '/#/projekte/' + id
  await page.goto(projectPath + '?session=' + troubleshooting)
  await runs.getByText('Branch devpilot/' + reviewWorkspace, { exact: true }).waitFor()
  assert.equal(await sessionSelect.inputValue(), troubleshooting)
  await projectTabs.getByRole('link', { name: 'Dateien', exact: true }).tap()
  await files.getByRole('button', { name: 'public', exact: true }).tap()
  await files.getByRole('button', { name: 'index.html', exact: true }).tap()
  await preview.getByText('Linked workspace version').waitFor()
  await projectTabs.getByRole('link', { name: 'Git', exact: true }).tap()
  const remote = page.getByRole('region', { name: 'GitHub', exact: true })
  await remote.getByText('fixture/private', { exact: true }).waitFor()
  await remote.getByText('devpilot/' + reviewWorkspace, { exact: true }).waitFor()
  await page.goBack()
  await preview.getByText('Linked workspace version').waitFor()
  await page.goto(projectPath + '?tab=dateien&session=' + dashboardSession)
  await files.getByRole('button', { name: 'public', exact: true }).tap()
  await files.getByRole('button', { name: 'index.html', exact: true }).tap()
  await preview.getByText('Edited preview', { exact: false }).waitFor()
  assert.equal(await preview.getByText('Linked workspace version').count(), 0)
  await page.unroute(conversationsPath)
  console.log('PASS: session deep link, linked workspace files, GitHub branch and browser back navigation')

  const gitFixture = { id: 8, slug: 'fixture/private', defaultBranch: 'main', private: true }
  let catalogOffline = true
  let catalogRequests = 0
  const githubBrowserRequests = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/github/')) githubBrowserRequests.push(request)
  })
  await page.route('**/api/github/repositories?*', route => {
    catalogRequests++
    return catalogOffline ? route.fulfill({ status: 502, json: { code: 'GITHUB_UNAVAILABLE' } })
      : route.fulfill({ json: { repositories: new URL(route.request().url()).searchParams.get('page') === '2' ? [gitFixture, { id: 9, slug: 'fixture/other', defaultBranch: 'main', private: true }] : [{ id: 10, slug: 'fixture/first', defaultBranch: 'main', private: true }], hasNext: new URL(route.request().url()).searchParams.get('page') === '1' } })
  })
  let emptyRepository = true
  let featureSha = 'b'.repeat(40)
  await page.route('**/api/github/repositories/fixture/private/branches?*', route => route.fulfill({ json: {
    id: 8, defaultBranch: 'main', branches: emptyRepository ? [] : [
      { name: 'main', sha: 'a'.repeat(40), protected: true },
      { name: 'feature', sha: featureSha, protected: false },
    ], hasNext: false,
  } }))
  const importRequests = []
  await page.route('**/api/github/import', route => {
    importRequests.push(route.request().postDataJSON())
    if (importRequests.length === 1) return route.fulfill({ status: 409, json: {
      code: 'GITHUB_STALE_REF', message: 'Der Branch hat sich geändert. Lade die Branches neu und wähle den Branch erneut.',
    } })
    if (importRequests.length === 2) return route.fulfill({ status: 502, json: {
      code: 'GITHUB_UNAVAILABLE', message: 'GitHub ist momentan nicht erreichbar. Prüfe die Verbindung und versuche es erneut.',
    } })
    return route.fulfill({ status: 201, json: { id } })
  })
  await navigation.getByRole('link', { name: 'Projekte' }).tap()
  const repository = page.getByRole('button', { name: 'fixture/private', exact: true })
  const importButton = page.getByRole('button', { name: 'Von GitHub importieren', exact: true })
  const picker = page.getByLabel('Branch (Standard: main)')
  await page.getByText('Repositoryliste konnte nicht geladen werden.').waitFor()
  const failedCatalogRequests = catalogRequests
  catalogOffline = false
  await page.getByRole('button', { name: 'Erneut versuchen', exact: true }).tap()
  await page.getByRole('button', { name: 'fixture/first', exact: true }).waitFor()
  assert.equal(catalogRequests, failedCatalogRequests + 1)
  const nextRepositories = page.getByRole('button', { name: 'Weitere Repositories', exact: true })
  const favoriteOther = page.getByRole('button', { name: 'Favorit: fixture/other', exact: true })
  await nextRepositories.tap()
  await favoriteOther.tap()
  assert.equal(await favoriteOther.getAttribute('aria-pressed'), 'true')
  await page.reload()
  await nextRepositories.tap()
  await favoriteOther.waitFor()
  assert.equal(await favoriteOther.getAttribute('aria-pressed'), 'true')
  const rows = page.getByRole('listitem').filter({ has: favoriteOther })
  assert.equal(await rows.evaluate(row => row.previousElementSibling === null), true)
  await favoriteOther.tap()
  assert.equal(await favoriteOther.getAttribute('aria-pressed'), 'false')
  await page.getByRole('button', { name: 'Vorherige Repositories', exact: true }).tap()
  await page.getByRole('button', { name: 'fixture/first', exact: true }).waitFor()
  await nextRepositories.tap()
  await repository.tap()
  await page.getByText(/Das GitHub-Repository hat keine Branches/).waitFor()
  assert.equal(await importButton.isEnabled(), false)
  assert.deepEqual(importRequests, [])

  emptyRepository = false
  await repository.tap()
  await picker.selectOption('feature')
  await page.getByText('b'.repeat(40)).waitFor()
  await importButton.tap()
  await page.getByText(/Der Branch hat sich geändert/).waitFor()
  assert.equal(await importButton.isEnabled(), false)
  featureSha = 'c'.repeat(40)
  await page.getByRole('button', { name: 'Branches erneut laden' }).tap()
  await picker.waitFor()
  assert.equal(await picker.inputValue(), '')
  assert.equal(await importButton.isEnabled(), false)
  assert.equal(importRequests.length, 1)
  await picker.selectOption('feature')
  await page.getByText(featureSha).waitFor()

  await importButton.tap()
  await page.getByText(/GitHub ist momentan nicht erreichbar/).waitFor()
  assert.equal(importRequests.length, 2)
  await importButton.tap()
  await page.getByRole('heading', { name: 'Browser-Abnahme' }).waitFor()
  assert.deepEqual(importRequests, ['b'.repeat(40), featureSha, featureSha].map(sha =>
    ({ repo: 'fixture/private', branch: 'feature', sha, remoteId: 8 })))

  for (const request of githubBrowserRequests) {
    assert.equal(await request.headerValue('authorization'), null)
    assert.equal(new URL(request.url()).searchParams.has('token'), false)
  }
  const issueFixture = { number: 7, title: 'Mobile Issue-Probe', state: 'open', body: 'Erwartete Aktion: ' + 'Eine ausfuehrliche Issue-Beschreibung mit mehreren Woertern. '.repeat(30), labels: [] }
  await page.route('**/github/issues?*', route => route.fulfill({ json: {
    available: true, writable: true, issues: [issueFixture], hasNext: false,
  } }))
  await page.route('**/github/issues/7', route => route.fulfill({ json: issueFixture }))
  await page.route('**/github/issues/7/comments?*', route => route.fulfill({ json: { comments: [], hasNext: false } }))
  await page.route('**/github/issues/labels?*', route => route.fulfill({ json: { labels: ['bug'], hasNext: false } }))
  let issueAction
  await page.route('**/github/issues/actions', route => {
    issueAction = route.request().postDataJSON()
    return route.fulfill({ json: { number: 7 } })
  })
  await projectTabs.getByRole('link', { name: 'Issues' }).tap()
  await page.getByRole('button', { name: '#7 · Mobile Issue-Probe' }).tap()
  await page.getByLabel('Kommentar', { exact: true }).fill('Browser-Kommentar')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Kommentar auf GitHub senden' }).tap()
  await page.getByText('GitHub-Aktion bestätigt.').waitFor()
  assert.equal(issueAction.action, 'comment')
  assert.equal(issueAction.confirmed, true)
  assert.equal(issueAction.body, 'Browser-Kommentar')
  console.log('PASS: mobile Repo-Picker, Branch-SHA und bestätigte Issue-Aktion')

  const jobKey = '12345678-1234-4123-8123-123456789abc'
  let runRequest
  await page.route('**/github/issues/7/run-preview', route => route.fulfill({ json: {
    key: jobKey, fingerprint: 'c'.repeat(64), repository: 'fixture/private', issue: 7,
    title: issueFixture.title, body: issueFixture.body, base: 'b'.repeat(40), branch: 'devpilot/' + jobKey,
  } }))
  await page.route('**/github/issues/7/run', route => {
    runRequest = route.request().postDataJSON()
    return route.fulfill({ json: { runId: jobKey, conversationId: jobKey } })
  })
  await page.getByRole('button', { name: 'Codex-Auftrag ansehen' }).tap()
  const runPreview = page.getByRole('region', { name: 'Codex-Auftrag' })
  await runPreview.getByText('b'.repeat(40)).waitFor()
  await runPreview.getByText('devpilot/' + jobKey).waitFor()
  assert.equal(runRequest, undefined)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await runPreview.getByRole('button', { name: /Lokalen Schreibauftrag/ }).tap()
  await page.waitForURL('**/laeufe/' + jobKey + '?session=' + jobKey)
  assert.deepEqual(runRequest, { key: jobKey, fingerprint: 'c'.repeat(64), base: 'b'.repeat(40), confirmed: true })
  console.log('PASS: mobile Issue-Vorschau, explizite Bestätigung und Navigation zum Lauf')

  await navigation.getByRole('link', { name: 'Einstellungen', exact: true }).tap()
  const backups = page.getByRole('region', { name: 'Datensicherung' })
  await backups.getByText('Es liegt noch kein Sicherungsstatus vor.').waitFor()
  const backupPath = join(data, 'backup-status.json')
  const refreshBackup = backups.getByRole('button', { name: 'Sicherungsstatus aktualisieren' })
  await writeFile(backupPath, JSON.stringify({
    state: 'failed', finishedAt: '2027-01-01T10:00:00Z', path: 'private-test-field',
  }))
  await refreshBackup.tap()
  await backups.getByRole('alert').getByText(/Letzte Sicherung fehlgeschlagen/).waitFor()
  const failedBackup = await (await page.request.get(origin + '/api/maintenance/backup')).json()
  assert.deepEqual(failedBackup, { backup: { state: 'failed', finishedAt: '2027-01-01T10:00:00.000Z' } })
  await writeFile(backupPath, JSON.stringify({ state: 'success', finishedAt: '2027-01-01T10:05:00Z' }))
  await refreshBackup.tap()
  await backups.getByRole('status').getByText(/Letzte Sicherung erfolgreich/).waitFor()

  let releaseActivity
  const pausedActivity = new Promise(resolve => { releaseActivity = resolve })
  await page.route('**/api/runs', async route => {
    await pausedActivity
    return route.fulfill({ json: { runs: [] } })
  })
  await navigation.getByRole('link', { name: 'Start', exact: true }).tap()
  const activity = page.getByRole('region', { name: 'Projektläufe' })
  await activity.getByRole('status').getByText(/werden geladen/).waitFor()
  releaseActivity()
  await activity.getByText('Es gibt noch keine Projektläufe.').waitFor()
  await page.unroute('**/api/runs')

  const manifest = await (await page.request.get(origin + '/manifest.webmanifest')).json()
  assert.equal(manifest.id, '/')
  assert.equal(manifest.display, 'standalone')
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'))
  const stale = await page.request.post(origin + '/api/projects', {
    headers: { 'X-DevPilot-API': '0' }, data: { name: 'Must not create' },
  })
  assert.equal(stale.status(), 409)
  assert.equal((await stale.json()).code, 'CLIENT_UPDATE_REQUIRED')
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/notifications-sw.js')
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) await new Promise(resolve =>
      navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }))
    await fetch('/api/session')
  })
  assert.deepEqual(await page.evaluate(async () => {
    const keys = await caches.keys()
    return (await Promise.all(keys.map(async key => (await (await caches.open(key)).keys()).map(request => request.url))))
      .flat().filter(url => new URL(url).pathname.startsWith('/api/'))
  }), [])
  await navigation.getByRole('link', { name: 'Einstellungen', exact: true }).tap()
  await context.setOffline(true)
  await navigation.getByRole('link', { name: 'Start', exact: true }).tap()
  await activity.getByRole('alert').getByText(/konnten nicht aktualisiert werden/).waitFor()
  const retryActivity = activity.getByRole('button', { name: 'Erneut versuchen', exact: true })
  assert.equal(await retryActivity.isEnabled(), true)
  const offlineStatus = await page.evaluate(async () => (await fetch('/api/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'offline' }),
  })).status)
  assert.equal(offlineStatus, 503)
  await context.setOffline(false)
  await retryActivity.tap()
  await activity.getByRole('link', { name: 'Browser-Abnahme · Dashboard mobil' }).waitFor()
  assert.equal(await activity.getByRole('alert').count(), 0)
  await activity.getByRole('link', { name: 'Browser-Abnahme · Dashboard mobil' }).tap()
  await page.waitForURL('**/laeufe/dashboard-fixture?session=' + dashboardSession)
  console.log('PASS: activity loading, empty, offline retry and one-tap resume into the original run and session')
  console.log('PASS: manifest, stale client, private API cache exclusion and offline write rejection')
  console.log('PASS: mobile navigation, backend reconnect, project creation, edit conflict, live run replay and isolated preview')
} catch (error) {
  for (const { output } of services) console.error(output)
  throw error
} finally {
  await browser?.close()
  await Promise.all(services.map(async ({ child }) => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }))
}

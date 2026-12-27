import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { openCredentialVault } from './credential-vault.js'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const planScope = 'chatgpt.tokens.use.direct'
type Vault = Pick<ReturnType<typeof openCredentialVault>, 'get' | 'set'>
interface Session {
  clientId: string
  subject: string
  accessToken: string
  refreshToken: string
  expiresAt: number
}

async function exchange(parameters: Record<string, string>, request: typeof fetch = fetch) {
  const response = await request(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...parameters, resource }),
    redirect: 'error', signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error('ChatGPT-Autorisierung fehlgeschlagen.')
  return await response.json() as {
    access_token?: string; refresh_token?: string; id_token?: string;
    scope?: string; expires_in?: number; token_type?: string;
  }
}

function credentials(data: Awaited<ReturnType<typeof exchange>>, previous?: Session) {
  const expires = data.expires_in
  const refreshToken = data.refresh_token ?? previous?.refreshToken
  if (typeof data.access_token !== 'string' || !data.access_token ||
      typeof refreshToken !== 'string' || !refreshToken ||
      !Number.isFinite(expires) || expires! <= 0 ||
      data.token_type?.toLowerCase() !== 'bearer' ||
      (data.scope !== undefined ? !data.scope.split(/\s+/).includes(planScope) : !previous)) {
    throw new Error('ChatGPT hat keine gültige Abo-Berechtigung erteilt.')
  }
  return { accessToken: data.access_token, refreshToken, expiresAt: Date.now() + expires! * 1000 }
}

export function createChatGPTPlanToken(vault: Vault, request: typeof fetch = fetch) {
  let refreshing: Promise<string> | undefined
  return async () => {
    const stored = vault.get('chatgpt-plan')
    if (!stored) throw new Error('ChatGPT muss zuerst verbunden werden.')
    const session = JSON.parse(stored) as Session
    if (session.expiresAt > Date.now() + 60000) return session.accessToken
    refreshing ??= (async () => {
      const data = await exchange({
        grant_type: 'refresh_token', client_id: session.clientId, refresh_token: session.refreshToken,
      }, request)
      const renewed = { ...session, ...credentials(data, session) }
      if (vault.get('chatgpt-plan') !== stored) throw new Error('Die ChatGPT-Verbindung wurde geändert.')
      vault.set('chatgpt-plan', JSON.stringify(renewed))
      return renewed.accessToken
    })().finally(() => { refreshing = undefined })
    return refreshing
  }
}

async function validateIdentity(token: string, clientId: string, nonce: string) {
  const [headerPart, claimsPart, signature, extra] = token.split('.')
  if (!headerPart || !claimsPart || !signature || extra !== undefined) throw new Error('Ungültiger ID-Token.')
  const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString()) as { alg?: string; kid?: string }
  const claims = JSON.parse(Buffer.from(claimsPart, 'base64url').toString()) as {
    iss?: string; aud?: string | string[]; azp?: string; exp?: number; nonce?: string; sub?: string;
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || claims.iss !== issuer ||
      !audiences.includes(clientId) || ((audiences.length > 1 || claims.azp) && claims.azp !== clientId) ||
      !Number.isFinite(claims.exp) || claims.exp! <= Date.now() / 1000 ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) {
    throw new Error('Ungültige ChatGPT-Identität.')
  }
  const response = await fetch(issuer + '/.well-known/jwks.json', {
    redirect: 'error', signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error('ChatGPT-Signaturschlüssel sind nicht verfügbar.')
  const jwks = await response.json() as { keys: (import('node:crypto').JsonWebKey & { kid?: string })[] }
  const key = jwks.keys.find(entry => entry.kid === header.kid && entry.kty === 'RSA')
  if (!key || !verify('RSA-SHA256', Buffer.from(headerPart + '.' + claimsPart),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
    throw new Error('Ungültige ChatGPT-Signatur.')
  }
  return claims.sub
}

async function connect() {
  const directory = process.env.DEVPILOT_CREDENTIAL_DIR
  const masterKey = process.env.DEVPILOT_CREDENTIAL_KEY_FILE
  if (!directory || !masterKey) throw new Error('Schlüsselspeicher fehlt.')
  const vault = openCredentialVault(directory, masterKey)
  const server = createServer()
  try {
    let hostId = vault.get('chatgpt-host')
    if (!hostId) {
      hostId = 'urn:uuid:' + randomUUID()
      vault.set('chatgpt-host', hostId)
    }
    const saved = vault.get('chatgpt-plan')
    const previous = saved ? JSON.parse(saved) as Session : undefined
    const state = randomBytes(32).toString('base64url')
    const nonce = randomBytes(32).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    const redirect = 'http://127.0.0.1:1455/auth/callback'
    const authorization = new URL(issuer + '/api/accounts/authorize')
    authorization.search = new URLSearchParams({
      client_id: previous?.clientId ?? 'dynamic_agent_client',
      ext_agent_host_id: hostId, resource, response_type: 'code', redirect_uri: redirect,
      scope: 'openid profile email offline_access resource.invoke ' + planScope, state, nonce,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString()
    if (!previous) authorization.searchParams.set('agent_name_hint', 'DevPilot')
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(1455, '127.0.0.1', resolve)
    })
    await new Promise<void>((resolve, reject) => {
      let used = false
      const timer = setTimeout(() => reject(new Error('Die Anmeldung ist abgelaufen.')), 300000)
      server.on('request', async (incoming, outgoing) => {
        const path = incoming.url ?? ''
        if (!path.startsWith('/auth/callback?')) {
          outgoing.writeHead(400).end()
          return
        }
        const callback = new URL(redirect + path.slice('/auth/callback'.length))
        if (incoming.method !== 'GET' || incoming.headers.host !== '127.0.0.1:1455' ||
            callback.pathname !== '/auth/callback' || callback.searchParams.get('state') !== state || used) {
          outgoing.writeHead(400).end()
          return
        }
        used = true
        clearTimeout(timer)
        try {
          const code = callback.searchParams.get('code')
          const issued = callback.searchParams.get('client_id')
          const clientId = issued ?? previous?.clientId
          if (callback.searchParams.has('error') || !code || !clientId || !/^oaiapp_[A-Za-z0-9_-]+$/.test(clientId) ||
              (previous && clientId !== previous.clientId)) throw new Error('Anmeldung abgelehnt.')
          const data = await exchange({
            grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect,
          })
          const subject = await validateIdentity(data.id_token ?? '', clientId, nonce)
          if (previous && previous.subject !== subject) throw new Error('ChatGPT-Konto stimmt nicht überein.')
          vault.set('chatgpt-plan', JSON.stringify({ clientId, subject, ...credentials(data) }))
          outgoing.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
            .end('DevPilot ist mit ChatGPT verbunden. Dieses Fenster kann geschlossen werden.')
          resolve()
        } catch (error) {
          outgoing.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
            .end('Die ChatGPT-Anmeldung ist fehlgeschlagen.')
          reject(error)
        }
      })
      console.log('Öffne diese URL auf dem Rechner mit dem SSH-Tunnel:\n' + authorization.href)
    })
  } finally {
    server.close()
    vault.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  connect().catch(() => {
    console.error('ChatGPT-Verbindung fehlgeschlagen. Prüfe Schlüsselspeicher, SSH-Tunnel und Abo-Berechtigung.')
    process.exitCode = 1
  })
}

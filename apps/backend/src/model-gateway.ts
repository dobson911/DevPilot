import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { pathToFileURL } from 'node:url'
import { openCredentialVault } from './credential-vault.js'
import { createChatGPTPlanToken } from './chatgpt-plan.js'

const requestLimit = 2 * 1024 * 1024
const upstream = 'https://api.openai.com'
const unsupportedPlanFields = [
  'background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata', 'moderation',
  'multi_agent', 'prompt', 'prompt_cache_retention', 'safety_identifier', 'temperature',
  'top_logprobs', 'top_p', 'truncation', 'user',
]

export function createModelGateway({ apiKey, anthropicKey, vault, chatgptPlan, request = fetch }: {
  apiKey: string; anthropicKey?: string; vault?: Pick<ReturnType<typeof openCredentialVault>, 'get'>; request?: typeof fetch
  chatgptPlan?: { token(): Promise<string>; model: string }
}) {
  if (!apiKey.trim() && !vault && !chatgptPlan) throw new Error('Der Modell-Gateway benötigt einen serverseitigen API-Schlüssel.')
  let active = 0

  return createServer(async (incoming, outgoing) => {
    const path = incoming.url ?? ''
    if (!path.startsWith('/') || path.startsWith('//')) { outgoing.writeHead(400).end(); return }
    const url = new URL('http://localhost' + path)
    const models = incoming.method === 'GET' && url.pathname === '/v1/models'
    const responses = incoming.method === 'POST' && url.pathname === '/v1/responses'
    const anthropic = incoming.method === 'POST' &&
      ['/anthropic/v1/messages', '/anthropic/v1/messages/count_tokens'].includes(url.pathname)
    if (!models && !responses && !anthropic) { outgoing.writeHead(404).end(); return }
    const post = responses || anthropic
    const target = anthropic
      ? 'https://api.anthropic.com' + url.pathname.slice('/anthropic'.length) + (url.searchParams.get('beta') === 'true' ? '?beta=true' : '')
      : upstream + url.pathname
    if (active >= 2) { outgoing.writeHead(429).end(); return }

    const disconnect = new AbortController()
    outgoing.once('close', () => disconnect.abort())
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(180000)])
    active += 1
    try {
      const chunks: Buffer[] = []
      let size = 0
      if (post) {
        for await (const chunk of incoming) {
          size += chunk.length
          if (size > requestLimit) {
            outgoing.writeHead(413, { Connection: 'close' }).end()
            return
          }
          chunks.push(chunk)
        }
      }

      const headers = new Headers({ 'Content-Type': 'application/json' })
      const usePlan = !anthropic && chatgptPlan
      let body = post ? Buffer.concat(chunks).toString('utf8') : undefined
      if (usePlan && responses) {
        try {
          const payload = JSON.parse(body ?? '')
          if (!payload || Array.isArray(payload) || typeof payload !== 'object') throw new Error()
          if (payload.previous_response_id != null || !Array.isArray(payload.input)) throw new Error()
          delete payload.previous_response_id
          for (const field of unsupportedPlanFields) delete payload[field]
          const input = (payload.input as { type?: string; role?: string }[]).map(item =>
            item?.type === 'message' && item.role === 'system' ? { ...item, role: 'developer' } : item)
          body = JSON.stringify({ ...payload, input, model: usePlan.model, store: false, stream: true })
        } catch {
          outgoing.writeHead(400).end()
          return
        }
      }
      const secret = usePlan ? await usePlan.token()
        : vault ? vault.get(anthropic ? 'anthropic' : 'openai') : anthropic ? anthropicKey : apiKey
      if (!secret) { outgoing.writeHead(503).end(); return }
      if (anthropic) {
        headers.set('x-api-key', secret)
        headers.set('anthropic-version', '2023-06-01')
        const beta = incoming.headers['anthropic-beta']
        if (typeof beta === 'string' && beta.length <= 512) headers.set('anthropic-beta', beta)
      } else {
        headers.set('Authorization', 'Bearer ' + secret)
      }
      const response = await request(target, {
        method: incoming.method,
        headers,
        body,
        redirect: 'error',
        signal,
      })
      outgoing.writeHead(response.status, {
        'Content-Type': response.headers.get('content-type') ?? 'application/json',
        'Cache-Control': 'no-store',
      })
      if (response.body) {
        await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), outgoing)
      } else {
        outgoing.end()
      }
    } catch (error) {
      const timedOut = signal.reason?.name === 'TimeoutError' || (error instanceof Error && error.name === 'TimeoutError')
      if (!outgoing.headersSent) outgoing.writeHead(timedOut ? 504 : 502).end()
      else outgoing.destroy()
    } finally {
      active -= 1
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keyFile = process.env.DEVPILOT_OPENAI_API_KEY_FILE
  const apiKey = keyFile ? readFileSync(keyFile, 'utf8').trim() : process.env.OPENAI_API_KEY ?? ''
  const anthropicFile = process.env.DEVPILOT_ANTHROPIC_API_KEY_FILE
  const anthropicKey = anthropicFile ? readFileSync(anthropicFile, 'utf8').trim() : undefined
  const directory = process.env.DEVPILOT_CREDENTIAL_DIR
  const masterKey = process.env.DEVPILOT_CREDENTIAL_KEY_FILE
  if (Boolean(directory) !== Boolean(masterKey)) throw new Error('Unvollständige Schlüsselspeicher-Konfiguration.')
  const planModel = process.env.DEVPILOT_CHATGPT_PLAN_MODEL?.trim()
  if (planModel && (!directory || !masterKey)) throw new Error('Das ChatGPT-Abo benötigt den Schlüsselspeicher.')
  const vault = directory && masterKey ? openCredentialVault(directory, masterKey, !planModel) : undefined
  const chatgptPlan = planModel && vault ? { model: planModel, token: createChatGPTPlanToken(vault) } : undefined
  const gateway = createModelGateway({ apiKey, anthropicKey, vault, chatgptPlan })
  if (vault) gateway.once('close', () => vault.close())
  gateway.listen(8080, process.env.DEVPILOT_GATEWAY_HOST ?? '127.0.0.1')
}

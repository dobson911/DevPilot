import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { pathToFileURL } from 'node:url'

const requestLimit = 2 * 1024 * 1024
const upstream = 'https://api.openai.com'

export function createModelGateway({ apiKey, request = fetch }: { apiKey: string; request?: typeof fetch }) {
  if (!apiKey.trim()) throw new Error('Der Modell-Gateway benötigt einen serverseitigen API-Schlüssel.')
  let active = 0

  return createServer(async (incoming, outgoing) => {
    const models = incoming.method === 'GET' && incoming.url === '/v1/models'
    const responses = incoming.method === 'POST' && incoming.url === '/v1/responses'
    if (!models && !responses) { outgoing.writeHead(404).end(); return }
    if (active >= 2) { outgoing.writeHead(429).end(); return }

    const disconnect = new AbortController()
    outgoing.once('close', () => disconnect.abort())
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(180000)])
    active += 1
    try {
      const chunks: Buffer[] = []
      let size = 0
      if (responses) {
        for await (const chunk of incoming) {
          size += chunk.length
          if (size > requestLimit) {
            outgoing.writeHead(413, { Connection: 'close' }).end()
            return
          }
          chunks.push(chunk)
        }
      }

      const response = await request(upstream + incoming.url, {
        method: incoming.method,
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: responses ? Buffer.concat(chunks).toString('utf8') : undefined,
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
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(502).end()
      else outgoing.destroy()
    } finally {
      active -= 1
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keyFile = process.env.DEVPILOT_OPENAI_API_KEY_FILE
  const apiKey = keyFile ? readFileSync(keyFile, 'utf8').trim() : process.env.OPENAI_API_KEY ?? ''
  const gateway = createModelGateway({ apiKey })
  gateway.listen(8080, process.env.DEVPILOT_GATEWAY_HOST ?? '127.0.0.1')
}

import { lookup } from 'node:dns/promises'
import { statfs } from 'node:fs/promises'

export async function inspectConnections(options: {
  directory: string; origin?: string; workerConfigured: boolean; planEnabled: boolean;
  planExpiresAt?: number; githubRepo?: string; githubToken?: string;
}) {
  const local = statfs(options.directory).then(stats => {
    const availableBytes = stats.bavail * stats.bsize
    return { status: availableBytes < 512 * 1024 * 1024 ? 'low' : 'ok', availableBytes }
  }).catch(() => ({ status: 'unavailable' }))

  const github = (async () => {
    const dns = await Promise.race([
      lookup('api.github.com').then(() => true).catch(() => false),
      new Promise<false>(resolve => { setTimeout(() => resolve(false), 3500).unref() }),
    ])
    if (!dns) return { status: 'dns' }
    const configured = Boolean(options.githubRepo && options.githubToken &&
      /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu.test(options.githubRepo))
    const path = configured ? '/repos/' + options.githubRepo + '/contents' : '/rate_limit'
    try {
      const response = await fetch('https://api.github.com' + path, {
        signal: AbortSignal.timeout(6000),
        redirect: 'error',
        headers: {
          'User-Agent': 'DevPilot-Diagnostics',
          ...(configured ? { Authorization: 'Bearer ' + options.githubToken } : {}),
        },
      })
      await response.body?.cancel()
      if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') return { status: 'limited' }
      if (configured && [401, 403, 404].includes(response.status)) return { status: 'access' }
      return { status: response.ok ? (configured ? 'authorized' : 'reachable') : 'upstream' }
    } catch { return { status: 'https' } }
  })()

  const origin = options.origin ? new URL(options.origin) : undefined
  return {
    service: 'ok',
    privateUrl: origin?.protocol === 'https:' && origin.hostname.endsWith('.ts.net') ? origin.origin : undefined,
    disk: await local,
    github: await github,
    codex: {
      worker: options.workerConfigured ? 'configured' : 'inactive',
      plan: !options.planEnabled ? 'inactive' : !Number.isFinite(options.planExpiresAt) ? 'connect'
        : options.planExpiresAt! <= Date.now() ? 'refresh' : 'stored',
    },
  }
}

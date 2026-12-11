import { showRoutes } from 'hono/dev'
import { createApp } from 'honox/server'
import { isAllowedAnimeHeavenVideoUrl } from './data/streamProxy'

const app = createApp()

const STREAM_PROXY_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'cache-control',
] as const

function resolveGoBaseUrl(env: unknown): string {
  const envRecord = env as Record<string, unknown> | undefined
  return typeof envRecord?.GO_API_URL === 'string' && envRecord.GO_API_URL.trim() !== ''
    ? envRecord.GO_API_URL.replace(/\/+$/, '')
    : 'http://127.0.0.1:8080'
}

app.on(['GET', 'HEAD'], '/api/v1/stream/proxy', async (c) => {
  const rawUrl = c.req.query('url') ?? ''
  if (!isAllowedAnimeHeavenVideoUrl(rawUrl)) {
    return c.json({ ok: false, error: 'invalid_stream_url' }, 400)
  }

  const rangeHeader = c.req.header('range')
  const ifRangeHeader = c.req.header('if-range')
  const upstreamHeaders = new Headers()
  if (rangeHeader) upstreamHeaders.set('range', rangeHeader)
  if (ifRangeHeader) upstreamHeaders.set('if-range', ifRangeHeader)

  const targetUrl = `${resolveGoBaseUrl(c.env)}/api/v1/stream/proxy?url=${encodeURIComponent(rawUrl)}`
  let upstream: Response
  try {
    upstream = await fetch(targetUrl, {
      method: c.req.method,
      headers: upstreamHeaders,
      redirect: 'follow',
    })
  } catch {
    return c.json({ ok: false, error: 'stream_proxy_unreachable' }, 502)
  }

  const outHeaders = new Headers()
  for (const name of STREAM_PROXY_HEADERS) {
    const val = upstream.headers.get(name)
    if (val) outHeaders.set(name, val)
  }
  if (!outHeaders.has('accept-ranges')) {
    outHeaders.set('accept-ranges', 'bytes')
  }

  return new Response(c.req.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  })
})

app.on(['GET', 'HEAD'], '/api/v1/sports/proxy', async (c) => {
  const rawUrl = c.req.query('url') ?? ''
  const sig = c.req.query('sig') ?? ''
  if (!rawUrl || !sig) {
    return c.json({ ok: false, error: 'invalid_proxy_signature' }, 403)
  }

  const rangeHeader = c.req.header('range')
  const ifRangeHeader = c.req.header('if-range')
  const upstreamHeaders = new Headers()
  if (rangeHeader) upstreamHeaders.set('range', rangeHeader)
  if (ifRangeHeader) upstreamHeaders.set('if-range', ifRangeHeader)

  const reqUrl = new URL(c.req.url)
  const targetUrl = `${resolveGoBaseUrl(c.env)}/api/v1/sports/proxy${reqUrl.search}`
  let upstream: Response
  try {
    upstream = await fetch(targetUrl, {
      method: c.req.method,
      headers: upstreamHeaders,
      redirect: 'follow',
    })
  } catch {
    return c.json({ ok: false, error: 'sports_proxy_unreachable' }, 502)
  }

  const outHeaders = new Headers()
  for (const name of STREAM_PROXY_HEADERS) {
    const val = upstream.headers.get(name)
    if (val) outHeaders.set(name, val)
  }
  if (!outHeaders.has('accept-ranges')) {
    outHeaders.set('accept-ranges', 'bytes')
  }

  return new Response(c.req.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  })
})

app.all('/api/v1/*', async (c) => {
  const baseUrl = resolveGoBaseUrl(c.env)

  const reqUrl = new URL(c.req.url)
  const targetUrl = `${baseUrl}${reqUrl.pathname}${reqUrl.search}`

  const headers = new Headers()
  for (const name of ['cookie', 'authorization', 'content-type', 'x-csrf-token', 'accept']) {
    const val = c.req.header(name)
    if (val) headers.set(name, val)
  }

  const method = c.req.method
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const body = hasBody ? await c.req.raw.arrayBuffer() : undefined

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body,
      redirect: 'manual',
    })

    const outHeaders = new Headers()
    const contentType = upstream.headers.get('content-type')
    if (contentType) outHeaders.set('content-type', contentType)

    // Preserve multiple Set-Cookie headers cleanly across Cloudflare Workers / Fetch
    const getSetCookie = (upstream.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie
    if (typeof getSetCookie === 'function') {
      for (const sc of getSetCookie.call(upstream.headers)) {
        outHeaders.append('set-cookie', sc)
      }
    } else {
      const sc = upstream.headers.get('set-cookie')
      if (sc) outHeaders.set('set-cookie', sc)
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    })
  } catch {
    return c.json({ ok: false, error: 'go_api_unreachable' }, 502)
  }
})

showRoutes(app)

export default app

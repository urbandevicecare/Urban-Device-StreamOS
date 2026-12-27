import { showRoutes } from 'hono/dev'
import { createApp } from 'honox/server'
import { isAllowedAnimeHeavenVideoUrl, parseAnimeHeavenGateStreams } from './data/streamProxy'
import { resolveWebBuildId } from './data/webBuild'

const app = createApp()

// Ensure SSR HTML pages always fetch fresh state per user session instead of stale cached snapshots.
app.use('*', async (c, next) => {
  await next()
  const ct = (c.res.headers.get('content-type') ?? '').toLowerCase()
  if (ct.includes('text/html')) {
    c.res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate')
    c.res.headers.set('Vary', 'Cookie')
  }
})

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

app.on(['GET', 'HEAD'], '/api/v1/user/iptv/stream', async (c) => {
  const rawUrl = c.req.query('url') ?? ''
  const sig = c.req.query('sig') ?? ''
  if (!rawUrl || !sig) {
    return c.json({ ok: false, error: 'invalid_iptv_stream_signature' }, 403)
  }

  const rangeHeader = c.req.header('range')
  const ifRangeHeader = c.req.header('if-range')
  const upstreamHeaders = new Headers()
  if (rangeHeader) upstreamHeaders.set('range', rangeHeader)
  if (ifRangeHeader) upstreamHeaders.set('if-range', ifRangeHeader)

  const reqUrl = new URL(c.req.url)
  const targetUrl = `${resolveGoBaseUrl(c.env)}/api/v1/user/iptv/stream${reqUrl.search}`
  let upstream: Response
  try {
    upstream = await fetch(targetUrl, {
      method: c.req.method,
      headers: upstreamHeaders,
      redirect: 'follow',
    })
  } catch {
    return c.json({ ok: false, error: 'iptv_stream_proxy_unreachable' }, 502)
  }

  const outHeaders = new Headers()
  for (const name of STREAM_PROXY_HEADERS) {
    const val = upstream.headers.get(name)
    if (val) outHeaders.set(name, val)
  }
  const upstreamStatus = upstream.headers.get('x-upstream-status')
  if (upstreamStatus) outHeaders.set('x-upstream-status', upstreamStatus)
  if (!outHeaders.has('accept-ranges')) {
    outHeaders.set('accept-ranges', 'bytes')
  }

  return new Response(c.req.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  })
})

app.on(['GET', 'HEAD'], '/api/v1/image/proxy', async (c) => {
  const reqUrl = new URL(c.req.url)
  const targetUrl = `${resolveGoBaseUrl(c.env)}/api/v1/image/proxy${reqUrl.search}`
  try {
    const upstream = await fetch(targetUrl, {
      method: c.req.method,
      redirect: 'follow',
    })
    const outHeaders = new Headers()
    for (const name of ['content-type', 'cache-control', 'x-image-fallback'] as const) {
      const val = upstream.headers.get(name)
      if (val) outHeaders.set(name, val)
    }
    return new Response(c.req.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    })
  } catch {
    return c.body(null, 204)
  }
})

const AH_TARGET_RE = /^[a-fA-F0-9]{16,64}$/
const AH_EDGE_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// Resolve AnimeHeaven gate.php directly at Cloudflare's edge so VPS IP rate-limits/honeypots
// never serve the 3-second decoy clip. Falls back to the Go API if edge fetch fails.
app.get('/api/v1/anime/stream', async (c, next) => {
  const provider = (c.req.query('provider') ?? '').trim().toLowerCase()
  const target = (c.req.query('target') ?? '').trim()
  if (provider !== 'ah' || !AH_TARGET_RE.test(target)) {
    return next()
  }

  const rawRef = (c.req.query('referer') ?? '').trim()
  const safeRef = rawRef.startsWith('https://animeheaven.me/') ? rawRef : 'https://animeheaven.me/'
  try {
    const resp = await fetch('https://animeheaven.me/gate.php', {
      method: 'GET',
      headers: {
        'User-Agent': AH_EDGE_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        Cookie: `key=${target}`,
        Referer: safeRef,
      },
      redirect: 'follow',
    })
    if (resp.ok) {
      const html = await resp.text()
      const urls = parseAnimeHeavenGateStreams(html, target)
      if (urls.length > 0) {
        return c.json({
          ok: true,
          stream: {
            streamType: 'video',
            urls,
            durationSec: 0,
          },
        })
      }
    }
  } catch {
    // Fall through to Go backend API
  }
  return next()
})

app.get('/api/v1/web-version', (c) => {
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate')
  return c.json({ ok: true, buildId: resolveWebBuildId() })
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
    const cacheControl = upstream.headers.get('cache-control')
    outHeaders.set('cache-control', cacheControl || 'no-store, no-cache, must-revalidate')
    outHeaders.set('vary', 'Cookie')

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

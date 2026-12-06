import { showRoutes } from 'hono/dev'
import { createApp } from 'honox/server'

const app = createApp()

app.all('/api/v1/*', async (c) => {
  const envRecord = c.env as Record<string, unknown> | undefined
  const baseUrl =
    typeof envRecord?.GO_API_URL === 'string' && envRecord.GO_API_URL.trim() !== ''
      ? envRecord.GO_API_URL.replace(/\/+$/, '')
      : 'http://127.0.0.1:8080'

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

import { jsxRenderer } from 'hono/jsx-renderer'
import { Script } from 'honox/server'
import { isTvUserAgent } from '../data/tvEnv'

function resolveBuildCssHref(): string {
  if (!import.meta.env.PROD) return '/static/styles.css'
  try {
    const manifests = import.meta.glob('/dist/.vite/manifest.json', { eager: true }) as Record<
      string,
      { default?: Record<string, { file?: string }> }
    >
    for (const mod of Object.values(manifests)) {
      const clientFile = mod?.default?.['app/client.ts']?.file
      const m = clientFile?.match(/client-([a-zA-Z0-9_-]+)\.js/)
      if (m?.[1]) return `/static/styles.css?v=${m[1]}`
    }
  } catch {
    // fallback to default unversioned path
  }
  return '/static/styles.css'
}

export default jsxRenderer(({ children, title }, c) => {
  // Never allow browser or edge caching of SSR HTML so hashed client JS bundles & user sessions stay fresh across reloads.
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  c.header('Pragma', 'no-cache')
  c.header('Vary', 'Cookie')
  const ua = c.req.header('user-agent') ?? ''
  const tvQuery = c.req.query('tv')
  const isTvPath = c.req.path === '/tv' || c.req.path.startsWith('/tv/')
  const isServerTv = isTvPath || tvQuery === '1' || (tvQuery !== '0' && isTvUserAgent(ua))
  const cssHref = resolveBuildCssHref()

  return (
    <html lang="en" class={isServerTv ? 'tv-mode' : undefined}>
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{title ?? 'StreamOS — Minimalist TV & Media Interface'}</title>
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link rel="alternate icon" href="/favicon.ico" />
        <link rel="preconnect" href="https://image.tmdb.org" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://image.tmdb.org" />
        <link rel="preconnect" href="https://cinesrc.st" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://cinesrc.st" />
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var p=new URLSearchParams(window.location.search||'').get('tv');if(p==='0'){document.documentElement.classList.remove('tv-mode');return;}var path=window.location.pathname||'';var ua=(navigator.userAgent||'').toLowerCase();if(path==='/tv'||path.indexOf('/tv/')===0||p==='1'||window.AndroidHub||/streamostv|android tv|smarttv|smart-tv|googletv|tizen|web0s|webos|firetv|aftb|aftm|aftt|appletv|bravia|viera|playstation|cobalt|leanback|chromecast|shield|mibox|mi box|nexus player/.test(ua)){document.documentElement.classList.add('tv-mode');}}catch(e){}})();",
          }}
        />
        <link rel="stylesheet" href={cssHref} />
        <Script src="/app/client.ts" />
      </head>
      <body>
        {children}
      </body>
    </html>
  )
})

import { jsxRenderer } from 'hono/jsx-renderer'
import { Script } from 'honox/server'
import { isTvUserAgent } from '../data/tvEnv'

export default jsxRenderer(({ children, title }, c) => {
  const ua = c.req.header('user-agent') ?? ''
  const tvQuery = c.req.query('tv')
  const isServerTv = tvQuery === '1' || (tvQuery !== '0' && isTvUserAgent(ua))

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
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var p=new URLSearchParams(window.location.search||'').get('tv');if(p==='0'){document.documentElement.classList.remove('tv-mode');return;}var ua=(navigator.userAgent||'').toLowerCase();if(p==='1'||window.AndroidHub||/streamostv|android tv|smarttv|smart-tv|googletv|tizen|web0s|webos|firetv|aftb|aftm|aftt|appletv|bravia|viera|playstation|cobalt|leanback|chromecast|shield|mibox|mi box|nexus player/.test(ua)){document.documentElement.classList.add('tv-mode');}}catch(e){}})();",
          }}
        />
        <link rel="stylesheet" href="/static/styles.css" />
        {import.meta.env.PROD ? (
          <script type="module" src="/static/client.js" async />
        ) : (
          <Script src="/app/client.ts" async />
        )}
      </head>
      <body>
        <div class="ambient-backdrop" id="ambientBackdrop" aria-hidden="true" />
        {children}
      </body>
    </html>
  )
})

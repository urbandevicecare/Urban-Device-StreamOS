import { jsxRenderer } from 'hono/jsx-renderer'
import { Script } from 'honox/server'

export default jsxRenderer(({ children, title }) => {
  return (
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{title ?? 'StreamOS — Minimalist TV & Media Interface'}</title>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var ua=(navigator.userAgent||'').toLowerCase();if(window.AndroidHub||/android tv|smarttv|smart-tv|googletv|tizen|web0s|webos|firetv|aftb|aftm|aftt|appletv|bravia|viera|playstation|cobalt|leanback|chromecast|shield|mibox|mi box|nexus player/.test(ua)){document.documentElement.classList.add('tv-mode');}}catch(e){}})();",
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

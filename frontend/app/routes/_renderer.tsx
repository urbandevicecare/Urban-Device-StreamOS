import { jsxRenderer } from 'hono/jsx-renderer'
import { Script } from 'honox/server'

export default jsxRenderer(({ children, title }) => {
  return (
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{title ?? 'StreamOS — Minimalist TV & Media Interface'}</title>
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

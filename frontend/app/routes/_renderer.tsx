import { jsxRenderer } from 'hono/jsx-renderer'
import { Script } from 'honox/server'
import {
  hasStickyTvCookie,
  hasVidaaPlatformCookie,
  isTvUserAgent,
  isVidaaUserAgent,
} from '../data/tvEnv'
import { resolveBuildCssHref, resolveWebBuildId } from '../data/webBuild'

export default jsxRenderer(({ children, title }, c) => {
  // Never allow browser or edge caching of SSR HTML so hashed client JS bundles & user sessions stay fresh across reloads.
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  c.header('Pragma', 'no-cache')
  c.header('Vary', 'Cookie')
  const ua = c.req.header('user-agent') ?? ''
  const tvQuery = c.req.query('tv')
  const cookieHeader = c.req.header('cookie') ?? ''
  const isVidaaPath = c.req.path === '/vidaa' || c.req.path.startsWith('/vidaa/')
  const isTvPath = c.req.path === '/tv' || c.req.path.startsWith('/tv/') || isVidaaPath
  const isServerVidaa =
    tvQuery !== '0' && (isVidaaPath || isVidaaUserAgent(ua) || hasVidaaPlatformCookie(cookieHeader))
  const isServerTv =
    isTvPath || tvQuery === '1' || (tvQuery !== '0' && (isTvUserAgent(ua) || hasStickyTvCookie(cookieHeader)))
  const htmlClass = [isServerTv ? 'tv-mode' : '', isServerVidaa ? 'vidaa-mode' : ''].filter(Boolean).join(' ')
  const buildId = resolveWebBuildId()
  const cssHref = resolveBuildCssHref(buildId)

  return (
    <html lang="en" class={htmlClass || undefined}>
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="streamos-build" content={buildId} />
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
              "(function(){try{var p=new URLSearchParams(window.location.search||'').get('tv');if(p==='0'){document.documentElement.classList.remove('tv-mode');document.documentElement.classList.remove('vidaa-mode');document.cookie='streamos_tv_mode=; Max-Age=0; path=/; SameSite=Lax';document.cookie='streamos_tv_platform=; Max-Age=0; path=/; SameSite=Lax';return;}var path=window.location.pathname||'';var ua=(navigator.userAgent||'').toLowerCase();var ck=document.cookie||'';var hasTvCk=/(?:^|;\\s*)streamos_tv_mode=1(?:;|$)/.test(ck);var hasVidaaCk=/(?:^|;\\s*)streamos_tv_platform=vidaa(?:;|$)/.test(ck);var isVidaaPath=path==='/vidaa'||path.indexOf('/vidaa/')===0;var isTvPath=path==='/tv'||path.indexOf('/tv/')===0||isVidaaPath;var isVidaaUa=/vidaa|hisense|odin|seraphic|hbbtv|nettv|opera tv/.test(ua);var isTvUa=/streamostv|android tv|smarttv|smart-tv|googletv|tizen|web0s|webos|firetv|aftb|aftm|aftt|appletv|bravia|viera|playstation|cobalt|leanback|chromecast|shield|mibox|mi box|nexus player|vidaa|hisense|odin|seraphic|hbbtv|nettv|opera tv/.test(ua);if(isTvPath||p==='1'||window.AndroidHub||hasTvCk||isTvUa){document.documentElement.classList.add('tv-mode');if(isTvPath||p==='1'||isVidaaUa){document.cookie='streamos_tv_mode=1; path=/; SameSite=Lax';}}if(!window.AndroidHub&&(isVidaaPath||isVidaaUa||hasVidaaCk)){document.documentElement.classList.add('vidaa-mode');if(isVidaaPath||isVidaaUa){document.cookie='streamos_tv_platform=vidaa; path=/; SameSite=Lax';}}}catch(e){}})();",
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

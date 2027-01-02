const PROXY_IMAGE_HOST_RE = /(?:^|\.)(?:fetchtv\.com\.au|tvguide\.com|luciferdonghua\.in|animexin\.dev|animeheaven\.me)$/i
const TMDB_SMALL_SIZE_RE = /\/t\/p\/w(?:92|154|185|300|342|500|780)\//i
const TMDB_POSTER_SMALL_RE = /\/t\/p\/w(?:92|154|185|300|342|500)\//i
const YT_THUMB_RE = /\/(?:default|mqdefault|hqdefault|sddefault)\.jpg$/i
const TVMAZE_MEDIUM_RE = /\/uploads\/images\/medium_(?:portrait|landscape)\//i
const MAL_SMALL_THUMB_RE = /(\d+)(?:t|m)\.(jpg|jpeg|webp)$/i
const WP_DIM_SUFFIX_RE = /-(\d{2,4})x(\d{2,4})(?=\.(?:jpe?g|png|webp)$)/i

function unwrapProxyImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed.startsWith('/api/v1/image/proxy?')) return trimmed
  try {
    const parsed = new URL(trimmed, 'https://streamos.local')
    const inner = parsed.searchParams.get('url')
    return inner && /^https?:\/\//i.test(inner) ? inner : trimmed
  } catch {
    return trimmed
  }
}

/**
 * Normalizes image URLs for HTTPS pages so insecure http:// logos/icons/posters
 * and hotlink/ORB-blocked EPG image hosts (e.g. fetchtv.com.au, tvguide.com)
 * proxy cleanly instead of triggering Mixed Content or ERR_BLOCKED_BY_ORB.
 */
export function sanitizeImageUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('/') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return trimmed
  }
  if (parsed.protocol === 'http:') {
    return `/api/v1/image/proxy?url=${encodeURIComponent(trimmed)}`
  }
  if (parsed.protocol === 'https:' && PROXY_IMAGE_HOST_RE.test(parsed.hostname)) {
    return `/api/v1/image/proxy?url=${encodeURIComponent(trimmed)}`
  }
  return trimmed
}

/**
 * Upgrades small thumbnail URLs (TMDB, YouTube, TVMaze, MyAnimeList, WordPress/CDN thumbs)
 * to crisp HD variants for hero carousels, backdrops, and large featured covers.
 */
export function upgradeHeroImageUrl(rawUrl?: string | null): string {
  const trimmed = unwrapProxyImageUrl(rawUrl ?? '')
  if (!trimmed) return ''
  if (trimmed.startsWith('/') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return sanitizeImageUrl(trimmed)
  }
  const host = parsed.hostname.toLowerCase()
  if (host === 'image.tmdb.org' || host.endsWith('.tmdb.org')) {
    parsed.pathname = parsed.pathname.replace(TMDB_SMALL_SIZE_RE, '/t/p/w1280/')
  } else if (host === 'i.ytimg.com' || host === 'img.youtube.com') {
    parsed.pathname = parsed.pathname.replace(YT_THUMB_RE, '/hq720.jpg')
  } else if (host === 'static.tvmaze.com') {
    parsed.pathname = parsed.pathname.replace(TVMAZE_MEDIUM_RE, '/uploads/images/original_untouched/')
  } else if (host === 'cdn.myanimelist.net') {
    parsed.pathname = parsed.pathname.replace(MAL_SMALL_THUMB_RE, '$1l.$2')
  } else {
    const dimMatch = parsed.pathname.match(WP_DIM_SUFFIX_RE)
    if (dimMatch) {
      const w = Number.parseInt(dimMatch[1], 10)
      const h = Number.parseInt(dimMatch[2], 10)
      if ((Number.isFinite(w) && w < 900) || (Number.isFinite(h) && h < 900)) {
        parsed.pathname = parsed.pathname.replace(WP_DIM_SUFFIX_RE, '')
      }
    }
    for (const key of ['w', 'width']) {
      const val = parsed.searchParams.get(key)
      if (val && /^\d+$/.test(val)) {
        const n = Number.parseInt(val, 10)
        if (n > 0 && n <= 640) {
          parsed.searchParams.set(key, '1280')
        }
      }
    }
    const resizeVal = parsed.searchParams.get('resize')
    if (resizeVal) {
      const parts = resizeVal.split(',').map((p) => Number.parseInt(p.trim(), 10))
      if (parts.length >= 1 && Number.isFinite(parts[0]) && parts[0] > 0 && parts[0] <= 640) {
        parsed.searchParams.delete('resize')
      }
    }
  }
  return sanitizeImageUrl(parsed.toString())
}

/**
 * Upgrades card/poster thumbnails (TMDB, YouTube, TVMaze, MAL, WordPress) to crisp HD
 * sizes so posters render sharply on large 1080p/4K TV screens.
 */
export function upgradePosterImageUrl(rawUrl?: string | null): string {
  const trimmed = unwrapProxyImageUrl(rawUrl ?? '')
  if (!trimmed) return ''
  if (trimmed.startsWith('/') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return sanitizeImageUrl(trimmed)
  }
  const host = parsed.hostname.toLowerCase()
  if (host === 'image.tmdb.org' || host.endsWith('.tmdb.org')) {
    parsed.pathname = parsed.pathname.replace(TMDB_POSTER_SMALL_RE, '/t/p/w780/')
  } else if (host === 'i.ytimg.com' || host === 'img.youtube.com') {
    parsed.pathname = parsed.pathname.replace(YT_THUMB_RE, '/hq720.jpg')
  } else if (host === 'static.tvmaze.com') {
    parsed.pathname = parsed.pathname.replace(TVMAZE_MEDIUM_RE, '/uploads/images/original_untouched/')
  } else if (host === 'cdn.myanimelist.net') {
    parsed.pathname = parsed.pathname.replace(MAL_SMALL_THUMB_RE, '$1l.$2')
  } else {
    const dimMatch = parsed.pathname.match(WP_DIM_SUFFIX_RE)
    if (dimMatch) {
      const w = Number.parseInt(dimMatch[1], 10)
      const h = Number.parseInt(dimMatch[2], 10)
      if ((Number.isFinite(w) && w < 700) || (Number.isFinite(h) && h < 700)) {
        parsed.pathname = parsed.pathname.replace(WP_DIM_SUFFIX_RE, '')
      }
    }
    for (const key of ['w', 'width']) {
      const val = parsed.searchParams.get(key)
      if (val && /^\d+$/.test(val)) {
        const n = Number.parseInt(val, 10)
        if (n > 0 && n <= 640) {
          parsed.searchParams.set(key, '780')
        }
      }
    }
    const resizeVal = parsed.searchParams.get('resize')
    if (resizeVal) {
      const parts = resizeVal.split(',').map((p) => Number.parseInt(p.trim(), 10))
      if (parts.length >= 1 && Number.isFinite(parts[0]) && parts[0] > 0 && parts[0] <= 640) {
        parsed.searchParams.delete('resize')
      }
    }
  }
  return sanitizeImageUrl(parsed.toString())
}

/**
 * Falls back once to the original sanitized URL if an upgraded HD image returns 404.
 */
export function fallbackToOriginalImageOnError(
  img: HTMLImageElement,
  rawUrl?: string | null,
  hideOnSecondError = false,
): void {
  if (!img.dataset.hdFallback) {
    img.dataset.hdFallback = '1'
    const fallback = sanitizeImageUrl(rawUrl)
    if (fallback && img.src !== fallback) {
      img.src = fallback
      return
    }
  }
  if (hideOnSecondError) {
    img.style.display = 'none'
  }
}

/**
 * Retries a failed external image via the StreamOS image proxy once (handling hotlink/Cloudflare
 * blocks on anime/donghua hosts), then hides the element if the proxy also fails.
 */
export function fallbackImageWithProxyOnError(
  img: HTMLImageElement,
  rawUrl?: string | null,
): void {
  const unwrapped = unwrapProxyImageUrl(rawUrl ?? '')
  const curSrc = img.getAttribute('src') || img.src || ''
  if (!img.dataset.hdFallback && unwrapped) {
    img.dataset.hdFallback = '1'
    const originalSanitized = sanitizeImageUrl(unwrapped)
    if (originalSanitized && curSrc !== originalSanitized) {
      img.src = originalSanitized
      return
    }
  }
  if (!img.dataset.proxyFallback && /^https?:\/\//i.test(unwrapped)) {
    const proxied = `/api/v1/image/proxy?url=${encodeURIComponent(unwrapped)}`
    if (!curSrc.includes('/api/v1/image/proxy?')) {
      img.dataset.proxyFallback = '1'
      img.src = proxied
      return
    }
  }
  img.style.display = 'none'
}

/**
 * Hides decorative/EPG/channel images cleanly if the proxy returned the 1x1
 * transparent fallback PNG or if loading failed.
 */
export function hideIfFallbackImage(img: HTMLImageElement): void {
  if (img.naturalWidth <= 1 && img.naturalHeight <= 1) {
    img.style.display = 'none'
  }
}

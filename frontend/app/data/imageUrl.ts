const PROXY_IMAGE_HOST_RE = /(?:^|\.)(?:fetchtv\.com\.au|tvguide\.com)$/i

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
 * Hides decorative/EPG/channel images cleanly if the proxy returned the 1x1
 * transparent fallback PNG or if loading failed.
 */
export function hideIfFallbackImage(img: HTMLImageElement): void {
  if (img.naturalWidth <= 1 && img.naturalHeight <= 1) {
    img.style.display = 'none'
  }
}

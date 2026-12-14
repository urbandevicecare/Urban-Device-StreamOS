const FETCHTV_HOST_RE = /(?:^|\.)fetchtv\.com\.au$/i

/**
 * Normalizes image URLs for HTTPS pages so insecure http:// logos/icons/posters
 * and flaky EPG image hosts (e.g. fetchtv.com.au) never trigger Mixed Content
 * warnings or 404 console errors.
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
  if (parsed.protocol === 'https:' && FETCHTV_HOST_RE.test(parsed.hostname)) {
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

/** Only request larger renditions for the full-size stage. */
export function stageImageUrl(raw?: string | null): string {
  return sanitizeImageUrl(raw).replace(
    /^(https:\/\/image\.tmdb\.org\/t\/p\/)w(?:92|154|185|300|342|500|780)\/(?=[^?#]+$)/,
    '$1w1280/',
  )
}

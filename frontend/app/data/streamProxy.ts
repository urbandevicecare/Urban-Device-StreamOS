const ANIMEHEAVEN_CDN_HOST_RE = /^[a-z0-9-]+\.animeheaven\.me$/i

/**
 * Validates that a stream URL targets a known AnimeHeaven CDN video endpoint
 * so the streaming proxy cannot be used as an open SSRF relay.
 */
export function isAllowedAnimeHeavenVideoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.port !== '') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  if (!ANIMEHEAVEN_CDN_HOST_RE.test(parsed.hostname)) return false
  return parsed.pathname === '/video.mp4'
}

/**
 * Rewrites AnimeHeaven CDN MP4 URLs through the same-origin proxy endpoint
 * so browsers do not send `Sec-Fetch-Site: cross-site` (which AnimeHeaven rejects with 400).
 */
export function resolvePlayableVideoUrl(rawUrl: string): string {
  if (!isAllowedAnimeHeavenVideoUrl(rawUrl)) {
    return rawUrl
  }
  return `/api/v1/stream/proxy?url=${encodeURIComponent(rawUrl.trim())}`
}

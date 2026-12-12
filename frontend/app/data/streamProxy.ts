const ANIMEHEAVEN_CDN_HOST_RE = /^[a-z0-9-]+\.animeheaven\.me$/i
const AH_HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const AH_VID_BLOCK_RE = /<video\b[^>]*\bid\s*=\s*['"]vid['"][^>]*>([\s\S]*?)<\/video>/i
const AH_SOURCE_SRC_RE = /<source[^>]+src=['"](https:\/\/[^'"]+video\.mp4[^'"]*)['"]/gi
const AH_DECOY_SUFFIX = '3c8cd9cc129bd13fc7407fa81220'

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
 * Detects AnimeHeaven's 3-second anti-bot/honeypot redirect clip whose query hash does not
 * match the requested episode key or uses a doubled 16+16 hex decoy token.
 * Non-AnimeHeaven URLs (e.g. AnimeGG /api/v1/sports/proxy or MegaPlay embeds) always return false.
 */
export function isAnimeHeavenDecoyUrl(rawUrl: string, expectedKey?: string): boolean {
  let candidate = rawUrl.trim()
  if (!candidate) return false
  if (candidate.startsWith('/api/v1/stream/proxy?')) {
    const uIdx = candidate.indexOf('url=')
    if (uIdx >= 0) {
      const rest = candidate.slice(uIdx + 4).split('&')[0] ?? ''
      try {
        candidate = decodeURIComponent(rest)
      } catch {
        return false
      }
    }
  }
  if (!isAllowedAnimeHeavenVideoUrl(candidate)) return false
  const qIdx = candidate.indexOf('?')
  if (qIdx < 0 || qIdx + 1 >= candidate.length) return false
  const parts = candidate.slice(qIdx + 1).split('&')
  const first = (parts[0] ?? '').trim().toLowerCase()
  if (first.endsWith(AH_DECOY_SUFFIX)) return true
  const want = (expectedKey ?? '').trim().toLowerCase()
  if (want && first && first !== want) return true
  if (parts.length >= 2) {
    const tok = (parts[1] ?? '').trim()
    if (tok.length === 32 && tok.slice(0, 16) === tok.slice(16)) return true
  }
  return false
}

/**
 * Extracts real AnimeHeaven episode MP4 URLs from gate.php HTML, skipping HTML comments
 * and rejecting 3-second anti-bot decoy redirect clips.
 */
export function parseAnimeHeavenGateStreams(htmlBody: string, expectedKey: string): string[] {
  const clean = htmlBody.replace(AH_HTML_COMMENT_RE, '')
  const seen = new Set<string>()
  const urls: string[] = []
  const collect = (chunk: string) => {
    AH_SOURCE_SRC_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = AH_SOURCE_SRC_RE.exec(chunk)) !== null) {
      const candidate = (m[1] ?? '').replace(/&amp;/g, '&').trim()
      if (!isAllowedAnimeHeavenVideoUrl(candidate) || seen.has(candidate)) continue
      if (isAnimeHeavenDecoyUrl(candidate, expectedKey)) continue
      seen.add(candidate)
      urls.push(candidate)
    }
  }
  const vidMatch = AH_VID_BLOCK_RE.exec(clean)
  if (vidMatch?.[1]) {
    collect(vidMatch[1])
  }
  collect(clean)
  return urls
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

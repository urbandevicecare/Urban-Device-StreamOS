export interface ResolvedShowArtwork {
  backdropUrl?: string
  posterUrl?: string
}

const GENERIC_PROGRAM_TITLE_RE =
  /^(?:live|live\s+tv|live\s+broadcast|off\s+air|no\s+epg|no\s+information|to\s+be\s+announced|tba|tbd|programming|channel|stream|news|weather|music|sports?|movie|series|episode\s*\d+|program\s*\d+)$/i

const showArtMemoryCache = new Map<string, ResolvedShowArtwork | null>()
const showArtInFlight = new Map<string, Promise<ResolvedShowArtwork | null>>()

function normalizeTitleKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ')
}

function normalizeUrlForCompare(raw?: string): string {
  return (raw ?? '').trim().split('#')[0].split('?')[0].toLowerCase()
}

/**
 * Determines whether a card needs automatic advertised-show artwork lookup.
 * Returns true when there are no team crests, the title looks like a real show/event,
 * and the current cover is missing or is merely the channel's station logo.
 */
export function shouldResolveProgramArtwork(opts: {
  title?: string
  coverUrl?: string
  channelLogo?: string
  hasTeamCrests?: boolean
}): boolean {
  if (opts.hasTeamCrests) return false
  const cleanTitle = (opts.title ?? '').trim().replace(/\s+/g, ' ')
  if (cleanTitle.length < 2 || GENERIC_PROGRAM_TITLE_RE.test(cleanTitle)) {
    return false
  }
  const cover = (opts.coverUrl ?? '').trim()
  if (!cover) return true
  const coverNorm = normalizeUrlForCompare(cover)
  const logoNorm = normalizeUrlForCompare(opts.channelLogo)
  if (logoNorm && coverNorm === logoNorm) return true
  return false
}

export function clearShowArtCacheForTest(): void {
  showArtMemoryCache.clear()
  showArtInFlight.clear()
}

/**
 * Fetches and caches advertised show artwork (backdrop/poster) via /api/v1/livetv/program-meta.
 * Deduplicates concurrent requests for the same show title across all cards in the session.
 */
export function resolveProgramArtworkCached(
  rawTitle: string,
  category = '',
): Promise<ResolvedShowArtwork | null> {
  const cleanTitle = rawTitle.trim().replace(/\s+/g, ' ')
  const key = normalizeTitleKey(cleanTitle)
  if (!key || GENERIC_PROGRAM_TITLE_RE.test(cleanTitle)) {
    return Promise.resolve(null)
  }
  if (showArtMemoryCache.has(key)) {
    return Promise.resolve(showArtMemoryCache.get(key) ?? null)
  }
  const existing = showArtInFlight.get(key)
  if (existing) return existing

  const req = import('./apiClient')
    .then(({ ApiClient }) => ApiClient.getLiveProgramMeta(cleanTitle, category))
    .then((res) => {
      if (!res?.ok || (!res.backdropUrl && !res.posterUrl)) {
        showArtMemoryCache.set(key, null)
        return null
      }
      const result: ResolvedShowArtwork = {
        backdropUrl: res.backdropUrl || res.posterUrl || undefined,
        posterUrl: res.posterUrl || res.backdropUrl || undefined,
      }
      showArtMemoryCache.set(key, result)
      return result
    })
    .catch(() => {
      return null
    })
    .finally(() => {
      showArtInFlight.delete(key)
    })

  showArtInFlight.set(key, req)
  return req
}

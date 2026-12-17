import type { ApiMediaItem } from './apiClient'

export interface CineHdServerSpec {
  id: 'cinesrc' | 'cinesrc_light' | 'cinesrc_comet' | 'cinesrc_erebus' | 'vidfast' | 'vidcore' | 'cinemaos' | 'vidlink' | 'vidify'
  label: string
}

export const CINEHD_SERVERS: readonly CineHdServerSpec[] = [
  { id: 'cinesrc', label: 'Server 1 · CineSrc Flux' },
  { id: 'cinesrc_light', label: 'Server 2 · CineSrc Light' },
  { id: 'cinesrc_comet', label: 'Server 3 · CineSrc Comet' },
  { id: 'cinesrc_erebus', label: 'Server 4 · CineSrc Erebus' },
  { id: 'vidfast', label: 'Server 5 · VidFast' },
  { id: 'vidcore', label: 'Server 6 · Vidcore' },
  { id: 'cinemaos', label: 'Server 7 · CinemaOS' },
  { id: 'vidlink', label: 'Server 8 · VidLink Pro' },
  { id: 'vidify', label: 'Server 9 · Vidify' },
]

const DESKTOP_UNSAFE_CINEHD_HOST_RE = /vidcore\.(?:net|io)|cinemaos\.tech|vidlink\.pro|play\.xpass\.top/i

/**
 * Returns true when running inside the Android TV APK WebView, which blocks popups natively
 * via onCreateWindow + iframe_bridge.js even for unsandboxed embeds.
 */
export function hasNativePopupBlocker(): boolean {
  return typeof window !== 'undefined' && Boolean(window.AndroidHub)
}

/**
 * Allows sandbox-incompatible CineHD hosts (cinemaos.tech, vidlink.pro) only when native popup
 * blocking is active; regular web browsers restrict CineHD to sandbox-safe servers.
 */
export function isDesktopAllowedCineHdUrl(url: string, allowUnsandboxed = hasNativePopupBlocker()): boolean {
  if (allowUnsandboxed) return true
  return !DESKTOP_UNSAFE_CINEHD_HOST_RE.test(url)
}

/**
 * Filters out sandbox-incompatible CineHD servers (cinemaos.tech, vidlink.pro) on regular web
 * browsers while keeping label-to-URL alignment intact. Falls back to the original list only if
 * filtering would leave zero URLs.
 */
export function filterCineHdMirrors(
  urls: readonly string[],
  labels: readonly string[] = [],
  allowUnsandboxed = hasNativePopupBlocker(),
): { urls: string[]; labels: string[] } {
  if (allowUnsandboxed || urls.length === 0) {
    return {
      urls: [...urls],
      labels: labels.slice(0, urls.length),
    }
  }
  const keptUrls: string[] = []
  const keptLabels: string[] = []
  const hasLabels = labels.length === urls.length
  for (let i = 0; i < urls.length; i++) {
    const u = urls[i]
    if (!isDesktopAllowedCineHdUrl(u, false)) continue
    keptUrls.push(u)
    if (hasLabels) {
      keptLabels.push(labels[i])
    } else if (i < labels.length && labels[i]) {
      keptLabels.push(labels[i])
    }
  }
  if (keptUrls.length === 0) {
    return {
      urls: [...urls],
      labels: labels.slice(0, urls.length),
    }
  }
  return { urls: keptUrls, labels: keptLabels }
}

export function isFreeCineHdItem(
  item?: Pick<ApiMediaItem, 'id' | 'provider' | 'tmdbId'> | null,
): boolean {
  if (!item) return false
  if (item.provider === 'cinehd' || item.provider === 'trakt_preview') return true
  if (item.id.startsWith('tmdb_') || item.id.startsWith('trakt_')) return true
  return false
}

export function extractTmdbIdFromMediaItem(
  item?: Pick<ApiMediaItem, 'id' | 'tmdbId' | 'detailUrl'> | null,
): number {
  if (!item) return 0
  if (typeof item.tmdbId === 'number' && Number.isFinite(item.tmdbId) && item.tmdbId > 0) {
    return Math.floor(item.tmdbId)
  }
  const idMatch = (item.id ?? '').match(/^tmdb_(?:movie|series|tv)_(\d+)$/i)
  if (idMatch?.[1]) {
    const parsed = Number(idMatch[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  const detailMatch = (item.detailUrl ?? '').match(/[?&]tmdbId=(\d+)/i)
  if (detailMatch?.[1]) {
    const parsed = Number(detailMatch[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 0
}

export function buildCineHdEmbedUrl(
  serverId: CineHdServerSpec['id'],
  format: string,
  tmdbId: number,
  season = 1,
  episode = 1,
): string {
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return ''
  const id = Math.floor(tmdbId)
  const isMovie = format === 'movie' || format === 'movies'
  const s = Number.isFinite(season) && season > 0 ? Math.floor(season) : 1
  const e = Number.isFinite(episode) && episode > 0 ? Math.floor(episode) : 1
  const buildCineSrc = (lastServer: string) =>
    isMovie
      ? `https://cinesrc.st/embed/movie/${id}?prioritize=true&lastserver=${lastServer}`
      : `https://cinesrc.st/embed/tv/${id}?s=${s}&e=${e}&prioritize=true&lastserver=${lastServer}`
  switch (serverId) {
    case 'cinesrc':
      return buildCineSrc('flux')
    case 'cinesrc_light':
      return buildCineSrc('light')
    case 'cinesrc_comet':
      return buildCineSrc('comet')
    case 'cinesrc_erebus':
      return buildCineSrc('erebus')
    case 'vidfast':
      return isMovie ? `https://vidfast.vc/movie/${id}` : `https://vidfast.vc/tv/${id}/${s}/${e}`
    case 'vidcore':
      return isMovie ? `https://vidcore.io/movie/${id}` : `https://vidcore.io/tv/${id}/${s}/${e}`
    case 'cinemaos':
      return isMovie ? `https://cinemaos.tech/player/${id}` : `https://cinemaos.tech/player/${id}/${s}/${e}`
    case 'vidlink':
      return isMovie ? `https://vidlink.pro/movie/${id}` : `https://vidlink.pro/tv/${id}/${s}/${e}`
    case 'vidify':
      return isMovie ? `https://play.xpass.top/e/movie/${id}` : `https://play.xpass.top/e/tv/${id}/${s}/${e}`
  }
}

export interface CineHdResolvedSource {
  id: string
  label: string
  url: string
  sourceType: 'iframe'
  quality: string
}

export function buildCineHdSources(
  format: string,
  tmdbId: number,
  season = 1,
  episode = 1,
  allowUnsandboxed = hasNativePopupBlocker(),
): CineHdResolvedSource[] {
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return []
  const isMovie = format === 'movie' || format === 'movies'
  const s = isMovie ? 1 : Number.isFinite(season) && season > 0 ? Math.floor(season) : 1
  const e = isMovie ? 1 : Number.isFinite(episode) && episode > 0 ? Math.floor(episode) : 1
  const servers = allowUnsandboxed
    ? CINEHD_SERVERS
    : CINEHD_SERVERS.filter((srv) => isDesktopAllowedCineHdUrl(buildCineHdEmbedUrl(srv.id, 'movie', 1), false))
  return servers.map((srv) => ({
    id: `cinehd:${srv.id}:${Math.floor(tmdbId)}:${s}:${e}`,
    label: srv.label,
    url: buildCineHdEmbedUrl(srv.id, format, tmdbId, s, e),
    sourceType: 'iframe' as const,
    quality: 'HD',
  }))
}

export function buildTitleDetailUrl(
  item: Pick<ApiMediaItem, 'id' | 'title' | 'format' | 'tmdbId'>,
  autoplay = false,
): string {
  const params = new URLSearchParams()
  if (autoplay) params.set('autoplay', '1')
  if (item.tmdbId && item.tmdbId > 0) params.set('tmdbId', String(item.tmdbId))
  if (item.id.startsWith('trakt_') || item.id.startsWith('tmdb_')) {
    if (item.title) params.set('title', item.title)
    if (item.format) params.set('format', item.format)
  }
  const qs = params.toString()
  return `/title/${encodeURIComponent(item.id)}${qs ? `?${qs}` : ''}`
}

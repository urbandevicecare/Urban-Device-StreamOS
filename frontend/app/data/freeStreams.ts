import type { ApiMediaItem } from './apiClient'

export interface CineHdServerSpec {
  id: 'vidcore' | 'cinemaos' | 'xpass' | 'vidlink' | 'cinesrc'
  label: string
}

export const CINEHD_SERVERS: readonly CineHdServerSpec[] = [
  { id: 'vidcore', label: 'Server 1 · Vidcore' },
  { id: 'cinemaos', label: 'Server 2 · CinemaOS' },
  { id: 'xpass', label: 'Server 3 · Vidify' },
  { id: 'vidlink', label: 'Server 4 · VidLink Pro' },
  { id: 'cinesrc', label: 'Server 5 · CineSrc' },
]

export function isFreeCineHdItem(
  item?: Pick<ApiMediaItem, 'id' | 'provider' | 'tmdbId'> | null,
): boolean {
  if (!item) return false
  if (item.provider === 'cinehd' || item.provider === 'trakt_preview') return true
  if (item.id.startsWith('tmdb_') || item.id.startsWith('trakt_')) return true
  return false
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
  switch (serverId) {
    case 'vidcore':
      return isMovie ? `https://vidcore.net/movie/${id}` : `https://vidcore.net/tv/${id}/${s}/${e}`
    case 'cinemaos':
      return isMovie ? `https://cinemaos.tech/player/${id}` : `https://cinemaos.tech/player/${id}/${s}/${e}`
    case 'xpass':
      return isMovie ? `https://play.xpass.top/e/movie/${id}` : `https://play.xpass.top/e/tv/${id}/${s}/${e}`
    case 'vidlink':
      return isMovie ? `https://vidlink.pro/movie/${id}` : `https://vidlink.pro/tv/${id}/${s}/${e}`
    case 'cinesrc':
      return isMovie ? `https://cinesrc.st/embed/movie/${id}` : `https://cinesrc.st/embed/tv/${id}?s=${s}&e=${e}`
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
): CineHdResolvedSource[] {
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return []
  const isMovie = format === 'movie' || format === 'movies'
  const s = isMovie ? 1 : Number.isFinite(season) && season > 0 ? Math.floor(season) : 1
  const e = isMovie ? 1 : Number.isFinite(episode) && episode > 0 ? Math.floor(episode) : 1
  return CINEHD_SERVERS.map((srv) => ({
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

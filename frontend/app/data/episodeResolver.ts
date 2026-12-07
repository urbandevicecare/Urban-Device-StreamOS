import { ApiClient, type ApiMediaItem } from './apiClient'
import type { Episode } from './catalog'

export interface EpisodeResolveOutcome {
  ok: boolean
  urls: string[]
  sourceType: 'iframe' | 'hls' | 'direct_url' | 'video' | undefined
  errorMsg?: string
  deactivated?: boolean
  deleted?: boolean
}

/**
 * Resolves playable stream URLs + mirrors for a title episode, handling AnimeHeaven/LuciferDonghua
 * providers as well as direct item sources, and reports broken media items to health tracking.
 */
export async function resolveEpisodePlayback(opts: {
  provider?: string
  target?: string
  referer?: string
  mediaItem?: ApiMediaItem
  episode?: Episode & { target?: string }
  fallbackSeason?: number
  fallbackEpNum?: number
}): Promise<EpisodeResolveOutcome> {
  const { provider, target, referer, mediaItem, episode } = opts
  const epNum = episode?.ep ?? opts.fallbackEpNum ?? 1
  const season = episode?.season ?? opts.fallbackSeason ?? 1

  if (target && (provider === 'ah' || provider === 'ld')) {
    try {
      const res = await ApiClient.resolveAnimeStream(provider, target, referer ?? '')
      const urls = res.stream?.urls ?? []
      if (urls.length === 0) {
        let deactivated = false
        let deleted = false
        if (mediaItem?.id) {
          const h = await ApiClient.reportPlaybackHealth({
            kind: 'media',
            id: mediaItem.id,
            status: 'failed',
            reason: 'no_playable_stream',
          }).catch(() => null)
          deactivated = Boolean(h?.deactivated)
          deleted = Boolean(h?.deleted)
        }
        return {
          ok: false,
          urls: [],
          sourceType: undefined,
          deactivated,
          deleted,
          errorMsg:
            deactivated || deleted
              ? 'Offline or missing stream detected — automatically hidden from catalog.'
              : 'No playable stream returned for this episode.',
        }
      }
      if (mediaItem?.id) {
        void ApiClient.recordProgress({
          mediaItemId: mediaItem.id,
          season,
          episode: epNum,
          progressPct: 15,
        }).catch(() => {})
      }
      return {
        ok: true,
        urls,
        sourceType: res.stream.streamType,
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to resolve episode stream'
      let deactivated = false
      let deleted = false
      if (mediaItem?.id) {
        const h = await ApiClient.reportPlaybackHealth({
          kind: 'media',
          id: mediaItem.id,
          status: 'failed',
          reason: `resolve_failed: ${msg}`,
        }).catch(() => null)
        deactivated = Boolean(h?.deactivated)
        deleted = Boolean(h?.deleted)
      }
      return {
        ok: false,
        urls: [],
        sourceType: undefined,
        deactivated,
        deleted,
        errorMsg:
          deactivated || deleted
            ? 'Offline or missing stream detected — automatically hidden from catalog.'
            : msg,
      }
    }
  }

  const matchedSources =
    mediaItem?.sources?.filter((s) => s.episode === epNum && (s.season === undefined || s.season === season)) ?? []
  const fallbackSources = matchedSources.length > 0 ? matchedSources : mediaItem?.sources ?? []
  const urls = fallbackSources.map((s) => s.url).filter(Boolean)
  if (urls.length > 0 && mediaItem?.id) {
    void ApiClient.recordProgress({
      mediaItemId: mediaItem.id,
      season,
      episode: epNum,
      progressPct: 15,
    }).catch(() => {})
  }
  return {
    ok: urls.length > 0,
    urls,
    sourceType: fallbackSources[0]?.sourceType,
    errorMsg: urls.length > 0 ? undefined : 'No playable stream attached to this title yet.',
  }
}

import { ApiClient, type ApiMediaItem, type StreamResolutionDTO } from './apiClient'
import type { Episode } from './catalog'
import { isAnimeHeavenDecoyUrl } from './streamProxy'

async function resolveEpisodeViaAndroidHub(
  provider: string,
  target: string,
  referer: string,
): Promise<StreamResolutionDTO | null> {
  if (typeof window === 'undefined' || typeof window.AndroidHub?.resolveEpisodeStream !== 'function') {
    return null
  }
  const cbId = `ahcb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  return new Promise((resolve) => {
    let settled = false
    const prevHandler = window.__onAndroidHubResult
    const finish = (val: StreamResolutionDTO | null) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      if (window.__onAndroidHubResult === handler) {
        window.__onAndroidHubResult = prevHandler
      }
      resolve(val)
    }
    const handler = (id: string, payload: unknown) => {
      if (id !== cbId) {
        prevHandler?.(id, payload)
        return
      }
      const rec = payload as { ok?: boolean; stream?: StreamResolutionDTO } | null
      finish(rec?.ok && rec.stream ? rec.stream : null)
    }
    window.__onAndroidHubResult = handler
    const timer = window.setTimeout(() => finish(null), 7000)
    try {
      window.AndroidHub?.resolveEpisodeStream?.(cbId, provider, target, referer)
    } catch {
      finish(null)
    }
  })
}

export interface EpisodeResolveOutcome {
  ok: boolean
  urls: string[]
  sourceType: 'iframe' | 'hls' | 'direct_url' | 'video' | undefined
  errorMsg?: string
  deactivated?: boolean
  deleted?: boolean
  episodeHidden?: boolean
  episodeDeleted?: boolean
}

/**
 * Resolves playable stream URLs + mirrors for a title episode, handling AnimeHeaven/LuciferDonghua
 * providers as well as direct item sources, and reports broken episodes/media items to health tracking.
 */
export async function resolveEpisodePlayback(opts: {
  provider?: string
  target?: string
  referer?: string
  mediaItem?: ApiMediaItem
  episode?: Episode & { target?: string }
  fallbackSeason?: number
  fallbackEpNum?: number
  recordProgress?: boolean
}): Promise<EpisodeResolveOutcome> {
  const { provider, target, referer, mediaItem, episode, recordProgress = false } = opts
  const epNum = episode?.ep ?? opts.fallbackEpNum ?? 1
  const season = episode?.season ?? opts.fallbackSeason ?? 1
  const epTitle = episode?.title

  if (target && (provider === 'ah' || provider === 'ld' || provider === 'ha')) {
    try {
      let rawUrls: string[] = []
      let resolvedType: StreamResolutionDTO['streamType'] | undefined
      // On Android TV APK, resolve AnimeHeaven natively from residential Wi-Fi IP first to avoid
      // datacenter IP honeypots, then seamlessly fall back to backend/AnimeGG if empty or on web.
      if (provider === 'ah' && typeof window !== 'undefined' && typeof window.AndroidHub?.resolveEpisodeStream === 'function') {
        const nativeStream = await resolveEpisodeViaAndroidHub(provider, target, referer ?? '')
        if (nativeStream?.urls?.length) {
          rawUrls = nativeStream.urls.filter((u) => !isAnimeHeavenDecoyUrl(u, target))
          resolvedType = nativeStream.streamType
        }
      }
      if (rawUrls.length === 0) {
        const res = await ApiClient.resolveAnimeStream(provider, target, referer ?? '', {
          mediaId: mediaItem?.id,
          showTitle: mediaItem?.title,
          season,
          episode: epNum,
          episodeTitle: epTitle,
        }).catch(() => ({ ok: false, stream: undefined as StreamResolutionDTO | undefined }))
        rawUrls = res.stream?.urls ?? []
        resolvedType = res.stream?.streamType
      }
      const urls = provider === 'ah' ? rawUrls.filter((u) => !isAnimeHeavenDecoyUrl(u, target)) : rawUrls
      if (urls.length === 0) {
        let deactivated = false
        let deleted = false
        let episodeHidden = false
        let episodeDeleted = false
        if (mediaItem?.id) {
          const h = await ApiClient.reportPlaybackHealth({
            kind: 'media',
            id: mediaItem.id,
            status: 'failed',
            reason: 'no_playable_stream',
            season,
            episode: epNum,
            episodeTitle: epTitle,
            target,
          }).catch(() => null)
          deactivated = Boolean(h?.deactivated)
          deleted = Boolean(h?.deleted)
          episodeHidden = Boolean(h?.episodeHidden)
          episodeDeleted = Boolean(h?.episodeDeleted)
        }
        return {
          ok: false,
          urls: [],
          sourceType: undefined,
          deactivated,
          deleted,
          episodeHidden,
          episodeDeleted,
          errorMsg:
            episodeHidden || episodeDeleted
              ? 'Episode stream is unavailable or missing — automatically hidden and admin notified.'
              : deactivated || deleted
                ? 'Offline or missing stream detected — automatically hidden from catalog.'
                : 'No playable stream returned for this episode.',
        }
      }
      if (mediaItem?.id && recordProgress) {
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
        sourceType: resolvedType ?? 'video',
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to resolve episode stream'
      let deactivated = false
      let deleted = false
      let episodeHidden = false
      let episodeDeleted = false
      if (mediaItem?.id) {
        const h = await ApiClient.reportPlaybackHealth({
          kind: 'media',
          id: mediaItem.id,
          status: 'failed',
          reason: `resolve_failed: ${msg}`,
          season,
          episode: epNum,
          episodeTitle: epTitle,
          target,
        }).catch(() => null)
        deactivated = Boolean(h?.deactivated)
        deleted = Boolean(h?.deleted)
        episodeHidden = Boolean(h?.episodeHidden)
        episodeDeleted = Boolean(h?.episodeDeleted)
      }
      return {
        ok: false,
        urls: [],
        sourceType: undefined,
        deactivated,
        deleted,
        episodeHidden,
        episodeDeleted,
        errorMsg:
          episodeHidden || episodeDeleted
            ? 'Episode stream is unavailable or missing — automatically hidden and admin notified.'
            : deactivated || deleted
              ? 'Offline or missing stream detected — automatically hidden from catalog.'
              : msg,
      }
    }
  }

  const matchedSources =
    mediaItem?.sources?.filter((s) => s.episode === epNum && (s.season === undefined || s.season === season)) ?? []
  const fallbackSources = matchedSources.length > 0 ? matchedSources : mediaItem?.sources ?? []
  const urls = fallbackSources
    .map((s) => s.url)
    .filter((u) => Boolean(u) && !isAnimeHeavenDecoyUrl(u, target))
  if (urls.length > 0 && mediaItem?.id && recordProgress) {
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

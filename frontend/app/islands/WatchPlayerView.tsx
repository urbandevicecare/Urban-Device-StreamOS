import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
import { ApiClient, type ApiMediaItem, type EpgRowDTO, type EpgSlotDTO, type LiveChannelDTO } from '../data/apiClient'
import type { Episode } from '../data/catalog'
import { computeTimelineSlotGeometry, formatSlotTime } from '../data/epg'
import { resolveEpisodePlayback } from '../data/episodeResolver'
import { filterCineHdMirrors } from '../data/freeStreams'
import { inferMediaSourceType } from '../data/iframeBridge'
import {
  isPlaceholderDescription,
  resolveLiveHudMetadata,
  resolveVodHudMetadata,
  type EpisodeMetaResponseDTO,
} from '../data/playerMeta'
import { loadAutoSkipPref, saveAutoSkipPref, type SkipIntervalDTO } from '../data/skipTimes'
import { isTvEnvironment, sortEpisodesAscending, tvScrollBehavior } from '../data/tvEnv'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../data/imageUrl'
import { shouldIncludePrivateProxyFallback } from '../data/viuShared'
import { stopAllActivePlayback } from '../data/activePlayback'
import {
  buildLiveChannelMirrors,
  resolveManualServerSelection,
  shouldAutoSwitchServer,
  shouldShowServerControls,
} from '../data/serverSwitch'
import {
  getLocalShowRecord,
  getSavedEpisodeResumeSeconds,
  mergeShowProgressMaps,
  persistPlaybackProgress,
} from '../data/watchHistory'
import MediaPlayerStage, { type ActivePlayerPayload } from './MediaPlayerStage'

export function isTVDevice(): boolean {
  if (isTvEnvironment()) return true
  if (typeof window === 'undefined') return false
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  return coarse && window.innerWidth >= 960
}

interface WatchPlayerViewProps {
  initial: ActivePlayerPayload
  liveChannels: LiveChannelDTO[]
  liveEpgRows?: EpgRowDTO[]
  relatedItems: ApiMediaItem[]
  isLoggedIn?: boolean
  inMyList: boolean
  isAdmin?: boolean
  onToggleMyList: (id: string) => void
  onSelectChannel: (ch: LiveChannelDTO) => void
  onSelectItem: (item: ApiMediaItem) => void
  onItemDeactivated?: (kind: 'channel' | 'media', id: string, deleted?: boolean) => void
  onClose: () => void
}

const isLazyPrivateStreamUrl = (u?: string): boolean =>
  Boolean(u && (u.startsWith('/api/v1/user/viu/play') || u.startsWith('/api/v1/user/xtream/series/play')))

export default function WatchPlayerView({
  initial,
  liveChannels,
  liveEpgRows = [],
  relatedItems,
  isLoggedIn = false,
  inMyList,
  isAdmin = false,
  onToggleMyList,
  onSelectChannel,
  onSelectItem,
  onItemDeactivated,
  onClose,
}: WatchPlayerViewProps) {
  const initialHasLazyPrivate =
    isLazyPrivateStreamUrl(initial.streamUrl) || (initial.mirrors ?? []).some((m) => isLazyPrivateStreamUrl(m))
  const [playerState, setPlayerState] = useState<ActivePlayerPayload>(() =>
    initialHasLazyPrivate ? { ...initial, streamUrl: undefined, mirrors: undefined } : initial,
  )
  const [episodes, setEpisodes] = useState<Array<Episode & { target?: string }>>(initial.episodes ?? [])
  const [activeEpNum, setActiveEpNum] = useState<number>(initial.activeEpNum ?? 1)
  const [mirrors, setMirrors] = useState<string[]>(
    initialHasLazyPrivate ? [] : (initial.mirrors ?? (initial.streamUrl ? [initial.streamUrl] : [])),
  )
  const [mirrorTypes, setMirrorTypes] = useState<Array<'iframe' | 'hls' | 'direct_url' | 'video'>>([])
  const [activeMirrorIdx, setActiveMirrorIdx] = useState<number>(0)
  const [serverLocked, setServerLocked] = useState<boolean>(false)
  const [resolving, setResolving] = useState<boolean>(false)
  const [errorMsg, setErrorMsg] = useState<string>('')
  const [tvFullscreen, setTvFullscreen] = useState<boolean>(() => isTVDevice() || Boolean(initial.autoFullscreen))
  const [tvHudVisible, setTvHudVisible] = useState<boolean>(true)
  const [adminBusy, setAdminBusy] = useState<boolean>(false)
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false)
  const [adminNotice, setAdminNotice] = useState<string>('')
  const [mirrorSwitchNote, setMirrorSwitchNote] = useState<string>('')
  const [waitingRoom, setWaitingRoom] = useState<{ countdownSec: number; checks: number; offlineReconnecting: boolean } | null>(null)
  const [channelEpgSlots, setChannelEpgSlots] = useState<EpgSlotDTO[]>([])
  const [watchedEpKeys, setWatchedEpKeys] = useState<string[]>([])
  const [nextUnwatchedEp, setNextUnwatchedEp] = useState<{ season: number; episode: number } | null>(null)
  const [skipIntervals, setSkipIntervals] = useState<SkipIntervalDTO[]>([])
  const [autoSkipEnabled, setAutoSkipEnabled] = useState<boolean>(() => loadAutoSkipPref())
  const [fetchedEpMeta, setFetchedEpMeta] = useState<EpisodeMetaResponseDTO | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const epgScrollRef = useRef<HTMLDivElement | null>(null)
  const retriedAhRef = useRef<boolean>(false)
  const autoSwitchedFromIdxRef = useRef<number | null>(null)


  const resolveEpisodeTarget = async (
    provider: string,
    target: string,
    referer: string,
    epNum: number,
    epTitle: string,
    baseItem?: ApiMediaItem,
    seasonNum = 1,
  ) => {
    setResolving(true)
    setErrorMsg('')
    const outcome = await resolveEpisodePlayback({
      provider,
      target,
      referer,
      mediaItem: baseItem,
      fallbackSeason: seasonNum,
      fallbackEpNum: epNum,
    })
    setResolving(false)
    if (!outcome.ok || outcome.urls.length === 0) {
      setErrorMsg(outcome.errorMsg ?? 'No playable stream returned for this episode.')
      if ((outcome.deactivated || outcome.deleted) && baseItem?.id) {
        onItemDeactivated?.('media', baseItem.id, outcome.deleted)
      }
      return
    }
    setMirrors(outcome.urls)
    setMirrorTypes(outcome.urls.map((u) => inferMediaSourceType(u, outcome.sourceType ?? 'iframe')))
    setActiveMirrorIdx(0)
    setActiveEpNum(epNum)
    const resumeSeconds = baseItem?.id ? getSavedEpisodeResumeSeconds(baseItem.id, seasonNum, epNum) : 0
    setPlayerState((prev) => ({
      ...prev,
      subtitle: seasonNum > 1 ? `S${seasonNum} E${epNum} • ${epTitle}` : `Episode ${epNum} • ${epTitle}`,
      streamUrl: outcome.urls[0],
      sourceType: inferMediaSourceType(outcome.urls[0], outcome.sourceType ?? 'iframe'),
      mirrors: outcome.urls,
      activeSeasonNum: seasonNum,
      activeEpNum: epNum,
      resumeSeconds,
    }))
  }

  // Sync whenever initial payload changes (user clicked another item/channel)
  useEffect(() => {
    const initMid = initial.mediaItem?.id ?? initial.mediaItemId
    const initSeason = initial.activeSeasonNum ?? 1
    const initEp = initial.activeEpNum ?? 1
    const initResumeSec =
      !initial.channelId && initMid && initial.resumeSeconds === undefined
        ? getSavedEpisodeResumeSeconds(initMid, initSeason, initEp)
        : (initial.resumeSeconds ?? 0)
    const rawCandidateUrls =
      initial.mirrors && initial.mirrors.length > 0
        ? initial.mirrors
        : initial.mediaItem?.sources && initial.mediaItem.sources.length > 0
          ? initial.mediaItem.sources.map((s) => s.url).filter(Boolean)
          : initial.streamUrl
            ? [initial.streamUrl]
            : []
    const rawCandidateLabels =
      initial.mirrorLabels && initial.mirrorLabels.length === rawCandidateUrls.length
        ? initial.mirrorLabels
        : initial.mediaItem?.sources && initial.mediaItem.sources.length === rawCandidateUrls.length
          ? initial.mediaItem.sources.map((s) => s.label).filter(Boolean)
          : undefined
    const filteredCandidates = filterCineHdMirrors(rawCandidateUrls, rawCandidateLabels ?? [])
    const candidateUrls = filteredCandidates.urls
    const candidateLabels =
      rawCandidateLabels && filteredCandidates.labels.length === candidateUrls.length
        ? filteredCandidates.labels
        : undefined
    const rawExpandedMirrors =
      initial.channelId && initial.streamUrl && candidateUrls.length <= 1
        ? buildLiveChannelMirrors(
            liveChannels.find((c) => c.id === initial.channelId) ?? {
              id: initial.channelId,
              name: initial.title,
              streamUrl: initial.streamUrl,
            },
            liveChannels,
          )
        : null
    const mergedCandidateUrls =
      rawExpandedMirrors && rawExpandedMirrors.mirrors.length > candidateUrls.length
        ? rawExpandedMirrors.mirrors
        : candidateUrls
    const mergedCandidateLabels =
      rawExpandedMirrors && rawExpandedMirrors.mirrors.length > candidateUrls.length
        ? rawExpandedMirrors.labels
        : candidateLabels
    const hasLazyPrivate = mergedCandidateUrls.some(
      (u) => u.startsWith('/api/v1/user/viu/play') || u.startsWith('/api/v1/user/xtream/series/play'),
    )
    const initBasePayload = hasLazyPrivate
      ? { ...initial, resumeSeconds: initResumeSec > 0 ? initResumeSec : initial.resumeSeconds, streamUrl: undefined, mirrors: undefined }
      : initResumeSec > 0
        ? { ...initial, resumeSeconds: initResumeSec }
        : initial
    const resolvedMirrors = hasLazyPrivate ? [] : mergedCandidateUrls
    setPlayerState(
      !hasLazyPrivate && mergedCandidateUrls.length > 0
        ? {
            ...initBasePayload,
            streamUrl: mergedCandidateUrls[0],
            mirrors: mergedCandidateUrls,
            mirrorLabels: mergedCandidateLabels,
            sourceType: initBasePayload.sourceType ?? inferMediaSourceType(mergedCandidateUrls[0], 'direct_url'),
          }
        : initBasePayload,
    )
    setEpisodes(initial.episodes ?? [])
    setActiveEpNum(initial.activeEpNum ?? 1)
    setMirrors(resolvedMirrors)
    setMirrorTypes([])
    setActiveMirrorIdx(0)
    setServerLocked(false)
    setErrorMsg('')
    setMirrorSwitchNote('')
    setWaitingRoom(null)
    retriedAhRef.current = false
    autoSwitchedFromIdxRef.current = null

    // Resolve private Viu or Xtream/SkyCast play URLs (across all consolidated servers) lazily on playback start
    if (hasLazyPrivate) {
      let cancelled = false
      const run = async () => {
        setResolving(true)
        let lastErrMsg = ''
        try {
          const settled = await Promise.all(
            mergedCandidateUrls.map(async (u, idx) => {
              const lbl = mergedCandidateLabels?.[idx] || (u.includes('/viu/') ? 'Viu' : 'SkyCast')
              if (u.startsWith('/api/v1/user/viu/play') || u.startsWith('/api/v1/user/xtream/series/play')) {
                try {
                  const res = await ApiClient.resolveViuPlay(u)
                  if (res.ok && res.streamUrl) {
                    const st: 'hls' | 'direct_url' = res.sourceType === 'hls' ? 'hls' : 'direct_url'
                    const list = [{ url: res.streamUrl, label: lbl, sourceType: st, subtitles: res.subtitles }]
                    const hasAndroidHub = typeof window !== 'undefined' && Boolean(window.AndroidHub)
                    if (
                      shouldIncludePrivateProxyFallback({
                        hasAndroidHub,
                        streamUrl: res.streamUrl,
                        fallbackUrl: res.fallbackUrl,
                      }) &&
                      res.fallbackUrl
                    ) {
                      list.push({ url: res.fallbackUrl, label: `${lbl} (Proxy)`, sourceType: st, subtitles: res.subtitles })
                    }
                    return list
                  }
                } catch (err) {
                  if (err instanceof Error && err.message) {
                    lastErrMsg = err.message
                  }
                  return null
                }
                return null
              }
              return [{ url: u, label: lbl, sourceType: inferMediaSourceType(u, 'direct_url') as 'hls' | 'direct_url', subtitles: undefined }]
            }),
          )
          if (cancelled) return
          const flat: Array<{ url: string; label: string; sourceType: 'hls' | 'direct_url' }> = []
          const collectedSubs: NonNullable<ActivePlayerPayload['externalSubtitles']> = []
          const seenSubUrl = new Set<string>()
          const seenResolved = new Set<string>()
          for (const group of settled) {
            if (!group) continue
            for (const entry of group) {
              if (!entry?.url || seenResolved.has(entry.url)) continue
              seenResolved.add(entry.url)
              flat.push(entry)
              if (Array.isArray(entry.subtitles)) {
                for (const sub of entry.subtitles) {
                  if (sub?.url && !seenSubUrl.has(sub.url)) {
                    seenSubUrl.add(sub.url)
                    collectedSubs.push(sub)
                  }
                }
              }
            }
          }
          const usable = flat
          if (usable.length > 0) {
            const urls = usable.map((x) => x.url)
            const labels = usable.map((x) => x.label)
            const types = usable.map((x) => x.sourceType)
            setMirrors(urls)
            setMirrorTypes(types)
            setActiveMirrorIdx(0)
            setPlayerState((prev) => ({
              ...prev,
              streamUrl: urls[0],
              sourceType: types[0],
              mirrors: urls,
              mirrorLabels: labels,
              externalSubtitles: collectedSubs.length > 0 ? collectedSubs : prev.externalSubtitles,
            }))
            setResolving(false)
            return
          }
          setErrorMsg(
            lastErrMsg
              ? `Channel stream unavailable from provider (${lastErrMsg}).`
              : 'Unable to load stream from any connected server.',
          )
        } catch (err) {
          if (!cancelled) {
            setErrorMsg(err instanceof Error ? err.message : 'Unable to load Viu stream.')
          }
        }
        if (!cancelled) setResolving(false)
      }
      void run()
      return () => {
        cancelled = true
      }
    }

    // Resolve Sports Replays, Live Fixtures, & Multi-Server Highlights in parallel
    // Priority: Direct AD-FREE MP4/HLS (backend or TV residential hub) -> Sandboxed Embed fallback
    if (!initial.streamUrl && initial.sportsReplayMirrors && initial.sportsReplayMirrors.length > 0) {
      let cancelled = false
      const isCamelFixture = (initial.sportsReplayMirrors ?? []).some((m) => m.url.startsWith('camel-match://'))
      const resolveSportsMirrorsOnce = async () => {
        const candidates = (initial.sportsReplayMirrors ?? []).slice(0, 5)
        const tryAndroidNative = (rawUrl: string): Array<{ label: string; streamType: 'hls' | 'direct_url'; url: string }> => {
          try {
            if (typeof window === 'undefined' || typeof window.AndroidHub?.resolveSportsReplayStream !== 'function') {
              return []
            }
            const raw = window.AndroidHub.resolveSportsReplayStream(rawUrl)
            if (!raw) return []
            const parsed = JSON.parse(raw) as { ok?: boolean; parts?: Array<{ label?: string; streamType?: string; url?: string }> }
            if (!parsed.ok || !Array.isArray(parsed.parts)) return []
            return parsed.parts
              .filter((p) => Boolean(p.url))
              .map((p) => ({
                label: p.label || 'TV Direct',
                streamType: p.streamType === 'hls' ? 'hls' : 'direct_url',
                url: p.url!,
              }))
          } catch {
            return []
          }
        }

        const resolvedList = await Promise.all(
          candidates.map(async (m) => {
            const ytMatch = m.url.match(/[?&]v=([a-zA-Z0-9_-]{6,20})/) || m.embedUrl.match(/\/embed\/([a-zA-Z0-9_-]{6,20})/)
            if (ytMatch && (m.url.includes('youtube.com') || m.embedUrl.includes('youtube'))) {
              try {
                const hlRes = await ApiClient.resolveSportsHighlightStream(ytMatch[1])
                if (hlRes.ok && hlRes.parts?.length) {
                  return { mirror: m, parts: hlRes.parts }
                }
              } catch {
                // Fall back to embedUrl
              }
              return { mirror: m, parts: [] }
            }

            try {
              const res = await ApiClient.resolveSportsReplayStream(m.url)
              if (res.ok && Array.isArray(res.parts) && res.parts.length > 0) {
                return { mirror: m, parts: res.parts }
              }
            } catch {
              // Try native Android TV residential resolver if backend datacenter IP was blocked
            }
            const nativeParts = tryAndroidNative(m.url)
            if (nativeParts.length > 0) {
              return { mirror: m, parts: nativeParts }
            }
            return { mirror: m, parts: [] }
          }),
        )

        const directUrls: string[] = []
        const directTypes: Array<'iframe' | 'hls' | 'direct_url' | 'video'> = []
        const directLabels: string[] = []
        const fallbackUrls: string[] = []
        const fallbackTypes: Array<'iframe' | 'hls' | 'direct_url' | 'video'> = []
        const fallbackLabels: string[] = []

        for (const item of resolvedList) {
          const { mirror: m, parts } = item
          if (parts.length > 0) {
            for (const part of parts) {
              directUrls.push(part.url)
              directTypes.push(part.streamType)
              directLabels.push(parts.length > 1 ? `${m.label} (${part.label})` : m.label)
            }
          } else if (
            m.embedUrl &&
            !m.embedUrl.startsWith('camel-match://') &&
            !m.embedUrl.toLowerCase().includes('streamruby.') &&
            (isTVDevice() || !/my3cloud\.com|playmogo\.com|dood|ds2play|d000d|dooodster|doply/i.test(m.embedUrl))
          ) {
            // StreamRuby sends X-Frame-Options: SAMEORIGIN and Dood clones block desktop iframe sandboxes.
            fallbackUrls.push(m.embedUrl)
            fallbackTypes.push('iframe')
            fallbackLabels.push(m.label)
          }
        }

        return {
          allUrls: [...directUrls, ...fallbackUrls],
          allTypes: [...directTypes, ...fallbackTypes],
          allLabels: [...directLabels, ...fallbackLabels],
        }
      }

      const run = async () => {
        setResolving(true)
        const outcome = await resolveSportsMirrorsOnce()
        if (cancelled) return
        setResolving(false)
        if (outcome.allUrls.length === 0) {
          if (isCamelFixture) {
            setWaitingRoom({ countdownSec: 15, checks: 1, offlineReconnecting: false })
            return
          }
          setErrorMsg('No active stream available for this match yet — try Check New or another fixture.')
          return
        }
        setWaitingRoom(null)
        setMirrors(outcome.allUrls)
        setMirrorTypes(outcome.allTypes)
        setActiveMirrorIdx(0)
        setPlayerState((prev) => ({
          ...prev,
          streamUrl: outcome.allUrls[0],
          sourceType: outcome.allTypes[0],
          mirrors: outcome.allUrls,
          mirrorLabels: outcome.allLabels,
        }))
      }
      void run()
      return () => {
        cancelled = true
      }
    }

    // Resolve Sports Highlights to ad-free direct MP4 stream when available, else fallback to nocookie embed
    if (!initial.streamUrl && initial.sportsHighlightVideoId) {
      let cancelled = false
      const run = async () => {
        setResolving(true)
        try {
          const res = await ApiClient.resolveSportsHighlightStream(initial.sportsHighlightVideoId!)
          if (cancelled) return
          if (res.ok && Array.isArray(res.parts) && res.parts.length > 0) {
            const part = res.parts[0]
            setResolving(false)
            setMirrors([part.url])
            setMirrorTypes([part.streamType])
            setActiveMirrorIdx(0)
            setPlayerState((prev) => ({
              ...prev,
              streamUrl: part.url,
              sourceType: part.streamType,
              mirrors: [part.url],
            }))
            return
          }
        } catch {
          // Fall back below
        }
        if (cancelled) return
        setResolving(false)
        const fb = initial.sportsHighlightFallbackUrl
        if (!fb) {
          setErrorMsg('Highlight video stream is unavailable.')
          return
        }
        setMirrors([fb])
        setMirrorTypes(['iframe'])
        setActiveMirrorIdx(0)
        setPlayerState((prev) => ({
          ...prev,
          streamUrl: fb,
          sourceType: 'iframe',
          mirrors: [fb],
        }))
      }
      void run()
      return () => {
        cancelled = true
      }
    }

    const item = initial.mediaItem
    if (!initial.streamUrl && item && (item.provider === 'ah' || item.provider === 'ld' || item.provider === 'ax' || item.provider === 'ha') && item.detailUrl) {
      let cancelled = false
      const run = async () => {
        setResolving(true)
        try {
          const det = await ApiClient.getAnimeDetails(item.provider!, item.detailUrl!)
          if (cancelled) return
          const eps = (det.details?.episodes ?? []).map((e) => ({
            season: 1,
            ep: e.numericNum || 1,
            title: e.title,
            duration: e.timeAgo || '24m',
            progress: 0,
            target: e.target,
          }))
          setEpisodes(eps)
          const targetEp = eps.find((e) => e.ep === (initial.activeEpNum ?? 1)) ?? eps[0]
          if (targetEp?.target) {
            await resolveEpisodeTarget(item.provider!, targetEp.target, item.detailUrl!, targetEp.ep, targetEp.title, item)
          } else {
            setErrorMsg('No episodes available yet for this title.')
            setResolving(false)
            void ApiClient.reportPlaybackHealth({
              kind: 'media',
              id: item.id,
              status: 'failed',
              reason: 'no_episodes',
            })
              .then((h) => {
                if (h.deactivated || h.deleted) {
                  setErrorMsg('No playable episodes found — automatically hidden from catalog.')
                  onItemDeactivated?.('media', item.id, h.deleted)
                }
              })
              .catch(() => {})
          }
        } catch (err) {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : 'Unable to load show details'
            setErrorMsg(msg)
            setResolving(false)
            void ApiClient.reportPlaybackHealth({
              kind: 'media',
              id: item.id,
              status: 'failed',
              reason: 'resolve_failed: ' + msg,
            })
              .then((h) => {
                if (h.deactivated || h.deleted) {
                  onItemDeactivated?.('media', item.id, h.deleted)
                }
              })
              .catch(() => {})
          }
        }
      }
      void run()
      return () => {
        cancelled = true
      }
    } else if (!initial.streamUrl && item?.sources?.length) {
      const validSources = item.sources.filter((s) => Boolean(s.url))
      const filtered = filterCineHdMirrors(
        validSources.map((s) => s.url),
        validSources.map((s) => s.label).filter(Boolean),
      )
      const urls = filtered.urls
      const labels = filtered.labels.length === urls.length ? filtered.labels : undefined
      setMirrors(urls)
      setActiveEpNum(initial.activeEpNum ?? item.sources[0].episode ?? 1)
      setPlayerState((prev) => ({
        ...prev,
        streamUrl: urls[0] ?? item.sources![0].url,
        sourceType: item.sources![0].sourceType,
        mirrors: urls,
        mirrorLabels: labels,
      }))
    }

    // Hydrate full episode list silently when launched directly from Home/Hero without preloaded episodes
    if (
      initial.streamUrl &&
      (!initial.episodes || initial.episodes.length === 0) &&
      item &&
      (item.provider === 'ah' || item.provider === 'ld' || item.provider === 'ax' || item.provider === 'ha') &&
      item.detailUrl
    ) {
      let cancelled = false
      void ApiClient.getAnimeDetails(item.provider, item.detailUrl)
        .then((det) => {
          if (cancelled || !det.details?.episodes?.length) return
          const eps = det.details.episodes.map((e) => ({
            season: 1,
            ep: e.numericNum || 1,
            title: e.title,
            duration: e.timeAgo || '24m',
            progress: 0,
            target: e.target,
          }))
          setEpisodes(eps)
          const matchedSourceEp = item.sources?.find((s) => s.url === initial.streamUrl)?.episode
          if (matchedSourceEp) {
            setActiveEpNum(matchedSourceEp)
          }
        })
        .catch(() => {})
      return () => {
        cancelled = true
      }
    }
  }, [initial.title, initial.streamUrl, initial.mediaItem?.id, initial.channelId, initial.activeEpNum])

  // Auto-poll upcoming / temporarily offline football streams every 15s and autoplay as soon as live.
  useEffect(() => {
    if (!waitingRoom || !initial.sportsReplayMirrors?.length) return
    let cancelled = false
    const checkNow = async () => {
      const camelMirror = (initial.sportsReplayMirrors ?? []).find((m) => m.url.startsWith('camel-match://'))
      if (!camelMirror) return
      try {
        const res = await ApiClient.resolveSportsReplayStream(camelMirror.url)
        if (cancelled) return
        if (res.ok && Array.isArray(res.parts) && res.parts.length > 0) {
          const urls = res.parts.map((p) => p.url)
          const types = res.parts.map((p) => p.streamType)
          const labels = res.parts.map((p) => p.label)
          setWaitingRoom(null)
          setErrorMsg('')
          setMirrors(urls)
          setMirrorTypes(types)
          setActiveMirrorIdx(0)
          setPlayerState((prev) => ({
            ...prev,
            streamUrl: urls[0],
            sourceType: types[0],
            mirrors: urls,
            mirrorLabels: labels,
          }))
          return
        }
      } catch {
        // Still offline; retry on next countdown tick
      }
      if (!cancelled) {
        setWaitingRoom((prev) => (prev ? { ...prev, countdownSec: 15, checks: prev.checks + 1 } : null))
      }
    }

    const tick = window.setInterval(() => {
      setWaitingRoom((prev) => {
        if (!prev) return null
        if (prev.countdownSec <= 1) {
          void checkNow()
          return { ...prev, countdownSec: 15 }
        }
        return { ...prev, countdownSec: prev.countdownSec - 1 }
      })
    }, 1000)

    return () => {
      cancelled = true
      window.clearInterval(tick)
    }
  }, [Boolean(waitingRoom), initial.sportsReplayMirrors])

  const triggerManualStreamRecheck = () => {
    setWaitingRoom((prev) => (prev ? { ...prev, countdownSec: 0 } : prev))
  }

  // Auto-enter fullscreen on TV devices + keyboard Escape handler
  const closePlayer = () => {
    stopAllActivePlayback()
    onClose()
  }

  useEffect(() => {
    const tv = isTVDevice() || Boolean(initial.autoFullscreen)
    setTvFullscreen(tv)
    if (tv && !window.AndroidHub && !isTvEnvironment() && containerRef.current?.requestFullscreen) {
      void containerRef.current.requestFullscreen().catch(() => {})
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) {
        closePlayer()
      }
    }
    const onFsChange = () => {
      if (!document.fullscreenElement && !window.AndroidHub && !isTvEnvironment() && isTVDevice()) {
        setTvFullscreen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('fullscreenchange', onFsChange)
    const prevHandleBack = window.handleBack
    window.handleBack = () => {
      if (isTvEnvironment() && window.__streamos_dismissPlayerHud?.()) {
        return true
      }
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      closePlayer()
      return true
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('fullscreenchange', onFsChange)
      window.handleBack = prevHandleBack
      stopAllActivePlayback()
    }
  }, [])

  const enterFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
      setTvFullscreen(false)
      return
    }
    setTvFullscreen(true)
    if (containerRef.current?.requestFullscreen) {
      void containerRef.current.requestFullscreen().catch(() => {})
    }
  }

  const selectMirror = (idx: number, isAuto = false) => {
    if (idx < 0 || idx >= mirrors.length) return
    if (isAuto) {
      autoSwitchedFromIdxRef.current = activeMirrorIdx
      setActiveMirrorIdx(idx)
    } else {
      const sel = resolveManualServerSelection(idx, autoSwitchedFromIdxRef.current, serverLocked)
      autoSwitchedFromIdxRef.current = null
      setActiveMirrorIdx(sel.nextIdx)
      setServerLocked(sel.nextLocked)
      setMirrorSwitchNote(sel.autoPinned ? `Pinned to Server ${sel.nextIdx + 1}` : '')
    }
    const nextUrl = mirrors[idx]
    setPlayerState((prev) => ({
      ...prev,
      streamUrl: nextUrl,
      sourceType: mirrorTypes[idx] ?? inferMediaSourceType(nextUrl, prev.sourceType ?? 'iframe'),
    }))
  }

  const reloadCurrentMirror = () => {
    setMirrorSwitchNote('')
    setErrorMsg('')
    setPlayerState((prev) => ({ ...prev, reloadKey: (prev.reloadKey ?? 0) + 1 }))
  }

  const isLive = Boolean(playerState.channelId) || playerState.timeText === 'LIVE'
  const isSportsPlayback = Boolean(
    playerState.sportsReplayMirrors?.length ||
    playerState.sportsHighlightVideoId ||
    playerState.sportsHighlightFallbackUrl,
  )
  const showServerControls = shouldShowServerControls({ isLive, isSports: isSportsPlayback })
  const mediaItem = playerState.mediaItem
  const playableChannels = liveChannels.filter((ch) => Boolean(ch.streamUrl))
  const nextWorkingChannel = isLive
    ? playableChannels.find((ch) => ch.id !== playerState.channelId)
    : undefined

  const sortedEpisodes = sortEpisodesAscending(episodes)
  const curEpIdx = sortedEpisodes.findIndex((e) => e.ep === activeEpNum)
  const prevEpisode = !isLive && curEpIdx > 0 ? sortedEpisodes[curEpIdx - 1] : undefined
  const nextEpisode = !isLive && curEpIdx >= 0 && curEpIdx < sortedEpisodes.length - 1 ? sortedEpisodes[curEpIdx + 1] : undefined
  const nextFallbackItem = !isLive && !nextEpisode ? relatedItems.find((r) => r.id !== mediaItem?.id) : undefined

  const curChannelIdx = isLive ? playableChannels.findIndex((c) => c.id === playerState.channelId) : -1
  const hudChannelObj = isLive && playerState.channelId
    ? liveChannels.find((c) => c.id === playerState.channelId) ??
      liveEpgRows.find((r) => r.channel.id === playerState.channelId)?.channel
    : undefined
  const activeEpObj = !isLive ? sortedEpisodes.find((e) => e.ep === activeEpNum) : undefined
  const activeSeasonNum = activeEpObj?.season || 1

  useEffect(() => {
    setSkipIntervals([])
    setFetchedEpMeta(null)
    if (isLive || !mediaItem) return
    const isMovieMissingDesc = mediaItem.format === 'movie'
    if (isMovieMissingDesc && !isPlaceholderDescription(mediaItem.desc)) return
    let cancelled = false
    if (!isMovieMissingDesc) {
      void ApiClient.getAnimeSkipTimes({
        mediaId: mediaItem.id,
        title: mediaItem.title,
        format: mediaItem.format,
        origin: mediaItem.origin,
        season: activeSeasonNum,
        episode: activeEpNum,
      })
        .then((res) => {
          if (!cancelled && res?.ok && Array.isArray(res.intervals)) {
            setSkipIntervals(res.intervals)
          }
        })
        .catch(() => {})
    }
    void ApiClient.getEpisodeMetadata({
      mediaId: mediaItem.id,
      title: mediaItem.title,
      format: mediaItem.format,
      origin: mediaItem.origin,
      season: activeSeasonNum,
      episode: activeEpNum,
    })
      .then((res) => {
        if (!cancelled && res?.ok && res.episode) {
          setFetchedEpMeta(res.episode)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isLive, mediaItem?.id, mediaItem?.title, mediaItem?.format, mediaItem?.origin, mediaItem?.desc, activeSeasonNum, activeEpNum])

  const prevChannel =
    isLive && playableChannels.length > 1 && curChannelIdx >= 0
      ? playableChannels[(curChannelIdx - 1 + playableChannels.length) % playableChannels.length]
      : undefined
  const nextChannel =
    isLive && playableChannels.length > 1 && curChannelIdx >= 0
      ? playableChannels[(curChannelIdx + 1) % playableChannels.length]
      : undefined

  const enrichedPlayerState = useMemo<ActivePlayerPayload>(() => {
    const hud = isLive
      ? resolveLiveHudMetadata({
          fallbackTitle: playerState.title,
          fallbackBackdrop: playerState.backdrop,
          channel: hudChannelObj,
          epgSlots: channelEpgSlots,
          nextChannel: nextWorkingChannel ?? nextChannel,
        })
      : resolveVodHudMetadata({
          item: mediaItem,
          fallbackTitle: playerState.title,
          fallbackBackdrop: playerState.backdrop,
          isSportsReplay: Boolean(
            playerState.sportsReplayMirrors?.length ||
              playerState.sportsHighlightVideoId ||
              playerState.sportsHighlightFallbackUrl,
          ),
          season: activeSeasonNum,
          episodeNum: activeEpNum,
          activeEpisode: activeEpObj,
          nextEpisode,
          fetchedEpisodeMeta: fetchedEpMeta,
          nextSuggestedItem: nextFallbackItem ?? relatedItems[0] ?? null,
        })
    return {
      ...playerState,
      title: hud.title || playerState.title,
      itemThumbnail: hud.thumbnail,
      itemBadge: hud.badge,
      itemBadgeLive: hud.badgeLive,
      description: hud.description,
      nextUp: hud.nextUp,
      tmdbId: mediaItem?.tmdbId ?? playerState.tmdbId,
      format: mediaItem?.format ?? playerState.format,
      year: mediaItem?.year ?? playerState.year,
    }
  }, [
    isLive,
    playerState,
    hudChannelObj,
    channelEpgSlots,
    nextWorkingChannel,
    nextChannel,
    mediaItem,
    activeSeasonNum,
    activeEpNum,
    activeEpObj,
    nextEpisode,
    fetchedEpMeta,
    nextFallbackItem,
    relatedItems,
  ])

  const switchToEpisode = (targetEp: Episode & { target?: string }) => {
    const targetSeason = targetEp.season || 1
    if (targetEp.target && mediaItem?.provider && mediaItem.detailUrl) {
      void resolveEpisodeTarget(
        mediaItem.provider,
        targetEp.target,
        mediaItem.detailUrl,
        targetEp.ep,
        targetEp.title,
        mediaItem,
        targetSeason,
      )
      return
    }
    setActiveEpNum(targetEp.ep)
    const matchedSources = mediaItem?.sources?.filter((s) => s.episode === targetEp.ep) ?? []
    if (matchedSources.length > 0) {
      const urls = matchedSources.map((s) => s.url)
      setMirrors(urls)
      setActiveMirrorIdx(0)
      setPlayerState((prev) => ({
        ...prev,
        subtitle: `S${targetSeason} E${targetEp.ep} • ${targetEp.title}`,
        streamUrl: matchedSources[0].url,
        sourceType: matchedSources[0].sourceType,
        mirrors: urls,
        activeSeasonNum: targetSeason,
        activeEpNum: targetEp.ep,
        resumeSeconds: mediaItem?.id ? getSavedEpisodeResumeSeconds(mediaItem.id, targetSeason, targetEp.ep) : 0,
      }))
    }
  }

  const handlePreviousMedia =
    isLive && prevChannel
      ? () => onSelectChannel(prevChannel)
      : prevEpisode
        ? () => switchToEpisode(prevEpisode)
        : undefined

  const handleNextMedia =
    isLive && nextChannel
      ? () => onSelectChannel(nextChannel)
      : nextEpisode
        ? () => switchToEpisode(nextEpisode)
        : nextFallbackItem
          ? () => onSelectItem(nextFallbackItem)
          : undefined

  useEffect(() => {
    setWatchedEpKeys([])
    setNextUnwatchedEp(null)
    const mid = playerState.mediaItem?.id
    if (isLive || !mid) return
    const localRec = getLocalShowRecord(mid)
    if (localRec) {
      const localMap = mergeShowProgressMaps(localRec)
      setWatchedEpKeys(
        Object.entries(localMap)
          .filter(([, v]) => v.completed)
          .map(([k]) => k),
      )
      const lastKey = `${localRec.lastSeason || 1}-${localRec.lastEpisode || 1}`
      const lastEp = localRec.episodes?.[lastKey]
      if (lastEp && !lastEp.completed) {
        setNextUnwatchedEp({ season: lastEp.season, episode: lastEp.episode })
      }
    }
    if (!isLoggedIn) return
    let cancelled = false
    void ApiClient.getShowProgress(mid)
      .then((res) => {
        if (cancelled) return
        const merged = mergeShowProgressMaps(getLocalShowRecord(mid), res.episodes ?? [])
        const keys = Object.entries(merged)
          .filter(([, v]) => v.completed)
          .map(([k]) => k)
        setWatchedEpKeys(keys)
        setNextUnwatchedEp((prev) =>
          res.nextUnwatched ? { season: res.nextUnwatched.season, episode: res.nextUnwatched.episode } : prev,
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isLoggedIn, isLive, playerState.mediaItem?.id])

  useEffect(() => {
    setConfirmDelete(false)
    setAdminNotice('')
    const chId = playerState.channelId
    if (!chId) {
      setChannelEpgSlots([])
      return
    }
    const isPrivateCh = chId.startsWith('viu_ch_') || chId.startsWith('iptv_ch_')
    const existingRow = liveEpgRows.find((r) => r.channel.id === chId)
    setChannelEpgSlots(existingRow?.slots ?? [])

    let cancelled = false
    const applyRow = (row: EpgRowDTO | null | undefined) => {
      if (cancelled || !row) return
      if (Array.isArray(row.slots) && row.slots.length > 0) {
        setChannelEpgSlots(row.slots)
      }
      const ch = row.channel
      if (ch?.nowPlaying) {
        setPlayerState((prev) => {
          if (prev.channelId !== chId) return prev
          return {
            ...prev,
            subtitle: ch.nowPlaying || prev.subtitle,
            backdrop: ch.nowIcon || ch.logoUrl || prev.backdrop,
            progress: ch.nowProgressPct ?? prev.progress,
          }
        })
      }
    }

    if (isPrivateCh) {
      void ApiClient.getUserIPTVEPG([chId])
        .then((res) => {
          if (!res?.ok) return
          const matched = (res.epgRows ?? []).find((r) => r.channel?.id === chId) ?? res.epgRows?.[0]
          applyRow(matched)
        })
        .catch(() => {})
    } else {
      void ApiClient.getChannelEPG(chId)
        .then((res) => {
          if (res.ok) applyRow(res.row)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [playerState.channelId])

  const handleAdminHideChannel = async () => {
    const chId = playerState.channelId
    if (!isAdmin || !chId || adminBusy) return
    setAdminBusy(true)
    setAdminNotice('')
    try {
      await ApiClient.adminUpdateChannel(chId, false)
      onItemDeactivated?.('channel', chId, false)
      if (nextWorkingChannel) {
        onSelectChannel(nextWorkingChannel)
      } else {
        closePlayer()
      }
    } catch (err) {
      setAdminNotice(err instanceof Error ? err.message : 'Failed to hide channel')
    } finally {
      setAdminBusy(false)
    }
  }

  const handleAdminDeleteChannel = async () => {
    const chId = playerState.channelId
    if (!isAdmin || !chId || adminBusy) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setAdminBusy(true)
    setAdminNotice('')
    try {
      await ApiClient.adminDeleteChannel(chId)
      onItemDeactivated?.('channel', chId, true)
      if (nextWorkingChannel) {
        onSelectChannel(nextWorkingChannel)
      } else {
        closePlayer()
      }
    } catch (err) {
      setAdminNotice(err instanceof Error ? err.message : 'Failed to remove channel')
    } finally {
      setAdminBusy(false)
    }
  }

  const EPG_TOTAL_MINS = 360
  const EPG_PX_PER_MIN = 4.5
  const epgBaseTime = new Date()
  epgBaseTime.setMinutes(epgBaseTime.getMinutes() < 30 ? 0 : 30, 0, 0)
  const epgWindowStartMs = epgBaseTime.getTime()
  const epgNowOffsetPx = Math.max(
    0,
    Math.min(EPG_TOTAL_MINS * EPG_PX_PER_MIN, ((Date.now() - epgWindowStartMs) / 60000) * EPG_PX_PER_MIN),
  )
  const epgTicks = Array.from({ length: EPG_TOTAL_MINS / 30 }, (_, i) => i * 30)
  const scrollEpgTimeline = (dir: -1 | 1) => {
    epgScrollRef.current?.scrollBy({ left: dir * 320, behavior: tvScrollBehavior() })
  }
  const activeChannelObj = playerState.channelId
    ? liveChannels.find((c) => c.id === playerState.channelId) ??
      liveEpgRows.find((r) => r.channel.id === playerState.channelId)?.channel
    : undefined
  const activeNowSlot = channelEpgSlots.find((s) => s.isLiveNow) ?? channelEpgSlots[0]

  const handlePlaybackOk = (url: string) => {
    if (playerState.channelId) {
      void ApiClient.reportPlaybackHealth({
        kind: 'channel',
        id: playerState.channelId,
        streamUrl: url,
        status: 'ok',
      }).catch(() => {})
    } else if (mediaItem?.id) {
      void ApiClient.reportPlaybackHealth({
        kind: 'media',
        id: mediaItem.id,
        streamUrl: url,
        status: 'ok',
      }).catch(() => {})
    }
  }

  const handlePlaybackFailed = async (reason: string, failedUrl?: string) => {
    if (serverLocked && reason === 'buffering_stalled') {
      return
    }
    if (shouldAutoSwitchServer({ locked: serverLocked, activeIdx: activeMirrorIdx, totalMirrors: mirrors.length })) {
      const nextIdx = activeMirrorIdx + 1
      if (showServerControls) {
        const nextLabel = playerState.mirrorLabels?.[nextIdx] || `Server ${nextIdx + 1}`
        setMirrorSwitchNote(
          reason === 'buffering_stalled'
            ? `S${activeMirrorIdx + 1} buffered too long → ${nextLabel}`
            : `S${activeMirrorIdx + 1} unavailable → ${nextLabel}`,
        )
      } else {
        setMirrorSwitchNote('')
      }
      setErrorMsg('')
      selectMirror(nextIdx, true)
      return
    }
    if (serverLocked) {
      return
    }
    if (reason === 'buffering_stalled') {
      setErrorMsg('Stream stalled or unavailable — try reloading or switching channel.')
      return
    }
    const hasCamelFixture = (initial.sportsReplayMirrors ?? []).some((m) => m.url.startsWith('camel-match://'))
    if (hasCamelFixture) {
      setErrorMsg('')
      setWaitingRoom({ countdownSec: 15, checks: 1, offlineReconnecting: true })
      return
    }
    if (!retriedAhRef.current && mediaItem?.provider === 'ah' && mediaItem.detailUrl) {
      retriedAhRef.current = true
      try {
        const det = await ApiClient.getAnimeDetails('ah', mediaItem.detailUrl)
        const eps = det.details?.episodes ?? []
        const targetEp = eps.find((e) => (e.numericNum || 1) === activeEpNum) ?? eps[0]
        if (targetEp?.target) {
          await resolveEpisodeTarget('ah', targetEp.target, mediaItem.detailUrl, targetEp.numericNum || 1, targetEp.title, mediaItem)
          return
        }
      } catch {
        // Fall through to normal failure handling
      }
    }
    const kind = playerState.channelId ? 'channel' : mediaItem?.id ? 'media' : null
    const targetId = playerState.channelId || mediaItem?.id
    if (!kind || !targetId) return
    try {
      const res = await ApiClient.reportPlaybackHealth({
        kind,
        id: targetId,
        streamUrl: failedUrl || playerState.streamUrl,
        status: 'failed',
        reason,
      })
      if (res.deactivated || res.deleted) {
        setErrorMsg('Offline stream detected — automatically hidden from catalog.')
        onItemDeactivated?.(kind, targetId, res.deleted)
      }
    } catch {
      // Ignore network errors during health telemetry
    }
  }

  const topbarThumb = enrichedPlayerState.itemThumbnail || mediaItem?.poster || playerState.backdrop || ''
  const topbarDesc = (enrichedPlayerState.description ?? '').trim()

  return (
    <div ref={containerRef} class={tvFullscreen ? 'watch-tv-fullscreen' : 'watch-cinema-page'}>
      {/* Theater Stage (Full-width Cinema on Laptop, Full-Viewport on TV) */}
      <div class="cinema-theater-wrap">
        <div
          key="hover-zone"
          class={`cinema-topbar-hover-zone${!tvHudVisible && !isTvEnvironment() ? ' is-active' : ''}`}
          aria-hidden="true"
          onMouseEnter={() => setTvHudVisible(true)}
        />
        <div
          key="topbar"
          class={`cinema-topbar tv-hud-overlay cinema-topbar-netflix${tvHudVisible ? '' : ' is-hidden'}`}
          onMouseEnter={() => setTvHudVisible(true)}
          onMouseMove={() => setTvHudVisible(true)}
        >
          <div class="cinema-topbar-left">
            <button
              type="button"
              class="cinema-icon-btn cinema-back-btn"
              aria-label="Back"
              title="Back"
              onClick={() => {
                if (document.fullscreenElement) {
                  void document.exitFullscreen().catch(() => {})
                }
                closePlayer()
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M19 12H5" />
                <path d="m12 19-7-7 7-7" />
              </svg>
            </button>
            {topbarThumb && (
              <img
                src={sanitizeImageUrl(topbarThumb)}
                alt=""
                class={isLive ? 'cinema-topbar-thumb is-logo' : 'cinema-topbar-thumb'}
                loading="lazy"
                decoding="async"
                onLoad={(e: Event) => {
                  const el = e.currentTarget as HTMLImageElement
                  if (el.naturalWidth <= 1 && el.naturalHeight <= 1) {
                    const fallback = activeChannelObj?.logoUrl ? sanitizeImageUrl(activeChannelObj.logoUrl) : ''
                    if (fallback && el.src !== new URL(fallback, window.location.origin).href) {
                      el.src = fallback
                      return
                    }
                    el.style.display = 'none'
                  }
                }}
                onError={(e: Event) => {
                  const el = e.currentTarget as HTMLImageElement
                  const fallback = activeChannelObj?.logoUrl ? sanitizeImageUrl(activeChannelObj.logoUrl) : ''
                  if (fallback && el.src !== new URL(fallback, window.location.origin).href) {
                    el.src = fallback
                    return
                  }
                  el.style.display = 'none'
                }}
              />
            )}
            <div class="cinema-topbar-titles">
              <div class="cinema-topbar-title-row">
                <span class="cinema-now-title">{playerState.title}</span>
                {(isLive || playerState.subtitle || (showServerControls && mirrorSwitchNote)) && (
                  <span class="cinema-now-sub">
                    {isLive && <span class="guide-time-pill live">● LIVE</span>}{' '}
                    {showServerControls && mirrorSwitchNote
                      ? `${playerState.subtitle} • ${mirrorSwitchNote}`
                      : playerState.subtitle}
                  </span>
                )}
              </div>
              {topbarDesc && <p class="cinema-now-desc">{topbarDesc}</p>}
            </div>
          </div>
          <div class="cinema-topbar-right">
            {isAdmin && !isTvEnvironment() && isLive && playerState.channelId && (
              <>
                <button
                  type="button"
                  class="btn-secondary compact-btn"
                  disabled={adminBusy}
                  onClick={() => void handleAdminHideChannel()}
                >
                  Hide Channel
                </button>
                <button
                  type="button"
                  class="cinema-admin-danger-btn"
                  disabled={adminBusy}
                  onClick={() => void handleAdminDeleteChannel()}
                >
                  {confirmDelete ? 'Confirm Remove?' : 'Remove Permanently'}
                </button>
              </>
            )}
            {!isLive && mediaItem?.id && (
              <button
                type="button"
                class={`cinema-icon-btn cinema-mylist-icon-btn${inMyList ? ' is-active' : ''}`}
                aria-label={inMyList ? 'Remove from My List' : 'Add to My List'}
                title={inMyList ? 'In My List' : 'Add to My List'}
                aria-pressed={inMyList}
                onClick={() => onToggleMyList(mediaItem.id)}
              >
                {inMyList ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                )}
              </button>
            )}
          </div>
        </div>

        <div key="stage" class="cinema-theater-stage">
          {waitingRoom ? (
            <div class="kickoff-wait-stage" role="status" aria-live="polite">
              {playerState.backdrop && (
                <img
                  src={upgradeHeroImageUrl(playerState.backdrop)}
                  alt=""
                  class="kickoff-wait-backdrop"
                  loading="lazy"
                  decoding="async"
                  onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, playerState.backdrop)}
                />
              )}
              <div class="kickoff-wait-card">
                <div class="kickoff-ball-bounce" aria-hidden="true">⚽</div>
                <span class="kickoff-wait-meta">
                  ● {waitingRoom.offlineReconnecting ? 'STREAM INTERRUPTED' : 'WARMING UP IN THE TUNNEL'}
                </span>
                <h2 class="kickoff-wait-title">
                  {waitingRoom.offlineReconnecting
                    ? 'Waiting for Live Feed to Reconnect…'
                    : 'Match Has Not Started Yet'}
                </h2>
                <p class="kickoff-wait-sub">
                  {waitingRoom.offlineReconnecting
                    ? 'The broadcast went offline momentarily. Keep this screen open — it will resume playing automatically the moment the feed returns.'
                    : 'Grab a snack while the teams warm up! This stream turns on right around kickoff and will start playing automatically for you.'}
                </p>
                <div class="kickoff-wait-meta">
                  <span>Auto-checking in {Math.max(1, waitingRoom.countdownSec)}s</span>
                  <span>•</span>
                  <span>Checks: {waitingRoom.checks}</span>
                </div>
                <button
                  type="button"
                  class="btn-primary compact-btn"
                  onClick={triggerManualStreamRecheck}
                >
                  ↻ Check Stream Now
                </button>
              </div>
            </div>
          ) : (
            <MediaPlayerStage
              playerData={enrichedPlayerState}
              isTV={tvFullscreen || isTVDevice()}
              isFullscreen={tvFullscreen}
              loading={resolving}
              errorMsg={errorMsg}
              serverLocked={serverLocked}
              canAutoSwitch={!serverLocked && mirrors.length > activeMirrorIdx + 1}
              mirrors={mirrors}
              mirrorLabels={playerState.mirrorLabels}
              activeMirrorIdx={activeMirrorIdx}
              hideServerChips={!showServerControls}
              onSelectMirror={(idx) => selectMirror(idx, false)}
              onToggleLock={() => {
                autoSwitchedFromIdxRef.current = null
                setServerLocked((prev) => {
                  const next = !prev
                  setMirrorSwitchNote(showServerControls && next ? `Pinned to Server ${activeMirrorIdx + 1}` : '')
                  return next
                })
              }}
              onReloadCurrent={reloadCurrentMirror}
              skipIntervals={skipIntervals}
              autoSkipEnabled={autoSkipEnabled}
              onToggleAutoSkip={() => {
                setAutoSkipEnabled((prev) => {
                  const next = !prev
                  saveAutoSkipPref(next)
                  return next
                })
              }}
              onTvHudVisibilityChange={setTvHudVisible}
              onToggleFullscreen={enterFullscreen}
              onPrevious={handlePreviousMedia}
              onNext={handleNextMedia}
              onEnded={!isLive && nextEpisode && mediaItem?.format !== 'movie' ? () => switchToEpisode(nextEpisode) : undefined}
              onPlaybackOk={handlePlaybackOk}
              onPlaybackFailed={(reason, url) => void handlePlaybackFailed(reason, url)}
              onProgressUpdate={
                !isLive && mediaItem?.id
                  ? (info) => {
                      const targetSeason = info.season ?? activeSeasonNum
                      const targetEp = info.episode ?? activeEpNum
                      persistPlaybackProgress({
                        mediaItemId: mediaItem.id,
                        title: mediaItem.title,
                        season: targetSeason,
                        episode: targetEp,
                        currentTime: info.currentTime,
                        duration: info.duration,
                        progressPct: info.progressPct,
                        action: info.action,
                        syncRemote: isLoggedIn
                          ? (payload) => {
                              void ApiClient.recordProgress(payload).catch(() => {})
                            }
                          : undefined,
                      })
                      if (info.progressPct >= 95 || info.action === 'stop') {
                        const k = `${targetSeason}-${targetEp}`
                        setWatchedEpKeys((prev) => (prev.includes(k) ? prev : [...prev, k]))
                      }
                    }
                  : undefined
              }
              actionLabel={
                nextWorkingChannel
                  ? `Switch to ${nextWorkingChannel.name}`
                  : !showServerControls
                    ? (mirrors.length > 1 ? 'Try Another Source' : 'Retry Stream')
                    : undefined
              }
              onAction={
                nextWorkingChannel
                  ? () => onSelectChannel(nextWorkingChannel)
                  : !showServerControls
                    ? (mirrors.length > 1 ? () => selectMirror((activeMirrorIdx + 1) % mirrors.length, false) : reloadCurrentMirror)
                    : undefined
              }
            />
          )}
        </div>
      </div>

      {/* Below-Theater YouTube-like Layout (Hidden while in TV Fullscreen) */}
      {!tvFullscreen && (
        <div class={isLive ? 'cinema-below-grid cinema-live-single' : 'cinema-below-grid'}>
          <div class="cinema-main-col">
            <div class="cinema-info-card">
              <div class="cinema-info-header">
                <div>
                  <h1 class="cinema-title">{playerState.title}</h1>
                  <div class="cinema-meta-line">
                    {isLive
                      ? activeNowSlot?.title
                        ? `On Now: ${activeNowSlot.title}${activeChannelObj?.category ? ` • ${activeChannelObj.category}` : ''}`
                        : 'Live TV Broadcast'
                      : mediaItem
                        ? `${mediaItem.type} • ${mediaItem.genres.join(' • ')}`
                        : playerState.subtitle}
                    {mediaItem?.rating ? ` • ${mediaItem.rating}` : ''}
                    {mediaItem?.quality ? ` • ${mediaItem.quality}` : ''}
                  </div>
                </div>
                <div class="cinema-actions">
                  {isAdmin && !isTvEnvironment() && isLive && playerState.channelId && (
                    <>
                      <button
                        type="button"
                        class="btn-secondary compact-btn"
                        disabled={adminBusy}
                        onClick={() => void handleAdminHideChannel()}
                      >
                        Hide Channel
                      </button>
                      <button
                        type="button"
                        class="cinema-admin-danger-btn"
                        disabled={adminBusy}
                        onClick={() => void handleAdminDeleteChannel()}
                      >
                        {confirmDelete ? 'Confirm Remove?' : 'Remove Permanently'}
                      </button>
                    </>
                  )}
                  {mediaItem && (
                    <>
                      {isLoggedIn && (
                        <button type="button" class="btn-secondary compact-btn" onClick={() => onToggleMyList(mediaItem.id)}>
                          {inMyList ? '✓ In My List' : '+ My List'}
                        </button>
                      )}
                      <a href={`/title/${mediaItem.id}`} class="btn-ghost compact-btn">
                        Details
                      </a>
                    </>
                  )}
                </div>
              </div>
              {adminNotice && <div class="account-feedback">{adminNotice}</div>}
              {mediaItem?.desc && <p class="cinema-desc">{mediaItem.desc}</p>}
            </div>

            {isLive && (
              <section class="cinema-epg-panel" aria-label="Upcoming 6-hour program timeline">
                <div class="cinema-epg-header">
                  <div>
                    <div class="eyebrow-tag">UPCOMING SCHEDULE • NEXT 6 HOURS</div>
                    <h2 class="section-title">{playerState.title} Timeline</h2>
                  </div>
                  <div class="epg-scroll-controls">
                    <button type="button" class="genre-cycle-btn" aria-label="Scroll schedule earlier" onClick={() => scrollEpgTimeline(-1)}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                        <path d="m15 18-6-6 6-6" />
                      </svg>
                    </button>
                    <button type="button" class="genre-cycle-btn" aria-label="Scroll schedule later" onClick={() => scrollEpgTimeline(1)}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div ref={epgScrollRef} class="cinema-epg-scroll">
                  {channelEpgSlots.length === 0 ? (
                    <div class="cinema-epg-empty">
                      Streaming Live • No EPG schedule published for this station
                    </div>
                  ) : (
                    <div class="cinema-epg-canvas" style={`width: ${EPG_TOTAL_MINS * EPG_PX_PER_MIN}px`}>
                      <div class="cinema-epg-ruler">
                        {epgTicks.map((mins) => (
                          <div key={mins} class="cinema-epg-tick" style={`width: ${30 * EPG_PX_PER_MIN}px`}>
                            <span>{mins === 0 ? `NOW • ${formatSlotTime(epgBaseTime, 0)}` : formatSlotTime(epgBaseTime, mins)}</span>
                          </div>
                        ))}
                      </div>
                      <div class="cinema-epg-track">
                        <div class="epg-now-needle" style={`left: ${epgNowOffsetPx}px`} aria-hidden="true" />
                        {channelEpgSlots.map((slot) => {
                          const geom = computeTimelineSlotGeometry(
                            slot.startTime,
                            slot.endTime,
                            slot.startOffsetMins,
                            slot.durationMins,
                            epgWindowStartMs,
                            EPG_TOTAL_MINS,
                            EPG_PX_PER_MIN,
                          )
                          if (!geom) return null
                          return (
                            <div
                              key={slot.id}
                              class={`cinema-epg-slot${geom.isLiveNow ? ' is-now' : ''}`}
                              style={`left: ${geom.leftPx}px; width: ${geom.widthPx}px`}
                              title={slot.description || slot.title}
                            >
                              <div class="cinema-epg-slot-time">
                                <span>
                                  {geom.isLiveNow
                                    ? `ON NOW • ${geom.startLabel}–${geom.endLabel}`
                                    : `${geom.startLabel}–${geom.endLabel}`}
                                </span>
                                <span>{geom.durationMins}m</span>
                              </div>
                              <div class="cinema-epg-slot-title">{slot.title}</div>
                              {slot.description ? (
                                <div class="cinema-epg-slot-desc">{slot.description}</div>
                              ) : (
                                <div class="cinema-epg-slot-meta">{slot.category}</div>
                              )}
                              {geom.isLiveNow && (
                                <div class="cinema-epg-now-bar">
                                  <span style={`width: ${geom.progressPct}%`} />
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

            {episodes.length > 0 && (
              <div class="cinema-episodes-panel">
                <div class="section-header">
                  <h2 class="section-title">Episodes ({episodes.length})</h2>
                  {(() => {
                    const nextEpObj = nextUnwatchedEp
                      ? episodes.find((e) => e.season === nextUnwatchedEp.season && e.ep === nextUnwatchedEp.episode)
                      : episodes.find((e) => !watchedEpKeys.includes(`${e.season}-${e.ep}`) && e.ep > activeEpNum)
                    if (!nextEpObj) return null
                    return (
                      <button
                        type="button"
                        class="btn-secondary compact-btn"
                        onClick={() => {
                          if (nextEpObj.target && mediaItem?.provider && mediaItem.detailUrl) {
                            void resolveEpisodeTarget(
                              mediaItem.provider,
                              nextEpObj.target,
                              mediaItem.detailUrl,
                              nextEpObj.ep,
                              nextEpObj.title,
                              mediaItem,
                            )
                          } else {
                            setActiveEpNum(nextEpObj.ep)
                            const matchedSrc = mediaItem?.sources?.find((s) => s.episode === nextEpObj.ep)
                            if (matchedSrc) {
                              setPlayerState((prev) => ({
                                ...prev,
                                subtitle: `S${nextEpObj.season} E${nextEpObj.ep} • ${nextEpObj.title}`,
                                streamUrl: matchedSrc.url,
                                sourceType: matchedSrc.sourceType,
                              }))
                            }
                          }
                        }}
                      >
                        Next Unwatched (E{nextEpObj.ep})
                      </button>
                    )
                  })()}
                </div>
                <div class="cinema-episodes-grid">
                  {episodes.map((ep) => {
                    const isActive = ep.ep === activeEpNum
                    const isWatched = watchedEpKeys.includes(`${ep.season}-${ep.ep}`)
                    return (
                      <button
                        key={`${ep.season}-${ep.ep}`}
                        type="button"
                        class={`cinema-ep-btn compact-ep-pill interactive-card${isActive ? ' active' : ''}`}
                        title={ep.title}
                        aria-label={`Episode ${ep.ep}: ${ep.title}`}
                        onClick={() => {
                          if (ep.target && mediaItem?.provider && mediaItem.detailUrl) {
                            void resolveEpisodeTarget(
                              mediaItem.provider,
                              ep.target,
                              mediaItem.detailUrl,
                              ep.ep,
                              ep.title,
                              mediaItem,
                            )
                          } else {
                            setActiveEpNum(ep.ep)
                            const matchedSrc = mediaItem?.sources?.find((s) => s.episode === ep.ep)
                            if (matchedSrc) {
                              setPlayerState((prev) => ({
                                ...prev,
                                subtitle: `S${ep.season} E${ep.ep} • ${ep.title}`,
                                streamUrl: matchedSrc.url,
                                sourceType: matchedSrc.sourceType,
                              }))
                            }
                          }
                        }}
                      >
                        <span class="cinema-ep-num">
                          {isWatched ? '✓ ' : ''}EP {ep.ep}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {!isLive && (
            <aside class="cinema-sidebar" aria-label="Up Next">
              <h2 class="cinema-sidebar-title">Up Next</h2>
              <div class="cinema-queue-list">
                {relatedItems.slice(0, 12).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class={`cinema-queue-item interactive-card${item.id === mediaItem?.id ? ' active' : ''}`}
                    onClick={() => onSelectItem(item)}
                  >
                    <div class="cinema-q-thumb">
                      <img src={sanitizeImageUrl(item.backdrop || item.poster)} alt={item.title} loading="lazy" decoding="async" />
                    </div>
                    <div class="cinema-q-info">
                      <div class="cinema-q-title">{item.title}</div>
                      <div class="cinema-q-sub">
                        {item.type} • {item.episodesCount > 1 ? `${item.episodesCount} Eps` : item.duration || item.rating}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  )
}

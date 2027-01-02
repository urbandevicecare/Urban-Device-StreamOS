import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
import {
  ApiClient,
  type ApiMediaItem,
  type AuthUser,
  type HiddenEpisodeKeyDTO,
  type SeasonGroupDTO,
  type TraktNextEpisodeDTO,
} from '../data/apiClient'
import { resolveEpisodePlayback } from '../data/episodeResolver'
import { filterCineHdMirrors, isFreeCineHdItem } from '../data/freeStreams'
import { inferMediaSourceType } from '../data/iframeBridge'
import { isAnimeHeavenDecoyUrl } from '../data/streamProxy'
import {
  buildSeasonAccordionGroups,
  isEpisodeHidden,
  mapAnimeDetailsToEpisodes,
  type SeasonAccordionGroup,
  type SeasonEpisode,
} from '../data/seasons'
import {
  isDesktopViewport,
  isTvEnvironment,
  resolveTopbarVisibilityOnScroll,
  sortEpisodesAscending,
  tvScrollBehavior,
} from '../data/tvEnv'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../data/imageUrl'
import { formatAiringDate, isEpisodeComingSoon, isItemComingSoon } from '../data/comingSoon'
import {
  formatTimestampShort,
  getLocalShowRecord,
  getSavedEpisodeResumeSeconds,
  mergeShowProgressMaps,
  persistPlaybackProgress,
  saveLocalEpisodeProgress,
  type ShowProgressEntry,
} from '../data/watchHistory'
import { focusInitialTvTarget } from '../data/tvSpatialNav'
import { resolveManualServerSelection, shouldAutoSwitchServer } from '../data/serverSwitch'
import { loadAutoSkipPref, saveAutoSkipPref, type SkipIntervalDTO } from '../data/skipTimes'
import {
  formatCardSummary,
  isPlaceholderDescription,
  resolveVodHudMetadata,
  type EpisodeMetaResponseDTO,
} from '../data/playerMeta'
import { computeTasteProfile, loadWatchPrefs, rankSimilarDetailTitles } from '../data/personalization'
import { applyOnboardingToWatchPrefs, loadLocalUserPreferences } from '../data/userPreferences'
import {
  buildPreloadKey,
  consumePreloadedEpisode,
  hasPreloadedEpisode,
  setPreloadedEpisode,
  shouldTriggerNextPreload,
} from '../data/nextEpisodePreload'
import MediaPlayerStage, { type ActivePlayerPayload } from './MediaPlayerStage'

interface DetailAppProps {
  item: ApiMediaItem
  suggestions: ApiMediaItem[]
  relatedMovies?: ApiMediaItem[]
  nextEpisode?: TraktNextEpisodeDTO
  initialSeasons?: SeasonGroupDTO[]
  initialHiddenEpisodes?: HiddenEpisodeKeyDTO[]
  initialUser?: AuthUser | null
}

function setAmbient(_color: string) {
  // Full-page ambient background effects removed for lighter, cleaner rendering
}

export default function DetailApp({
  item,
  suggestions,
  relatedMovies = [],
  nextEpisode,
  initialSeasons = [],
  initialHiddenEpisodes = [],
  initialUser = null,
}: DetailAppProps) {
  const [hiddenEpisodesState, setHiddenEpisodesState] = useState<HiddenEpisodeKeyDTO[]>(initialHiddenEpisodes)
  const [seasonEpsCache, setSeasonEpsCache] = useState<Record<string, SeasonEpisode[]>>({})
  const [episodesState, setEpisodesState] = useState<SeasonEpisode[]>(() =>
    (item.episodes ?? []).map((ep) => ({
      ...ep,
      mediaItemId: item.id,
      provider: item.provider,
      detailUrl: item.detailUrl,
    })),
  )

  const seasonGroups = useMemo<SeasonAccordionGroup[]>(
    () =>
      buildSeasonAccordionGroups({
        item,
        baseEpisodes: episodesState,
        apiSeasons: initialSeasons,
        episodesByKey: seasonEpsCache,
        hiddenEpisodes: hiddenEpisodesState,
      }),
    [item, episodesState, initialSeasons, seasonEpsCache, hiddenEpisodesState],
  )

  const defaultSeasonGroup = seasonGroups.find((g) => g.isCurrent) ?? seasonGroups[0]
  const [activeSeasonKey, setActiveSeasonKey] = useState<string>(defaultSeasonGroup?.key ?? 's1')
  const [expandedSeasonKey, setExpandedSeasonKey] = useState<string | null>(defaultSeasonGroup?.key ?? 's1')
  const [loadingSeasonKey, setLoadingSeasonKey] = useState<string | null>(null)
  const [activeSeason, setActiveSeason] = useState<number>(defaultSeasonGroup?.seasonNumber ?? 1)
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(initialUser)
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(Boolean(initialUser))
  const [topbarVisible, setTopbarVisible] = useState<boolean>(true)
  const [clock, setClock] = useState<string>('')
  const [detailSearchOpen, setDetailSearchOpen] = useState<boolean>(false)
  const [detailSearchQuery, setDetailSearchQuery] = useState<string>('')
  const detailSearchInputRef = useRef<HTMLInputElement | null>(null)
  const lastScrollYRef = useRef<number>(0)
  const [inMyList, setInMyList] = useState<boolean>(false)
  const [isFavorite, setIsFavorite] = useState<boolean>(false)
  const [userRating, setUserRating] = useState<number>(0)
  const [tvRatingOpen, setTvRatingOpen] = useState<boolean>(false)
  const isTvMode = isTvEnvironment()
  const [showProgressMap, setShowProgressMap] = useState<Record<string, ShowProgressEntry>>({})
  const [nextUnwatched, setNextUnwatched] = useState<{ season: number; episode: number; title?: string } | null>(null)
  const [selectedComingSoonEp, setSelectedComingSoonEp] = useState<SeasonEpisode | null>(null)

  const [playerState, setPlayerState] = useState<ActivePlayerPayload | null>(null)
  const [activeEpNum, setActiveEpNum] = useState<number>(1)
  const [activeEpSeason, setActiveEpSeason] = useState<number>(defaultSeasonGroup?.seasonNumber ?? 1)
  const [activePlayEpMeta, setActivePlayEpMeta] = useState<SeasonEpisode | undefined>(undefined)
  const [mirrors, setMirrors] = useState<string[]>([])
  const [activeMirrorIdx, setActiveMirrorIdx] = useState<number>(0)
  const [serverLocked, setServerLocked] = useState<boolean>(false)
  const [resolving, setResolving] = useState<boolean>(false)
  const [playerError, setPlayerError] = useState<string>('')
  const [playerFullscreen, setPlayerFullscreen] = useState<boolean>(false)
  const [tvHudVisible, setTvHudVisible] = useState<boolean>(true)
  const [skipIntervals, setSkipIntervals] = useState<SkipIntervalDTO[]>([])
  const [autoSkipEnabled, setAutoSkipEnabled] = useState<boolean>(() => loadAutoSkipPref())
  const [fetchedEpMeta, setFetchedEpMeta] = useState<EpisodeMetaResponseDTO | null>(null)
  const [resolvedItemDesc, setResolvedItemDesc] = useState<string>(() =>
    isPlaceholderDescription(item.desc) ? '' : (item.desc ?? ''),
  )
  const [rankedSuggestions, setRankedSuggestions] = useState<ApiMediaItem[]>(suggestions)
  const epMetaReqRef = useRef<string>('')
  const autoplayPendingRef = useRef<boolean>(false)
  const retriedAhRef = useRef<boolean>(false)
  const autoSwitchedFromIdxRef = useRef<number | null>(null)
  const preloadingKeyRef = useRef<string>('')
  const myListBusyRef = useRef<boolean>(false)
  const hydratedCineHdSeasonsRef = useRef<Set<string>>(new Set())
  const playerSlotRef = useRef<HTMLDivElement | null>(null)
  const lastLauncherFocusRef = useRef<HTMLElement | null>(null)

  const handleToggleMyList = async () => {
    if (myListBusyRef.current) return
    const nextWanted = !inMyList
    setInMyList(nextWanted)
    myListBusyRef.current = true
    try {
      const res = await ApiClient.toggleList(item.id, 'mylist')
      if (typeof res.added === 'boolean') {
        setInMyList(res.added)
      }
    } catch (err) {
      console.error('[MyList] toggle failed on detail page:', err)
      setInMyList(!nextWanted)
    } finally {
      myListBusyRef.current = false
    }
  }

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      autoplayPendingRef.current = params.get('autoplay') === '1'
      if (isTvEnvironment()) {
        window.requestAnimationFrame(() => {
          const active = document.activeElement
          if (!active || active === document.body || active === document.documentElement) {
            focusInitialTvTarget()
          }
        })
      }
    }
    setAmbient(item.ambient || 'rgba(88, 108, 148, 0.28)')
    const prefs = applyOnboardingToWatchPrefs(loadWatchPrefs(), loadLocalUserPreferences(), suggestions)
    if (suggestions.length > 1) {
      const localProfile = computeTasteProfile(suggestions, prefs, [], [], [])
      setRankedSuggestions(rankSimilarDetailTitles(item, suggestions, localProfile))
    } else {
      setRankedSuggestions(suggestions)
    }
    const localRec = getLocalShowRecord(item.id)
    if (localRec) {
      setShowProgressMap(mergeShowProgressMaps(localRec))
      const lastKey = `${localRec.lastSeason || 1}-${localRec.lastEpisode || 1}`
      const lastEp = localRec.episodes?.[lastKey]
      if (lastEp && !lastEp.completed && lastEp.progressPct > 0 && lastEp.progressPct < 95) {
        setNextUnwatched({ season: lastEp.season, episode: lastEp.episode })
      }
    }
    const hydrateUserData = async () => {
      const [listsRes, progRes, ratRes] = await Promise.allSettled([
        ApiClient.getLists(),
        ApiClient.getShowProgress(item.id),
        ApiClient.getRating(item.id),
      ])
      let myListIds: string[] = []
      let favIds: string[] = []
      if (listsRes.status === 'fulfilled' && listsRes.value) {
        myListIds = listsRes.value.myList ?? []
        favIds = listsRes.value.favorites ?? []
        if (listsRes.value.myList) setInMyList(myListIds.includes(item.id))
        if (listsRes.value.favorites) setIsFavorite(favIds.includes(item.id))
        if (suggestions.length > 1) {
          const enrichedProfile = computeTasteProfile(suggestions, prefs, [], myListIds, favIds)
          setRankedSuggestions(rankSimilarDetailTitles(item, suggestions, enrichedProfile))
        }
      }
      if (progRes.status === 'fulfilled' && progRes.value) {
        const mergedMap = mergeShowProgressMaps(getLocalShowRecord(item.id), progRes.value.episodes ?? [])
        setShowProgressMap(mergedMap)
        setNextUnwatched((prev) => prev ?? progRes.value.nextUnwatched ?? null)
      }
      if (ratRes.status === 'fulfilled' && ratRes.value) {
        setUserRating(ratRes.value.rating || 0)
      }
      return { myListIds, favIds }
    }

    const hydrateLazySuggestions = (myListIds: string[] = [], favIds: string[] = []) => {
      if (suggestions.length >= 6) return
      void ApiClient.getCatalog()
        .then((catRes) => {
          const allItems = catRes.items ?? []
          if (!allItems.length) return
          const seen = new Set([
            item.id,
            ...initialSeasons.map((s) => s.mediaItemId),
            ...suggestions.map((s) => s.id),
          ])
          const enrichedProfile = computeTasteProfile(
            allItems,
            applyOnboardingToWatchPrefs(loadWatchPrefs(), loadLocalUserPreferences(), allItems),
            [],
            myListIds,
            favIds,
          )
          const remaining = rankSimilarDetailTitles(
            item,
            allItems.filter((s) => !seen.has(s.id)),
            enrichedProfile,
          )
          setRankedSuggestions([...suggestions, ...remaining].slice(0, 10))
        })
        .catch(() => {})
    }

    if (initialUser) {
      void hydrateUserData()
        .then(({ myListIds, favIds }) => hydrateLazySuggestions(myListIds, favIds))
        .catch(() => {})
    } else {
      void ApiClient.getMe()
        .then(async (me) => {
          const loggedIn = Boolean(me.authenticated && me.user)
          setIsLoggedIn(loggedIn)
          setCurrentUser(loggedIn ? (me.user ?? null) : null)
          if (!loggedIn) return
          const { myListIds, favIds } = await hydrateUserData()
          hydrateLazySuggestions(myListIds, favIds)
        })
        .catch(() => {})
    }

    if ((item.provider === 'ah' || item.provider === 'ld' || item.provider === 'ax' || item.provider === 'ha') && item.detailUrl) {
      void ApiClient.getAnimeDetails(item.provider, item.detailUrl)
        .then((res) => {
          if (!res.details) return
          const mapped = mapAnimeDetailsToEpisodes(res.details, {
            mediaItemId: item.id,
            provider: item.provider,
            detailUrl: item.detailUrl,
            hiddenEpisodes: hiddenEpisodesState,
          })
          if (mapped.length > 0) {
            setEpisodesState(mapped)
            const curSeasonBuckets: Record<string, SeasonEpisode[]> = {}
            for (const g of initialSeasons.filter((s) => s.mediaItemId === item.id)) {
              const bucket = mapped.filter((ep) => {
                if (g.minEp && ep.ep < g.minEp) return false
                if (g.maxEp && ep.ep > g.maxEp) return false
                return ep.season === g.seasonNumber
              })
              if (bucket.length > 0) {
                curSeasonBuckets[g.seasonKey] = bucket
              }
            }
            if (Object.keys(curSeasonBuckets).length > 0) {
              setSeasonEpsCache((prev) => ({ ...prev, ...curSeasonBuckets }))
            }
          }
        })
        .catch(() => {})
    }
  }, [item.id, item.ambient, item.provider, item.detailUrl])

  useEffect(() => {
    const cleanInitialDesc = isPlaceholderDescription(item.desc) ? '' : (item.desc ?? '')
    setResolvedItemDesc(cleanInitialDesc)
    if (cleanInitialDesc) return
    let cancelled = false
    void ApiClient.getEpisodeMetadata({
      mediaId: item.id,
      title: item.title,
      format: item.format,
      origin: item.origin,
      season: 1,
      episode: 1,
    })
      .then((res) => {
        if (cancelled || !res?.ok || !res.episode) return
        const candidateDesc =
          item.format === 'movie'
            ? res.episode.episodeOverview || res.episode.showOverview || ''
            : res.episode.showOverview || ''
        if (candidateDesc && !isPlaceholderDescription(candidateDesc)) {
          setResolvedItemDesc(candidateDesc.trim())
        }
        if (item.format === 'movie') {
          setFetchedEpMeta((prev) => prev ?? res.episode ?? null)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [item.id, item.title, item.format, item.origin, item.desc])

  const loadSeasonGroupEpisodes = async (group: SeasonAccordionGroup) => {
    if (group.provider === 'cinehd') {
      if (hydratedCineHdSeasonsRef.current.has(group.key)) return
      hydratedCineHdSeasonsRef.current.add(group.key)
      setLoadingSeasonKey(group.key)
      try {
        const res = await ApiClient.getFreeStreamSeason({
          mediaId: group.mediaItemId,
          tmdbId: item.tmdbId,
          title: item.title,
          season: group.seasonNumber,
        })
        if (res?.ok && Array.isArray(res.episodes) && res.episodes.length > 0) {
          const mapped: SeasonEpisode[] = res.episodes.map((ep) => ({
            season: ep.season || group.seasonNumber,
            seasonLabel: group.label,
            ep: ep.ep,
            title: ep.title,
            description: ep.description,
            duration: ep.duration || item.duration || '45m',
            progress: 0,
            airDate: ep.airDate,
            comingSoon: ep.comingSoon,
            mediaItemId: group.mediaItemId,
            provider: 'cinehd',
            detailUrl: group.detailUrl,
          }))
          setSeasonEpsCache((prev) => ({ ...prev, [group.key]: mapped }))
        }
      } catch {
        // Keep seeded episode slots gracefully
      } finally {
        setLoadingSeasonKey((prev) => (prev === group.key ? null : prev))
      }
      return
    }
    if (group.episodes.length > 0) return
    if (!group.detailUrl || (group.provider !== 'ah' && group.provider !== 'ld' && group.provider !== 'ax' && group.provider !== 'ha')) return
    setLoadingSeasonKey(group.key)
    try {
      const res = await ApiClient.getAnimeDetails(group.provider, group.detailUrl)
      if (!res.details) return
      const mapped = mapAnimeDetailsToEpisodes(res.details, {
        mediaItemId: group.mediaItemId,
        provider: group.provider,
        detailUrl: group.detailUrl,
        fallbackSeason: group.seasonNumber,
        minEp: group.minEp,
        maxEp: group.maxEp,
        hiddenEpisodes: hiddenEpisodesState,
      })
      setSeasonEpsCache((prev) => ({ ...prev, [group.key]: mapped }))
    } catch {
      // Leave empty gracefully
    } finally {
      setLoadingSeasonKey((prev) => (prev === group.key ? null : prev))
    }
  }

  const closePlayer = () => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
    setPlayerFullscreen(false)
    setPlayerState(null)
    setPlayerError('')
    setResolving(false)
    if (typeof window !== 'undefined') {
      const targetEl = lastLauncherFocusRef.current
      lastLauncherFocusRef.current = null
      const restore = () => {
        window.focus()
        if (targetEl && targetEl.isConnected) {
          targetEl.focus({ preventScroll: true })
        }
        const active = document.activeElement
        if ((!active || active === document.body || active === document.documentElement) && isTvEnvironment()) {
          focusInitialTvTarget()
        }
      }
      window.requestAnimationFrame(restore)
      window.setTimeout(restore, 75)
    }
  }

  const toggleFullscreen = () => {
    if (playerFullscreen) {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      setPlayerFullscreen(false)
      return
    }
    setPlayerFullscreen(true)
    if (!isTvEnvironment() && !window.AndroidHub && playerSlotRef.current?.requestFullscreen) {
      void playerSlotRef.current.requestFullscreen().catch(() => {})
    }
  }

  useEffect(() => {
    const updateClock = () => {
      setClock(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    }
    updateClock()
    const timer = setInterval(updateClock, 30000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (detailSearchOpen) {
      detailSearchInputRef.current?.focus()
    }
  }, [detailSearchOpen])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (isTvEnvironment() || playerFullscreen || detailSearchOpen) {
      setTopbarVisible(true)
      return
    }
    lastScrollYRef.current = window.scrollY
    const onScroll = () => {
      const y = window.scrollY
      setTopbarVisible((prev) =>
        resolveTopbarVisibilityOnScroll({
          currentScrollY: y,
          lastScrollY: lastScrollYRef.current,
          currentlyVisible: prev,
          isTv: false,
          isDesktop: isDesktopViewport(),
          searchOpen: false,
        }),
      )
      lastScrollYRef.current = y
    }
    const onResize = () => {
      if (!isDesktopViewport()) {
        setTopbarVisible(true)
      }
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
    }
  }, [playerFullscreen, detailSearchOpen])

  useEffect(() => {
    const onFsChange = () => {
      if (typeof document !== 'undefined' && !document.fullscreenElement) {
        setPlayerFullscreen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return
      if (e.key === 'Escape') {
        if (playerFullscreen) {
          toggleFullscreen()
        } else if (playerState) {
          closePlayer()
        } else {
          if (isTvEnvironment() && window.history.length > 1) {
            window.history.back()
          } else {
            window.location.href = '/'
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('fullscreenchange', onFsChange)
    window.handleBack = () => {
      if (playerState) {
        if (isTvEnvironment() && playerFullscreen && window.__streamos_dismissPlayerHud?.()) {
          return true
        }
        if (playerFullscreen && !isTvEnvironment()) {
          toggleFullscreen()
          return true
        }
        closePlayer()
        return true
      }
      if (isTvEnvironment() && window.history.length > 1) {
        window.history.back()
      } else {
        window.location.href = '/'
      }
      return true
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('fullscreenchange', onFsChange)
      delete window.handleBack
    }
  }, [playerState, playerFullscreen])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const lockBg = Boolean(playerState && playerFullscreen)
    const drawer = playerSlotRef.current
    const mainEl = drawer?.closest('main.detail-view')
    if (!mainEl) return
    const bgTargets = mainEl.querySelectorAll<HTMLElement>(
      '.detail-stage-panel, .detail-section, .related-movies-section, .topbar',
    )
    bgTargets.forEach((el) => {
      if (lockBg) {
        el.setAttribute('inert', '')
        el.setAttribute('aria-hidden', 'true')
      } else {
        el.removeAttribute('inert')
        if (!el.classList.contains('detail-stage-panel') || !playerState) {
          el.removeAttribute('aria-hidden')
        }
      }
    })
    return () => {
      bgTargets.forEach((el) => {
        el.removeAttribute('inert')
        if (!el.classList.contains('detail-stage-panel')) {
          el.removeAttribute('aria-hidden')
        }
      })
    }
  }, [playerState, playerFullscreen])

  const effectiveSeasonsCount = Math.max(item.seasonsCount || 0, seasonGroups.length)
  const metaParts: (string | number)[] = [item.rating, item.year]
  if (effectiveSeasonsCount > 0 && item.format !== 'movie') {
    metaParts.push(`${effectiveSeasonsCount} Season${effectiveSeasonsCount > 1 ? 's' : ''}`)
  }
  if (item.episodesCount > 1) metaParts.push(`${item.episodesCount} Episodes`)
  if (item.duration) metaParts.push(item.duration)

  const markEpisodeHiddenLocally = (mediaItemId: string, season: number, episode: number, target?: string) => {
    setHiddenEpisodesState((prev) => {
      if (isEpisodeHidden(season, episode, target, mediaItemId, prev)) return prev
      return [...prev, { mediaItemId, season, episode, target }]
    })
  }

  const startEpisodePlayback = async (
    data: { title: string; subtitle: string; progress: number; timeText: string },
    ep?: SeasonEpisode,
  ) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      lastLauncherFocusRef.current = document.activeElement
    }
    const activeGroup =
      (ep ? seasonGroups.find((g) => g.mediaItemId === ep.mediaItemId && g.seasonNumber === ep.season) : undefined) ??
      seasonGroups.find((g) => g.key === activeSeasonKey) ??
      seasonGroups.find((g) => g.isCurrent) ??
      seasonGroups[0]
    let activeEps = ep ? activeGroup?.episodes ?? episodesState : episodesState
    const epMediaId = ep?.mediaItemId ?? activeGroup?.mediaItemId ?? item.id
    const epProvider = ep?.provider ?? activeGroup?.provider ?? item.provider
    const epDetailUrl = ep?.detailUrl ?? activeGroup?.detailUrl ?? item.detailUrl
    const epShowTitle = activeGroup?.showTitle || item.title

    if (activeEps.length === 0 && (epProvider === 'ah' || epProvider === 'ld' || epProvider === 'ax' || epProvider === 'ha') && epDetailUrl) {
      setResolving(true)
      setPlayerError('')
      setPlayerState({
        ...data,
        backdrop: item.backdrop || item.poster,
        mediaItemId: epMediaId,
        mediaItem: { ...item, id: epMediaId, title: epShowTitle, provider: epProvider, detailUrl: epDetailUrl },
        episodes: [],
        activeEpNum: 1,
      })
      try {
        const res = await ApiClient.getAnimeDetails(epProvider, epDetailUrl)
        if (res.details) {
          const mapped = mapAnimeDetailsToEpisodes(res.details, {
            mediaItemId: epMediaId,
            provider: epProvider,
            detailUrl: epDetailUrl,
            fallbackSeason: activeGroup?.seasonNumber,
            minEp: activeGroup?.minEp,
            maxEp: activeGroup?.maxEp,
            hiddenEpisodes: hiddenEpisodesState,
          })
          if (mapped.length > 0) {
            activeEps = mapped
            setEpisodesState((prev) => (epMediaId === item.id ? mapped : prev))
          }
        }
      } catch {
        // Fallback to direct mediaItem.sources below
      }
    }

    const orderedAsc = sortEpisodesAscending(activeEps)
    const targetEp = ep ?? orderedAsc[0] ?? activeEps[0]
    const epNum = targetEp?.ep ?? 1
    const epSeason = targetEp?.season ?? activeSeason
    const initialResumeSec = getSavedEpisodeResumeSeconds(item.id, epSeason, epNum, showProgressMap)

    retriedAhRef.current = false
    autoSwitchedFromIdxRef.current = null
    setServerLocked(false)
    setSkipIntervals([])
    setFetchedEpMeta(null)
    setActiveEpNum(epNum)
    setActiveEpSeason(epSeason)
    setActivePlayEpMeta(targetEp)
    setPlayerError('')
    const playbackItem: ApiMediaItem = {
      ...item,
      id: epMediaId,
      title: epShowTitle,
      provider: epProvider,
      detailUrl: epDetailUrl,
    }
    const isTvNow = typeof window !== 'undefined' && (isTvEnvironment() || Boolean(window.AndroidHub))
    if (isTvNow) {
      setPlayerFullscreen(true)
      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
      if (activeEl && !activeEl.closest('.detail-player-drawer')) {
        activeEl.blur()
      }
    }
    const preloaded = consumePreloadedEpisode(epMediaId, epSeason, epNum)
    const hasLazySource = Boolean(
      playbackItem.sources?.some(
        (s) => s.url.startsWith('/api/v1/user/viu/play') || s.url.startsWith('/api/v1/user/xtream/series/play'),
      ),
    )
    setResolving(
      !preloaded &&
        (hasLazySource || Boolean(targetEp?.target && (epProvider === 'ah' || epProvider === 'ld' || epProvider === 'ax' || epProvider === 'ha'))),
    )
    setPlayerState({
      ...data,
      subtitle: targetEp ? `S${epSeason} E${targetEp.ep} • ${targetEp.title}` : data.subtitle,
      backdrop: item.backdrop || item.poster,
      mediaItemId: epMediaId,
      mediaItem: playbackItem,
      episodes: activeEps,
      activeSeasonNum: epSeason,
      activeEpNum: epNum,
      resumeSeconds: initialResumeSec,
      streamUrl: undefined,
      sourceType: undefined,
      mirrors: undefined,
    })

    const epReqKey = `${epMediaId}:${epSeason}:${epNum}`
    if (item.format !== 'movie') {
      epMetaReqRef.current = epReqKey
      void ApiClient.getAnimeSkipTimes({
        mediaId: epMediaId,
        title: epShowTitle,
        format: item.format,
        origin: item.origin,
        season: epSeason,
        episode: epNum,
      })
        .then((res) => {
          if (epMetaReqRef.current === epReqKey && res?.ok && Array.isArray(res.intervals)) {
            setSkipIntervals(res.intervals)
          }
        })
        .catch(() => {})
      void ApiClient.getEpisodeMetadata({
        mediaId: epMediaId,
        title: epShowTitle,
        format: item.format,
        origin: item.origin,
        season: epSeason,
        episode: epNum,
      })
        .then((res) => {
          if (epMetaReqRef.current === epReqKey && res?.ok && res.episode) {
            setFetchedEpMeta(res.episode)
          }
        })
        .catch(() => {})
    } else if (!resolvedItemDesc) {
      epMetaReqRef.current = epReqKey
      void ApiClient.getEpisodeMetadata({
        mediaId: epMediaId,
        title: epShowTitle,
        format: item.format,
        origin: item.origin,
        season: 1,
        episode: 1,
      })
        .then((res) => {
          if (epMetaReqRef.current === epReqKey && res?.ok && res.episode) {
            setFetchedEpMeta(res.episode)
          }
        })
        .catch(() => {})
    }

    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: tvScrollBehavior() })
    }

    let resolvedEp = targetEp
    let outcome =
      preloaded ??
      (await resolveEpisodePlayback({
        provider: epProvider,
        target: targetEp?.target,
        referer: epDetailUrl ?? '',
        mediaItem: playbackItem,
        episode: targetEp,
        fallbackSeason: epSeason,
        fallbackEpNum: epNum,
        recordProgress: isLoggedIn,
      }))
    if (preloaded && isLoggedIn && epMediaId) {
      void ApiClient.recordProgress({
        mediaItemId: epMediaId,
        season: epSeason,
        episode: epNum,
        progressPct: 15,
      }).catch(() => {})
    }

    if (outcome.episodeHidden || outcome.episodeDeleted) {
      markEpisodeHiddenLocally(epMediaId, epSeason, epNum, targetEp?.target)
    }

    // When clicking general PLAY and Ep 1 has only dead embeds, fall back to latest episode or synced sources
    if (!ep && (!outcome.ok || outcome.urls.length === 0)) {
      const latestEp = activeEps[0]
      if (latestEp && latestEp.ep !== epNum && latestEp.target && (epProvider === 'ah' || epProvider === 'ld' || epProvider === 'ax' || epProvider === 'ha')) {
        const latestOutcome = await resolveEpisodePlayback({
          provider: epProvider,
          target: latestEp.target,
          referer: epDetailUrl ?? '',
          mediaItem: playbackItem,
          episode: latestEp,
          fallbackSeason: latestEp.season ?? epSeason,
          fallbackEpNum: latestEp.ep,
          recordProgress: isLoggedIn,
        })
        if (latestOutcome.ok && latestOutcome.urls.length > 0) {
          resolvedEp = latestEp
          outcome = latestOutcome
          setActiveEpNum(latestEp.ep)
          setActiveEpSeason(latestEp.season ?? epSeason)
          setActivePlayEpMeta(latestEp)
        } else if (latestOutcome.episodeHidden || latestOutcome.episodeDeleted) {
          markEpisodeHiddenLocally(epMediaId, latestEp.season ?? epSeason, latestEp.ep, latestEp.target)
        }
      }
      if ((!outcome.ok || outcome.urls.length === 0) && item.sources && item.sources.length > 0) {
        const validSources = item.sources.filter((s) => Boolean(s.url) && !isAnimeHeavenDecoyUrl(s.url))
        if (validSources.length > 0) {
          const filtered = filterCineHdMirrors(
            validSources.map((s) => s.url),
            validSources.map((s) => s.label).filter(Boolean),
          )
          outcome = {
            ok: true,
            urls: filtered.urls,
            mirrorLabels: filtered.labels.length === filtered.urls.length ? filtered.labels : undefined,
            sourceType: validSources[0].sourceType,
          }
          const srcEp = validSources[0].episode ?? epNum
          setActiveEpNum(srcEp)
        }
      }
    }

    setResolving(false)
    if (!outcome.ok || outcome.urls.length === 0) {
      setMirrors([])
      setPlayerError(outcome.errorMsg ?? 'No playable stream available.')
      return
    }
    setMirrors(outcome.urls)
    setActiveMirrorIdx(0)
    const activeNum = resolvedEp?.ep ?? epNum
    const finalSeason = resolvedEp?.season ?? epSeason
    const resolvedResumeSec = getSavedEpisodeResumeSeconds(item.id, finalSeason, activeNum, showProgressMap)
    setPlayerState((prev) =>
      prev
        ? {
            ...prev,
            subtitle: resolvedEp ? `S${resolvedEp.season} E${resolvedEp.ep} • ${resolvedEp.title}` : prev.subtitle,
            streamUrl: outcome.urls[0],
            sourceType: inferMediaSourceType(outcome.urls[0], outcome.sourceType ?? 'iframe'),
            mirrors: outcome.urls,
            mirrorLabels: outcome.mirrorLabels,
            activeSeasonNum: finalSeason,
            activeEpNum: activeNum,
            resumeSeconds: resolvedResumeSec,
            externalSubtitles: outcome.externalSubtitles,
          }
        : prev,
    )
  }

  useEffect(() => {
    if (!autoplayPendingRef.current || playerState || isItemComingSoon(item)) return
    const needsRemoteEps = (item.provider === 'ah' || item.provider === 'ld' || item.provider === 'ax' || item.provider === 'ha') && Boolean(item.detailUrl)
    if (needsRemoteEps && episodesState.length === 0) return

    autoplayPendingRef.current = false
    const localRec = getLocalShowRecord(item.id)
    const resumeHint =
      nextUnwatched ??
      (localRec && !localRec.episodes?.[`${localRec.lastSeason}-${localRec.lastEpisode}`]?.completed
        ? { season: localRec.lastSeason, episode: localRec.lastEpisode }
        : null)
    const orderedAsc = sortEpisodesAscending(episodesState)
    const targetEp = resumeHint
      ? episodesState.find((ep) => ep.season === resumeHint.season && ep.ep === resumeHint.episode) ?? orderedAsc[0]
      : orderedAsc[0]

    void startEpisodePlayback(
      {
        title: item.title,
        subtitle: targetEp
          ? `S${targetEp.season} E${targetEp.ep} • ${targetEp.title}`
          : item.episodes
            ? `Season ${activeSeason}`
            : item.type,
        progress: 15,
        timeText: item.duration || 'HD',
      },
      targetEp,
    )
  }, [episodesState.length, item.id])

  const activeGroupForNav =
    seasonGroups.find((g) => g.key === activeSeasonKey) ??
    seasonGroups.find((g) => g.isCurrent) ??
    seasonGroups[0]
  const curGroupIdx = seasonGroups.findIndex((g) => g.key === activeGroupForNav?.key)
  const currentGroupEps = activeGroupForNav && activeGroupForNav.episodes.length > 0 ? activeGroupForNav.episodes : episodesState
  const orderedAsc = sortEpisodesAscending(currentGroupEps)
  const curEpIdx = orderedAsc.findIndex((e) => e.ep === activeEpNum)
  const prevEp = curEpIdx > 0 ? orderedAsc[curEpIdx - 1] : undefined
  const nextEpInGroup = curEpIdx >= 0 && curEpIdx < orderedAsc.length - 1 ? orderedAsc[curEpIdx + 1] : undefined
  const nextSeasonFirstEp =
    !nextEpInGroup && curGroupIdx >= 0 && curGroupIdx + 1 < seasonGroups.length
      ? sortEpisodesAscending(seasonGroups[curGroupIdx + 1].episodes)[0]
      : undefined
  const nextEp = nextEpInGroup ?? nextSeasonFirstEp
  const nextSuggestion = !nextEp ? suggestions[0] : undefined

  const playEpisodeObj = (ep: SeasonEpisode) => {
    void startEpisodePlayback(
      {
        title: item.title,
        subtitle: `S${ep.season} E${ep.ep} • ${ep.title}`,
        progress: ep.progress || 15,
        timeText: ep.duration || 'HD',
      },
      ep,
    )
  }

  const handlePreviousMedia = prevEp ? () => playEpisodeObj(prevEp) : undefined
  const handleNextMedia = nextEp
    ? () => playEpisodeObj(nextEp)
    : nextSuggestion
      ? () => {
          window.location.href = `/title/${nextSuggestion.id}?autoplay=1`
        }
      : undefined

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
    }
    const nextUrl = mirrors[idx]
    setPlayerState((prev) =>
      prev ? { ...prev, streamUrl: nextUrl, sourceType: inferMediaSourceType(nextUrl, prev.sourceType ?? 'iframe') } : prev,
    )
  }

  const reloadCurrentMirror = () => {
    setPlayerError('')
    setPlayerState((prev) => (prev ? { ...prev, reloadKey: (prev.reloadKey ?? 0) + 1 } : prev))
  }


  const handlePlaybackFailed = async (reason: string, failedUrl?: string) => {
    if (serverLocked && reason === 'buffering_stalled') {
      return
    }
    if (shouldAutoSwitchServer({ locked: serverLocked, activeIdx: activeMirrorIdx, totalMirrors: mirrors.length })) {
      const nextIdx = activeMirrorIdx + 1
      selectMirror(nextIdx, true)
      return
    }
    if (serverLocked || reason === 'buffering_stalled') {
      return
    }
    const targetMediaId = activePlayEpMeta?.mediaItemId ?? item.id
    const targetProvider = activePlayEpMeta?.provider ?? item.provider
    const targetDetailUrl = activePlayEpMeta?.detailUrl ?? item.detailUrl
    if (!retriedAhRef.current && targetProvider === 'ah' && targetDetailUrl) {
      retriedAhRef.current = true
      try {
        const det = await ApiClient.getAnimeDetails('ah', targetDetailUrl)
        const targetEp = (det.details?.episodes ?? []).find((e) => (e.numericNum || 1) === activeEpNum)
        if (targetEp?.target) {
          await startEpisodePlayback(
            {
              title: item.title,
              subtitle: `S${activeEpSeason} E${targetEp.numericNum || 1} • ${targetEp.title}`,
              progress: 15,
              timeText: targetEp.timeAgo || '24m',
            },
            {
              season: activeEpSeason,
              ep: targetEp.numericNum || 1,
              title: targetEp.title,
              duration: targetEp.timeAgo || '24m',
              progress: 0,
              target: targetEp.target,
              mediaItemId: targetMediaId,
              provider: targetProvider,
              detailUrl: targetDetailUrl,
            },
          )
          return
        }
      } catch {
        // Fall through to failure telemetry
      }
    }
    void ApiClient.reportPlaybackHealth({
      kind: 'media',
      id: targetMediaId,
      streamUrl: failedUrl || playerState?.streamUrl,
      status: 'failed',
      reason,
      season: activeEpSeason,
      episode: activeEpNum,
      episodeTitle: activePlayEpMeta?.title,
      target: activePlayEpMeta?.target,
    })
      .then((res) => {
        if (res.episodeHidden || res.episodeDeleted) {
          markEpisodeHiddenLocally(targetMediaId, activeEpSeason, activeEpNum, activePlayEpMeta?.target)
          setPlayerError(`Missing/broken episode (S${activeEpSeason} E${activeEpNum}) automatically hidden and admin notified.`)
        } else if (res.deactivated || res.deleted) {
          setPlayerError(
            isFreeCineHdItem(item)
              ? 'Not currently hosted on Free CineHD — automatically hidden from browse feeds.'
              : 'Offline stream detected — automatically hidden from catalog.',
          )
        } else if (reason === 'no_playable_stream' && isFreeCineHdItem(item)) {
          setPlayerError('Not currently hosted on Free CineHD — try connected Viu/IPTV or search another title.')
        }
      })
      .catch(() => {})
  }

  const itemComingSoon = isItemComingSoon(item)
  const itemAiringDate = formatAiringDate(item.releaseDate || nextEpisode?.firstAired)
  const isPlayingInline = Boolean(playerState)
  const effectiveItem = useMemo(
    () => (resolvedItemDesc ? { ...item, desc: resolvedItemDesc } : item),
    [item, resolvedItemDesc],
  )
  const enrichedPlayerState = useMemo<ActivePlayerPayload | null>(() => {
    if (!playerState) return null
    const hud = resolveVodHudMetadata({
      item: effectiveItem,
      fallbackTitle: playerState.title,
      fallbackBackdrop: playerState.backdrop,
      season: activeEpSeason,
      episodeNum: activeEpNum,
      activeEpisode: activePlayEpMeta,
      nextEpisode: nextEp,
      fetchedEpisodeMeta: fetchedEpMeta,
      traktNextEpisode: nextEpisode,
      nextSuggestedItem: nextSuggestion ?? relatedMovies[0] ?? rankedSuggestions[0] ?? null,
    })
    return {
      ...playerState,
      title: hud.title || playerState.title,
      itemThumbnail: hud.thumbnail,
      itemBadge: hud.badge,
      itemBadgeLive: hud.badgeLive,
      description: hud.description,
      nextUp: hud.nextUp,
      tmdbId: effectiveItem.tmdbId ?? playerState.tmdbId,
      format: effectiveItem.format ?? playerState.format,
      year: effectiveItem.year ?? playerState.year,
    }
  }, [playerState, effectiveItem, activeEpSeason, activeEpNum, activePlayEpMeta, nextEp, fetchedEpMeta, nextEpisode, nextSuggestion, relatedMovies, rankedSuggestions])

  const topbarThumb = enrichedPlayerState?.itemThumbnail || item.poster || playerState?.backdrop || ''
  const topbarDesc = (enrichedPlayerState?.description ?? '').trim()
  const activeDetailNav = item.origin === 'anime' ? 'anime' : item.format === 'movie' ? 'movies' : 'series'
  const detailNavTabs = [
    { key: 'all', href: '/', label: 'Home' },
    { key: 'channels', href: '/live-tv', label: 'Live TV' },
    { key: 'sports', href: '/sports', label: 'Sports' },
    { key: 'anime', href: '/anime', label: 'Anime' },
    { key: 'series', href: '/series', label: 'Series' },
    { key: 'movies', href: '/movies', label: 'Movies' },
    ...(isLoggedIn ? [{ key: 'mylist', href: '/my-list', label: 'My List' }] : []),
  ]

  return (
    <main class="detail-view" aria-label="Title details">
      {!playerFullscreen && (
        <header
          class={`topbar desktop-only-topbar${topbarVisible ? '' : ' is-scroll-hidden'}`}
          onFocusCapture={() => setTopbarVisible(true)}
        >
          <nav class="nav-group" aria-label="Primary navigation">
            <form
              class={`search-morph${detailSearchOpen ? ' is-open' : ''}`}
              onSubmit={(e) => {
                e.preventDefault()
                const trimmed = detailSearchQuery.trim()
                if (trimmed && typeof window !== 'undefined') {
                  window.location.href = `/?q=${encodeURIComponent(trimmed)}`
                }
              }}
            >
              <button
                type="button"
                class="search-morph-btn"
                aria-label={detailSearchOpen ? 'Close search' : 'Search titles'}
                aria-expanded={detailSearchOpen}
                onClick={() => {
                  if (detailSearchOpen) {
                    const trimmed = detailSearchQuery.trim()
                    if (trimmed && typeof window !== 'undefined') {
                      window.location.href = `/?q=${encodeURIComponent(trimmed)}`
                      return
                    }
                    setDetailSearchQuery('')
                    setDetailSearchOpen(false)
                  } else {
                    setDetailSearchOpen(true)
                  }
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
              </button>
              <input
                ref={detailSearchInputRef}
                type="search"
                tabIndex={detailSearchOpen ? 0 : -1}
                aria-hidden={!detailSearchOpen}
                class="search-morph-input"
                placeholder="Search full catalog & channels..."
                value={detailSearchQuery}
                onInput={(e) => setDetailSearchQuery((e.target as HTMLInputElement).value)}
                onBlur={() => {
                  if (!detailSearchQuery.trim()) setDetailSearchOpen(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setDetailSearchQuery('')
                    setDetailSearchOpen(false)
                  }
                }}
              />
            </form>

            <div class="nav-pills" role="navigation">
              {detailNavTabs.map((tab) => (
                <a
                  key={tab.key}
                  href={tab.href}
                  class={`nav-pill${activeDetailNav === tab.key ? ' active' : ''}`}
                >
                  {tab.label}
                </a>
              ))}
            </div>
          </nav>

          <div class="status-right">
            <a href="/account" class="nav-pill account-nav-pill">
              {currentUser ? (currentUser.displayName || currentUser.email.split('@')[0]) : 'Sign In'}
              {currentUser?.role === 'admin' && <span class="admin-dot" title="Master Admin" />}
            </a>
            {clock && <span>{clock}</span>}
          </div>
        </header>
      )}
      <div class="detail-top-slot">
        {/* Poster / Backdrop Hero (closes from bottom when Play starts) */}
        <div class={`detail-stage-panel${isPlayingInline ? ' is-exited' : ''}`} aria-hidden={isPlayingInline}>
          <div class="detail-hero">
            <div class="detail-backdrop">
              <img
                src={upgradeHeroImageUrl(item.backdrop || item.poster)}
                alt={item.title}
                decoding="async"
                fetchPriority="high"
                onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, item.backdrop || item.poster)}
              />
            </div>

            <div class="detail-content">
              <div class="hero-badge-row">
                {itemComingSoon && <span class="badge-tag coming-soon">COMING SOON</span>}
                <span class="badge-tag">{item.type.toUpperCase()}</span>
                <span class="badge-genre">{item.genres.join(' • ').toUpperCase()}</span>
              </div>
              <h1 class="detail-title" tabindex={-1}>
                {item.title}
              </h1>
              <div class="hero-meta">{metaParts.join('  •  ')}</div>
              {resolvedItemDesc && <p class="detail-desc">{resolvedItemDesc}</p>}

              <div class="detail-extra-meta">
                <span>
                  Studio: <strong>{item.studio}</strong>
                </span>
                <span>
                  Format: <strong>{item.quality}</strong>
                </span>
                {itemComingSoon && (
                  <span>
                    {item.format === 'movie' ? 'Release Date:' : 'Airing Date:'} <strong>{itemAiringDate}</strong>
                  </span>
                )}
                {nextEpisode && (
                  <span>
                    Next Ep:{' '}
                    <strong>
                      S{nextEpisode.season}E{nextEpisode.episode}
                      {nextEpisode.firstAired ? ` • ${nextEpisode.firstAired.slice(0, 10)}` : ''}
                    </strong>
                  </span>
                )}
              </div>

              <div class="hero-actions detail-hero-actions-row">
                {(() => {
                  const releasedEps = orderedAsc.filter((ep) => !isEpisodeComingSoon(ep))
                  const allSeriesEpisodesUnreleased =
                    item.format !== 'movie' && orderedAsc.length > 0 && releasedEps.length === 0
                  if (itemComingSoon || allSeriesEpisodesUnreleased) {
                    const soonDateLabel = itemComingSoon
                      ? itemAiringDate
                      : formatAiringDate(orderedAsc[0]?.airDate || item.releaseDate || nextEpisode?.firstAired)
                    return (
                      <div class="coming-soon-notice-card" role="status">
                        <div class="coming-soon-notice-head">
                          <span class="badge-tag coming-soon">COMING SOON</span>
                          <span class="coming-soon-date-pill">
                            {item.format === 'movie' ? `Release: ${soonDateLabel}` : `Airing: ${soonDateLabel}`}
                          </span>
                        </div>
                        <p class="coming-soon-notice-copy">
                          {item.format === 'movie'
                            ? "This movie hasn't been released yet and will be added soon to StreamOS once available."
                            : "This title hasn't aired yet and will be added soon to StreamOS once available."}
                        </p>
                      </div>
                    )
                  }
                  const defaultEp = nextUnwatched
                    ? releasedEps.find((ep) => ep.season === nextUnwatched.season && ep.ep === nextUnwatched.episode) ??
                      releasedEps[0]
                    : releasedEps[0]
                  const heroSeason = defaultEp?.season ?? nextUnwatched?.season ?? activeSeason
                  const heroEpNum = defaultEp?.ep ?? nextUnwatched?.episode ?? 1
                  const heroResumeSec = getSavedEpisodeResumeSeconds(item.id, heroSeason, heroEpNum, showProgressMap)
                  const playLabel =
                    heroResumeSec > 0
                      ? item.format === 'movie'
                        ? `Resume (${formatTimestampShort(heroResumeSec)})`
                        : `Resume S${heroSeason} E${heroEpNum} (${formatTimestampShort(heroResumeSec)})`
                      : nextUnwatched && releasedEps.length > 0
                        ? `Play Next: S${nextUnwatched.season} E${nextUnwatched.episode}`
                        : 'PLAY'
                  return (
                    <button
                      type="button"
                      class="btn-primary"
                      onClick={() =>
                        void startEpisodePlayback(
                          {
                            title: item.title,
                            subtitle: defaultEp
                              ? `S${defaultEp.season} E${defaultEp.ep} • ${defaultEp.title}`
                              : item.episodes
                                ? `Season ${activeSeason}`
                                : item.type,
                            progress: 25,
                            timeText: item.duration || 'HD',
                          },
                          defaultEp,
                        )
                      }
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                      {playLabel}
                    </button>
                  )
                })()}

                {isLoggedIn && (
                  <>
                      <button
                      type="button"
                      class="btn-secondary"
                      onClick={() => void handleToggleMyList()}
                    >
                      <span>{inMyList ? '✓' : '+'}</span> <span>{inMyList ? 'IN MY LIST' : 'MY LIST'}</span>
                    </button>
                    <button
                      type="button"
                      class={`btn-icon-circle${isFavorite ? ' active' : ''}`}
                      aria-label="Toggle favorite"
                      onClick={() => {
                        setIsFavorite(!isFavorite)
                        void ApiClient.toggleList(item.id, 'favorite').catch(() => {})
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                      </svg>
                    </button>
                    {isTvMode ? (
                      <>
                        <button
                          type="button"
                          class={`btn-secondary compact-btn${userRating > 0 ? ' active' : ''}`}
                          aria-expanded={tvRatingOpen}
                          onClick={() => setTvRatingOpen((o) => !o)}
                        >
                          {userRating > 0 ? `★ ${userRating}/10` : '★ Rate'}
                        </button>
                        {tvRatingOpen && (
                          <div class="tv-scroll-pill-strip" role="radiogroup" aria-label="Rate this title">
                            {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                              <button
                                key={`rate-${n}`}
                                type="button"
                                role="radio"
                                aria-checked={userRating === n}
                                class={`filter-btn${userRating === n ? ' active' : ''}`}
                                onClick={() => {
                                  setUserRating(n)
                                  setTvRatingOpen(false)
                                  void ApiClient.setRating(item.id, n).catch(() => {})
                                }}
                              >
                                ★ {n}
                              </button>
                            ))}
                            {userRating > 0 && (
                              <button
                                type="button"
                                class="filter-btn"
                                onClick={() => {
                                  setUserRating(0)
                                  setTvRatingOpen(false)
                                  void ApiClient.setRating(item.id, 0).catch(() => {})
                                }}
                              >
                                Clear
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <select
                        class="tv-filter-select"
                        aria-label="Rate this title"
                        value={String(userRating)}
                        onChange={(e) => {
                          const val = Number((e.target as HTMLSelectElement).value)
                          setUserRating(val)
                          void ApiClient.setRating(item.id, val).catch(() => {})
                        }}
                      >
                        <option value="0">{userRating > 0 ? 'Clear Rating' : '★ Rate'}</option>
                        {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                          <option key={n} value={String(n)}>
                            ★ {n}/10
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Theater Player Drawer (slides up in-place of the poster/title when Play is clicked) */}
        <div
          ref={playerSlotRef}
          class={`detail-player-drawer${isPlayingInline ? (playerFullscreen ? ' is-open watch-tv-fullscreen' : ' is-open') : ''}`}
          aria-hidden={!isPlayingInline}
        >
          {isPlayingInline && playerState && (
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
                    onClick={() => (playerFullscreen && !isTvEnvironment() ? toggleFullscreen() : closePlayer())}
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
                      class="cinema-topbar-thumb"
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  <div class="cinema-topbar-titles">
                    <div class="cinema-topbar-title-row">
                      <span class="cinema-now-title">{playerState.title}</span>
                      {playerState.subtitle && <span class="cinema-now-sub">{playerState.subtitle}</span>}
                    </div>
                    {topbarDesc && <p class="cinema-now-desc">{topbarDesc}</p>}
                  </div>
                </div>
                <div class="cinema-topbar-right">
                  {isLoggedIn && (
                    <button
                      type="button"
                      class={`cinema-icon-btn cinema-mylist-icon-btn${inMyList ? ' is-active' : ''}`}
                      aria-label={inMyList ? 'Remove from My List' : 'Add to My List'}
                      title={inMyList ? 'In My List' : 'Add to My List'}
                      aria-pressed={inMyList}
                      onClick={() => void handleToggleMyList()}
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
                <MediaPlayerStage
                  playerData={enrichedPlayerState}
                  isTV={playerFullscreen || isTvEnvironment()}
                  isFullscreen={playerFullscreen}
                  inlineFocusScope={!playerFullscreen}
                  loading={resolving}
                  errorMsg={playerError}
                  serverLocked={serverLocked}
                  canAutoSwitch={!serverLocked && mirrors.length > activeMirrorIdx + 1}
                  mirrors={mirrors}
                  mirrorLabels={playerState.mirrorLabels}
                  activeMirrorIdx={activeMirrorIdx}
                  hideServerChips={true}
                  onSelectMirror={(idx) => selectMirror(idx, false)}
                  onToggleLock={() => {
                    autoSwitchedFromIdxRef.current = null
                    setServerLocked((prev) => !prev)
                  }}
                  onReloadCurrent={reloadCurrentMirror}
                  actionLabel={mirrors.length > 1 ? 'Try Another Source' : 'Retry Stream'}
                  onAction={
                    mirrors.length > 1
                      ? () => selectMirror((activeMirrorIdx + 1) % mirrors.length, false)
                      : reloadCurrentMirror
                  }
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
                  onToggleFullscreen={toggleFullscreen}
                  onPrevious={handlePreviousMedia}
                  onNext={handleNextMedia}
                  onEnded={nextEp && item.format !== 'movie' ? () => playEpisodeObj(nextEp) : undefined}
                  onPlaybackOk={(url) => {
                    void ApiClient.reportPlaybackHealth({
                      kind: 'media',
                      id: activePlayEpMeta?.mediaItemId ?? item.id,
                      streamUrl: url,
                      status: 'ok',
                      season: activeEpSeason,
                      episode: activeEpNum,
                    }).catch(() => {})
                  }}
                  onPlaybackFailed={(reason, url) => void handlePlaybackFailed(reason, url)}
                  onProgressUpdate={(info) => {
                    const targetSeason = info.season ?? activeEpSeason
                    const targetEp = info.episode ?? activeEpNum
                    const pct = Math.max(1, Math.min(100, Math.round(info.progressPct)))
                    const done = pct >= 95 || info.action === 'stop'
                    persistPlaybackProgress({
                      mediaItemId: item.id,
                      title: item.title,
                      season: targetSeason,
                      episode: targetEp,
                      currentTime: info.currentTime,
                      duration: info.duration,
                      progressPct: pct,
                      action: info.action,
                      syncRemote: isLoggedIn
                        ? (payload) => {
                            void ApiClient.recordProgress(payload).catch(() => {})
                          }
                        : undefined,
                    })
                    if (typeof window !== 'undefined' && window.AndroidHub?.updateWatchNext && info.duration > 0) {
                      const epSub =
                        item.format === 'movie'
                          ? `${item.year || ''} Movie`.trim()
                          : `S${targetSeason} E${targetEp}${activePlayEpMeta?.title ? ` • ${activePlayEpMeta.title}` : ''}`
                      window.AndroidHub.updateWatchNext(
                        item.id,
                        item.title,
                        epSub,
                        sanitizeImageUrl(item.backdrop || item.poster),
                        `/title/${encodeURIComponent(item.id)}?autoplay=1`,
                        item.format === 'movie' ? 'movie' : 'series',
                        Math.max(0, Math.round(info.currentTime * 1000)),
                        Math.max(0, Math.round(info.duration * 1000)),
                      )
                    }
                    setShowProgressMap((prev) => {
                      const k = `${targetSeason}-${targetEp}`
                      const existing = prev[k]
                      const curSec = Math.floor(info.currentTime)
                      if (info.action === 'start' && curSec < 3 && existing && !existing.completed && (existing.progressSeconds ?? 0) >= 12) {
                        return prev
                      }
                      return {
                        ...prev,
                        [k]: {
                          progressPct: done ? 100 : pct,
                          completed: done,
                          progressSeconds: done ? 0 : curSec,
                          durationSeconds: Math.floor(info.duration),
                        },
                      }
                    })
                    if (
                      targetSeason === activeEpSeason &&
                      targetEp === activeEpNum &&
                      nextEp &&
                      item.format !== 'movie' &&
                      nextEp.target &&
                      shouldTriggerNextPreload(info.currentTime, info.duration)
                    ) {
                      const nextMediaId = nextEp.mediaItemId ?? item.id
                      const nextSeasonNum = nextEp.season || activeEpSeason
                      const nextEpNum = nextEp.ep
                      const preloadKey = buildPreloadKey(nextMediaId, nextSeasonNum, nextEpNum)
                      if (!hasPreloadedEpisode(nextMediaId, nextSeasonNum, nextEpNum) && preloadingKeyRef.current !== preloadKey) {
                        preloadingKeyRef.current = preloadKey
                        const nextGroup =
                          seasonGroups.find((g) => g.mediaItemId === nextMediaId && g.seasonNumber === nextSeasonNum) ??
                          seasonGroups[0]
                        const nextShowTitle = nextGroup?.showTitle || item.title
                        void resolveEpisodePlayback({
                          provider: nextEp.provider ?? item.provider,
                          target: nextEp.target,
                          referer: nextEp.detailUrl ?? item.detailUrl ?? '',
                          mediaItem: {
                            ...item,
                            id: nextMediaId,
                            title: nextShowTitle,
                            provider: nextEp.provider ?? item.provider,
                            detailUrl: nextEp.detailUrl ?? item.detailUrl,
                          },
                          episode: nextEp,
                          fallbackSeason: nextSeasonNum,
                          fallbackEpNum: nextEpNum,
                          recordProgress: false,
                        })
                          .then((res) => {
                            if (res.ok && res.urls.length > 0) {
                              setPreloadedEpisode(nextMediaId, nextSeasonNum, nextEpNum, res)
                              if (typeof document !== 'undefined' && res.sourceType !== 'iframe') {
                                const firstUrl = res.urls[0]
                                if (firstUrl && !document.head.querySelector(`link[data-preload-key="${preloadKey}"]`)) {
                                  const link = document.createElement('link')
                                  link.rel = 'prefetch'
                                  link.href = firstUrl
                                  link.setAttribute('data-preload-key', preloadKey)
                                  document.head.appendChild(link)
                                }
                              }
                            }
                          })
                          .catch(() => {})
                      }
                    }
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Vertical Left-Side Season Accordion + Right-Side Compact Episode Pills */}
      {seasonGroups.length > 0 && (item.format !== 'movie' || episodesState.length > 1) && (() => {
        const activeGroup =
          seasonGroups.find((g) => g.key === activeSeasonKey) ??
          seasonGroups.find((g) => g.isCurrent) ??
          seasonGroups[0]
        const seasonEps = activeGroup?.episodes ?? []

        const toggleWatched = (season: number, epNum: number) => {
          const key = `${season}-${epNum}`
          const existingProg = showProgressMap[key]?.completed
            ? 100
            : (showProgressMap[key]?.progressPct ?? seasonEps.find((ep) => ep.season === season && ep.ep === epNum)?.progress ?? 0)
          const nextWatched = existingProg !== 100
          setShowProgressMap((prev) => ({
            ...prev,
            [key]: { progressPct: nextWatched ? 100 : 0, completed: nextWatched },
          }))
          setEpisodesState((prev) =>
            prev.map((ep) =>
              ep.season === season && ep.ep === epNum
                ? { ...ep, progress: nextWatched ? 100 : 0 }
                : ep,
            ),
          )
          saveLocalEpisodeProgress({
            mediaItemId: item.id,
            title: item.title,
            season,
            episode: epNum,
            progressSeconds: 0,
            progressPct: nextWatched ? 100 : 0,
            completed: nextWatched,
          })
          if (isLoggedIn) {
            void ApiClient.setEpisodeWatched(item.id, season, epNum, nextWatched).catch(() => {})
          }
        }

        const handleSeasonAccordionClick = (group: SeasonAccordionGroup) => {
          const isAlreadyOpen = expandedSeasonKey === group.key && activeSeasonKey === group.key
          if (isAlreadyOpen && seasonGroups.length > 1) {
            setExpandedSeasonKey(null)
            return
          }
          setExpandedSeasonKey(group.key)
          setActiveSeasonKey(group.key)
          setActiveSeason(group.seasonNumber)
          void loadSeasonGroupEpisodes(group)
        }

        return (
          <section class="detail-section cinema-episodes-panel" aria-label="Seasons and episodes">
            <div class="section-header">
              <h2 class="section-title">
                Seasons &amp; Episodes
                {activeGroup ? ` • ${activeGroup.label} (${seasonEps.length || activeGroup.episodesCount})` : ''}
              </h2>
            </div>

            <div class="season-episodes-layout">
              {/* Vertical Season Accordion (Left Column) */}
              <div class="season-accordion-list" role="tablist" aria-label="Seasons">
                {seasonGroups.map((group) => {
                  const isOpen = expandedSeasonKey === group.key
                  const isSelected = activeSeasonKey === group.key
                  const epTotal = group.episodes.length > 0 ? group.episodes.length : group.episodesCount
                  const watchedCount = group.episodes.reduce((acc, ep) => {
                    const rowKey = `${ep.season}-${ep.ep}`
                    const synced = showProgressMap[rowKey]
                    const prog = synced ? (synced.completed ? 100 : synced.progressPct) : ep.progress
                    return acc + (prog === 100 ? 1 : 0)
                  }, 0)

                  return (
                    <div
                      key={group.key}
                      class={`season-accordion-item${isOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}`}
                    >
                      <button
                        type="button"
                        role="tab"
                        tabIndex={0}
                        aria-selected={isSelected}
                        aria-expanded={isOpen}
                        class="season-accordion-trigger interactive-card"
                        onClick={() => handleSeasonAccordionClick(group)}
                      >
                        <span class="season-accordion-title-wrap">
                          <span class="season-accordion-label">{group.label}</span>
                          {group.subtitle && <span class="season-accordion-subtitle">{group.subtitle}</span>}
                        </span>
                        <span class="season-accordion-right-meta">
                          <span class="season-count-pill">{epTotal} eps</span>
                          <svg
                            class="season-chevron"
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2.2"
                            aria-hidden="true"
                          >
                            <path d={isOpen ? 'm18 15-6-6-6 6' : 'm9 18 6-6-6-6'} />
                          </svg>
                        </span>
                      </button>

                      {isOpen && (
                        <div class="season-accordion-body">
                          <div class="season-accordion-stats">
                            <span>{epTotal} Episode{epTotal === 1 ? '' : 's'}</span>
                            {watchedCount > 0 && <span> • {watchedCount} watched</span>}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {/* Episode Number Pills Reveal Panel (Right Column) */}
              <div class="season-episodes-right" role="tabpanel">
                {expandedSeasonKey === null ? (
                  <div class="season-episodes-empty">
                    Select a season on the left to reveal its episodes.
                  </div>
                ) : loadingSeasonKey === activeGroup?.key && seasonEps.length === 0 ? (
                  <div class="season-episodes-empty">
                    Loading {activeGroup?.label} episodes...
                  </div>
                ) : seasonEps.length === 0 ? (
                  <div class="season-episodes-empty">
                    No episodes available in {activeGroup?.label ?? 'this season'}.
                  </div>
                ) : (
                  <>
                    {selectedComingSoonEp && (
                      <div class="coming-soon-notice-card is-episode" role="status">
                        <div class="coming-soon-notice-head">
                          <span class="badge-tag coming-soon">COMING SOON</span>
                          <span class="coming-soon-date-pill">
                            S{selectedComingSoonEp.season} E{selectedComingSoonEp.ep} • Airing{' '}
                            {formatAiringDate(selectedComingSoonEp.airDate)}
                          </span>
                          <button
                            type="button"
                            class="coming-soon-dismiss-btn"
                            aria-label="Dismiss episode notice"
                            onClick={() => setSelectedComingSoonEp(null)}
                          >
                            ×
                          </button>
                        </div>
                        <p class="coming-soon-notice-copy">
                          {selectedComingSoonEp.title} hasn&apos;t aired yet and will be added soon to StreamOS once available.
                        </p>
                      </div>
                    )}
                    <div class="cinema-episodes-grid detail-episodes-grid">
                      {seasonEps.map((ep) => {
                        const rowKey = `${ep.season}-${ep.ep}`
                        const synced = showProgressMap[rowKey]
                        const effProg = synced ? (synced.completed ? 100 : synced.progressPct) : ep.progress
                        const isWatched = effProg === 100
                        const epComingSoon = isEpisodeComingSoon(ep)
                        const isActive = !epComingSoon && isPlayingInline && ep.ep === activeEpNum && ep.season === activeEpSeason
                        return (
                          <button
                            key={rowKey}
                            type="button"
                            tabIndex={0}
                            class={`cinema-ep-btn compact-ep-pill interactive-card${isActive ? ' active' : ''}${isWatched ? ' is-watched' : ''}${epComingSoon ? ' is-coming-soon' : ''}`}
                            title={
                              epComingSoon
                                ? `${ep.title} • Coming Soon (Airing ${formatAiringDate(ep.airDate)})`
                                : `${ep.title} • Click to play • Right-click to toggle watched`
                            }
                            aria-label={
                              epComingSoon
                                ? `Season ${ep.season} Episode ${ep.ep}: ${ep.title} — Coming Soon (${formatAiringDate(ep.airDate)})`
                                : `Season ${ep.season} Episode ${ep.ep}: ${ep.title}`
                            }
                            onContextMenu={(e) => {
                              e.preventDefault()
                              if (!epComingSoon) toggleWatched(ep.season, ep.ep)
                            }}
                            onClick={() => {
                              if (epComingSoon) {
                                setSelectedComingSoonEp(ep)
                              } else {
                                setSelectedComingSoonEp(null)
                                playEpisodeObj(ep)
                              }
                            }}
                          >
                            <span class="cinema-ep-num">
                              {isWatched && !epComingSoon ? '✓ ' : ''}EP {ep.ep}
                            </span>
                            {epComingSoon && <span class="ep-soon-pill">SOON</span>}
                          </button>
                        )
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>
        )
      })()}

      {/* Related Movies Section */}
      {relatedMovies.length > 0 && (
        <section class="detail-section related-movies-section" aria-label="Related movies">
          <div class="section-header">
            <h2 class="section-title">Related Movies</h2>
          </div>
          <div class="suggestions-grid related-movies-grid">
            {relatedMovies.map((mov) => {
              const movDesc = formatCardSummary({ desc: mov.desc, maxChars: 96 })
              return (
                <a
                  key={mov.id}
                  href={`/title/${mov.id}`}
                  tabIndex={0}
                  class="poster-card interactive-card"
                  onMouseEnter={() => setAmbient(mov.ambient)}
                  onMouseLeave={() => setAmbient(item.ambient)}
                >
                  <div class="card-frame movie-tall-frame">
                    <img src={sanitizeImageUrl(mov.poster)} alt={mov.title} loading="lazy" decoding="async" />
                    {isItemComingSoon(mov) && <span class="poster-badge coming-soon">COMING SOON</span>}
                    <span class="card-kind-pill">MOVIE</span>
                    <div class="hover-overlay">
                      <div class="hover-overlay-meta">
                        {mov.year} • {mov.rating}
                      </div>
                      <div class="hover-overlay-sub">
                        {mov.genres.join(' • ')} • {mov.duration || 'Movie'}
                      </div>
                    </div>
                  </div>
                  <div class="poster-name">{mov.title}</div>
                  {movDesc && <div class="poster-desc">{movDesc}</div>}
                </a>
              )
            })}
          </div>
        </section>
      )}

      {/* Suggestions Section */}
      <section class="detail-section">
        <div class="section-header">
          <h2 class="section-title">More Like This</h2>
        </div>
        <div class="suggestions-grid">
          {rankedSuggestions.map((sug) => {
            const detailText = sug.episodesCount > 1 ? `${sug.episodesCount} Episodes` : sug.duration || sug.type
            const sugDesc = formatCardSummary({ desc: sug.desc, maxChars: 96 })
            return (
              <a
                key={sug.id}
                href={`/title/${sug.id}`}
                tabIndex={0}
                class="poster-card interactive-card"
                onMouseEnter={() => setAmbient(sug.ambient)}
                onMouseLeave={() => setAmbient(item.ambient)}
              >
                <div class="card-frame movie-tall-frame">
                  <img src={sanitizeImageUrl(sug.poster)} alt={sug.title} loading="lazy" decoding="async" />
                  {isItemComingSoon(sug) && <span class="poster-badge coming-soon">COMING SOON</span>}
                  {sug.format === 'movie' && <span class="card-kind-pill">MOVIE</span>}
                  <div class="hover-overlay">
                    <div class="hover-overlay-meta">
                      {sug.year} • {sug.rating}
                    </div>
                    <div class="hover-overlay-sub">
                      {sug.genres.join(' • ')} • {detailText}
                    </div>
                  </div>
                </div>
                <div class="poster-name">{sug.title}</div>
                {sugDesc && <div class="poster-desc">{sugDesc}</div>}
              </a>
            )
          })}
        </div>
      </section>
    </main>
  )
}

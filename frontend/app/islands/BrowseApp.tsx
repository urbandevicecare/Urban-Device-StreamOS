import { useEffect, useRef, useState, type Child } from 'hono/jsx'
import {
  ApiClient,
  buildHomepageFootballFeed,
  formatCompactMatchTitle,
  isFixtureLiveOrStartingSoon,
  type ApiMediaItem,
  type AuthUser,
  type DueMatchAlertDTO,
  type EpgRowDTO,
  type FavoriteTeamDTO,
  type LiveChannelDTO,
  type LivePopularUpcomingItemDTO,
  type MatchFixtureDTO,
  type MatchHighlightDTO,
  type MatchReminderDTO,
  type MatchReplayDTO,
  type PrivateIPTVItemDTO,
  type TraktCustomListDTO,
  type UserIPTVSourceHealthDTO,
} from '../data/apiClient'
import {
  cleanChannelDisplayName,
  dedupeSameChannelVariants,
  findMatchingChannelsForQuery,
  prioritizeViuChannels,
} from '../data/sportsSearch'
import {
  buildAdaptiveHomeSpotlight,
  buildBalancedLiveTvAndFootballRow,
  buildHomeOnNowStrip,
  formatLocalClockTime,
  formatLocalScheduleLabel,
  type HomeSpotlightSlide,
} from '../data/homeSpotlight'
import type { ChannelItem, ContinueWatchingItem, SportGame, TitleItem, TvGuideProgram } from '../data/catalog'
import { formatIsoTime } from '../data/epg'
import {
  isDesktopViewport,
  isTvEnvironment,
  resolveTopbarVisibilityOnScroll,
  switchToYouTubeTvApp,
  tvScrollBehavior,
} from '../data/tvEnv'
import { fallbackToOriginalImageOnError, hideIfFallbackImage, sanitizeImageUrl, upgradeHeroImageUrl } from '../data/imageUrl'
import { preloadTvArtwork, readTvSpaCache, writeTvSpaCache } from '../data/tvSpaCache'
import { isItemComingSoon, shouldHideFromHomeCatalog } from '../data/comingSoon'
import { computeHorizontalCenterScrollLeft, focusInitialTvTarget } from '../data/tvSpatialNav'
import { resolveTvBackAction } from '../data/tvBackNav'
import { buildHeroDescription, formatCardSummary, isPlaceholderDescription } from '../data/playerMeta'
import {
  HOME_SECTIONS_EVENT,
  HOME_SECTIONS_STORAGE_KEY,
  buildHomeExploreGenreBuckets,
  loadHomeSectionPrefs,
  selectCriticallyAcclaimed,
  selectNewMovieArrivals,
  selectRecentlyAddedMovies,
  selectRecentEpisodesSeries,
  selectViuSpotlightRow,
  takeUniqueShelfItems,
  type HomeSectionPrefs,
} from '../data/shelfBuilder'
import {
  clearDismissedProviderAlerts,
  dismissProviderAlert,
  isProviderAlertDismissed,
} from '../data/providerAlerts'
import { buildTitleDetailUrl } from '../data/freeStreams'
import {
  findDeepLinkChannel,
  findDeepLinkFixture,
  findDeepLinkHighlight,
  findDeepLinkReplay,
  parsePendingLauncherDeepLink,
  type PendingLauncherDeepLink,
} from '../data/launcherDeepLink'
import {
  getNavigatorDownlinkMbps,
  loadPreferredStreamQuality,
  orderMirrorsForQualityPreference,
} from '../data/qualityPreference'
import {
  cleanDisplayTitle,
  dedupeLiveHighlightsByFamily,
  deduplicateCatalogItems,
  enrichItemWithReference,
  findBestPlayableSearchMatch,
  interleaveAllSources,
  isAfricanSpotlightItem,
  matchesGenreKeywords,
  matchesNavSearchFilter,
  normalizeCatalogTitle,
  rankAllChannelsWithPriority,
  rankDirectoryChannels,
  resolveNavSearchConfig,
  classifyLiveChannelTabCategory,
  selectAfricanItemsForHome,
  selectNetflixTopRatedForHome,
  selectPinnedHomeChannels,
  selectPopularConnectedForHome,
  selectRealMoviesForView,
  selectRealSeriesForView,
} from '../data/mediaSeparation'
import { buildRotatingSpotlightPool, getRotationEpoch, isFocusLeavingSpotlight, rotateWindowSlice, useRotatingSpotlight } from '../data/spotlightCarousel'
import { shouldApplyFixedTopbarOffset } from '../data/browseProps'
import SpotlightDots from './SpotlightDots'
import {
  balanceAnimeProviders,
  computeTasteProfile,
  emptyWatchPrefs,
  loadWatchPrefs,
  rankTitlesByTaste,
  recordChannelWatch,
  recordLeagueWatch,
  recordTitleWatch,
  saveWatchPrefs,
  type WatchPrefs,
} from '../data/personalization'
import {
  getLocalShowRecord,
  getSavedEpisodeResumeSeconds,
  listLocalContinueWatching,
  mergeContinueWatchingLists,
  removeLocalContinueWatching,
  saveLocalEpisodeProgress,
} from '../data/watchHistory'
import type { ActivePlayerPayload } from './MediaPlayerStage'
import { stopAllActivePlayback } from '../data/activePlayback'
import WatchPlayerView from './WatchPlayerView'
import { ScrollableRow } from './views/ScrollableRow'
import AccountView from './views/AccountView'
import AnimeView from './views/AnimeView'
import LiveTvView, { type PlayerLaunchPayload } from './views/LiveTvView'
import MatchPosterCard from './views/MatchPosterCard'
import MoviesView from './views/MoviesView'
import MyListView from './views/MyListView'
import OnboardingWizard from './views/OnboardingWizard'
import SeriesView from './views/SeriesView'
import SportsView from './views/SportsView'
import {
  ALL_CONFIGURABLE_PAGES,
  applyOnboardingToWatchPrefs,
  composeBalancedAdaptiveRow,
  defaultUserPreferences,
  filterAndRankSportsByPreferences,
  filterVisibleNavTabs,
  getRegionLabel,
  isConfigurablePageEnabled,
  isItemLocalForRegion,
  loadLocalUserPreferences,
  normalizeUserPreferences,
  orderByPreferredGenresFirst,
  prioritizeAndFilterByPreferredGenres,
  resolveEffectiveRegion,
  saveLocalUserPreferences,
  selectRegionalItemsForUser,
  shouldShowOnboardingWizard,
  USER_PREFS_EVENT,
  type RegionCode,
  type UserOnboardingPreferences,
} from '../data/userPreferences'

export type NavTab = 'all' | 'channels' | 'sports' | 'anime' | 'series' | 'movies' | 'mylist' | 'account'

const NAV_PATHS: Record<NavTab, string> = {
  all: '/',
  channels: '/live-tv',
  sports: '/sports',
  anime: '/anime',
  series: '/series',
  movies: '/movies',
  mylist: '/my-list',
  account: '/account',
}

function navFromPath(pathname: string): NavTab {
  const entry = (Object.entries(NAV_PATHS) as Array<[NavTab, string]>).find(([, p]) => p === pathname)
  return entry ? entry[0] : 'all'
}

interface BrowseAppProps {
  catalog: ApiMediaItem[]
  sportsGames: SportGame[]
  sportsReplays: SportGame[]
  initialChannels: ChannelItem[]
  allLiveChannels: ChannelItem[]
  liveChannels?: LiveChannelDTO[]
  liveEpgRows?: EpgRowDTO[]
  matchReplays?: MatchReplayDTO[]
  matchHighlights?: MatchHighlightDTO[]
  matchFixtures?: MatchFixtureDTO[]
  replayLeagues?: string[]
  tvGuidePrograms: TvGuideProgram[]
  initialContinueWatching: ContinueWatchingItem[]
  initialMyList?: string[]
  initialFavorites?: string[]
  initialUser?: AuthUser | null
  supabaseEnabled?: boolean
  supabaseUrl?: string
  initialNav?: NavTab
}

const DEFAULT_AMBIENT = 'rgba(88, 108, 148, 0.24)'

function setAmbient(_color: string) {
  // Full-page ambient wash removed for lighter rendering
}

export default function BrowseApp({
  catalog: initialCatalog,
  sportsGames,
  sportsReplays,
  initialChannels,
  allLiveChannels,
  liveChannels: initialLiveChannels = [],
  liveEpgRows: initialLiveEpgRows = [],
  matchReplays: initialMatchReplays = [],
  matchHighlights: initialMatchHighlights = [],
  matchFixtures: initialMatchFixtures = [],
  replayLeagues: initialReplayLeagues = [],
  tvGuidePrograms,
  initialContinueWatching,
  initialMyList = [],
  initialFavorites = [],
  initialUser = null,
  supabaseEnabled: initialSupabaseEnabled = false,
  supabaseUrl: initialSupabaseUrl = undefined,
  initialNav = 'all',
}: BrowseAppProps) {
  const [nav, setNav] = useState<NavTab>(initialNav)
  const [catalog, setCatalog] = useState<ApiMediaItem[]>(initialCatalog)
  const [liveChannels, setLiveChannels] = useState<LiveChannelDTO[]>(initialLiveChannels)
  const [privateIptvLive, setPrivateIptvLive] = useState<LiveChannelDTO[]>([])
  const [privateIptvVod, setPrivateIptvVod] = useState<ApiMediaItem[]>([])
  const [privateIptvEpgRows, setPrivateIptvEpgRows] = useState<EpgRowDTO[]>([])
  const [providerAlerts, setProviderAlerts] = useState<UserIPTVSourceHealthDTO[]>([])
  const [providerAlertDismissed, setProviderAlertDismissed] = useState<boolean>(false)
  const [liveEpgRows, setLiveEpgRows] = useState<EpgRowDTO[]>(initialLiveEpgRows)
  const [livePopularUpcoming, setLivePopularUpcoming] = useState<LivePopularUpcomingItemDTO[]>([])
  const [matchReplays, setMatchReplays] = useState<MatchReplayDTO[]>(initialMatchReplays)
  const [matchHighlights, setMatchHighlights] = useState<MatchHighlightDTO[]>(initialMatchHighlights)
  const [matchFixtures, setMatchFixtures] = useState<MatchFixtureDTO[]>(initialMatchFixtures)
  const [upcomingFixtures, setUpcomingFixtures] = useState<MatchFixtureDTO[]>([])
  const [favoriteTeams, setFavoriteTeams] = useState<FavoriteTeamDTO[]>([])
  const [matchReminders, setMatchReminders] = useState<MatchReminderDTO[]>([])
  const [dueMatchAlerts, setDueMatchAlerts] = useState<DueMatchAlertDTO[]>([])
  const [dismissedAlertIds, setDismissedAlertIds] = useState<string[]>([])
  const kickoffAlertRef = useRef<HTMLDivElement | null>(null)
  const notifiedMatchIdsRef = useRef<Set<string>>(new Set())
  const [replayLeagues, setReplayLeagues] = useState<string[]>(initialReplayLeagues)
  const [replaysRefreshing, setReplaysRefreshing] = useState<boolean>(false)
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(initialUser)
  const [authResolved, setAuthResolved] = useState<boolean>(Boolean(initialUser))
  const [supabaseEnabled, setSupabaseEnabled] = useState(initialSupabaseEnabled)
  const [supabaseUrl, setSupabaseUrl] = useState<string | undefined>(initialSupabaseUrl)
  const [traktEnabled, setTraktEnabled] = useState(false)
  const [traktOAuthEnabled, setTraktOAuthEnabled] = useState(false)
  const [traktLists, setTraktLists] = useState<TraktCustomListDTO[]>([])
  const [dismissedIds, setDismissedIds] = useState<string[]>([])
  const [curatedSpotlight, setCuratedSpotlight] = useState<{ enabled: boolean; title: string; items: ApiMediaItem[] } | null>(null)
  const [traktTrendingItems, setTraktTrendingItems] = useState<ApiMediaItem[]>([])
  const [recTopGenres, setRecTopGenres] = useState<string[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const [remoteSearchItems, setRemoteSearchItems] = useState<ApiMediaItem[]>([])
  const [remoteFreeItems, setRemoteFreeItems] = useState<ApiMediaItem[]>([])
  const [freeSearchPage, setFreeSearchPage] = useState<number>(1)
  const [freeSearchHasMore, setFreeSearchHasMore] = useState<boolean>(false)
  const [freeSearchTotalResults, setFreeSearchTotalResults] = useState<number>(0)
  const [freeSearchLoadingMore, setFreeSearchLoadingMore] = useState<boolean>(false)
  const [remoteCatalogItems, setRemoteCatalogItems] = useState<ApiMediaItem[]>([])
  const [remoteIptvVod, setRemoteIptvVod] = useState<ApiMediaItem[]>([])
  const [remoteIptvLive, setRemoteIptvLive] = useState<LiveChannelDTO[]>([])
  const [remoteLiveChannels, setRemoteLiveChannels] = useState<LiveChannelDTO[]>([])
  const [continueWatching, setContinueWatching] = useState<ContinueWatchingItem[]>(initialContinueWatching)
  const [pinnedChannelIds, setPinnedChannelIds] = useState<string[]>([])
  const [pinSearchQuery, setPinSearchQuery] = useState<string>('')
  const [pinCategoryFilter, setPinCategoryFilter] = useState<string>('All')
  const [pinVisibleLimit, setPinVisibleLimit] = useState<number>(80)
  const [myList, setMyList] = useState<string[]>(initialMyList)
  const [favorites, setFavorites] = useState<string[]>(initialFavorites)
  const [postLoginPath, setPostLoginPath] = useState<string | null>(null)
  const [loginPrompt, setLoginPrompt] = useState<string | undefined>(undefined)
  const isLoggedIn = Boolean(currentUser)
  const isApproved = Boolean(currentUser && currentUser.status === 'approved')
  const [watchPrefs, setWatchPrefs] = useState<WatchPrefs>(emptyWatchPrefs)
  const [homeSectionPrefs, setHomeSectionPrefs] = useState<HomeSectionPrefs>({ showAnimeOnHome: false })
  const [userPrefs, setUserPrefs] = useState<UserOnboardingPreferences | null>(null)
  const [forceSetupOpen, setForceSetupOpen] = useState<boolean>(false)
  const [savingPrefs, setSavingPrefs] = useState<boolean>(false)
  const [clock, setClock] = useState('')
  const [activeGenreIdx, setActiveGenreIdx] = useState<number>(0)
  const [genreDir, setGenreDir] = useState<'next' | 'prev'>('next')
  const [searchLimit, setSearchLimit] = useState<number>(30)
  const [activeWatch, setActiveWatch] = useState<ActivePlayerPayload | null>(null)
  const [tvMenuOpen, setTvMenuOpen] = useState<boolean>(false)
  const [exitToastVisible, setExitToastVisible] = useState<boolean>(false)
  const [inAndroidHub, setInAndroidHub] = useState<boolean>(false)
  const [isTvUi, setIsTvUi] = useState<boolean>(() => isTvEnvironment())
  const [topbarVisible, setTopbarVisible] = useState<boolean>(true)
  const [rotationEpoch, setRotationEpoch] = useState<number>(() => getRotationEpoch())
  const [resolvedDescsById, setResolvedDescsById] = useState<Record<string, string>>({})
  const [resolvedShowArtByKey, setResolvedShowArtByKey] = useState<Record<string, { posterUrl?: string; backdropUrl?: string }>>({})
  const showArtFetchedRef = useRef<Set<string>>(new Set())
  const [previewResolveNotice, setPreviewResolveNotice] = useState<string | null>(null)
  const resolvingPreviewRef = useRef<Set<string>>(new Set())
  const [iptvSourceCount, setIptvSourceCount] = useState<number>(0)
  const [verifiedUnmatchedTraktIds, setVerifiedUnmatchedTraktIds] = useState<Set<string>>(() => new Set())
  const [traktResolveCompleted, setTraktResolveCompleted] = useState<boolean>(false)
  const batchResolvedKeysRef = useRef<Set<string>>(new Set())
  const lazyLoadedTabsRef = useRef<Set<string>>(new Set())

  const channelDialogRef = useRef<HTMLDialogElement | null>(null)
  const genreFilterListRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const searchSentinelRef = useRef<HTMLDivElement | null>(null)
  const searchMorphRef = useRef<HTMLDivElement | null>(null)
  const searchQueryRef = useRef<string>(searchQuery)
  const lastFocusedBeforeWatchRef = useRef<HTMLElement | null>(null)
  const lastFocusedBeforeMenuRef = useRef<HTMLElement | null>(null)
  const tvRailRef = useRef<HTMLElement | null>(null)
  const navRef = useRef<NavTab>(nav)
  const navHistoryRef = useRef<NavTab[]>([])
  const poppingHistoryRef = useRef<boolean>(false)
  const exitToastTimerRef = useRef<number | null>(null)
  const exitConfirmPendingRef = useRef<boolean>(false)
  const togglingMyListIdsRef = useRef<Set<string>>(new Set())
  const togglingFavoriteIdsRef = useRef<Set<string>>(new Set())
  const myListIdsRef = useRef<string[]>(initialMyList)
  const favoriteIdsRef = useRef<string[]>(initialFavorites)
  const currentUserRef = useRef<AuthUser | null>(initialUser)
  const lastCatalogRefreshRef = useRef<number>(Date.now())
  const lastEpgRefreshRef = useRef<number>(Date.now())
  const catalogWarmAtRef = useRef<number>(initialCatalog.length > 0 ? Date.now() : 0)
  const liveTvWarmAtRef = useRef<number>(initialLiveChannels.length >= 80 && initialLiveEpgRows.length > 0 ? Date.now() : 0)
  const sportsWarmAtRef = useRef<number>(initialMatchReplays.length > 0 || initialMatchFixtures.length > 0 ? Date.now() : 0)
  const inFlightWarmRef = useRef<{
    catalog: Promise<void> | null
    livetv: Promise<void> | null
    sports: Promise<void> | null
  }>({ catalog: null, livetv: null, sports: null })
  const focusArtPreloadTimerRef = useRef<number | null>(null)
  const tvIdleWarmTimerRef = useRef<number | null>(null)
  const descFetchAttemptedRef = useRef<Set<string>>(new Set())
  const lastScrollYRef = useRef<number>(0)
  const prefetchedRoutesRef = useRef<Set<string>>(new Set())
  const pendingLauncherLinkRef = useRef<PendingLauncherDeepLink | null>(null)
  const prefetchRoute = (path: string) => {
    if (typeof window === 'undefined' || !path || prefetchedRoutesRef.current.has(path)) return
    prefetchedRoutesRef.current.add(path)
    void fetch(path, { credentials: 'include' }).catch(() => {})
  }
  myListIdsRef.current = myList
  favoriteIdsRef.current = favorites
  currentUserRef.current = currentUser
  searchQueryRef.current = searchQuery
  navRef.current = nav

  const clearExitConfirm = () => {
    if (exitToastTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(exitToastTimerRef.current)
      exitToastTimerRef.current = null
    }
    exitConfirmPendingRef.current = false
    setExitToastVisible(false)
  }

  const openTvMenu = (): boolean => {
    if (activeWatch) return false
    clearExitConfirm()
    if (typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null
      if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        !active.closest('.tv-side-rail')
      ) {
        lastFocusedBeforeMenuRef.current = active
      }
    }
    setTvMenuOpen(true)
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const rail = tvRailRef.current
        if (!rail) return
        const target =
          (rail.querySelector('.tv-rail-item.active') as HTMLElement | null) ??
          (rail.querySelector('.tv-rail-item') as HTMLElement | null)
        target?.focus({ preventScroll: true })
      })
    }
    return true
  }

  const closeTvMenu = (restoreFocus = true): boolean => {
    clearExitConfirm()
    setTvMenuOpen(false)
    if (restoreFocus && typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const prev = lastFocusedBeforeMenuRef.current
        if (prev && prev.isConnected && !prev.closest('.tv-side-rail')) {
          prev.focus({ preventScroll: true })
        } else {
          focusInitialTvTarget()
        }
      })
    }
    return true
  }

  const scrollGenreOptionIntoView = (targetBtn?: HTMLElement | number | null) => {
    const list = genreFilterListRef.current
    if (!list || list.scrollWidth <= list.clientWidth) return
    const btn =
      typeof targetBtn === 'number'
        ? (list.children[targetBtn] as HTMLElement | undefined)
        : targetBtn ??
          (list.querySelector('.filter-btn.active, [aria-selected="true"]') as HTMLElement | null) ??
          (list.children[activeGenreIdx] as HTMLElement | undefined)
    if (!btn) return
    const listRect = list.getBoundingClientRect()
    const btnRect = btn.getBoundingClientRect()
    const targetLeft = computeHorizontalCenterScrollLeft(
      list.clientWidth,
      list.scrollLeft,
      list.scrollWidth,
      listRect.left,
      btnRect.left,
      btnRect.width,
    )
    if (Math.abs(list.scrollLeft - targetLeft) > 2) {
      if (typeof list.scrollTo === 'function') {
        list.scrollTo({ left: targetLeft, behavior: isTvUi ? 'auto' : 'smooth' })
      } else {
        list.scrollLeft = targetLeft
      }
    }
  }

  useEffect(() => {
    if (nav === 'all' && !searchQuery.trim()) {
      const rafId = window.requestAnimationFrame(() => scrollGenreOptionIntoView(activeGenreIdx))
      return () => window.cancelAnimationFrame(rafId)
    }
  }, [activeGenreIdx, nav, searchQuery])

  const handleSearchInputBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null
    if (next && searchMorphRef.current?.contains(next)) return
    if (typeof window === 'undefined') return
    window.setTimeout(() => {
      if (
        searchMorphRef.current &&
        document.activeElement &&
        searchMorphRef.current.contains(document.activeElement)
      ) {
        return
      }
      if (searchQueryRef.current.trim() === '') {
        setSearchOpen(false)
      }
    }, 80)
  }

  const mergeCatalogExtras = (base: ApiMediaItem[], extras?: ApiMediaItem[]): ApiMediaItem[] => {
    if (!extras || extras.length === 0) return base
    const seen = new Set(base.map((x) => x.id))
    const additions = extras.filter((x) => !seen.has(x.id))
    return additions.length > 0 ? [...base, ...additions] : base
  }

  const refreshUserLists = async () => {
    try {
      const listsRes = await ApiClient.getLists()
      if (Array.isArray(listsRes.myList)) setMyList(listsRes.myList)
      if (Array.isArray(listsRes.favorites)) setFavorites(listsRes.favorites)
      if (Array.isArray(listsRes.items) && listsRes.items.length > 0) {
        setCatalog((prev) => mergeCatalogExtras(prev, listsRes.items))
      }
    } catch {
      // Keep current list state if network fails
    }
  }

  const refreshSportsPreferences = async () => {
    const u = currentUserRef.current
    if (!u || u.status === 'rejected') return
    try {
      const res = await ApiClient.getSportsPreferences()
      if (!res?.ok) return
      if (Array.isArray(res.favoriteTeams)) setFavoriteTeams(res.favoriteTeams)
      if (Array.isArray(res.reminders)) setMatchReminders(res.reminders)
      if (Array.isArray(res.dueAlerts)) {
        setDueMatchAlerts(res.dueAlerts)
        for (const alert of res.dueAlerts) {
          if (notifiedMatchIdsRef.current.has(alert.id)) continue
          notifiedMatchIdsRef.current.add(alert.id)
          if (
            typeof window !== 'undefined' &&
            'Notification' in window &&
            Notification.permission === 'granted' &&
            alert.minutesToKick <= 20
          ) {
            try {
              const chText = alert.channelName ? ` on ${alert.channelName}` : ''
              new Notification(`Kickoff Soon: ${alert.matchTitle}`, {
                body: alert.isLive
                  ? `Live now (${alert.competition})${chText}`
                  : `Starts in ${Math.max(1, alert.minutesToKick)}m (${alert.competition})${chText}`,
                tag: alert.id,
              })
            } catch {
              // Ignore browser notification failure
            }
          }
          if (typeof window !== 'undefined' && window.AndroidHub?.updateWatchNext && alert.minutesToKick <= 15) {
            try {
              window.AndroidHub.updateWatchNext(
                alert.fixtureId,
                alert.matchTitle,
                alert.channelName ? `${alert.competition} • On ${alert.channelName}` : alert.competition,
                '',
                '/?nav=sports',
                'sports',
                0,
                90 * 60 * 1000,
              )
            } catch {
              // Ignore launcher sync failure
            }
          }
        }
      }
    } catch {
      // Ignore offline/transient preference fetch failure
    }
  }

  const handleToggleFavoriteTeam = async (teamName: string, teamLogo?: string) => {
    if (!currentUser || currentUser.status === 'rejected') {
      setLoginPrompt('Sign in to follow teams and receive kickoff reminders.')
      switchNav('account')
      return
    }
    try {
      const res = await ApiClient.toggleFavoriteTeam(teamName, teamLogo)
      if (res?.ok && Array.isArray(res.favoriteTeams)) {
        setFavoriteTeams(res.favoriteTeams)
        void refreshSportsPreferences()
      }
    } catch {
      // Ignore toggle error
    }
  }

  const handleToggleMatchReminder = async (payload: {
    fixtureId: string
    matchTitle: string
    competition?: string
    homeTeam?: string
    awayTeam?: string
    channelId?: string
    channelName?: string
    kickoffIso: string
  }) => {
    if (!currentUser || currentUser.status === 'rejected') {
      setLoginPrompt('Sign in to set kickoff reminders for upcoming matches.')
      switchNav('account')
      return
    }
    try {
      const res = await ApiClient.toggleMatchReminder({ ...payload, emailEnabled: true })
      if (res?.ok && Array.isArray(res.reminders)) {
        setMatchReminders(res.reminders)
        void refreshSportsPreferences()
      }
    } catch {
      // Ignore toggle error
    }
  }

  const syncUserState = async (user: AuthUser | null) => {
    setCurrentUser(user)
    if (user && user.status !== 'rejected') {
      const [cwRes, listsRes, recRes] = await Promise.allSettled([
        ApiClient.getContinueWatching(),
        ApiClient.getLists(),
        ApiClient.getRecommendations(),
      ])
      const localCw = listLocalContinueWatching()
      if (cwRes.status === 'fulfilled' && cwRes.value?.items) {
        setContinueWatching(mergeContinueWatchingLists(cwRes.value.items, localCw))
      } else {
        setContinueWatching(localCw)
      }
      if (listsRes.status === 'fulfilled' && listsRes.value) {
        if (Array.isArray(listsRes.value.myList)) setMyList(listsRes.value.myList)
        if (Array.isArray(listsRes.value.favorites)) setFavorites(listsRes.value.favorites)
        if (Array.isArray(listsRes.value.items) && listsRes.value.items.length > 0) {
          setCatalog((prev) => mergeCatalogExtras(prev, listsRes.value.items))
        }
      }
      if (recRes.status === 'fulfilled' && recRes.value?.topGenres) {
        setRecTopGenres(recRes.value.topGenres)
      }
      void refreshPrivateIPTV()
      void refreshSportsPreferences()
      if (user.status === 'approved' && user.traktConnected) {
        void ApiClient.traktGetCustomLists()
          .then((res) => {
            if (res.ok && Array.isArray(res.lists)) setTraktLists(res.lists)
          })
          .catch(() => {})
      } else {
        setTraktLists([])
      }
      if (postLoginPath && typeof window !== 'undefined') {
        const target = postLoginPath
        setPostLoginPath(null)
        setLoginPrompt(undefined)
        setNav(navFromPath(target))
        window.history.replaceState(null, '', target)
      }
    } else if (!user || user.status === 'rejected') {
      setContinueWatching(listLocalContinueWatching())
      setMyList([])
      setFavorites([])
      setRecTopGenres([])
      setTraktLists([])
      setDismissedIds([])
      setPrivateIptvLive([])
      setPrivateIptvVod([])
      setPrivateIptvEpgRows([])
      setProviderAlerts([])
      setProviderAlertDismissed(false)
      setFavoriteTeams([])
      setMatchReminders([])
      setDueMatchAlerts([])
      clearDismissedProviderAlerts()
    }
  }

  const mapPrivateItemToMedia = (v: PrivateIPTVItemDTO): ApiMediaItem => {
    const lowerGroup = (v.groupTitle || '').toLowerCase()
    const isSeries = v.format === 'series' || lowerGroup.includes('series') || /\bs\d{1,2}e\d{1,2}\b/i.test(v.name)
    const mirrorSources =
      v.mirrors && v.mirrors.length > 0
        ? v.mirrors.map((m, idx) => ({
            id: `${v.id}_src_${idx + 1}`,
            mediaItemId: v.id,
            season: 1,
            episode: 1,
            episodeTitle: v.name,
            sourceType: m.sourceType,
            url: m.streamUrl,
            label: m.label || 'Server',
            quality: (m.label ?? '').toLowerCase().includes('4k') ? '4K' : 'HD',
          }))
        : [
            {
              id: `${v.id}_src`,
              mediaItemId: v.id,
              season: 1,
              episode: 1,
              episodeTitle: v.name || 'Stream',
              sourceType: v.sourceType,
              url: v.streamUrl,
              label: v.provider === 'viu' ? 'Viu' : v.provider === 'xtream' ? 'SkyCast' : 'Private IPTV',
              quality: (v.name ?? '').toLowerCase().includes('4k') ? '4K' : 'HD',
            },
          ]
    const has4kMirror = mirrorSources.some((s) => s.quality === '4K' || s.label.toLowerCase().includes('4k'))
    return {
      id: v.id,
      title: cleanDisplayTitle(v.name),
      type: isSeries ? 'Series' : 'Movie',
      category: isSeries ? 'series' : 'movies',
      format: isSeries ? 'series' : 'movie',
      origin: 'real',
      provider: 'iptv',
      badge: v.groupTitle || (v.provider === 'viu' ? 'Viu' : 'SkyCast'),
      genres: [v.groupTitle || 'IPTV', isSeries ? 'Series' : 'Movie'],
      rating: has4kMirror ? '4K' : 'HD',
      year: 2025,
      episodesCount: 1,
      seasonsCount: 1,
      duration: isSeries ? 'Series' : 'Movie',
      studio: v.provider === 'viu' ? 'Viu' : v.provider === 'xtream' ? 'SkyCast' : 'My IPTV',
      quality: has4kMirror ? '4K' : 'HD',
      desc: (v.description ?? '').trim(),
      poster: v.logoUrl || '',
      backdrop: v.backdrop || v.logoUrl || '',
      ambient: 'rgba(64, 112, 184, 0.28)',
      suggestions: [],
      sources: mirrorSources,
    }
  }

  const mapPrivateChannelToLive = (ch: PrivateIPTVItemDTO, idx: number): LiveChannelDTO => {
    const chName = ch.name || 'Live Channel'
    const resolvedCategory = classifyLiveChannelTabCategory({
      name: chName,
      category: ch.groupTitle || '',
      trackGroup: ch.trackGroup,
    })
    return {
      id: ch.id,
      name: chName,
      provider: ch.provider,
      tags: ch.tags,
      logoText: chName.slice(0, 3).toUpperCase(),
      logoClass: 'c-blue',
      category: resolvedCategory,
      dot: resolvedCategory === 'News' ? 'red' : 'green',
      active: true,
      popular: Boolean(ch.popular || (ch.popularityScore ?? 0) >= 70),
      tracked: ch.tracked,
      trackGroup: ch.trackGroup,
      sportCategory: ch.sportCategory,
      region: ch.region,
      number: 101 + idx,
    logoUrl: ch.logoUrl,
    streamUrl: ch.streamUrl,
    sourceType:
      ch.sourceType === 'direct_url' || ch.sourceType === 'hls' || ch.sourceType === 'iframe'
        ? ch.sourceType
        : 'hls',
      popularityScore: ch.popularityScore ?? 50,
      hasLiveEpg: Boolean(ch.nowPlaying),
      nowPlaying: ch.nowPlaying,
      nowDescription: ch.nowDescription,
      nowIcon: ch.nowIcon,
      nowEnd: ch.nowEnd,
      nowProgressPct: ch.nowProgressPct,
      nextUp: ch.nextUp,
      epgSlots: ch.epgSlots,
      mirrors: ch.mirrors,
    }
  }

  const applyPrivateSourceStatuses = (sourceStatuses?: UserIPTVSourceHealthDTO[]) => {
    if (!Array.isArray(sourceStatuses)) return
    const onlineCount = sourceStatuses.filter((s) => s.status === 'online').length
    const broken = sourceStatuses.filter((s) => s.status === 'unavailable')
    // Only treat connected IPTV accounts as active when at least one provider is online;
    // when all connected accounts have expired/failed, drop remote private hits so search & fallback use CineHD/public Live TV.
    setIptvSourceCount(onlineCount)
    if (onlineCount === 0 && broken.length > 0) {
      setRemoteIptvVod([])
      setRemoteIptvLive([])
    }
    setProviderAlerts(broken)
    setProviderAlertDismissed(broken.length > 0 && isProviderAlertDismissed(broken))
  }

  const mapPrivateLiveToState = (
    live: PrivateIPTVItemDTO[],
    epgRows?: EpgRowDTO[],
    sourceStatuses?: UserIPTVSourceHealthDTO[],
  ) => {
    setPrivateIptvLive(live.map((ch, idx) => mapPrivateChannelToLive(ch, idx)))
    setPrivateIptvEpgRows(Array.isArray(epgRows) ? epgRows : [])
    applyPrivateSourceStatuses(sourceStatuses)
  }

  const mapPrivateIPTVToState = (
    live: PrivateIPTVItemDTO[],
    vod: PrivateIPTVItemDTO[],
    epgRows?: EpgRowDTO[],
    sourceStatuses?: UserIPTVSourceHealthDTO[],
  ) => {
    mapPrivateLiveToState(live, epgRows, sourceStatuses)
    setPrivateIptvVod(deduplicateCatalogItems(vod.map(mapPrivateItemToMedia)))
  }

  const refreshLiveAndPrivateEPG = async () => {
    lastEpgRefreshRef.current = Date.now()
    const u = currentUserRef.current
    const approved = Boolean(u && u.status !== 'rejected')
    const fetches: Promise<unknown>[] = [
      ApiClient.getLiveChannels('', 120, 0)
        .then((chRes) => {
          if (chRes.ok && Array.isArray(chRes.channels)) setLiveChannels(chRes.channels)
        })
        .catch(() => {}),
      ApiClient.getLiveEPG()
        .then((epgRes) => {
          if (epgRes.ok && Array.isArray(epgRes.rows)) setLiveEpgRows(epgRes.rows)
        })
        .catch(() => {}),
      ApiClient.getLivePopularUpcoming()
        .then((popRes) => {
          if (popRes.ok && Array.isArray(popRes.items)) setLivePopularUpcoming(popRes.items)
        })
        .catch(() => {}),
    ]
    if (approved) {
      fetches.push(
        ApiClient.getUserIPTVEPG()
          .then((privRes) => {
            if (privRes?.ok && Array.isArray(privRes.live)) {
              mapPrivateLiveToState(privRes.live, privRes.epgRows, privRes.sourceStatuses)
            }
          })
          .catch(() => {}),
      )
    }
    await Promise.all(fetches)
  }

  const handleDismissProviderAlert = () => {
    dismissProviderAlert(providerAlerts)
    setProviderAlertDismissed(true)
    if (typeof window !== 'undefined' && isTvEnvironment()) {
      window.requestAnimationFrame(() => {
        focusInitialTvTarget()
      })
    }
  }

  const refreshPrivateIPTV = async () => {
    try {
      const res = await ApiClient.getUserIPTVPlaylist()
      if (res?.ok) {
        mapPrivateIPTVToState(res.live ?? [], res.vod ?? [], res.epgRows, res.sourceStatuses)
      }
    } catch {
      // Fail silently and keep Trakt/curated catalog visible
    }
  }

  const refreshAuthConfig = async () => {
    try {
      const me = await ApiClient.getMe()
      setSupabaseEnabled(Boolean(me.supabaseEnabled))
      setSupabaseUrl(me.supabaseUrl)
      setTraktEnabled(Boolean(me.traktEnabled))
      setTraktOAuthEnabled(Boolean(me.traktOAuthEnabled))
      await syncUserState(me.authenticated && me.user ? me.user : null)
    } catch {
      // Ignore offline error
    }
  }

  const refreshSportsReplays = async (forceRefresh = false) => {
    setReplaysRefreshing(true)
    try {
      const res = await ApiClient.getSportsReplays({ limit: 120, refresh: forceRefresh })
      if (res.ok) {
        if (Array.isArray(res.replays)) setMatchReplays(res.replays)
        if (Array.isArray(res.highlights)) setMatchHighlights(res.highlights)
        if (Array.isArray(res.fixtures)) setMatchFixtures(res.fixtures)
        if (Array.isArray(res.upcomingFixtures)) setUpcomingFixtures(res.upcomingFixtures)
        if (Array.isArray(res.leagues)) setReplayLeagues(res.leagues)
      }
    } catch {
      // Keep current replay list if offline
    } finally {
      setReplaysRefreshing(false)
    }
  }

  const refreshBackendCatalog = async (hasApprovedUser = false, initialHydrate = false) => {
    lastCatalogRefreshRef.current = Date.now()
    setRotationEpoch(getRotationEpoch())
    try {
      const skipCatalog = initialHydrate && initialCatalog.length > 0
      const skipChannels = initialHydrate && initialLiveChannels.length > 0
      const skipEpg = initialHydrate && initialLiveEpgRows.length > 0
      const skipSports = initialHydrate && (initialMatchReplays.length > 0 || initialMatchFixtures.length > 0)
      const [catRes, chRes, epgRes, popUpRes, curRes, replaysRes, traktTrendRes] = await Promise.all([
        skipCatalog ? Promise.resolve(null) : ApiClient.getCatalog().catch(() => null),
        skipChannels ? Promise.resolve(null) : ApiClient.getLiveChannels('', 120, 0).catch(() => null),
        skipEpg ? Promise.resolve(null) : ApiClient.getLiveEPG().catch(() => null),
        ApiClient.getLivePopularUpcoming().catch(() => null),
        ApiClient.getCuratedCatalog().catch(() => null),
        skipSports ? Promise.resolve(null) : ApiClient.getSportsReplays({ limit: 120 }).catch(() => null),
        ApiClient.getTraktTrending().catch(() => null),
      ])
      if (catRes?.ok && Array.isArray(catRes.items)) {
        const savedSet = new Set([...myListIdsRef.current, ...favoriteIdsRef.current])
        setCatalog((prev) => {
          const preservedSaved = prev.filter((item) => savedSet.has(item.id))
          return mergeCatalogExtras(catRes.items, preservedSaved)
        })
      }
      if (chRes?.ok && Array.isArray(chRes.channels)) {
        setLiveChannels(chRes.channels)
      }
      if (epgRes?.ok && Array.isArray(epgRes.rows)) {
        setLiveEpgRows(epgRes.rows)
      }
      if (popUpRes && popUpRes.ok && Array.isArray(popUpRes.items)) {
        setLivePopularUpcoming(popUpRes.items)
      }
      if (curRes && curRes.ok) {
        setCuratedSpotlight({ enabled: curRes.enabled, title: curRes.title, items: curRes.items ?? [] })
      }
      if (traktTrendRes && traktTrendRes.ok && Array.isArray(traktTrendRes.items)) {
        setTraktTrendingItems(traktTrendRes.items)
      }
      if (replaysRes && replaysRes.ok) {
        if (Array.isArray(replaysRes.replays)) setMatchReplays(replaysRes.replays)
        if (Array.isArray(replaysRes.highlights)) setMatchHighlights(replaysRes.highlights)
        if (Array.isArray(replaysRes.fixtures)) setMatchFixtures(replaysRes.fixtures)
        if (Array.isArray(replaysRes.upcomingFixtures)) setUpcomingFixtures(replaysRes.upcomingFixtures)
        if (Array.isArray(replaysRes.leagues)) setReplayLeagues(replaysRes.leagues)
      }
      if (!initialHydrate && (hasApprovedUser || (currentUserRef.current && currentUserRef.current.status !== 'rejected'))) {
        await refreshPrivateIPTV()
      }
    } catch {
      // Go API offline -> SSR catalog & local channels remain active
    }
  }

  const warmCatalogSlice = (): Promise<void> => {
    if (inFlightWarmRef.current.catalog) return inFlightWarmRef.current.catalog
    const task = ApiClient.getCatalog()
      .then((catRes) => {
        if (catRes.ok && Array.isArray(catRes.items) && catRes.items.length > 0) {
          catalogWarmAtRef.current = Date.now()
          const savedSet = new Set([...myListIdsRef.current, ...favoriteIdsRef.current])
          setCatalog((prev) => {
            const preservedSaved = prev.filter((item) => savedSet.has(item.id))
            return mergeCatalogExtras(catRes.items, preservedSaved)
          })
          if (isTvEnvironment()) {
            writeTvSpaCache({ catalog: catRes.items })
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        inFlightWarmRef.current.catalog = null
      })
    inFlightWarmRef.current.catalog = task
    return task
  }

  const warmLiveTvSlice = (): Promise<void> => {
    if (inFlightWarmRef.current.livetv) return inFlightWarmRef.current.livetv
    const task = Promise.all([
      ApiClient.getLiveChannels('', 120, 0).catch(() => null),
      ApiClient.getLiveEPG().catch(() => null),
      ApiClient.getLivePopularUpcoming().catch(() => null),
    ])
      .then(([chRes, epgRes, popRes]) => {
        const patch: Parameters<typeof writeTvSpaCache>[0] = {}
        if (chRes?.ok && Array.isArray(chRes.channels)) {
          setLiveChannels(chRes.channels)
          patch.liveChannels = chRes.channels
        }
        if (epgRes?.ok && Array.isArray(epgRes.rows)) {
          setLiveEpgRows(epgRes.rows)
          patch.liveEpgRows = epgRes.rows
        }
        if (popRes?.ok && Array.isArray(popRes.items)) {
          setLivePopularUpcoming(popRes.items)
          patch.livePopularUpcoming = popRes.items
        }
        if (patch.liveChannels || patch.liveEpgRows) {
          liveTvWarmAtRef.current = Date.now()
          if (isTvEnvironment()) writeTvSpaCache(patch)
        }
      })
      .catch(() => {})
      .finally(() => {
        inFlightWarmRef.current.livetv = null
      })
    inFlightWarmRef.current.livetv = task
    return task
  }

  const warmSportsSlice = (): Promise<void> => {
    if (inFlightWarmRef.current.sports) return inFlightWarmRef.current.sports
    const task = ApiClient.getSportsReplays({ limit: 120 })
      .then((res) => {
        if (!res?.ok) return
        sportsWarmAtRef.current = Date.now()
        const patch: Parameters<typeof writeTvSpaCache>[0] = {}
        if (Array.isArray(res.replays)) {
          setMatchReplays(res.replays)
          patch.matchReplays = res.replays
        }
        if (Array.isArray(res.highlights)) {
          setMatchHighlights(res.highlights)
          patch.matchHighlights = res.highlights
        }
        if (Array.isArray(res.fixtures)) {
          setMatchFixtures(res.fixtures)
          patch.matchFixtures = res.fixtures
        }
        if (Array.isArray(res.upcomingFixtures)) setUpcomingFixtures(res.upcomingFixtures)
        if (Array.isArray(res.leagues)) {
          setReplayLeagues(res.leagues)
          patch.replayLeagues = res.leagues
        }
        if (isTvEnvironment()) writeTvSpaCache(patch)
      })
      .catch(() => {})
      .finally(() => {
        inFlightWarmRef.current.sports = null
      })
    inFlightWarmRef.current.sports = task
    return task
  }

  const ensureTvTabDataWarm = async (targetNav: NavTab, preloadRemaining = false) => {
    const now = Date.now()
    const needsCatalog =
      targetNav === 'all' || targetNav === 'movies' || targetNav === 'series' || targetNav === 'anime' || targetNav === 'mylist'
    const needsLive = targetNav === 'all' || targetNav === 'channels' || targetNav === 'sports'
    const needsSports = targetNav === 'all' || targetNav === 'sports'

    const tasks: Promise<void>[] = []
    if (needsCatalog && (catalogWarmAtRef.current === 0 || now - catalogWarmAtRef.current > 15 * 60 * 1000)) {
      tasks.push(warmCatalogSlice())
    }
    if (needsLive && (liveTvWarmAtRef.current === 0 || now - liveTvWarmAtRef.current > 3 * 60 * 1000)) {
      tasks.push(warmLiveTvSlice())
    }
    if (needsSports && (sportsWarmAtRef.current === 0 || now - sportsWarmAtRef.current > 3 * 60 * 1000)) {
      tasks.push(warmSportsSlice())
    }
    if (tasks.length > 0) {
      await Promise.all(tasks)
    }
    if (preloadRemaining && isTvEnvironment() && typeof window !== 'undefined') {
      if (tvIdleWarmTimerRef.current !== null) {
        window.clearTimeout(tvIdleWarmTimerRef.current)
      }
      tvIdleWarmTimerRef.current = window.setTimeout(() => {
        tvIdleWarmTimerRef.current = null
        if (catalogWarmAtRef.current === 0) void warmCatalogSlice()
        if (liveTvWarmAtRef.current === 0) void warmLiveTvSlice()
        if (sportsWarmAtRef.current === 0) void warmSportsSlice()
      }, 1200)
    }
  }

  useEffect(() => {
    setWatchPrefs(loadWatchPrefs())
    setHomeSectionPrefs(loadHomeSectionPrefs())
    const onHomeSectionsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<HomeSectionPrefs>).detail
      if (detail && typeof detail.showAnimeOnHome === 'boolean') {
        setHomeSectionPrefs({ showAnimeOnHome: detail.showAnimeOnHome })
      } else {
        setHomeSectionPrefs(loadHomeSectionPrefs())
      }
    }
    const onHomeSectionsStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key === HOME_SECTIONS_STORAGE_KEY) {
        setHomeSectionPrefs(loadHomeSectionPrefs())
      }
    }
    window.addEventListener(HOME_SECTIONS_EVENT, onHomeSectionsChanged)
    window.addEventListener('storage', onHomeSectionsStorage)
    setContinueWatching((prev) => mergeContinueWatchingLists(prev, listLocalContinueWatching()))
    if (typeof window !== 'undefined' && window.AndroidHub) {
      setInAndroidHub(true)
    }
    const inTv = isTvEnvironment()
    if (inTv) {
      setIsTvUi(true)
      if (initialCatalog.length === 0) {
        const cached = readTvSpaCache()
        if (cached) {
          if (cached.catalog.length > 0) setCatalog(cached.catalog)
          if (cached.liveChannels.length > 0) setLiveChannels(cached.liveChannels)
          if (cached.liveEpgRows.length > 0) setLiveEpgRows(cached.liveEpgRows)
          if (cached.livePopularUpcoming.length > 0) setLivePopularUpcoming(cached.livePopularUpcoming)
          if (cached.matchReplays.length > 0) setMatchReplays(cached.matchReplays)
          if (cached.matchHighlights.length > 0) setMatchHighlights(cached.matchHighlights)
          if (cached.matchFixtures.length > 0) setMatchFixtures(cached.matchFixtures)
          if (cached.replayLeagues.length > 0) setReplayLeagues(cached.replayLeagues)
        }
      }
      void ensureTvTabDataWarm(navFromPath(window.location.pathname), true)
      window.requestAnimationFrame(() => {
        const active = document.activeElement
        if (!active || active === document.body || active === document.documentElement) {
          focusInitialTvTarget()
        }
      })
    }
    if (typeof window !== 'undefined' && window.location.search) {
      const params = new URLSearchParams(window.location.search)
      const nextParam = params.get('next')
      if (nextParam && nextParam.startsWith('/')) {
        setPostLoginPath(nextParam)
        setLoginPrompt('Sign in to access your saved lists and personalized recommendations.')
      }
      const queryParam = params.get('q')
      if (queryParam && queryParam.trim() !== '') {
        setSearchOpen(true)
        setSearchQuery(queryParam.trim())
      } else if (params.get('search') === '1') {
        setSearchOpen(true)
      }
      const deepLink = parsePendingLauncherDeepLink(window.location.pathname, window.location.search)
      if (deepLink) {
        pendingLauncherLinkRef.current = deepLink
        setNav(deepLink.nav === 'livetv' ? 'channels' : 'sports')
      }
    }
    try {
      const rawPinned = localStorage.getItem('streamos_pinned_channels_v1')
      if (rawPinned) {
        const parsed = JSON.parse(rawPinned) as unknown
        if (Array.isArray(parsed)) {
          setPinnedChannelIds(parsed.filter((x): x is string => typeof x === 'string'))
        }
      }
    } catch {
      // Ignore invalid localStorage
    }
    const onPopState = () => {
      stopAllActivePlayback()
      clearExitConfirm()
      setTvMenuOpen(false)
      const next = navFromPath(window.location.pathname)
      if (poppingHistoryRef.current) {
        poppingHistoryRef.current = false
      } else if (navHistoryRef.current.at(-1) === next) {
        navHistoryRef.current.pop()
      }
      setActiveWatch(null)
      setSearchOpen(false)
      setSearchQuery('')
      setNav(next)
      if (next === 'mylist') {
        void refreshUserLists()
      }
      if (isTvEnvironment()) {
        void ensureTvTabDataWarm(next, false)
        window.scrollTo({ top: 0, behavior: 'auto' })
        window.requestAnimationFrame(() => focusInitialTvTarget())
      }
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setClock(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
        const approved = Boolean(currentUserRef.current && currentUserRef.current.status === 'approved')
        void refreshUserLists()
        void refreshBackendCatalog(approved)
      }
    }
    const onTvLinkClick = (ev: MouseEvent) => {
      if (!isTvEnvironment() || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
        return
      }
      const target = ev.target as HTMLElement | null
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return
      const href = anchor.getAttribute('href') || ''
      if (!href.startsWith('/')) return
      try {
        const url = new URL(href, window.location.origin)
        if (url.origin !== window.location.origin) return
        const validBrowsePaths = new Set(Object.values(NAV_PATHS))
        if (validBrowsePaths.has(url.pathname)) {
          ev.preventDefault()
          switchNav(navFromPath(url.pathname))
        }
      } catch {
        // Ignore malformed URL
      }
    }
    window.addEventListener('popstate', onPopState)
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('click', onTvLinkClick, true)

    const init = async () => {
      try {
        // Handle Supabase OAuth callback fragment (#access_token=...) if present
        if (typeof window !== 'undefined' && window.location.hash.includes('access_token=')) {
          const hashParams = new URLSearchParams(window.location.hash.slice(1))
          const accessToken = hashParams.get('access_token')
          if (accessToken) {
            try {
              const pendingInvite = window.sessionStorage.getItem('streamos_pending_invite') || undefined
              const authRes = await ApiClient.verifySupabase(accessToken, pendingInvite)
              window.sessionStorage.removeItem('streamos_pending_invite')
              window.history.replaceState(null, '', window.location.pathname)
              await syncUserState(authRes.user)
            } catch {
              // Ignore failed token
            }
          }
        }

        const me = await ApiClient.getMe()
        setSupabaseEnabled(Boolean(me.supabaseEnabled))
        setSupabaseUrl(me.supabaseUrl)
        setTraktEnabled(Boolean(me.traktEnabled))
        setTraktOAuthEnabled(Boolean(me.traktOAuthEnabled))
        if (me.authenticated && me.user) {
          await syncUserState(me.user)
          if (me.user.status === 'approved') {
            await refreshBackendCatalog(true, true)
          } else if (initialMatchReplays.length === 0 && initialMatchFixtures.length === 0) {
            await refreshSportsReplays(false)
          }
        } else if (initialMatchReplays.length === 0 && initialMatchFixtures.length === 0) {
          await refreshSportsReplays(false)
        }
      } catch {
        // Go API optional offline fallback
      } finally {
        setAuthResolved(true)
      }
    }
    void init()
    const liveFixturePoll = window.setInterval(() => {
      void refreshSportsReplays(false)
      void refreshSportsPreferences()
    }, 60000)

    // Auto-refresh public Live TV, connected IPTV/Viu stations, and "ON NOW" EPG every 90s for program rollovers
    const epgRefreshTimer = window.setInterval(() => {
      void refreshLiveAndPrivateEPG()
    }, 90000)

    // Auto-refresh Full Match Replays & Highlights every 10 minutes
    const sportsRefreshTimer = window.setInterval(() => {
      void refreshSportsReplays(false)
    }, 10 * 60 * 1000)

    // Auto-refresh Catalog, Trakt/TMDB Trending (Global + Kenya/SA), and IPTV library every 25 minutes
    const catalogRefreshTimer = window.setInterval(() => {
      const approved = Boolean(currentUserRef.current && currentUserRef.current.status === 'approved')
      void refreshBackendCatalog(approved)
    }, 25 * 60 * 1000)

    // Also resync stale catalog/spotlights when returning to an inactive TV/browser session (>20m)
    const onVisibilityRefresh = () => {
      if (document.visibilityState === 'visible') {
        const nextEpoch = getRotationEpoch()
        setRotationEpoch((prev) => (prev !== nextEpoch ? nextEpoch : prev))
        if (Date.now() - lastEpgRefreshRef.current >= 90 * 1000) {
          void refreshLiveAndPrivateEPG()
        }
        if (Date.now() - lastCatalogRefreshRef.current >= 20 * 60 * 1000) {
          const approved = Boolean(currentUserRef.current && currentUserRef.current.status === 'approved')
          void refreshBackendCatalog(approved)
        }
      }
    }
    document.addEventListener('visibilitychange', onVisibilityRefresh)

    return () => {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener(HOME_SECTIONS_EVENT, onHomeSectionsChanged)
      window.removeEventListener('storage', onHomeSectionsStorage)
      document.removeEventListener('click', onTvLinkClick, true)
      if (tvIdleWarmTimerRef.current !== null) {
        window.clearTimeout(tvIdleWarmTimerRef.current)
        tvIdleWarmTimerRef.current = null
      }
      if (focusArtPreloadTimerRef.current !== null) {
        window.clearTimeout(focusArtPreloadTimerRef.current)
        focusArtPreloadTimerRef.current = null
      }
      document.removeEventListener('visibilitychange', onVisibilityRefresh)
      window.clearInterval(liveFixturePoll)
      if (exitToastTimerRef.current !== null) window.clearTimeout(exitToastTimerRef.current)
      window.clearInterval(epgRefreshTimer)
      window.clearInterval(sportsRefreshTimer)
      window.clearInterval(catalogRefreshTimer)
    }
  }, [])

  useEffect(() => {
    const updateClock = () => {
      setClock(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    }
    const onClockVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        updateClock()
      }
    }
    updateClock()
    const timer = setInterval(updateClock, 30000)
    window.addEventListener('focus', updateClock)
    document.addEventListener('visibilitychange', onClockVisibility)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', updateClock)
      document.removeEventListener('visibilitychange', onClockVisibility)
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (nav === 'channels' && (liveChannels.length === 0 || liveEpgRows.length === 0)) {
      if (lazyLoadedTabsRef.current.has('channels')) return
      lazyLoadedTabsRef.current.add('channels')
      void Promise.all([
        liveChannels.length === 0 ? ApiClient.getLiveChannels('', 120, 0).catch(() => null) : Promise.resolve(null),
        liveEpgRows.length === 0 ? ApiClient.getLiveEPG().catch(() => null) : Promise.resolve(null),
      ]).then(([chRes, epgRes]) => {
        if (chRes?.ok && Array.isArray(chRes.channels)) setLiveChannels(chRes.channels)
        if (epgRes?.ok && Array.isArray(epgRes.rows)) setLiveEpgRows(epgRes.rows)
      })
      return
    }
    if (nav === 'sports' && matchReplays.length === 0 && matchFixtures.length === 0) {
      if (lazyLoadedTabsRef.current.has('sports')) return
      lazyLoadedTabsRef.current.add('sports')
      void refreshSportsReplays(false)
      if (liveChannels.length === 0) {
        void ApiClient.getLiveChannels('', 60, 0)
          .then((chRes) => {
            if (chRes.ok && Array.isArray(chRes.channels)) setLiveChannels(chRes.channels)
          })
          .catch(() => {})
      }
      return
    }
    if (
      (nav === 'all' || nav === 'movies' || nav === 'series' || nav === 'anime' || nav === 'mylist') &&
      catalog.length === 0
    ) {
      if (lazyLoadedTabsRef.current.has('catalog')) return
      lazyLoadedTabsRef.current.add('catalog')
      void ApiClient.getCatalog()
        .then((catRes) => {
          if (catRes.ok && Array.isArray(catRes.items)) {
            const savedSet = new Set([...myListIdsRef.current, ...favoriteIdsRef.current])
            setCatalog((prev) => {
              const preservedSaved = prev.filter((item) => savedSet.has(item.id))
              return mergeCatalogExtras(catRes.items, preservedSaved)
            })
          }
        })
        .catch(() => {})
    }
  }, [nav])

  useEffect(() => {
    if (!isTvUi || typeof window === 'undefined') return
    const timer = window.setTimeout(() => {
      const urls: Array<string | undefined> = []
      if (nav === 'channels' || nav === 'sports') {
        for (const ch of liveChannels.slice(0, 12)) {
          urls.push(sanitizeImageUrl(ch.logoUrl || ch.nowIcon || ''))
        }
      } else {
        const subset =
          nav === 'movies'
            ? catalog.filter((i) => i.format === 'movie')
            : nav === 'series'
              ? catalog.filter((i) => i.format === 'series' && i.category !== 'anime')
              : nav === 'anime'
                ? catalog.filter((i) => i.category === 'anime')
                : catalog
        for (const item of subset.slice(0, 12)) {
          urls.push(sanitizeImageUrl(item.poster || item.backdrop))
        }
      }
      preloadTvArtwork(urls, 3)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [isTvUi, nav, catalog.length, liveChannels.length])

  useEffect(() => {
    setTopbarVisible(true)
  }, [nav, activeWatch])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (isTvUi || searchOpen) {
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
  }, [isTvUi, searchOpen])

  useEffect(() => {
    if (!isLoggedIn || !isApproved) return
    const hasConnectedSources = remoteIptvVod.length > 0 || remoteIptvLive.length > 0 || iptvSourceCount > 0
    if (!hasConnectedSources || remoteCatalogItems.length === 0) return

    const previewPool = remoteCatalogItems.filter(
      (it) =>
        it.provider === 'trakt_preview' &&
        !findBestPlayableSearchMatch(
          it.title,
          it.format,
          remoteIptvVod.map((v) => ({ id: v.id, name: v.title, format: v.format })),
        ),
    )
    if (previewPool.length === 0) {
      setTraktResolveCompleted(true)
      return
    }
    const prioritized = [
      ...previewPool.filter((i) => isAfricanSpotlightItem(i)),
      ...previewPool.filter((i) => !isAfricanSpotlightItem(i) && (i.isNetflixTopRated || i.isNetflix)),
      ...previewPool.filter((i) => !isAfricanSpotlightItem(i) && !i.isNetflixTopRated && !i.isNetflix),
    ]
    const seenIds = new Set<string>()
    const refById = new Map<string, ApiMediaItem>()
    const pending: Array<{ id: string; title: string; format?: string }> = []
    for (const it of prioritized) {
      if (!it.id || !it.title || seenIds.has(it.id)) continue
      seenIds.add(it.id)
      const batchKey = `${iptvSourceCount}:${it.id}`
      if (batchResolvedKeysRef.current.has(batchKey)) continue
      batchResolvedKeysRef.current.add(batchKey)
      refById.set(it.id, it)
      pending.push({ id: it.id, title: cleanDisplayTitle(it.title) || it.title, format: it.format })
      if (pending.length >= 60) break
    }
    if (pending.length === 0) {
      setTraktResolveCompleted(true)
      return
    }

    let cancelled = false
    void ApiClient.resolveUserIPTVTitles(pending)
      .then((res) => {
        if (cancelled || !res?.ok) return
        const resolvedEntries = Object.entries(res.resolved ?? {})
        if (resolvedEntries.length > 0) {
          const upgraded = resolvedEntries.map(([traktId, dto]) => {
            const mapped = mapPrivateItemToMedia(dto)
            const refItem = refById.get(traktId)
            return enrichItemWithReference(mapped, refItem)
          })
          setPrivateIptvVod((prev) => deduplicateCatalogItems([...prev, ...upgraded]))
        }
        if (Array.isArray(res.unmatchedIds) && res.unmatchedIds.length > 0) {
          setVerifiedUnmatchedTraktIds((prev) => {
            const next = new Set(prev)
            for (const uid of res.unmatchedIds ?? []) {
              next.add(uid)
            }
            return next
          })
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setTraktResolveCompleted(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [isLoggedIn, isApproved, iptvSourceCount, remoteCatalogItems, remoteIptvLive.length])

  useEffect(() => {
    if (searchOpen && searchInputRef.current) {
      searchInputRef.current.focus()
    }
  }, [searchOpen])

  useEffect(() => {
    if (!isTvUi) return
    const rail = tvRailRef.current
    if (!rail) return
    rail.inert = !tvMenuOpen
  }, [isTvUi, tvMenuOpen, activeWatch])

  useEffect(() => {
    if (!isTvUi || typeof window === 'undefined') return
    window.__streamos_openTvMenu = () => openTvMenu()
    window.__streamos_closeTvMenu = (restoreFocus = true) => closeTvMenu(restoreFocus)
    window.__streamos_toggleTvMenu = () => (tvMenuOpen ? closeTvMenu(true) : openTvMenu())
    return () => {
      delete window.__streamos_openTvMenu
      delete window.__streamos_closeTvMenu
      delete window.__streamos_toggleTvMenu
    }
  }, [isTvUi, tvMenuOpen, activeWatch])

  // Android TV Remote Back integration (KeyHandler.kt):
  // Differentiates dialogs/search, page history pop, floating menu reveal, and double-Back exit at root
  useEffect(() => {
    if (typeof window === 'undefined' || activeWatch) return
    window.handleBack = () => {
      if (!isTvUi) {
        if (channelDialogRef.current?.open) {
          channelDialogRef.current.close()
          return true
        }
        if (searchOpen || searchQuery.trim() !== '') {
          setSearchOpen(false)
          setSearchQuery('')
          return true
        }
        if (nav !== 'all') {
          switchNav('all')
          return true
        }
        return false
      }

      const openDialog =
        (channelDialogRef.current?.open ? channelDialogRef.current : null) ??
        (typeof document !== 'undefined' ? (document.querySelector('dialog[open]') as HTMLDialogElement | null) : null)
      const decision = resolveTvBackAction({
        hasOpenDialog: Boolean(openDialog),
        hasActiveWatch: false,
        searchOpen: searchOpen || searchQuery.trim() !== '',
        menuOpen: tvMenuOpen,
        nav,
        hasTabHistory: navHistoryRef.current.length > 0,
        scrollY: window.scrollY || 0,
        exitConfirmPending: exitConfirmPendingRef.current,
      })

      switch (decision) {
        case 'close_dialog':
          openDialog?.close()
          return true
        case 'close_watch':
          return true
        case 'close_search':
          setSearchOpen(false)
          setSearchQuery('')
          window.requestAnimationFrame(() => focusInitialTvTarget())
          return true
        case 'open_menu':
          return openTvMenu()
        case 'close_menu':
          return closeTvMenu(true)
        case 'pop_history': {
          clearExitConfirm()
          setTvMenuOpen(false)
          const prevTab = navHistoryRef.current.pop()
          if (window.history.length > 1) {
            poppingHistoryRef.current = true
            window.history.back()
          } else if (prevTab) {
            setNav(prevTab)
            window.history.replaceState({ nav: prevTab }, '', NAV_PATHS[prevTab])
            window.scrollTo({ top: 0, behavior: 'auto' })
            window.requestAnimationFrame(() => focusInitialTvTarget())
          }
          return true
        }
        case 'go_home':
          clearExitConfirm()
          setTvMenuOpen(false)
          navHistoryRef.current = []
          setNav('all')
          window.history.replaceState({ nav: 'all' }, '', '/')
          window.scrollTo({ top: 0, behavior: 'auto' })
          window.requestAnimationFrame(() => focusInitialTvTarget())
          return true
        case 'confirm_exit':
          exitConfirmPendingRef.current = true
          setExitToastVisible(true)
          if (exitToastTimerRef.current !== null) window.clearTimeout(exitToastTimerRef.current)
          exitToastTimerRef.current = window.setTimeout(() => {
            clearExitConfirm()
          }, 2500)
          return true
        case 'exit_app':
          clearExitConfirm()
          if (window.AndroidHub?.exitApp) {
            window.AndroidHub.exitApp()
            return true
          }
          return false
      }
    }
    return () => {
      delete window.handleBack
    }
  }, [activeWatch, searchOpen, searchQuery, nav, isTvUi, tvMenuOpen])

  useEffect(() => {
    if (!authResolved || !isTvEnvironment()) return
    window.requestAnimationFrame(() => {
      const active = document.activeElement
      if (!active || active === document.body || active === document.documentElement) {
        focusInitialTvTarget()
      }
    })
  }, [authResolved, isApproved])

  const searchConfig = resolveNavSearchConfig(nav)
  const searchScope = searchConfig.scope
  const searchFormat = searchConfig.format

  useEffect(() => {
    const trimmed = searchQuery.trim()
    if (trimmed.length < 2) {
      setSearchLoading(false)
      setRemoteSearchItems([])
      setRemoteFreeItems([])
      setFreeSearchPage(1)
      setFreeSearchHasMore(false)
      setFreeSearchTotalResults(0)
      setFreeSearchLoadingMore(false)
      setRemoteCatalogItems([])
      setRemoteIptvVod([])
      setRemoteIptvLive([])
      setRemoteLiveChannels([])
      return
    }
    let cancelled = false
    setSearchLoading(true)
    const timer = setTimeout(() => {
      const tasks: Promise<unknown>[] = []
      if (searchScope !== 'live') {
        tasks.push(
          ApiClient.searchCatalog(trimmed)
            .then((catRes) => {
              if (!cancelled && catRes?.ok && Array.isArray(catRes.items)) {
                setRemoteCatalogItems(catRes.items)
              }
            })
            .catch(() => {}),
        )
        if (searchConfig.includeAnimeApi) {
          tasks.push(
            fetch(`/api/v1/anime/search?q=${encodeURIComponent(trimmed)}`)
              .then(async (r) => {
                if (!r.ok) return null
                return (await r.json()) as {
                  ok?: boolean
                  items?: Array<{ id: string; provider: string; type: string; title: string; genre: string; rating: string; duration: string; desc: string; poster: string; banner: string; detailUrl: string; totalEps: number; badge: string }>
                }
              })
              .then((res) => {
                if (cancelled || !res?.ok || !res.items) return
                const mapped: ApiMediaItem[] = res.items.map((it) => ({
                  id: it.id,
                  title: it.title,
                  type: it.genre.toLowerCase().includes('donghua') ? 'Donghua' : 'Anime',
                  category: it.type === 'movie' ? 'movies' : 'anime',
                  format: it.type === 'movie' ? 'movie' : 'series',
                  origin: 'anime',
                  provider: it.provider,
                  detailUrl: it.detailUrl,
                  badge: it.badge,
                  genres: [it.genre.toLowerCase().includes('donghua') ? 'Donghua' : 'Anime', 'Action'],
                  rating: it.rating || 'HD',
                  year: 2025,
                  episodesCount: it.totalEps || 1,
                  duration: it.duration,
                  studio: it.provider === 'ax' ? 'AnimeXin' : it.provider === 'ld' ? 'LuciferDonghua' : it.provider === 'ha' ? 'HiAnime' : 'AnimeHeaven',
                  quality: 'HD',
                  desc: it.desc,
                  poster: it.poster,
                  backdrop: it.banner || it.poster,
                  ambient: 'rgba(88, 108, 148, 0.28)',
                  suggestions: [],
                }))
                setRemoteSearchItems(mapped)
              })
              .catch(() => {}),
          )
        } else {
          setRemoteSearchItems([])
        }
      } else {
        setRemoteCatalogItems([])
        setRemoteSearchItems([])
        setRemoteFreeItems([])
      }

      if (searchConfig.includeFreeStreamsApi) {
        tasks.push(
          ApiClient.searchFreeStreams(trimmed, searchFormat, 1)
            .then((freeRes) => {
              if (!cancelled && freeRes?.ok && Array.isArray(freeRes.items)) {
                setRemoteFreeItems(freeRes.items)
                setFreeSearchPage(freeRes.page ?? 1)
                setFreeSearchHasMore(Boolean(freeRes.hasMore))
                setFreeSearchTotalResults(freeRes.totalResults ?? freeRes.items.length)
              }
            })
            .catch(() => {}),
        )
      } else {
        setRemoteFreeItems([])
        setFreeSearchPage(1)
        setFreeSearchHasMore(false)
        setFreeSearchTotalResults(0)
      }

      if (searchConfig.includeChannels) {
        tasks.push(
          ApiClient.searchLiveChannels(trimmed, 60)
            .then((chRes) => {
              if (!cancelled && chRes?.ok && Array.isArray(chRes.channels)) {
                setRemoteLiveChannels(chRes.channels)
              }
            })
            .catch(() => {}),
        )
      } else {
        setRemoteLiveChannels([])
      }

      if (isLoggedIn && (searchConfig.includeUserIptvVod || searchConfig.includeChannels)) {
        tasks.push(
          ApiClient.searchUserIPTV(trimmed, searchScope, searchFormat)
            .then((iptvRes) => {
              if (cancelled || !iptvRes?.ok) return
              setRemoteIptvVod(!searchConfig.includeUserIptvVod ? [] : deduplicateCatalogItems((iptvRes.vod ?? []).map(mapPrivateItemToMedia)))
              setRemoteIptvLive(!searchConfig.includeChannels ? [] : (iptvRes.live ?? []).map((ch, idx) => mapPrivateChannelToLive(ch, idx)))
            })
            .catch(() => {}),
        )
      } else {
        setRemoteIptvVod([])
        setRemoteIptvLive([])
      }

      void Promise.allSettled(tasks).finally(() => {
        if (!cancelled) setSearchLoading(false)
      })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [searchQuery, isLoggedIn, nav, searchScope, searchFormat])

  const loadMoreFreeSearch = async () => {
    const trimmed = searchQuery.trim()
    if (!trimmed || freeSearchLoadingMore || !freeSearchHasMore) return
    const nextPage = freeSearchPage + 1
    setFreeSearchLoadingMore(true)
    try {
      const freeRes = await ApiClient.searchFreeStreams(trimmed, searchFormat, nextPage)
      if (freeRes?.ok && Array.isArray(freeRes.items)) {
        setRemoteFreeItems((prev) => deduplicateCatalogItems([...prev, ...freeRes.items]))
        setFreeSearchPage(freeRes.page ?? nextPage)
        setFreeSearchHasMore(Boolean(freeRes.hasMore))
        if (freeRes.totalResults) setFreeSearchTotalResults(freeRes.totalResults)
        setSearchLimit((c) => c + freeRes.items.length)
      } else {
        setFreeSearchHasMore(false)
      }
    } catch {
      // Preserve loaded items on transient error
    } finally {
      setFreeSearchLoadingMore(false)
    }
  }

  const togglePinChannel = (id: string) => {
    setPinnedChannelIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      try {
        localStorage.setItem('streamos_pinned_channels_v1', JSON.stringify(next))
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }

  // When Viu/SkyCast Live TV is connected, replace the custom free M3U list everywhere (Home, EPG, Channel Directory).
  const hasPrivateLiveAccount = privateIptvLive.length > 0
  const mergedLiveChannels = dedupeSameChannelVariants(hasPrivateLiveAccount ? privateIptvLive : liveChannels)
  const liveSourceModeLabel = (() => {
    const hasViu = hasPrivateLiveAccount && privateIptvLive.some((ch) => ch.id.startsWith('viu_'))
    const hasIptv = hasPrivateLiveAccount && privateIptvLive.some((ch) => ch.id.startsWith('iptv_'))
    if (hasViu && hasIptv) return 'Viu & IPTV'
    if (hasViu) return 'Viu'
    if (hasIptv) return 'IPTV'
    return 'Free Channels'
  })()

  const effectiveEpgRows: EpgRowDTO[] = (() => {
    if (!hasPrivateLiveAccount) return liveEpgRows
    if (privateIptvEpgRows.length > 0) return privateIptvEpgRows
    return privateIptvLive.slice(0, 25).map((ch) => ({
      channel: ch,
      slots: ch.nowPlaying
        ? [
            {
              id: `${ch.id}-now`,
              title: ch.nowPlaying,
              description: `${ch.name} • Live Broadcast`,
              category: ch.category || 'Entertainment',
              startOffsetMins: 0,
              durationMins: 60,
              progressPct: ch.nowProgressPct ?? 50,
              isLiveNow: true,
              backdrop: ch.logoUrl || '',
              ambient: 'rgba(56, 102, 184, 0.28)',
            },
          ]
        : [],
    }))
  })()

  const resolveItemDesc = (item: TitleItem): string => {
    const raw = (resolvedDescsById[item.id] ?? item.desc ?? '').replace(/\s+/g, ' ').trim()
    return isPlaceholderDescription(raw) ? '' : raw
  }

  const ensureItemDesc = (item?: TitleItem | null) => {
    if (!item || !item.id || !item.title) return
    if (resolveItemDesc(item)) return
    if (descFetchAttemptedRef.current.has(item.id)) return
    descFetchAttemptedRef.current.add(item.id)
    void ApiClient.getEpisodeMetadata({
      mediaId: item.id,
      title: item.title,
      format: item.format,
      origin: item.origin,
      season: 1,
      episode: 1,
    })
      .then((res) => {
        const ep = res?.episode
        if (!res?.ok || !ep) return
        const candidate = (item.format === 'movie' ? ep.episodeOverview || ep.showOverview : ep.showOverview) ?? ''
        const clean = candidate.replace(/\s+/g, ' ').trim()
        if (clean && !isPlaceholderDescription(clean)) {
          setResolvedDescsById((prev) => (prev[item.id] === clean ? prev : { ...prev, [item.id]: clean }))
        }
      })
      .catch(() => {})
  }

  const withResolvedDescriptions = <T extends ApiMediaItem>(items: readonly T[]): T[] => {
    if (Object.keys(resolvedDescsById).length === 0) return [...items]
    return items.map((it) => {
      const ov = resolvedDescsById[it.id]
      if (!ov || !isPlaceholderDescription(it.desc)) return it
      return { ...it, desc: ov }
    })
  }

  // Hydrate and sync per-account onboarding & page visibility preferences after login/approval
  useEffect(() => {
    const onUserPrefsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<UserOnboardingPreferences>).detail
      if (detail) setUserPrefs(detail)
    }
    window.addEventListener(USER_PREFS_EVENT, onUserPrefsChanged)
    return () => window.removeEventListener(USER_PREFS_EVENT, onUserPrefsChanged)
  }, [])

  useEffect(() => {
    if (!currentUser || currentUser.status !== 'approved') {
      setUserPrefs(null)
      setForceSetupOpen(false)
      return
    }
    const local = loadLocalUserPreferences(currentUser.id)
    if (local) {
      setUserPrefs(local)
      setHomeSectionPrefs({ showAnimeOnHome: local.showAnimeOnHome })
      if (local.pinnedChannelIds.length > 0) {
        setPinnedChannelIds((prev) => Array.from(new Set([...local.pinnedChannelIds, ...prev])))
      }
    }
    let cancelled = false
    void ApiClient.getUserPreferences()
      .then((res) => {
        if (cancelled || !res?.ok || !res.preferences) return
        const remote = normalizeUserPreferences({
          ...res.preferences,
          region: res.preferences.region as RegionCode | undefined,
        })
        setUserPrefs(remote)
        saveLocalUserPreferences(remote, currentUser.id)
        setHomeSectionPrefs({ showAnimeOnHome: remote.showAnimeOnHome })
        if (remote.pinnedChannelIds.length > 0) {
          setPinnedChannelIds((prev) => Array.from(new Set([...remote.pinnedChannelIds, ...prev])))
        }
      })
      .catch(() => {
        if (!cancelled && !local) setUserPrefs(defaultUserPreferences())
      })
    return () => {
      cancelled = true
    }
  }, [currentUser?.id, currentUser?.status])

  const persistUserPrefs = async (next: UserOnboardingPreferences) => {
    const uid = currentUser?.id
    const normalized = saveLocalUserPreferences(next, uid)
    setUserPrefs(normalized)
    setHomeSectionPrefs({ showAnimeOnHome: normalized.showAnimeOnHome })
    if (normalized.pinnedChannelIds.length > 0) {
      setPinnedChannelIds((prev) => Array.from(new Set([...normalized.pinnedChannelIds, ...prev])))
    }
    if (
      (nav === 'movies' || nav === 'series' || nav === 'anime' || nav === 'channels' || nav === 'sports') &&
      !normalized.enabledPages.includes(nav)
    ) {
      switchNav('all')
    }
    if (!currentUser || currentUser.status !== 'approved') return
    setSavingPrefs(true)
    try {
      const res = await ApiClient.saveUserPreferences(normalized)
      if (res?.ok && res.preferences) {
        const saved = saveLocalUserPreferences(
          normalizeUserPreferences({
            ...res.preferences,
            region: res.preferences.region as RegionCode | undefined,
          }),
          uid,
        )
        setUserPrefs(saved)
      }
      if (normalized.favoriteTeams.length > 0) {
        void ApiClient.getSportsPreferences()
          .then((sp) => {
            if (sp?.ok && Array.isArray(sp.favoriteTeams)) setFavoriteTeams(sp.favoriteTeams)
          })
          .catch(() => {})
      }
    } catch {
      // Keep local preference state active even if network temporarily fails
    } finally {
      setSavingPrefs(false)
    }
  }

  const realReferenceCatalog = withResolvedDescriptions(mergeCatalogExtras(catalog, traktTrendingItems))
  const resolvedPrivateVod = withResolvedDescriptions(privateIptvVod)
  const effectiveCatalog = deduplicateCatalogItems(mergeCatalogExtras(realReferenceCatalog, resolvedPrivateVod))
  const effectiveWatchPrefs = applyOnboardingToWatchPrefs(watchPrefs, userPrefs, effectiveCatalog)
  const tasteProfile = computeTasteProfile(effectiveCatalog, effectiveWatchPrefs, continueWatching, myList, favorites)
  const enabledPages = userPrefs?.enabledPages ?? ALL_CONFIGURABLE_PAGES
  const prefGenres = userPrefs?.preferredGenres ?? []
  const effectiveRegion = resolveEffectiveRegion(userPrefs)
  const includeLocal = userPrefs?.includeLocalContent !== false
  const showMoviesPage = isConfigurablePageEnabled('movies', enabledPages)
  const showSeriesPage = isConfigurablePageEnabled('series', enabledPages)
  const showAnimePage = isConfigurablePageEnabled('anime', enabledPages)
  const showChannelsPage = isConfigurablePageEnabled('channels', enabledPages)
  const showSportsPage = isConfigurablePageEnabled('sports', enabledPages)
  const hasPrivateVodAccount = resolvedPrivateVod.length > 0
  const homePopularConnected = hasPrivateVodAccount
    ? selectPopularConnectedForHome(realReferenceCatalog, resolvedPrivateVod, tasteProfile)
    : null

  const homeChannels = showChannelsPage
    ? prioritizeViuChannels(selectPinnedHomeChannels(mergedLiveChannels, pinnedChannelIds), pinnedChannelIds)
    : []

  const homeMatchFixtures = showSportsPage
    ? filterAndRankSportsByPreferences(
        matchFixtures,
        (fx) => ({ title: fx.title, competition: fx.competition, homeTeam: fx.homeTeam, awayTeam: fx.awayTeam }),
        userPrefs,
        false,
      )
    : []
  const homeUpcomingFixtures = showSportsPage
    ? filterAndRankSportsByPreferences(
        upcomingFixtures,
        (fx) => ({ title: fx.title, competition: fx.competition, homeTeam: fx.homeTeam, awayTeam: fx.awayTeam }),
        userPrefs,
        false,
      )
    : []
  const activeHomeFixtures = homeMatchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx))
  const homeFootballFeed = showSportsPage
    ? buildHomepageFootballFeed(
        filterAndRankSportsByPreferences(
          matchHighlights,
          (hl) => ({ title: hl.title, league: hl.league }),
          userPrefs,
          false,
        ),
        filterAndRankSportsByPreferences(
          matchReplays,
          (rp) => ({ title: rp.title, league: rp.league }),
          userPrefs,
          false,
        ),
        6,
        8,
      )
    : []
  const indexedFootballFeed = homeFootballFeed.map((e) => ({ ...e, id: `${e.kind}:${e.item.id}` }))
  const homeFootballById = new Map(indexedFootballFeed.map((e) => [e.id, e]))
  const homeOnNowItems = buildHomeOnNowStrip({
    liveFixtures: activeHomeFixtures,
    popularUpcoming: showChannelsPage ? livePopularUpcoming : [],
    epgRows: showChannelsPage ? effectiveEpgRows : [],
    channels: showChannelsPage ? mergedLiveChannels : [],
    maxItems: 8,
  })
  const homeCombinedTvFootballRow = buildBalancedLiveTvAndFootballRow({
    liveFixtures: homeMatchFixtures,
    upcomingFixtures: homeUpcomingFixtures,
    popularUpcoming: showChannelsPage ? livePopularUpcoming : [],
    channels: showChannelsPage ? mergedLiveChannels : [],
    footballReplaysAndHighlights: indexedFootballFeed,
    tasteProfile,
    savedIds: new Set([...myList, ...favorites]),
    maxCards: 14,
  })
  const activeCW = continueWatching.filter((c) => c.progress > 0 && c.progress < 100)

  const q = searchQuery.trim().toLowerCase()
  const normQ = normalizeCatalogTitle(searchQuery)
  const searchableCatalogPool = mergeCatalogExtras(
    effectiveCatalog,
    [
      ...(curatedSpotlight?.items ?? []),
      ...traktLists.flatMap((l) => l.items ?? []),
    ],
  )
  const localSearchResults =
    q && searchScope !== 'live'
      ? searchableCatalogPool.filter(
          (item) =>
            (item.title ?? '').toLowerCase().includes(q) ||
            (normQ.length >= 2 && normalizeCatalogTitle(item.title ?? '').includes(normQ)) ||
            (Array.isArray(item.genres) && item.genres.some((g) => (g ?? '').toLowerCase().includes(q))) ||
            (item.type ?? '').toLowerCase().includes(q) ||
            (item.studio ?? '').toLowerCase().includes(q),
        )
      : []
  const searchResults =
    q && searchScope !== 'live'
      ? deduplicateCatalogItems([
          ...(remoteIptvVod as ApiMediaItem[]),
          ...localSearchResults,
          ...remoteCatalogItems,
          ...remoteSearchItems,
          ...remoteFreeItems,
        ]).filter((item) => matchesNavSearchFilter(item, nav))
      : []

  useEffect(() => {
    if (typeof window === 'undefined' || !searchQuery.trim() || searchScope === 'live') return
    const node = searchSentinelRef.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const obs = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        if (searchResults.length > searchLimit) {
          setSearchLimit((c) => c + 36)
        } else if (freeSearchHasMore && !freeSearchLoadingMore) {
          void loadMoreFreeSearch()
        }
      },
      { rootMargin: '320px 0px' },
    )
    obs.observe(node)
    return () => obs.disconnect()
  }, [searchQuery, searchScope, searchResults.length, searchLimit, freeSearchHasMore, freeSearchLoadingMore])

  const byId = (id: string) => effectiveCatalog.find((item) => item.id === id)
  const balancedCatalog = balanceAnimeProviders(effectiveCatalog, tasteProfile.donghuaAffinity)

  const launchFixtureOrChannel = (fx: MatchFixtureDTO, autoFullscreen = false) => {
    const primaryMatched = fx.matchedChannels?.[0]
    const shouldFullscreen = Boolean(autoFullscreen) && isTvUi
    if (primaryMatched?.streamUrl) {
      openPlayer({
        title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
        subtitle: `${fx.competition} • ${primaryMatched.channelName} • ${fx.statusText}`,
        backdrop: fx.coverUrl || fx.homeLogo || primaryMatched.logoUrl || fx.competitionLogo || '',
        progress: 0,
        timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
        channelId: primaryMatched.channelId,
        league: fx.competition,
        streamUrl: primaryMatched.streamUrl,
        sourceType: (primaryMatched.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
        mirrors: primaryMatched.mirrors?.map((m) => m.streamUrl),
        mirrorLabels: primaryMatched.mirrors?.map((m) => m.label),
        sportsReplayMirrors: (fx.mirrors ?? []).map((m) => ({
          label: m.label,
          url: m.url,
          embedUrl: m.embedUrl,
        })),
        autoFullscreen: shouldFullscreen,
      })
      return
    }
    openPlayer({
      title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
      subtitle: `${fx.competition} • ${fx.statusText}`,
      backdrop: fx.coverUrl || fx.homeLogo || fx.competitionLogo || '',
      progress: 0,
      timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
      league: fx.competition,
      sportsReplayMirrors: (fx.mirrors ?? []).map((m) => ({
        label: m.label,
        url: m.url,
        embedUrl: m.embedUrl,
      })),
      autoFullscreen: shouldFullscreen,
    })
  }

  const liveSearchChannelMatches =
    q && searchConfig.includeChannels
      ? (() => {
          const combinedChannels = [...mergedLiveChannels]
          const seenCh = new Set(combinedChannels.map((c) => c.id))
          for (const ch of [...remoteIptvLive, ...liveChannels, ...remoteLiveChannels]) {
            if (ch?.id && !seenCh.has(ch.id)) {
              seenCh.add(ch.id)
              combinedChannels.push(ch)
            }
          }
          const combinedFixtures = [...matchFixtures, ...upcomingFixtures]
          return findMatchingChannelsForQuery(
            q,
            prioritizeViuChannels(dedupeSameChannelVariants(combinedChannels), pinnedChannelIds),
            effectiveEpgRows,
            combinedFixtures,
          ).slice(0, searchScope === 'live' ? 60 : 30)
        })()
      : []
  const liveSearchChannels = liveSearchChannelMatches.map((m) => ({
    ...m.channel,
    nowPlaying: m.matchReason || m.channel.nowPlaying,
  }))

  const adaptivePinFirst = (tasteProfile.signalStrength ?? 0) >= 6 ? 5 : 2
  const hasTasteHistory = (tasteProfile.signalStrength ?? 0) >= 3
  const trendingFiltered = showAnimePage
    ? prioritizeAndFilterByPreferredGenres(
        effectiveCatalog.filter((item) => item.origin === 'anime'),
        prefGenres,
      )
    : []
  const trendingRaw = hasTasteHistory
    ? rankTitlesByTaste(trendingFiltered, tasteProfile)
    : balanceAnimeProviders(trendingFiltered, tasteProfile.donghuaAffinity)
  const trendingItems = composeBalancedAdaptiveRow(
    rotateWindowSlice(trendingRaw, rotationEpoch, adaptivePinFirst, 3, 36),
    { profile: tasteProfile, preferredGenres: prefGenres, limit: 16 },
  )

  const homeCatalog = effectiveCatalog.filter((item) => !shouldHideFromHomeCatalog(item))
  const homeReferenceCatalog = realReferenceCatalog.filter((item) => !shouldHideFromHomeCatalog(item))

  const fullHomeSeriesPool = showSeriesPage
    ? (selectRealSeriesForView(homeReferenceCatalog, resolvedPrivateVod, hasPrivateVodAccount, tasteProfile).items.filter(
        (item) => !shouldHideFromHomeCatalog(item),
      ) as ApiMediaItem[])
    : []
  const orderedFullSeriesPool = orderByPreferredGenresFirst(fullHomeSeriesPool, prefGenres)
  const homeSeriesSelection = homePopularConnected
    ? { mode: 'connected' as const, items: homePopularConnected.popularSeries }
    : { mode: 'trakt_preview' as const, items: fullHomeSeriesPool }
  const filteredSeriesBase = showSeriesPage
    ? prioritizeAndFilterByPreferredGenres(homeSeriesSelection.items, prefGenres)
    : []
  const filteredSeriesRaw =
    filteredSeriesBase.length >= 12
      ? homeSeriesSelection.mode === 'connected'
        ? filteredSeriesBase
        : rankTitlesByTaste(filteredSeriesBase, tasteProfile)
      : orderedFullSeriesPool
  const seriesItems = composeBalancedAdaptiveRow(
    rotateWindowSlice(filteredSeriesRaw, rotationEpoch, adaptivePinFirst, 3, 40),
    { profile: tasteProfile, preferredGenres: prefGenres, limit: 20 },
  )

  const fullHomeMoviesPool = showMoviesPage
    ? (selectRealMoviesForView(homeReferenceCatalog, resolvedPrivateVod, hasPrivateVodAccount, tasteProfile).items.filter(
        (item) => !shouldHideFromHomeCatalog(item),
      ) as ApiMediaItem[])
    : []
  const orderedFullMoviesPool = orderByPreferredGenresFirst(fullHomeMoviesPool, prefGenres)
  const homeMoviesSelection = homePopularConnected
    ? {
        mode: 'connected' as const,
        items: homePopularConnected.popularMovies.filter((item) => !shouldHideFromHomeCatalog(item)),
      }
    : { mode: 'trakt_preview' as const, items: fullHomeMoviesPool }
  const filteredMoviesBase = showMoviesPage
    ? prioritizeAndFilterByPreferredGenres(homeMoviesSelection.items, prefGenres)
    : []
  const filteredMoviesRaw =
    filteredMoviesBase.length >= 12
      ? homeMoviesSelection.mode === 'connected'
        ? filteredMoviesBase
        : rankTitlesByTaste(filteredMoviesBase, tasteProfile)
      : orderedFullMoviesPool
  const movieItems = composeBalancedAdaptiveRow(
    rotateWindowSlice(filteredMoviesRaw, rotationEpoch, adaptivePinFirst, 3, 40),
    { profile: tasteProfile, preferredGenres: prefGenres, limit: 20 },
  )

  const globalTop5Keys = new Set<string>([
    ...filteredSeriesRaw.slice(0, 5).map((i) => `${i.format || 'series'}:${normalizeCatalogTitle(i.title)}`),
    ...filteredMoviesRaw.slice(0, 5).map((i) => `${i.format || 'movie'}:${normalizeCatalogTitle(i.title)}`),
  ])
  const isUnplayableVerifiedPreview = (item: TitleItem): boolean => {
    const api = item as ApiMediaItem
    if (api.provider !== 'trakt_preview') return false
    if (verifiedUnmatchedTraktIds.has(api.id)) return true
    return hasPrivateVodAccount && traktResolveCompleted
  }

  const homeDedupSeen = new Set<string>()
  const fullHomeNonAnimePool = [...orderedFullMoviesPool, ...orderedFullSeriesPool].filter(
    (it) => it.category !== 'anime' && it.origin !== 'anime',
  )
  const homeNonAnimePool =
    fullHomeNonAnimePool.length > 0
      ? fullHomeNonAnimePool
      : [
          ...(showMoviesPage ? (filteredMoviesRaw as ApiMediaItem[]) : []),
          ...(showSeriesPage ? (filteredSeriesRaw as ApiMediaItem[]) : []),
        ].filter((it) => it.category !== 'anime' && it.origin !== 'anime')

  const africanCandidates = selectRegionalItemsForUser(fullHomeNonAnimePool, {
    region: effectiveRegion,
    includeLocalContent: includeLocal,
    limit: 30,
    excludeKeys: globalTop5Keys,
    profile: tasteProfile,
  })
  const africanPlayable = africanCandidates.filter((i) => !isUnplayableVerifiedPreview(i))
  const africanRaw = africanPlayable.length >= 6 ? africanPlayable : africanCandidates
  const africanItems = rotateWindowSlice(africanRaw, rotationEpoch, adaptivePinFirst, 3, 30).slice(0, 20)

  const netflixCandidates = selectNetflixTopRatedForHome(fullHomeNonAnimePool, 24, tasteProfile)
  const netflixPlayable = netflixCandidates.filter((i) => !isUnplayableVerifiedPreview(i))
  const netflixRaw = netflixPlayable.length >= 6 ? netflixPlayable : netflixCandidates
  const netflixItems = rotateWindowSlice(netflixRaw, rotationEpoch, adaptivePinFirst, 3, 24).slice(0, 20)

  const homeViuSpotlight = selectViuSpotlightRow(fullHomeNonAnimePool, homeDedupSeen, 20)
  const homeNewMovieArrivals = showMoviesPage
    ? selectNewMovieArrivals(orderedFullMoviesPool, homeDedupSeen, 20, tasteProfile)
    : []
  const homeRecentlyAddedMovies = showMoviesPage
    ? selectRecentlyAddedMovies(orderedFullMoviesPool, homeDedupSeen, 20, tasteProfile)
    : []
  const homeRecentEpisodes = showSeriesPage
    ? selectRecentEpisodesSeries(orderedFullSeriesPool, homeDedupSeen, 20, tasteProfile)
    : []
  const homeCriticallyAcclaimed = selectCriticallyAcclaimed(fullHomeNonAnimePool, homeDedupSeen, 20, tasteProfile)
  const homeUniqueAfrican = takeUniqueShelfItems(africanItems as ApiMediaItem[], homeDedupSeen, 20)
  const homeUniqueNetflix = takeUniqueShelfItems(netflixItems as ApiMediaItem[], homeDedupSeen, 20)
  const homeUniqueSeries = showSeriesPage
    ? takeUniqueShelfItems(seriesItems as ApiMediaItem[], homeDedupSeen, 20)
    : []
  const homeUniqueMovies = showMoviesPage
    ? takeUniqueShelfItems(movieItems as ApiMediaItem[], homeDedupSeen, 20)
    : []
  const showAnimeSectionOnHome =
    showAnimePage && (homeSectionPrefs.showAnimeOnHome || (!showMoviesPage && !showSeriesPage))
  const homeUniqueAnime = showAnimeSectionOnHome
    ? takeUniqueShelfItems(trendingItems as ApiMediaItem[], homeDedupSeen, 16)
    : []

  const heroFilterConnected = (items: ApiMediaItem[]) =>
    items.filter(
      (i) => !shouldHideFromHomeCatalog(i) && !(hasPrivateVodAccount && i.provider === 'trakt_preview'),
    )
  const heroPoolSources: ApiMediaItem[][] =
    tasteProfile.preferredOrigin === 'anime' && showAnimePage
      ? [
          rotateWindowSlice(trendingRaw as ApiMediaItem[], rotationEpoch, 2, 2, 24),
          ...(showSeriesPage ? [rotateWindowSlice(filteredSeriesRaw as ApiMediaItem[], rotationEpoch, 1, 2, 24)] : []),
          ...(africanRaw.length > 0 ? [rotateWindowSlice(heroFilterConnected(africanRaw as ApiMediaItem[]), rotationEpoch, 1, 2, 20)] : []),
          ...(netflixRaw.length > 0 ? [rotateWindowSlice(heroFilterConnected(netflixRaw as ApiMediaItem[]), rotationEpoch, 0, 2, 16)] : []),
          ...(showMoviesPage ? [rotateWindowSlice(heroFilterConnected(filteredMoviesRaw as ApiMediaItem[]), rotationEpoch, 1, 2, 24)] : []),
        ]
      : [
          ...(showSeriesPage ? [rotateWindowSlice(filteredSeriesRaw as ApiMediaItem[], rotationEpoch, 2, 2, 24)] : []),
          ...(africanRaw.length > 0 ? [rotateWindowSlice(heroFilterConnected(africanRaw as ApiMediaItem[]), rotationEpoch, 1, 2, 20)] : []),
          ...(netflixRaw.length > 0 ? [rotateWindowSlice(heroFilterConnected(netflixRaw as ApiMediaItem[]), rotationEpoch, 1, 2, 16)] : []),
          ...(showMoviesPage ? [rotateWindowSlice(heroFilterConnected(filteredMoviesRaw as ApiMediaItem[]), rotationEpoch, 1, 2, 24)] : []),
          ...(showAnimeSectionOnHome ? [rotateWindowSlice(trendingRaw as ApiMediaItem[], rotationEpoch, 1, 2, 24)] : []),
          ...((showMoviesPage || showSeriesPage)
            ? [rotateWindowSlice(heroFilterConnected((curatedSpotlight?.items ?? []) as ApiMediaItem[]), rotationEpoch, 0, 2, 20)]
            : []),
        ]
  const homeSpotlightPool = buildRotatingSpotlightPool<ApiMediaItem>(heroPoolSources, 7)
  const enabledHomeFallbackPool =
    homeNonAnimePool.length > 0 ? homeNonAnimePool : showAnimePage ? trendingRaw : balancedCatalog
  const fallbackHero =
    enabledHomeFallbackPool.find((i) => !shouldHideFromHomeCatalog(i)) ?? enabledHomeFallbackPool[0] ?? byId('berserk')
  const savedHeroCandidates = effectiveCatalog.filter((it) => myList.includes(it.id) || favorites.includes(it.id))
  const adaptiveHeroSlides = buildAdaptiveHomeSpotlight({
    baseVodItems: homeSpotlightPool,
    fixtures: homeMatchFixtures,
    upcomingFixtures: homeUpcomingFixtures,
    savedItems: savedHeroCandidates,
    liveChannels: showChannelsPage ? mergedLiveChannels : [],
    epgRows: showChannelsPage ? effectiveEpgRows : [],
  })
  const fallbackSlide: HomeSpotlightSlide[] = fallbackHero
    ? [{ kind: 'vod', id: fallbackHero.id, item: fallbackHero }]
    : []
  const heroSpotlight = useRotatingSpotlight<HomeSpotlightSlide>(
    adaptiveHeroSlides.length > 0 ? adaptiveHeroSlides : fallbackSlide,
    7500,
  )
  const activeHeroSlide = heroSpotlight.activeItem ?? adaptiveHeroSlides[0] ?? fallbackSlide[0]
  const heroItem =
    activeHeroSlide?.kind === 'vod' || activeHeroSlide?.kind === 'mylist_live_tv'
      ? (activeHeroSlide.item as ApiMediaItem)
      : fallbackHero

  const missingHeroAndTopIds = [
    ...(heroItem ? [heroItem] : []),
    ...homeSpotlightPool.slice(0, 7),
    ...seriesItems.slice(0, 6),
    ...movieItems.slice(0, 6),
    ...africanItems.slice(0, 6),
    ...netflixItems.slice(0, 6),
  ]
    .filter((it) => it && !resolveItemDesc(it))
    .slice(0, 12)
  const missingDescSig = missingHeroAndTopIds.map((it) => it.id).join(',')

  useEffect(() => {
    if (!missingDescSig) return
    for (const candidate of missingHeroAndTopIds) {
      ensureItemDesc(candidate)
    }
  }, [missingDescSig])

  const missingLiveShowArt = homeCombinedTvFootballRow
    .filter((card): card is Extract<typeof card, { kind: 'live_show' }> => card.kind === 'live_show')
    .map((card) => {
      const sh = card.item
      const ch = card.channel
      const hasBackdrop = Boolean(sh.backdrop && sh.backdrop !== ch?.logoUrl)
      const hasPoster = Boolean(sh.posterUrl && sh.posterUrl !== ch?.logoUrl)
      const artKey = `${sh.channelId}:${sh.title.trim().toLowerCase()}`
      return { sh, artKey, needs: !hasBackdrop && !hasPoster && !resolvedShowArtByKey[artKey] }
    })
    .filter((x) => x.needs)
    .slice(0, 10)
  const missingLiveShowArtSig = missingLiveShowArt.map((x) => x.artKey).join('|')

  useEffect(() => {
    if (!missingLiveShowArtSig) return
    for (const entry of missingLiveShowArt) {
      if (showArtFetchedRef.current.has(entry.artKey)) continue
      showArtFetchedRef.current.add(entry.artKey)
      void ApiClient.getLiveProgramMeta(entry.sh.title, entry.sh.category || '')
        .then((res) => {
          if (!res?.ok || (!res.backdropUrl && !res.posterUrl)) return
          setResolvedShowArtByKey((prev) => ({
            ...prev,
            [entry.artKey]: {
              posterUrl: res.posterUrl,
              backdropUrl: res.backdropUrl || res.posterUrl,
            },
          }))
        })
        .catch(() => {})
    }
  }, [missingLiveShowArtSig])
  const heroBadgeLabel = !heroItem
    ? 'FEATURED'
    : isItemComingSoon(heroItem)
      ? 'COMING SOON'
      : isAfricanSpotlightItem(heroItem)
      ? 'POPULAR LOCALLY'
      : homePopularConnected && (heroItem.provider === 'iptv' || heroItem.id.startsWith('iptv_') || heroItem.id.startsWith('viu_'))
        ? 'POPULAR ON VIU / SKYCAST'
        : heroItem.priorityTags?.includes('popular_today')
          ? 'POPULAR TODAY'
          : heroItem.priorityTags?.includes('latest_release')
            ? 'LATEST RELEASE'
            : heroItem.format === 'movie'
              ? 'FEATURED FILM'
              : heroItem.origin === 'anime'
                ? 'FEATURED ANIME'
                : 'FEATURED SERIES'

  const fullGenreSourcePool = deduplicateCatalogItems([
    ...fullHomeMoviesPool,
    ...fullHomeSeriesPool,
    ...(showAnimePage ? effectiveCatalog.filter((it) => it.origin === 'anime') : []),
    ...homeReferenceCatalog.filter((it) =>
      it.origin === 'anime' ? showAnimePage : it.format === 'movie' ? showMoviesPage : showSeriesPage,
    ),
  ])
  const genreBuckets = buildHomeExploreGenreBuckets({
    items: fullGenreSourcePool,
    preferredGenres: prefGenres,
    includeLocal,
    effectiveRegion,
    showAnime: showAnimePage,
    rotationEpoch,
    limit: 20,
    isLocalItem: (it) => isItemLocalForRegion(it, effectiveRegion),
  })
  const safeGenreIdx = genreBuckets.length > 0 ? activeGenreIdx % genreBuckets.length : 0
  const currentGenre = genreBuckets[safeGenreIdx]

  useEffect(() => {
    if (typeof window === 'undefined' || !window.AndroidHub?.syncWatchNextMyList) return
    const items = myList
      .slice(0, 12)
      .map((id) => effectiveCatalog.find((it) => it.id === id))
      .filter((it): it is ApiMediaItem => Boolean(it && (it.backdrop || it.poster)))
      .map((it) => {
        const rawImg = sanitizeImageUrl(it.backdrop || it.poster)
        const absImg = rawImg.startsWith('/') ? `${window.location.origin}${rawImg}` : rawImg
        return {
          id: it.id,
          kind: it.format === 'movie' ? 'movie' : 'series',
          title: it.title,
          subtitle: Array.isArray(it.genres) ? it.genres.slice(0, 3).join(' • ') : '',
          description: buildHeroDescription(it, 180),
          rating: it.rating || 'MY LIST',
          imageUrl: absImg,
          deepLinkPath: buildTitleDetailUrl(it, true),
          year: it.year || 0,
        }
      })
    try {
      window.AndroidHub.syncWatchNextMyList(JSON.stringify(items))
    } catch {
      // Ignore AndroidHub sync failure
    }
  }, [myList, effectiveCatalog])

  useEffect(() => {
    const pending = pendingLauncherLinkRef.current
    if (!pending) return

    const consume = () => {
      pendingLauncherLinkRef.current = null
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname)
      }
    }

    if (pending.nav === 'livetv') {
      const ch = findDeepLinkChannel(pending, [...mergedLiveChannels, ...liveChannels])
      if (!ch || !ch.streamUrl) return
      consume()
      openPlayer({
        title: pending.title || ch.nowPlaying || ch.name,
        subtitle: ch.name,
        backdrop: ch.nowIcon || ch.logoUrl || '',
        progress: 0,
        timeText: 'LIVE',
        channelId: ch.id,
        streamUrl: ch.streamUrl,
        sourceType: ch.sourceType,
        mirrors: ch.mirrors?.map((m) => m.streamUrl).filter(Boolean),
        mirrorLabels: ch.mirrors?.map((m) => m.label).filter(Boolean),
        autoFullscreen: true,
      })
      return
    }

    if (pending.nav === 'sports') {
      const fx = findDeepLinkFixture(pending, [...matchFixtures, ...upcomingFixtures])
      if (fx) {
        const matchedCh = fx.matchedChannels?.[0]
        if (matchedCh?.streamUrl) {
          consume()
          openPlayer({
            title: fx.title,
            subtitle: `${fx.competition} • ${matchedCh.channelName}`,
            backdrop: fx.coverUrl || matchedCh.logoUrl || '',
            progress: 0,
            timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
            channelId: matchedCh.channelId,
            league: fx.competition,
            streamUrl: matchedCh.streamUrl,
            sourceType:
              matchedCh.sourceType === 'iframe' ||
              matchedCh.sourceType === 'hls' ||
              matchedCh.sourceType === 'direct_url' ||
              matchedCh.sourceType === 'video'
                ? matchedCh.sourceType
                : undefined,
            autoFullscreen: true,
          })
          return
        }
        if (fx.mirrors && fx.mirrors.length > 0) {
          consume()
          openPlayer({
            title: fx.title,
            subtitle: `${fx.competition} • ${fx.statusText}`,
            backdrop: fx.coverUrl || fx.homeLogo || fx.competitionLogo || '',
            progress: 0,
            timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
            league: fx.competition,
            sportsReplayMirrors: fx.mirrors.map((m) => ({
              label: m.label,
              url: m.url,
              embedUrl: m.embedUrl,
            })),
            autoFullscreen: true,
          })
          return
        }
      }
      const rp = findDeepLinkReplay(pending, matchReplays)
      if (rp) {
        consume()
        openPlayer({
          title: rp.title,
          subtitle: `${rp.league} • Full Match Replay`,
          backdrop: rp.coverUrl || rp.homeLogo || rp.competitionLogo || '',
          progress: 0,
          timeText: rp.dateLabel || 'REPLAY',
          league: rp.league,
          sportsReplayMirrors: (rp.mirrors ?? []).map((m) => ({
            label: m.label,
            url: m.url,
            embedUrl: m.embedUrl,
          })),
          autoFullscreen: true,
        })
        return
      }
      const hl = findDeepLinkHighlight(pending, matchHighlights)
      if (hl) {
        consume()
        openPlayer({
          title: hl.title,
          subtitle: `${hl.league || hl.channel || 'Football'} • Highlights`,
          backdrop: hl.thumbnail || hl.homeLogo || hl.competitionLogo || '',
          progress: 0,
          timeText: hl.dateLabel || 'HIGHLIGHTS',
          league: hl.league,
          sportsHighlightVideoId: hl.videoId,
          sportsHighlightFallbackUrl: hl.watchUrl || hl.embedUrl,
          autoFullscreen: true,
        })
      }
    }
  }, [mergedLiveChannels, liveChannels, matchFixtures, upcomingFixtures, matchReplays, matchHighlights])

  const favoriteItems = effectiveCatalog.filter((item) => favorites.includes(item.id))

  const toggleMyList = (id: string) => {
    if (togglingMyListIdsRef.current.has(id)) return
    const wasInList = myListIdsRef.current.includes(id)
    setMyList((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    if (wasInList && typeof window !== 'undefined' && window.AndroidHub?.removeWatchNextItem) {
      try {
        window.AndroidHub.removeWatchNextItem(id)
      } catch {
        // Ignore AndroidHub failure
      }
    }
    if (currentUser && currentUser.status !== 'rejected') {
      togglingMyListIdsRef.current.add(id)
      void ApiClient.toggleList(id, 'mylist')
        .then((res) => {
          if (Array.isArray(res.myList)) {
            setMyList(res.myList)
          } else if (typeof res.added === 'boolean') {
            setMyList((prev) => {
              const has = prev.includes(id)
              if (res.added && !has) return [id, ...prev]
              if (!res.added && has) return prev.filter((x) => x !== id)
              return prev
            })
          }
        })
        .catch((err) => {
          console.error('[MyList] toggle failed:', err)
          setMyList((prev) => {
            const has = prev.includes(id)
            if (wasInList && !has) return [id, ...prev]
            if (!wasInList && has) return prev.filter((x) => x !== id)
            return prev
          })
        })
        .finally(() => {
          togglingMyListIdsRef.current.delete(id)
        })
    }
  }

  const toggleFavorite = (id: string) => {
    if (togglingFavoriteIdsRef.current.has(id)) return
    const wasFavorited = favoriteIdsRef.current.includes(id)
    setFavorites((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    if (currentUser && currentUser.status !== 'rejected') {
      togglingFavoriteIdsRef.current.add(id)
      void ApiClient.toggleList(id, 'favorite')
        .then((res) => {
          if (Array.isArray(res.favorites)) {
            setFavorites(res.favorites)
          } else if (typeof res.added === 'boolean') {
            setFavorites((prev) => {
              const has = prev.includes(id)
              if (res.added && !has) return [id, ...prev]
              if (!res.added && has) return prev.filter((x) => x !== id)
              return prev
            })
          }
        })
        .catch((err) => {
          console.error('[Favorites] toggle failed:', err)
          setFavorites((prev) => {
            const has = prev.includes(id)
            if (wasFavorited && !has) return [id, ...prev]
            if (!wasFavorited && has) return prev.filter((x) => x !== id)
            return prev
          })
        })
        .finally(() => {
          togglingFavoriteIdsRef.current.delete(id)
        })
    }
  }

  const openOrResolveTraktPreview = async (item: TitleItem, autoplay = true) => {
    const launchId = (id: string, useFreeUrl = false) => {
      setWatchPrefs((prev) => {
        const next = recordTitleWatch(prev, item)
        saveWatchPrefs(next)
        return next
      })
      if (typeof window !== 'undefined') {
        window.location.href = useFreeUrl
          ? buildTitleDetailUrl(item as ApiMediaItem, autoplay)
          : `/title/${id}${autoplay ? '?autoplay=1' : ''}`
      }
    }
    if (!isLoggedIn || !hasPrivateVodAccount) {
      launchId(item.id, true)
      return
    }
    const localHit = findBestPlayableSearchMatch(
      item.title,
      item.format,
      resolvedPrivateVod.map((v) => ({ id: v.id, name: v.title, format: v.format })),
    )
    if (localHit) {
      launchId(localHit.id)
      return
    }
    const opKey = item.id || item.title
    if (resolvingPreviewRef.current.has(opKey)) return
    resolvingPreviewRef.current.add(opKey)
    try {
      const searchTerm = cleanDisplayTitle(item.title) || item.title
      let res = await ApiClient.searchUserIPTV(searchTerm, 'vod', item.format).catch(() => ({ ok: false, live: [], vod: [] as PrivateIPTVItemDTO[] }))
      let matched = findBestPlayableSearchMatch(item.title, item.format, res.vod ?? [])
      if (!matched && searchTerm.toLowerCase().startsWith('the ') && searchTerm.length > 5) {
        const trimmedTerm = searchTerm.slice(4).trim()
        res = await ApiClient.searchUserIPTV(trimmedTerm, 'vod').catch(() => ({ ok: false, live: [], vod: [] as PrivateIPTVItemDTO[] }))
        matched = findBestPlayableSearchMatch(item.title, item.format, res.vod ?? [])
      } else if (!matched && (res.vod?.length ?? 0) === 0 && item.format) {
        res = await ApiClient.searchUserIPTV(searchTerm, 'vod').catch(() => ({ ok: false, live: [], vod: [] as PrivateIPTVItemDTO[] }))
        matched = findBestPlayableSearchMatch(item.title, item.format, res.vod ?? [])
      }
      if (matched) {
        launchId(matched.id)
        return
      }
      // Always fall back to opening the title via Free CineHD instead of blocking playback
      launchId(item.id, true)
    } finally {
      resolvingPreviewRef.current.delete(opKey)
    }
  }

  const openPlayer = (data: PlayerLaunchPayload, item?: TitleItem) => {
    const mediaId = item?.id ?? data.mediaItemId
    const apiItemHint = (item ?? (mediaId ? byId(mediaId) : undefined)) as ApiMediaItem | undefined
    if (apiItemHint?.provider === 'trakt_preview') {
      void openOrResolveTraktPreview(item ?? apiItemHint, true)
      return
    }
    const isPrivateIPTV =
      apiItemHint?.provider === 'iptv' ||
      Boolean(data.streamUrl?.startsWith('/api/v1/user/iptv/')) ||
      Boolean(data.streamUrl?.startsWith('/api/v1/user/viu/')) ||
      Boolean(data.streamUrl?.startsWith('/api/v1/user/xtream/series/'))
    if (!data.channelId && !isPrivateIPTV && mediaId && typeof window !== 'undefined') {
      setWatchPrefs((prev) => {
        const next = item ? recordTitleWatch(prev, item) : prev
        saveWatchPrefs(next)
        return next
      })
      window.location.href = `/title/${mediaId}?autoplay=1`
      return
    }
    const targetId = item?.id ?? data.mediaItemId
    const apiItem = (item ?? (data.mediaItemId ? byId(data.mediaItemId) : undefined)) as ApiMediaItem | undefined
    const primarySource = apiItem?.sources?.[0]
    const allSources = apiItem?.sources ?? []
    const itemMirrors = allSources.map((s) => s.url).filter(Boolean)
    const itemMirrorLabels = allSources.map((s) => s.label).filter(Boolean)
    const localRec = targetId ? getLocalShowRecord(targetId) : null
    const resumeEpNum = localRec?.lastEpisode ?? primarySource?.episode ?? 1
    const resumeSeconds =
      !data.channelId && targetId
        ? getSavedEpisodeResumeSeconds(targetId, localRec?.lastSeason ?? 1, resumeEpNum)
        : 0
    let finalStreamUrl = data.streamUrl ?? primarySource?.url
    let finalMirrors = data.mirrors ?? (itemMirrors.length > 0 ? itemMirrors : undefined)
    let finalMirrorLabels = data.mirrorLabels ?? (itemMirrorLabels.length > 0 ? itemMirrorLabels : undefined)
    if (data.channelId && finalMirrors && finalMirrors.length > 1) {
      const ordered = orderMirrorsForQualityPreference(
        finalMirrors.map((u, idx) => ({ url: u, label: finalMirrorLabels?.[idx] ?? '' })),
        loadPreferredStreamQuality(),
        getNavigatorDownlinkMbps(),
      )
      if (ordered.length > 0) {
        finalMirrors = ordered.map((m) => m.url)
        finalMirrorLabels = ordered.map((m) => m.label)
        finalStreamUrl = ordered[0].url
      }
    }
    const enriched: ActivePlayerPayload = {
      ...data,
      mediaItemId: targetId,
      mediaItem: apiItem,
      activeSeasonNum: localRec?.lastSeason ?? 1,
      activeEpNum: resumeEpNum,
      resumeSeconds,
      streamUrl: finalStreamUrl,
      sourceType: data.sourceType ?? primarySource?.sourceType,
      mirrors: finalMirrors,
      mirrorLabels: finalMirrorLabels,
    }
    setWatchPrefs((prev) => {
      let next = prev
      if (item) next = recordTitleWatch(next, item)
      if (data.channelId) next = recordChannelWatch(next, data.channelId)
      if (data.league) next = recordLeagueWatch(next, data.league)
      saveWatchPrefs(next)
      return next
    })
    if (!enriched.channelId && enriched.mediaItemId) {
      saveLocalEpisodeProgress({
        mediaItemId: enriched.mediaItemId,
        title: enriched.title,
        season: localRec?.lastSeason ?? 1,
        episode: resumeEpNum,
        progressSeconds: 0,
        progressPct: Math.max(5, enriched.progress || 5),
        action: 'start',
      })
    }
    if (currentUser && currentUser.status !== 'rejected') {
      void ApiClient.recordProgress({
        mediaItemId: enriched.mediaItemId,
        channelId: enriched.channelId,
        progressPct: Math.max(15, enriched.progress || 15),
      }).catch(() => {})
    }
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      lastFocusedBeforeWatchRef.current = document.activeElement
    }
    setActiveWatch((prev) => {
      stopAllActivePlayback()
      void prev
      return enriched
    })
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: tvScrollBehavior() })
      if (isTvEnvironment()) {
        window.requestAnimationFrame(() => {
          const active = document.activeElement
          if (!active || active === document.body || active === document.documentElement) {
            focusInitialTvTarget()
          }
        })
      }
    }
  }

  const switchNav = (nextNav: NavTab) => {
    stopAllActivePlayback()
    clearExitConfirm()
    setTvMenuOpen(false)
    setActiveWatch(null)
    setSearchOpen(false)
    setSearchQuery('')
    const currentNav = navRef.current
    if (nextNav === 'mylist' && !isLoggedIn) {
      if (currentNav !== 'account' && navHistoryRef.current.at(-1) !== currentNav) {
        navHistoryRef.current = [...navHistoryRef.current.slice(-19), currentNav]
      }
      setPostLoginPath('/my-list')
      setLoginPrompt('Sign in to view and manage My List.')
      setNav('account')
      if (typeof window !== 'undefined') {
        window.history.pushState({ nav: 'account' }, '', '/account?next=%2Fmy-list')
        window.scrollTo({ top: 0, behavior: tvScrollBehavior() })
      }
      return
    }
    if (nextNav === currentNav) {
      if (nextNav === 'mylist' && isLoggedIn) {
        void refreshUserLists()
      }
      return
    }
    if (navHistoryRef.current.at(-1) !== currentNav) {
      navHistoryRef.current = [...navHistoryRef.current.slice(-19), currentNav]
    }
    setNav(nextNav)
    if (nextNav === 'mylist' && isLoggedIn) {
      void refreshUserLists()
    }
    if (typeof window !== 'undefined') {
      const targetPath = NAV_PATHS[nextNav]
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ nav: nextNav }, '', targetPath)
      }
      if (isTvEnvironment()) {
        void ensureTvTabDataWarm(nextNav, false)
      }
      window.scrollTo({ top: 0, behavior: tvScrollBehavior() })
      if (isTvEnvironment()) {
        window.requestAnimationFrame(() => {
          focusInitialTvTarget()
        })
      }
    }
  }

  const renderPosterCard = (
    item: TitleItem,
    opts: {
      frameClass: string
      cardStyle?: 'normal' | 'netflix-expand' | 'wide'
      showHeart?: boolean
      isSpotlight?: boolean
      showSeriesOverlay?: boolean
      onHighlight?: () => void
    },
  ) => {
    const isNetflixExpand = opts.cardStyle === 'netflix-expand'
    const isWide = opts.showSeriesOverlay || opts.cardStyle === 'wide'
    const detailText = item.episodesCount > 1 ? `${item.episodesCount} Episodes` : item.duration || item.type
    const cardDesc = resolveItemDesc(item)
    const genrePrimary = (item.genres ?? [])[0] ?? item.type
    const compactWideFallback =
      item.format === 'series' && (item.seasonsCount ?? 0) > 0
        ? `${genrePrimary} • ${item.seasonsCount} Season${(item.seasonsCount ?? 1) > 1 ? 's' : ''}`
        : [genrePrimary, item.year > 1900 ? String(item.year) : ''].filter(Boolean).join(' • ')
    const wideSummary = formatCardSummary({ desc: cardDesc, fallbackMeta: compactWideFallback, maxChars: 92 })
    const portraitSummary = formatCardSummary({ desc: cardDesc, maxChars: 96 })
    const isTraktPreview = (item as ApiMediaItem).provider === 'trakt_preview'
    const shouldResolvePrivate = isTraktPreview && hasPrivateVodAccount
    const detailHref = isTraktPreview || (item as ApiMediaItem).provider === 'cinehd'
      ? buildTitleDetailUrl(item as ApiMediaItem)
      : `/title/${item.id}`
    const artSrc = isNetflixExpand || isWide ? item.backdrop || item.poster : item.poster
    const frameCls = isNetflixExpand ? 'series-wide-frame' : opts.frameClass
    return (
      <a
        key={item.id}
        href={shouldResolvePrivate ? '#' : detailHref}
        tabIndex={0}
        class={`poster-card interactive-card${opts.isSpotlight ? ' spotlight' : ''}${isWide ? ' series-wide-card' : ''}${isNetflixExpand ? ' netflix-expand-card' : ''}`}
        onClick={
          shouldResolvePrivate
            ? (e) => {
                e.preventDefault()
                void openOrResolveTraktPreview(item, true)
              }
            : undefined
        }
        onMouseEnter={() => {
          setAmbient(item.ambient)
          ensureItemDesc(item)
          opts.onHighlight?.()
        }}
        onMouseLeave={() => setAmbient(DEFAULT_AMBIENT)}
        onFocus={() => {
          if (isTvUi) {
            if (typeof window !== 'undefined') {
              if (focusArtPreloadTimerRef.current !== null) {
                window.clearTimeout(focusArtPreloadTimerRef.current)
              }
              const targetArt = item.backdrop || item.poster
              if (targetArt) {
                focusArtPreloadTimerRef.current = window.setTimeout(() => {
                  focusArtPreloadTimerRef.current = null
                  preloadTvArtwork([sanitizeImageUrl(targetArt)], 1)
                }, 300)
              }
            }
            return
          }
          setAmbient(item.ambient)
          ensureItemDesc(item)
        }}
        onBlur={() => {
          if (isTvUi) return
          setAmbient(DEFAULT_AMBIENT)
        }}
      >
        <div class={`card-frame ${frameCls}`}>
          {artSrc && (
            <img
              src={sanitizeImageUrl(artSrc)}
              alt={item.title}
              loading="lazy"
              decoding="async"
              onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
              onError={(e: Event) => {
                ;(e.currentTarget as HTMLImageElement).style.display = 'none'
              }}
            />
          )}
          {isItemComingSoon(item) ? (
            <span class="poster-badge coming-soon">COMING SOON</span>
          ) : opts.showHeart ? (
            <span class="heart-badge">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="#fff">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
              </svg>
            </span>
          ) : item.badge ? (
            <span class={`poster-badge${item.badgeType === 'new' ? ' new' : ''}`}>{item.badge}</span>
          ) : null}

          {isNetflixExpand ? (
            <div class="netflix-expand-overlay">
              <div class="netflix-expand-rest">
                <div class="netflix-expand-title">{item.title}</div>
                {wideSummary && <div class="netflix-expand-sub">{wideSummary}</div>}
              </div>
              <div class="netflix-expand-details">
                <div class="netflix-expand-actions">
                  <span class="nf-mini-pill play">▶ Watch</span>
                  <span class="nf-mini-pill">{item.rating || item.year}</span>
                  <span class="nf-mini-pill">{detailText}</span>
                </div>
              </div>
            </div>
          ) : isWide ? (
            <div class="series-wide-overlay">
              <div class="series-wide-title">{item.title}</div>
              {wideSummary && <div class="series-wide-desc">{wideSummary}</div>}
            </div>
          ) : (
            <>
              <div class="poster-cover-title-bar">
                <span class="poster-cover-title">{item.title}</span>
              </div>
              <div class="hover-overlay">
                <div class="hover-overlay-meta">
                  {item.year} • {item.rating}
                </div>
                <div class="hover-overlay-sub">
                  {(item.genres ?? []).join(' • ')} • {detailText}
                </div>
              </div>
            </>
          )}
        </div>
        {!isWide && !isNetflixExpand && portraitSummary && (
          <div class="poster-desc">{portraitSummary}</div>
        )}
      </a>
    )
  }

  if (!isApproved) {
    return (
      <main class="view-container login-gate-main">
        {!authResolved ? (
          <div class="auth-shell">
            <section class="account-panel auth-card">
              <div class="eyebrow-tag">STREAMOS</div>
              <p class="auth-subtitle">Verifying session…</p>
            </section>
          </div>
        ) : !currentUser ? (
          <AccountView
            user={null}
            supabaseEnabled={supabaseEnabled}
            supabaseUrl={supabaseUrl}
            traktEnabled={traktEnabled}
            traktOAuthEnabled={traktOAuthEnabled}
            catalog={effectiveCatalog}
            topGenres={recTopGenres.length > 0 ? recTopGenres : tasteProfile.topGenres}
            loginPrompt={loginPrompt}
            onAuthChange={(u) => {
              void syncUserState(u).then(() => {
                if (u?.status === 'approved') void refreshBackendCatalog()
              })
            }}
            onTraktConfigChange={() => void refreshAuthConfig()}
            onCatalogRefresh={() => Promise.all([refreshBackendCatalog(), refreshPrivateIPTV()]).then(() => {})}
          />
        ) : (
          <div class="auth-shell">
            <section class="account-panel auth-card">
              <div class="auth-card-head">
                <div class="eyebrow-tag">
                  {currentUser.status === 'rejected' ? 'ACCESS RESTRICTED' : 'WAITLIST • APPROVAL REQUIRED'}
                </div>
                <h1 class="auth-title">
                  {currentUser.status === 'rejected' ? 'Account Not Approved' : 'You’re on the Waitlist'}
                </h1>
                <p class="auth-subtitle">
                  {currentUser.status === 'rejected'
                    ? `Your account (${currentUser.email}) does not currently have access to StreamOS. Please check your email or contact the administrator.`
                    : `Your account (${currentUser.email}) is currently on the waitlist awaiting approval. Please check your email for further instructions once your access is activated.`}
                </p>
              </div>
              <div class="auth-social-grid">
                <button
                  type="button"
                  class="btn-primary auth-social-btn"
                  onClick={() => void refreshAuthConfig()}
                >
                  Refresh Status
                </button>
                <button
                  type="button"
                  class="btn-secondary auth-social-btn"
                  onClick={() =>
                    void ApiClient.logout()
                      .catch(() => {})
                      .finally(() => {
                        void syncUserState(null)
                      })
                  }
                >
                  Sign Out
                </button>
              </div>
            </section>
          </div>
        )}
      </main>
    )
  }

  const hideTopbarForTvPlayer = Boolean(activeWatch && (inAndroidHub || isTvUi))
  const allNavTabs = [
    ['all', 'Home'],
    ['channels', 'Live TV'],
    ['sports', 'Sports'],
    ['anime', 'Anime'],
    ['series', 'Series'],
    ['movies', 'Movies'],
    ...(isLoggedIn ? ([['mylist', 'My List']] as const) : []),
  ] as const
  const navTabs = filterVisibleNavTabs(allNavTabs, enabledPages)

  const renderTvRailIcon = (kind: string) => {
    switch (kind) {
      case 'search':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
        )
      case 'all':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
          </svg>
        )
      case 'channels':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="20" height="14" x="2" y="7" rx="2" />
            <polyline points="17 2 12 7 7 2" />
          </svg>
        )
      case 'sports':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 3a14 14 0 0 0 0 18M3 12h18" />
          </svg>
        )
      case 'anime':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
        )
      case 'series':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="18" height="14" x="3" y="6" rx="2" />
            <path d="M7 2h10" />
          </svg>
        )
      case 'movies':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect width="18" height="18" x="3" y="3" rx="2" />
            <path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4" />
          </svg>
        )
      case 'mylist':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
          </svg>
        )
      case 'yt':
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="5 3 19 12 5 21 5 3" />
          </svg>
        )
      default:
        return (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="8" r="4" />
            <path d="M20 21a8 8 0 0 0-16 0" />
          </svg>
        )
    }
  }

  return (
    <>
      {isTvUi && !activeWatch && (
        <>
          <div
            class={`tv-side-rail-backdrop${tvMenuOpen ? ' is-open' : ''}`}
            aria-hidden="true"
            onClick={() => closeTvMenu(true)}
          />
          <nav
            ref={tvRailRef}
            class={`tv-side-rail${tvMenuOpen ? ' is-open' : ''}`}
            role={tvMenuOpen ? 'dialog' : undefined}
            aria-modal={tvMenuOpen ? 'true' : undefined}
            aria-hidden={!tvMenuOpen ? 'true' : undefined}
            aria-label="TV navigation"
            onKeyDown={(ev: KeyboardEvent) => {
              if (
                exitConfirmPendingRef.current &&
                (ev.key === 'ArrowUp' || ev.key === 'ArrowDown' || ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')
              ) {
                clearExitConfirm()
              }
            }}
          >
            <button
              type="button"
              class={`tv-rail-item${searchOpen ? ' active' : ''}`}
              aria-label="Search"
              onClick={() => {
                const nextOpen = !searchOpen
                clearExitConfirm()
                setTvMenuOpen(false)
                if (!nextOpen) setSearchQuery('')
                setSearchOpen(nextOpen)
                if (nextOpen) {
                  window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
                }
              }}
            >
              <span class="tv-rail-icon">{renderTvRailIcon('search')}</span>
              <span class="tv-rail-label">Search</span>
            </button>
            {navTabs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                class={`tv-rail-item${nav === key ? ' active' : ''}`}
                aria-label={label}
                aria-current={nav === key ? 'page' : undefined}
                onClick={() => switchNav(key)}
              >
                <span class="tv-rail-icon">{renderTvRailIcon(key)}</span>
                <span class="tv-rail-label">{label}</span>
              </button>
            ))}
            {inAndroidHub && (
              <button
                type="button"
                class="tv-rail-item"
                aria-label="Switch to YouTube"
                onClick={() => switchToYouTubeTvApp()}
              >
                <span class="tv-rail-icon">{renderTvRailIcon('yt')}</span>
                <span class="tv-rail-label">YouTube</span>
              </button>
            )}
            <button
              type="button"
              class={`tv-rail-item tv-rail-account${nav === 'account' ? ' active' : ''}`}
              aria-label={currentUser ? currentUser.displayName || 'Account' : 'Sign In'}
              onClick={() => switchNav('account')}
            >
              <span class="tv-rail-icon">
                {renderTvRailIcon('account')}
                {providerAlerts.length > 0 && !providerAlertDismissed && (
                  <span class="account-notif-bubble tv-rail-alert-dot" aria-label={`${providerAlerts.length} provider connection alert`}>
                    {providerAlerts.length}
                  </span>
                )}
              </span>
              <span class="tv-rail-label">
                {currentUser ? (currentUser.displayName || currentUser.email.split('@')[0]) : 'Sign In'}
              </span>
            </button>
            <div class="tv-rail-hint">
              {nav === 'all' && navHistoryRef.current.length === 0 ? '→ Hide • Back Exit' : '→ Hide • Back Return'}
            </div>
          </nav>
          {searchOpen && (
            <div class="tv-floating-search">
              <input
                ref={searchInputRef}
                type="search"
                class="search-input"
                placeholder={searchConfig.placeholder}
                value={searchQuery}
                onInput={(e) => {
                  setSearchLimit(30)
                  setSearchQuery((e.target as HTMLInputElement).value)
                }}
                onBlur={handleSearchInputBlur}
              />
            </div>
          )}
          {exitToastVisible && (
            <div class="tv-exit-toast" role="status" aria-live="polite">
              Press Back again to exit
            </div>
          )}
        </>
      )}

      {!isTvUi && !hideTopbarForTvPlayer && (
      <header
        class={`topbar${topbarVisible ? '' : ' is-scroll-hidden'}`}
        onFocusCapture={() => setTopbarVisible(true)}
      >
        <nav class="nav-group" aria-label="Primary navigation">
          <div ref={searchMorphRef} class={`search-morph${searchOpen ? ' is-open' : ''}`}>
            <button
              type="button"
              class="search-morph-btn"
              aria-label={searchOpen ? 'Close search' : 'Search titles'}
              aria-expanded={searchOpen}
              onClick={() => {
                if (searchOpen) {
                  setSearchQuery('')
                  setSearchOpen(false)
                } else {
                  setSearchOpen(true)
                }
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
            </button>
            <input
              ref={searchInputRef}
              type="search"
              tabIndex={searchOpen ? 0 : -1}
              aria-hidden={!searchOpen}
              class="search-morph-input"
              placeholder={searchConfig.placeholder}
              value={searchQuery}
              onInput={(e) => {
                setSearchLimit(30)
                setSearchQuery((e.target as HTMLInputElement).value)
              }}
              onBlur={handleSearchInputBlur}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setSearchQuery('')
                  setSearchOpen(false)
                }
              }}
            />
          </div>

          <div class="nav-pills" role="tablist">
            {navTabs.map(([key, label]) => (
              <a
                key={key}
                href={NAV_PATHS[key]}
                class={`nav-pill${nav === key ? ' active' : ''}`}
                role="tab"
                aria-selected={nav === key}
                onMouseEnter={() => prefetchRoute(NAV_PATHS[key])}
                onFocus={() => prefetchRoute(NAV_PATHS[key])}
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault()
                    switchNav(key)
                  }
                }}
              >
                {label}
              </a>
            ))}
            {inAndroidHub && (
              <button
                type="button"
                class="nav-pill yt-switch-pill"
                aria-label="Switch to YouTube"
                onClick={() => {
                  switchToYouTubeTvApp()
                }}
              >
                <span class="yt-switch-icon" aria-hidden="true">⇄</span>
                <span>YT</span>
              </button>
            )}
          </div>
        </nav>

        <div class="status-right">
          <a
            href={NAV_PATHS.account}
            class={`nav-pill account-nav-pill${nav === 'account' ? ' active' : ''}`}
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                e.preventDefault()
                switchNav('account')
              }
            }}
          >
            {currentUser ? (currentUser.displayName || currentUser.email.split('@')[0]) : 'Sign In'}
            {!isTvUi && !isTvEnvironment() && currentUser?.role === 'admin' && <span class="admin-dot" title="Master Admin" />}
            {providerAlerts.length > 0 && !providerAlertDismissed && (
              <span class="account-notif-bubble" title={`${providerAlerts.length} provider connection alert`}>
                {providerAlerts.length}
              </span>
            )}
          </a>
          {clock && <span>{clock}</span>}
        </div>
      </header>
      )}

      <main class={`view-container${shouldApplyFixedTopbarOffset({ isTvUi, hasActiveWatch: Boolean(activeWatch), nav: nav === 'mylist' && !isLoggedIn ? 'account' : nav, hasSearchQuery: Boolean(q) }) ? ' with-fixed-topbar-offset' : ''}`}>
        {previewResolveNotice && (
          <div
            role="status"
            style={{
              position: 'fixed',
              bottom: '24px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 1200,
              background: 'rgba(18, 22, 32, 0.92)',
              backdropFilter: 'blur(14px)',
              color: '#fff',
              border: '1px solid rgba(255,255,255,0.16)',
              borderRadius: '12px',
              padding: '10px 18px',
              fontSize: '13px',
              boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <span>{previewResolveNotice}</span>
            <button
              type="button"
              onClick={() => setPreviewResolveNotice(null)}
              style={{
                background: 'rgba(255,255,255,0.12)',
                border: 'none',
                color: '#fff',
                borderRadius: '6px',
                padding: '2px 8px',
                cursor: 'pointer',
              }}
            >
              Dismiss
            </button>
          </div>
        )}
        {activeWatch ? (
          <WatchPlayerView
            key={activeWatch.channelId || activeWatch.mediaItemId || activeWatch.streamUrl || activeWatch.title}
            initial={activeWatch}
            liveChannels={mergedLiveChannels}
            liveEpgRows={effectiveEpgRows}
            relatedItems={effectiveCatalog.filter((c) => c.id !== activeWatch.mediaItemId)}
            isLoggedIn={isLoggedIn}
            inMyList={Boolean(activeWatch.mediaItemId && myList.includes(activeWatch.mediaItemId))}
            isAdmin={Boolean(!isTvUi && !isTvEnvironment() && currentUser && currentUser.role === 'admin' && currentUser.status === 'approved')}
            onToggleMyList={toggleMyList}
            onSelectChannel={(ch) =>
              openPlayer({
                title: ch.name,
                subtitle: ch.nowPlaying || 'Live Broadcast',
                backdrop: ch.nowIcon || ch.logoUrl || '',
                progress: ch.nowProgressPct ?? 100,
                timeText: 'LIVE',
                channelId: ch.id,
                streamUrl: ch.streamUrl,
                sourceType: ch.sourceType ?? 'hls',
              })
            }
            onSelectItem={(item) =>
              openPlayer(
                {
                  title: item.title,
                  subtitle: item.format === 'series' ? 'Episode 1' : item.type,
                  backdrop: item.backdrop || item.poster,
                  progress: 15,
                  timeText: item.duration || 'HD',
                },
                item,
              )
            }
            onItemDeactivated={(kind, id) => {
              if (kind === 'channel') {
                setLiveChannels((prev) => prev.filter((c) => c.id !== id))
                setLiveEpgRows((prev) => prev.filter((r) => r.channel.id !== id))
              } else {
                setCatalog((prev) => prev.filter((m) => m.id !== id))
                setContinueWatching((prev) => prev.filter((cw) => cw.id !== id))
              }
            }}
            onClose={() => {
              stopAllActivePlayback()
              setActiveWatch(null)
              setContinueWatching((prev) => mergeContinueWatchingLists(prev, listLocalContinueWatching()))
              if (typeof window !== 'undefined') {
                const restoreTarget = lastFocusedBeforeWatchRef.current
                lastFocusedBeforeWatchRef.current = null
                const applyRestore = () => {
                  window.focus()
                  if (restoreTarget && restoreTarget.isConnected) {
                    restoreTarget.focus({ preventScroll: true })
                  }
                  const active = document.activeElement
                  if ((!active || active === document.body || active === document.documentElement) && (inAndroidHub || isTvEnvironment())) {
                    focusInitialTvTarget()
                  }
                }
                window.requestAnimationFrame(applyRestore)
                window.setTimeout(applyRestore, 75)
              }
            }}
          />
        ) : (
        <div key={q ? 'search' : nav} class="page-transition-stage">
        {providerAlerts.length > 0 && !providerAlertDismissed && nav !== 'account' && (
          <div
            class="provider-notif-banner"
            role="status"
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Backspace') {
                e.preventDefault()
                e.stopPropagation()
                handleDismissProviderAlert()
              }
            }}
          >
            <div class="provider-notif-copy">
              <span class="provider-notif-pill">! PROVIDER ALERT</span>
              <span>
                {providerAlerts[0].message ||
                  `${providerAlerts.map((a) => a.label).join(', ')} is currently unavailable — check payment or password with your provider. Showing Trakt items instead.`}
              </span>
            </div>
            <div class="provider-notif-actions">
              <button type="button" class="btn-secondary compact-btn" onClick={() => switchNav('account')}>
                Check Account
              </button>
              <button
                type="button"
                class="btn-secondary compact-btn provider-dismiss-btn"
                aria-label="Dismiss notification"
                onClick={handleDismissProviderAlert}
              >
                Dismiss ✕
              </button>
            </div>
          </div>
        )}
        {dueMatchAlerts.filter((a) => !dismissedAlertIds.includes(a.id)).slice(0, 1).map((alert) => (
          <div
            key={alert.id}
            ref={kickoffAlertRef}
            class="kickoff-alert-banner"
            role="status"
            onKeyDown={(e: KeyboardEvent) => {
              const container = kickoffAlertRef.current
              if (!container) return
              const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
              const active = document.activeElement as HTMLElement | null
              const curIdx = active ? buttons.indexOf(active as HTMLButtonElement) : -1
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                if (buttons.length > 0) {
                  e.preventDefault()
                  e.stopPropagation()
                  const delta = e.key === 'ArrowRight' ? 1 : -1
                  const nextIdx = curIdx === -1 ? 0 : Math.max(0, Math.min(buttons.length - 1, curIdx + delta))
                  buttons[nextIdx]?.focus({ preventScroll: true })
                }
              } else if (e.key === 'ArrowDown' || e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                const heroTarget = document.querySelector<HTMLElement>(
                  '.hero .btn-primary, .hero button, main button:not(:disabled), main a[href]',
                )
                heroTarget?.focus({ preventScroll: true })
              }
            }}
          >
            <div class="provider-notif-copy">
              <span class="kickoff-alert-pill">
                {alert.isLive ? '● KICKOFF NOW' : `⚽ IN ${Math.max(1, alert.minutesToKick)}M`}
              </span>
              <span>
                <strong>{alert.matchTitle}</strong> ({alert.competition})
                {alert.channelName ? ` • Watch on ${alert.channelName}` : ''}
              </span>
            </div>
            <div class="provider-notif-actions">
              {alert.channelId && alert.streamUrl ? (
                <button
                  type="button"
                  class="btn-primary compact-btn"
                  onClick={() =>
                    openPlayer({
                      title: alert.channelName || alert.matchTitle,
                      subtitle: `${alert.matchTitle} • ${alert.competition}`,
                      backdrop: '',
                      progress: 100,
                      timeText: alert.isLive ? 'LIVE' : `IN ${Math.max(1, alert.minutesToKick)}M`,
                      channelId: alert.channelId,
                      league: alert.competition,
                      streamUrl: alert.streamUrl,
                      sourceType: (alert.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
                    })
                  }
                >
                  Watch Now
                </button>
              ) : (
                <button type="button" class="btn-secondary compact-btn" onClick={() => switchNav('sports')}>
                  Open Sports
                </button>
              )}
              <button
                type="button"
                class="btn-secondary compact-btn"
                aria-label="Dismiss kickoff reminder"
                onClick={() => setDismissedAlertIds((prev) => [...prev, alert.id])}
              >
                Dismiss ✕
              </button>
            </div>
          </div>
        ))}
        {nav === 'all' && !q && activeHeroSlide && (
          <section
            class="hero"
            aria-label="Featured titles"
            aria-roledescription="carousel"
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'ArrowUp' && isTvUi && kickoffAlertRef.current) {
                const firstAlertBtn = kickoffAlertRef.current.querySelector<HTMLButtonElement>('button:not(:disabled)')
                if (firstAlertBtn) {
                  e.preventDefault()
                  e.stopPropagation()
                  firstAlertBtn.focus({ preventScroll: true })
                }
              }
            }}
            onMouseEnter={() => {
              heroSpotlight.pause()
            }}
            onMouseLeave={() => {
              heroSpotlight.resume()
            }}
            onFocusCapture={() => heroSpotlight.pause()}
            onBlurCapture={(e) => {
              if (isFocusLeavingSpotlight(e)) heroSpotlight.resume()
            }}
          >
            <div key={`art-${activeHeroSlide.id}`} class="hero-art spotlight-fade-stage">
              {(() => {
                const rawHeroArt =
                  activeHeroSlide.kind === 'live_match'
                    ? activeHeroSlide.backdrop
                    : activeHeroSlide.kind === 'mylist_live_tv'
                      ? activeHeroSlide.backdrop || activeHeroSlide.item.backdrop || activeHeroSlide.item.poster
                      : activeHeroSlide.item.backdrop || activeHeroSlide.item.poster
                return (
                  <img
                    src={upgradeHeroImageUrl(rawHeroArt)}
                    alt={activeHeroSlide.kind === 'vod' ? activeHeroSlide.item.title : activeHeroSlide.kind === 'live_match' ? activeHeroSlide.title : activeHeroSlide.slotTitle}
                    decoding="async"
                    fetchPriority="high"
                    onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, rawHeroArt)}
                  />
                )
              })()}
            </div>
            {activeHeroSlide.kind === 'live_match' ? (
              <div key={`content-${activeHeroSlide.id}`} class="hero-content spotlight-fade-stage">
                <div class="hero-badge-row">
                  <span class="badge-tag">{activeHeroSlide.badge}</span>
                  <span class="badge-genre">{activeHeroSlide.fixture.competition.toUpperCase()}</span>
                </div>
                <h1 class="hero-title">{activeHeroSlide.title}</h1>
                <div class="hero-meta">
                  {activeHeroSlide.subtitle} • {activeHeroSlide.timeText}
                </div>
                <p class="hero-desc">
                  {activeHeroSlide.fixture.broadcasters?.length
                    ? `Broadcast: ${activeHeroSlide.fixture.broadcasters.slice(0, 3).join(', ')} • Click Watch Live to jump straight into the live stream.`
                    : `${activeHeroSlide.fixture.competition} matchday spotlight. Click Watch Live to open the stream directly.`}
                </p>
                <div class="hero-actions">
                  <button
                    type="button"
                    class="btn-primary"
                    onClick={() => launchFixtureOrChannel(activeHeroSlide.fixture, true)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    WATCH LIVE
                  </button>
                  {!activeHeroSlide.fixture.isLive && activeHeroSlide.fixture.kickoffIso ? (
                    <button
                      type="button"
                      class="btn-secondary"
                      onClick={() =>
                        void handleToggleMatchReminder({
                          fixtureId: activeHeroSlide.fixture.id,
                          matchTitle: activeHeroSlide.fixture.title,
                          competition: activeHeroSlide.fixture.competition,
                          homeTeam: activeHeroSlide.fixture.homeTeam,
                          awayTeam: activeHeroSlide.fixture.awayTeam,
                          channelId: activeHeroSlide.matchedChannel?.channelId,
                          channelName: activeHeroSlide.matchedChannel?.channelName,
                          kickoffIso: activeHeroSlide.fixture.kickoffIso,
                        })
                      }
                    >
                      {matchReminders.some((r) => r.fixtureId === activeHeroSlide.fixture.id) ? '✓ REMINDED' : '🔔 REMIND ME'}
                    </button>
                  ) : (
                    <button type="button" class="btn-secondary" onClick={() => switchNav('sports')}>
                      ALL MATCHES
                    </button>
                  )}
                </div>
              </div>
            ) : activeHeroSlide.kind === 'mylist_live_tv' ? (
              <div key={`content-${activeHeroSlide.id}`} class="hero-content spotlight-fade-stage">
                <div class="hero-badge-row">
                  <span class="badge-tag">{activeHeroSlide.badge}</span>
                  <span class="badge-genre">{activeHeroSlide.channel.name.toUpperCase()}</span>
                </div>
                <h1 class="hero-title">{activeHeroSlide.slotTitle}</h1>
                <div class="hero-meta">
                  {activeHeroSlide.timeLabel} • Airing on {activeHeroSlide.channel.name}
                </div>
                <p class="hero-desc">
                  From your saved library, currently {activeHeroSlide.isLiveNow ? 'playing live' : 'upcoming'} on Live TV ({activeHeroSlide.channel.name}).
                </p>
                <div class="hero-actions">
                  <button
                    type="button"
                    class="btn-primary"
                    onClick={() =>
                      openPlayer({
                        title: `${activeHeroSlide.channel.name} — ${activeHeroSlide.slotTitle}`,
                        subtitle: `${activeHeroSlide.timeLabel} • From Your List on Live TV`,
                        backdrop: activeHeroSlide.backdrop || activeHeroSlide.item.backdrop || '',
                        progress: 100,
                        timeText: activeHeroSlide.isLiveNow ? 'LIVE' : activeHeroSlide.timeLabel,
                        channelId: activeHeroSlide.channel.id,
                        streamUrl: activeHeroSlide.channel.streamUrl,
                        sourceType: activeHeroSlide.channel.sourceType ?? 'hls',
                        mirrors: activeHeroSlide.channel.mirrors?.map((m) => m.streamUrl),
                        mirrorLabels: activeHeroSlide.channel.mirrors?.map((m) => m.label),
                        autoFullscreen: isTvUi,
                      })
                    }
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    WATCH LIVE
                  </button>
                  <a href={buildTitleDetailUrl(activeHeroSlide.item as ApiMediaItem)} class="btn-ghost">
                    Details
                  </a>
                </div>
              </div>
            ) : heroItem ? (
              <div key={`content-${heroItem.id}`} class="hero-content spotlight-fade-stage">
                <div class="hero-badge-row">
                  <span class={`badge-tag${isItemComingSoon(heroItem) ? ' coming-soon' : ''}`}>{heroBadgeLabel}</span>
                  <span class="badge-genre">{(heroItem.genres ?? []).join(' • ').toUpperCase()}</span>
                </div>
                <h1 class="hero-title">{heroItem.title}</h1>
                <div class="hero-meta">
                  {heroItem.format === 'movie'
                    ? `${heroItem.rating} • ${heroItem.year} • ${heroItem.duration || heroItem.quality || 'HD'}`
                    : `${heroItem.rating} • ${heroItem.year} • ${heroItem.seasonsCount ?? 1} Season${(heroItem.seasonsCount ?? 1) > 1 ? 's' : ''} • ${heroItem.episodesCount} Episode${heroItem.episodesCount === 1 ? '' : 's'}`}
                </div>
                <p class="hero-desc">{resolveItemDesc(heroItem) || buildHeroDescription(heroItem)}</p>
                <div class="hero-actions">
                  {isItemComingSoon(heroItem) ? (
                    <a href={buildTitleDetailUrl(heroItem as ApiMediaItem)} class="btn-primary">
                      COMING SOON • VIEW DATE
                    </a>
                  ) : (
                    <button
                      type="button"
                      class="btn-primary"
                      onClick={() =>
                        openPlayer(
                          {
                            title: heroItem.title,
                            subtitle: heroItem.format === 'series' ? 'Episode 1 • Stream Now' : heroItem.type,
                            backdrop: heroItem.backdrop,
                            progress: 15,
                            timeText: heroItem.duration || 'HD',
                          },
                          heroItem,
                        )
                      }
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                      PLAY
                    </button>
                  )}
                  {isLoggedIn && (
                    <button type="button" class="btn-secondary" onClick={() => toggleMyList(heroItem.id)}>
                      <span>{myList.includes(heroItem.id) ? '✓' : '+'}</span>{' '}
                      <span>{myList.includes(heroItem.id) ? 'IN MY LIST' : 'MY LIST'}</span>
                    </button>
                  )}
                  {(heroItem as ApiMediaItem).provider === 'trakt_preview' && hasPrivateVodAccount ? (
                    <button
                      type="button"
                      class="btn-ghost"
                      onClick={() => void openOrResolveTraktPreview(heroItem, false)}
                    >
                      Details
                    </button>
                  ) : (
                    <a href={buildTitleDetailUrl(heroItem as ApiMediaItem)} class="btn-ghost">
                      Details
                    </a>
                  )}
                </div>
              </div>
            ) : null}
            <SpotlightDots
              total={heroSpotlight.total}
              activeIndex={heroSpotlight.activeIndex}
              label="Home spotlight slides"
              onSelect={heroSpotlight.goTo}
              onPrev={heroSpotlight.prev}
              onNext={heroSpotlight.next}
            />
          </section>
        )}

        {q && (
          <section class="content-section">
            {liveSearchChannels.length > 0 && (
              <div style="margin-bottom: 24px">
                <div class="section-header">
                  <h2 class="section-title">Live Channels &amp; Broadcasts</h2>
                  <span class="section-count">
                    {liveSearchChannels.length} channel{liveSearchChannels.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div class="channels-row">
                  {liveSearchChannels.map((ch) => (
                    <button
                      key={`search-ch-${ch.id}`}
                      type="button"
                      tabIndex={0}
                      class="channel-tile"
                      onClick={() =>
                        openPlayer({
                          title: ch.name,
                          subtitle: ch.nowPlaying || 'Live Broadcast',
                          backdrop: ch.nowIcon || ch.logoUrl || '',
                          progress: ch.nowProgressPct ?? 100,
                          timeText: 'LIVE',
                          channelId: ch.id,
                          streamUrl: ch.streamUrl,
                          sourceType: ch.sourceType ?? (ch.streamUrl ? 'hls' : undefined),
                          mirrors: ch.mirrors?.map((m) => m.streamUrl),
                          mirrorLabels: ch.mirrors?.map((m) => m.label),
                        })
                      }
                    >
                      <div class="channel-box">
                        <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                        {ch.logoUrl ? (
                          <img
                            src={sanitizeImageUrl(ch.logoUrl)}
                            alt={ch.name}
                            class="ch-logo-img"
                            loading="lazy"
                            decoding="async"
                            onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                            onError={(e: Event) => {
                              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                            }}
                          />
                        ) : (
                          <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                        )}
                      </div>
                      <div class="ch-name">{ch.nowPlaying ? `${ch.name} • ${ch.nowPlaying}` : ch.name}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {searchScope !== 'live' && (
              <>
                <div class="section-header">
                  <h2 class="section-title">
                    {nav === 'movies'
                      ? 'Movies Search Results'
                      : nav === 'series'
                        ? 'Series Search Results'
                        : nav === 'anime'
                          ? 'Anime Search Results'
                          : 'Search Results'}
                  </h2>
                  <span class="section-count">
                    {searchLoading
                      ? 'Searching full Viu, IPTV & Free CineHD VOD…'
                      : freeSearchTotalResults > searchResults.length
                        ? `${searchResults.length} loaded (${freeSearchTotalResults.toLocaleString()} total matches)`
                        : `${searchResults.length} result${searchResults.length === 1 ? '' : 's'}`}
                  </span>
                </div>
                <div class="poster-grid">
                  {searchResults.slice(0, searchLimit).map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
                </div>
                {!searchLoading && searchResults.length === 0 && liveSearchChannels.length === 0 && (
                  <p class="auth-subtitle" style="margin-top: 12px">
                    No matches found for “{searchQuery.trim()}”.
                  </p>
                )}
              </>
            )}
            {searchScope === 'live' && !searchLoading && liveSearchChannels.length === 0 && (
              <p class="auth-subtitle" style="margin-top: 12px">
                No matching live channels found across Viu, IPTV, or public feeds for “{searchQuery.trim()}”.
              </p>
            )}
            <div ref={searchSentinelRef} style="height: 1px; width: 100%" aria-hidden="true" />
            {(searchResults.length > searchLimit || (freeSearchHasMore && searchScope !== 'live')) && (
              <div class="grid-load-more-wrap">
                {searchResults.length > searchLimit ? (
                  <button type="button" class="btn-secondary" onClick={() => setSearchLimit((c) => c + 36)}>
                    Load More ({searchResults.length - searchLimit} remaining)
                  </button>
                ) : (
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={freeSearchLoadingMore}
                    onClick={() => void loadMoreFreeSearch()}
                  >
                    {freeSearchLoadingMore ? 'Loading more from CineHD…' : 'Load More from CineHD / TMDB'}
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* My Channels & Live TV (Hidden until user pins/favourites at least one channel) */}
        {showChannelsPage && homeChannels.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <h2 class="section-title">My Channels &amp; Live TV</h2>
            </div>
            <ScrollableRow label="My Channels and Live TV">
              <button type="button" tabIndex={0} class="channel-tile" onClick={() => channelDialogRef.current?.showModal()}>
                <div class="channel-box add-tile">+</div>
                <div class="ch-name">Add Channel</div>
              </button>
              {homeChannels.map((ch) => (
                <div key={ch.id} class="channel-tile-wrap">
                  <button
                    type="button"
                    tabIndex={0}
                    class="channel-tile"
                    onClick={() =>
                      openPlayer({
                        title: ch.name,
                        subtitle: ch.nowPlaying || 'Live Broadcast',
                        backdrop: ch.nowIcon || ch.logoUrl || '',
                        progress: ch.nowProgressPct ?? 100,
                        timeText: 'LIVE',
                        channelId: ch.id,
                        streamUrl: ch.streamUrl,
                        sourceType: ch.sourceType ?? (ch.streamUrl ? 'hls' : undefined),
                        mirrors: ch.mirrors?.map((m) => m.streamUrl),
                        mirrorLabels: ch.mirrors?.map((m) => m.label),
                      })
                    }
                  >
                    <div class="channel-box">
                      <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                      {ch.logoUrl ? (
                        <img
                          src={sanitizeImageUrl(ch.logoUrl)}
                          alt={ch.name}
                          class="ch-logo-img"
                          loading="lazy"
                          decoding="async"
                          onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                          onError={(e: Event) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      ) : (
                        <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                      )}
                    </div>
                    <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
                  </button>
                  <button
                    type="button"
                    tabIndex={inAndroidHub || isTvUi ? -1 : undefined}
                    class="channel-remove-btn"
                    title={`Remove ${cleanChannelDisplayName(ch.name)} from My Channels`}
                    aria-label={`Remove ${cleanChannelDisplayName(ch.name)} from My Channels`}
                    onClick={(e) => {
                      e.stopPropagation()
                      togglePinChannel(ch.id)
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </ScrollableRow>
            <div class="home-guide-strip" aria-label="On Now Live TV Strip">
              {homeOnNowItems.map((prog) => {
                const cleanStation = cleanChannelDisplayName(prog.channelName)
                return (
                  <button
                    key={prog.id}
                    type="button"
                    tabIndex={0}
                    class="home-guide-pill interactive-card"
                    onClick={() => {
                      if (prog.fixture) {
                        launchFixtureOrChannel(prog.fixture, true)
                        return
                      }
                      openPlayer({
                        title: `${cleanStation} — ${prog.title}`,
                        subtitle: prog.endLabel ? `${cleanStation} • until ${prog.endLabel}` : cleanStation,
                        backdrop: prog.backdrop,
                        progress: prog.progressPct || 100,
                        timeText: prog.isLiveNow ? 'LIVE' : prog.timeSlot,
                        channelId: prog.channelId,
                        streamUrl: prog.streamUrl,
                        sourceType: prog.sourceType,
                        mirrors: prog.mirrors,
                        mirrorLabels: prog.mirrorLabels,
                        autoFullscreen: isTvUi,
                      })
                    }}
                  >
                    {prog.isLiveNow ? (
                      <span class="guide-live-dot" title="On Now" aria-label="On Now" />
                    ) : (
                      <span class="guide-time-pill">{prog.timeSlot}</span>
                    )}
                    {prog.fixture?.homeLogo && (
                      <img
                        src={sanitizeImageUrl(prog.fixture.homeLogo)}
                        alt=""
                        class="home-guide-crest"
                        loading="lazy"
                        onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                        onError={(e: Event) => {
                          ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                        }}
                      />
                    )}
                    <span class="home-guide-title">{prog.title}</span>
                    <span class="home-guide-ch">{cleanStation}</span>
                  </button>
                )
              })}
              <button type="button" tabIndex={0} class="home-guide-more interactive-card" onClick={() => switchNav('channels')}>
                Full Guide →
              </button>
            </div>
          </section>
        )}

        {/* Option A: Single Balanced Live & Upcoming TV + European Football Row */}
        {(showChannelsPage || showSportsPage) && homeCombinedTvFootballRow.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">ON NOW • UPCOMING • TOP EUROPEAN FOOTBALL</div>
                <h2 class="section-title">On TV &amp; Football • Live, Upcoming &amp; Replays</h2>
              </div>
            </div>
            <ScrollableRow label="On TV and Football Live, Upcoming and Replays">
              {homeCombinedTvFootballRow.map((card, idx) => {
                if (card.kind === 'fixture') {
                  const fx = card.fixture
                  const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
                  const localStatus = fx.isLive
                    ? fx.statusText || '● LIVE'
                    : formatLocalScheduleLabel({
                        iso: fx.kickoffIso,
                        unixSec: fx.matchTime,
                        isLive: false,
                        fallback: fx.statusText,
                      })
                  return (
                    <MatchPosterCard
                      key={card.id}
                      wide={false}
                      title={formatCompactMatchTitle(fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title)}
                      subtitle={`${fx.competition} • ${fx.isLive ? 'Live' : localClock}`}
                      statusText={localStatus}
                      statusTone={fx.isLive ? 'live' : 'upcoming'}
                      rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                      coverUrl={fx.coverUrl || '/static/football-poster.jpg'}
                      homeLogo={fx.homeLogo}
                      awayLogo={fx.awayLogo}
                      competitionLogo={fx.competitionLogo}
                      variantClass={fx.isEpl ? 'sport-pl' : fx.isUcl ? 'sport-cl' : ['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                      onClick={() => launchFixtureOrChannel(fx, true)}
                    />
                  )
                }
                if (card.kind === 'live_show') {
                  const sh = card.item
                  const ch = card.channel
                  const cleanStation = cleanChannelDisplayName(sh.channelName)
                  const artKey = `${sh.channelId}:${sh.title.trim().toLowerCase()}`
                  const fetchedArt = resolvedShowArtByKey[artKey]
                  const realCover =
                    (sh.backdrop && sh.backdrop !== ch?.logoUrl ? sh.backdrop : '') ||
                    (sh.posterUrl && sh.posterUrl !== ch?.logoUrl ? sh.posterUrl : '') ||
                    fetchedArt?.backdropUrl ||
                    fetchedArt?.posterUrl ||
                    (ch?.nowIcon && ch.nowIcon !== ch?.logoUrl ? ch.nowIcon : '') ||
                    ''
                  const localSchedule = formatLocalScheduleLabel({
                    iso: sh.startTime,
                    isLive: sh.isLiveNow,
                    fallback: sh.timeLabel || 'UPCOMING',
                  })
                  return (
                    <MatchPosterCard
                      key={card.id}
                      wide={false}
                      title={sh.title}
                      subtitle={`${cleanStation} • ${localSchedule}`}
                      statusText={localSchedule}
                      statusTone={sh.isLiveNow ? 'live' : 'upcoming'}
                      rightBadge={sh.category?.slice(0, 12).toUpperCase() || 'TV'}
                      coverUrl={realCover && realCover !== ch?.logoUrl ? realCover : ''}
                      fallbackCoverUrl=""
                      channelLogo={ch?.logoUrl}
                      programCategory={sh.category || ''}
                      variantClass={['sport-cl', 'sport-nba', 'sport-pl', 'sport-f1'][idx % 4]}
                      onClick={() => {
                        if (!ch?.streamUrl) {
                          switchNav('channels')
                          return
                        }
                        openPlayer({
                          title: `${cleanStation} — ${sh.title}`,
                          subtitle: `${sh.category} • ${localSchedule}`,
                          backdrop: realCover || ch.logoUrl || '',
                          progress: sh.isLiveNow ? 100 : 0,
                          timeText: sh.isLiveNow ? 'LIVE' : localSchedule,
                          channelId: ch.id,
                          streamUrl: ch.streamUrl,
                          sourceType: ch.sourceType ?? 'hls',
                          mirrors: ch.mirrors?.map((m) => m.streamUrl),
                          mirrorLabels: ch.mirrors?.map((m) => m.label),
                          autoFullscreen: isTvUi,
                        })
                      }}
                    />
                  )
                }
                const entry = homeFootballById.get(card.entry.id)
                if (!entry) return null
                if (entry.kind === 'highlight') {
                  const hl = entry.item
                  return (
                    <MatchPosterCard
                      key={`home_hl_${hl.id}`}
                      wide={false}
                      title={formatCompactMatchTitle(hl.title)}
                      subtitle={`${hl.league} • ${hl.dateLabel}`}
                      statusText={hl.isExtended ? 'EXTENDED' : 'HIGHLIGHTS'}
                      statusTone={hl.isExtended ? 'live' : 'upcoming'}
                      rightBadge={hl.isEpl ? 'EPL' : hl.isUcl ? 'UCL' : 'HD'}
                      coverUrl={hl.thumbnail || '/static/football-poster.jpg'}
                      homeLogo={hl.homeLogo}
                      awayLogo={hl.awayLogo}
                      competitionLogo={hl.competitionLogo}
                      variantClass={hl.isEpl ? 'sport-pl' : hl.isUcl ? 'sport-cl' : ['sport-pl', 'sport-f1', 'sport-cl', 'sport-nba'][idx % 4]}
                      onClick={() =>
                        openPlayer({
                          title: hl.title,
                          subtitle: `${hl.league} • ${hl.dateLabel}`,
                          backdrop: hl.thumbnail || hl.homeLogo || '/static/football-poster.jpg',
                          progress: 0,
                          timeText: hl.dateLabel,
                          league: hl.league,
                          sportsReplayMirrors: (hl.mirrors ?? []).map((m) => ({
                            label: m.label,
                            url: m.url,
                            embedUrl: m.embedUrl,
                          })),
                          sportsHighlightVideoId: hl.mirrors?.length ? undefined : hl.videoId,
                          sportsHighlightFallbackUrl: hl.mirrors?.length ? undefined : hl.embedUrl,
                        })
                      }
                    />
                  )
                }
                const rp = entry.item
                return (
                  <MatchPosterCard
                    key={`home_rp_${rp.id}`}
                    wide={false}
                    title={formatCompactMatchTitle(rp.title)}
                    subtitle={`${rp.league} • ${rp.dateLabel}`}
                    statusText="REPLAY"
                    statusTone={rp.daysAgo <= 1 ? 'live' : 'ended'}
                    rightBadge={rp.languages.slice(0, 1).map((l) => l.toUpperCase()).join('') || 'HD'}
                    coverUrl={rp.coverUrl || '/static/football-poster.jpg'}
                    homeLogo={rp.homeLogo}
                    awayLogo={rp.awayLogo}
                    competitionLogo={rp.competitionLogo}
                    variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                    onClick={() =>
                      openPlayer({
                        title: rp.title,
                        subtitle: `${rp.league} • ${rp.dateLabel}`,
                        backdrop: rp.coverUrl || rp.homeLogo || rp.competitionLogo || '/static/football-poster.jpg',
                        progress: 0,
                        timeText: rp.dateLabel,
                        league: rp.league,
                        sportsReplayMirrors: rp.mirrors.map((m) => ({
                          label: m.label,
                          url: m.url,
                          embedUrl: m.embedUrl,
                        })),
                      })
                    }
                  />
                )
              })}
            </ScrollableRow>
          </section>
        )}

        {/* My Favorites (1:1 Boxed Square Ratio) */}
        {isLoggedIn && favoriteItems.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <h2 class="section-title">My Favorites</h2>
            </div>
            <ScrollableRow label="My Favorites">
              {favoriteItems.map((item) => renderPosterCard(item, { frameClass: 'fav-frame', showHeart: true }))}
              </ScrollableRow>
            </section>
          )}

        {/* Curated Pinned Trakt List Spotlight (only shown when Admin configures Trakt + Pinned List) */}
        {curatedSpotlight?.enabled && curatedSpotlight.items.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <h2 class="section-title">Curated Spotlight: {curatedSpotlight.title}</h2>
            </div>
            <ScrollableRow label={`Curated Spotlight: ${curatedSpotlight.title}`}>
              {curatedSpotlight.items.map((item) => renderPosterCard(item, { frameClass: 'poster-frame' }))}
              </ScrollableRow>
            </section>
          )}

        {/* Viu Spotlight / Noteworthy (directly from Viu top groupTitle row when connected) */}
        {homeViuSpotlight && homeViuSpotlight.items.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">{homeViuSpotlight.eyebrow}</div>
                <h2 class="section-title">{homeViuSpotlight.title}</h2>
              </div>
            </div>
            <ScrollableRow label={homeViuSpotlight.title}>
              {homeViuSpotlight.items.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
            </ScrollableRow>
          </section>
        )}

        {/* New Movie Arrivals */}
        {showMoviesPage && homeNewMovieArrivals.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">FRESH RELEASES</div>
                <h2 class="section-title">New Movie Arrivals</h2>
              </div>
            </div>
            <ScrollableRow label="New Movie Arrivals">
              {homeNewMovieArrivals.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
            </ScrollableRow>
          </section>
        )}

        {/* Recently Added Movies */}
        {showMoviesPage && homeRecentlyAddedMovies.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">JUST ADDED TO STREAMOS</div>
                <h2 class="section-title">Recently Added Movies</h2>
              </div>
            </div>
            <ScrollableRow label="Recently Added Movies">
              {homeRecentlyAddedMovies.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
            </ScrollableRow>
          </section>
        )}

        {/* Recent Episodes */}
        {showSeriesPage && homeRecentEpisodes.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">NEW EPISODES</div>
                <h2 class="section-title">Recent Episodes</h2>
              </div>
            </div>
            <ScrollableRow label="Recent Episodes">
              {homeRecentEpisodes.map((item) =>
                renderPosterCard(item, { frameClass: 'series-wide-frame', showSeriesOverlay: true }),
              )}
            </ScrollableRow>
          </section>
        )}

        {/* Critically Acclaimed */}
        {homeCriticallyAcclaimed.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">TOP RATED &amp; AWARD WINNERS</div>
                <h2 class="section-title">Critically Acclaimed</h2>
              </div>
            </div>
            <ScrollableRow label="Critically Acclaimed">
              {homeCriticallyAcclaimed.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
            </ScrollableRow>
          </section>
        )}

        {/* Trending Near You (Regional Spotlight Picks) */}
        {homeUniqueAfrican.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">{`LOCAL PULSE • ${getRegionLabel(effectiveRegion).toUpperCase()}`}</div>
                <h2 class="section-title">Trending Near You</h2>
              </div>
            </div>
            <ScrollableRow label="Trending Near You">
              {homeUniqueAfrican.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
            </ScrollableRow>
          </section>
        )}

        {/* Netflix Top Rated */}
        {homeUniqueNetflix.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">NETFLIX • TOP RATED &amp; POPULAR</div>
                <h2 class="section-title">Netflix Top Rated</h2>
              </div>
            </div>
            <ScrollableRow label="Netflix Top Rated">
              {homeUniqueNetflix.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
            </ScrollableRow>
          </section>
        )}

        {/* Series (Wide 16:9 Cards) */}
        {showSeriesPage && homeUniqueSeries.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <h2 class="section-title">Series</h2>
            </div>
            <ScrollableRow label="Series">
              {homeUniqueSeries.map((item) =>
                renderPosterCard(item, { frameClass: 'series-wide-frame', showSeriesOverlay: true }),
              )}
              </ScrollableRow>
            </section>
          )}

        {/* Movies (Tall Theatrical 2:3 Posters) */}
        {showMoviesPage && homeUniqueMovies.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <h2 class="section-title">Movies</h2>
            </div>
            <ScrollableRow label="Movies">
              {homeUniqueMovies.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
              </ScrollableRow>
            </section>
          )}

        {/* Trending Anime & Donghua (hidden on Home by default; auto-shown if Anime is the only enabled VOD page) */}
        {showAnimeSectionOnHome && homeUniqueAnime.length > 0 && nav === 'all' && !q && (
          <section class="content-section">
            <div class="section-header">
              <h2 class="section-title">Trending Anime &amp; Donghua</h2>
            </div>
            <ScrollableRow label="Trending Anime and Donghua">
              {homeUniqueAnime.map((item) => renderPosterCard(item, { frameClass: 'poster-frame' }))}
              </ScrollableRow>
            </section>
          )}

        {/* Explore by Genre Row (with Genre Pills + Cycle Controls) */}
        {nav === 'all' && !q && genreBuckets.length > 0 && currentGenre && (
          <section class="content-section">
            <div class="section-header explore-genre-header">
              <h2 class="section-title">Explore by Genre</h2>
              <div class="genre-filter-group">
                <button
                  type="button"
                  class="genre-cycle-btn"
                  aria-label="Previous genre"
                  onClick={() => {
                    const nextIdx = (safeGenreIdx - 1 + genreBuckets.length) % genreBuckets.length
                    setGenreDir('prev')
                    setActiveGenreIdx(nextIdx)
                    window.requestAnimationFrame(() => scrollGenreOptionIntoView(nextIdx))
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m15 18-6-6 6-6" />
                  </svg>
                </button>
                <div ref={genreFilterListRef} class="filter-pill" role="tablist" aria-label="Genre filter">
                  {genreBuckets.map((g, idx) => (
                    <button
                      key={g.label}
                      type="button"
                      role="tab"
                      aria-selected={idx === safeGenreIdx ? 'true' : 'false'}
                      class={`filter-btn${idx === safeGenreIdx ? ' active' : ''}`}
                      onFocus={(e) => scrollGenreOptionIntoView(e.currentTarget as HTMLElement)}
                      onClick={(e) => {
                        setGenreDir(idx >= safeGenreIdx ? 'next' : 'prev')
                        setActiveGenreIdx(idx)
                        scrollGenreOptionIntoView(e.currentTarget as HTMLElement)
                      }}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  class="genre-cycle-btn"
                  aria-label="Next genre"
                  onClick={() => {
                    const nextIdx = (safeGenreIdx + 1) % genreBuckets.length
                    setGenreDir('next')
                    setActiveGenreIdx(nextIdx)
                    window.requestAnimationFrame(() => scrollGenreOptionIntoView(nextIdx))
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </button>
              </div>
            </div>
            <div key={currentGenre.label} class={genreDir === 'next' ? 'genre-stage-next' : 'genre-stage-prev'}>
              <ScrollableRow label={currentGenre.label}>
                {currentGenre.items.map((item) => renderPosterCard(item, { frameClass: 'movie-tall-frame' }))}
              </ScrollableRow>
            </div>
          </section>
        )}

        {/* Dedicated Minimalist Pages for Each Menu Item */}
        {nav === 'channels' && !q && (
          <LiveTvView
            allChannels={allLiveChannels}
            liveChannels={mergedLiveChannels}
            liveEpgRows={effectiveEpgRows}
            popularUpcomingItems={livePopularUpcoming}
            pinnedChannelIds={pinnedChannelIds}
            matchFixtures={matchFixtures}
            upcomingFixtures={upcomingFixtures}
            matchReminders={matchReminders}
            onToggleMatchReminder={(payload) => void handleToggleMatchReminder(payload)}
            guidePrograms={[]}
            liveAndUpcomingSports={[]}
            recentReplays={[]}
            profile={tasteProfile}
            onPlay={(payload) => openPlayer(payload)}
            onTogglePinChannel={togglePinChannel}
            onManageChannels={() => {
              setPinVisibleLimit(80)
              channelDialogRef.current?.showModal()
            }}
            sourceModeLabel={liveSourceModeLabel}
            onHoverAmbient={(c) => setAmbient(c || DEFAULT_AMBIENT)}
          />
        )}

        {nav === 'sports' && !q && (
          <SportsView
            liveChannels={mergedLiveChannels}
            liveEpgRows={effectiveEpgRows}
            liveAndUpcoming={[]}
            replays={[]}
            matchFixtures={matchFixtures}
            upcomingFixtures={upcomingFixtures}
            favoriteTeams={favoriteTeams}
            matchReminders={matchReminders}
            onToggleFavoriteTeam={(name, logo) => void handleToggleFavoriteTeam(name, logo)}
            onToggleMatchReminder={(payload) => void handleToggleMatchReminder(payload)}
            matchReplays={matchReplays}
            matchHighlights={matchHighlights}
            replayLeagues={replayLeagues}
            replaysRefreshing={replaysRefreshing}
            onRefreshReplays={() => void refreshSportsReplays(true)}
            profile={tasteProfile}
            userPrefs={userPrefs}
            onPlay={(payload) => openPlayer(payload)}
            onHoverAmbient={(c) => setAmbient(c || DEFAULT_AMBIENT)}
          />
        )}

        {nav === 'anime' && !q && (
          <AnimeView
            catalog={catalog}
            profile={tasteProfile}
            userPrefs={userPrefs}
            isLoggedIn={isLoggedIn}
            myList={myList}
            favorites={favorites}
            onToggleMyList={toggleMyList}
            onPlay={openPlayer}
            onHoverAmbient={(c) => setAmbient(c || DEFAULT_AMBIENT)}
            renderCard={(item, opts) => renderPosterCard(item, opts)}
          />
        )}

        {nav === 'series' && !q && (
          <SeriesView
            catalog={realReferenceCatalog}
            privateVod={resolvedPrivateVod}
            hasPrivateAccount={hasPrivateVodAccount}
            profile={tasteProfile}
            userPrefs={userPrefs}
            isLoggedIn={isLoggedIn}
            myList={myList}
            favorites={favorites}
            onToggleMyList={toggleMyList}
            onConnectAccount={(item) =>
              item
                ? void openOrResolveTraktPreview(item, true)
                : hasPrivateVodAccount || remoteIptvLive.length > 0 || iptvSourceCount > 0
                  ? switchNav('all')
                  : switchNav('account')
            }
            onPlay={openPlayer}
            onHoverAmbient={(c) => setAmbient(c || DEFAULT_AMBIENT)}
            renderCard={(item, opts) => renderPosterCard(item, opts)}
          />
        )}

        {nav === 'movies' && !q && (
          <MoviesView
            catalog={realReferenceCatalog}
            privateVod={resolvedPrivateVod}
            hasPrivateAccount={hasPrivateVodAccount}
            profile={tasteProfile}
            userPrefs={userPrefs}
            isLoggedIn={isLoggedIn}
            myList={myList}
            favorites={favorites}
            onToggleMyList={toggleMyList}
            onConnectAccount={(item) =>
              item
                ? void openOrResolveTraktPreview(item, true)
                : hasPrivateVodAccount || remoteIptvLive.length > 0 || iptvSourceCount > 0
                  ? switchNav('all')
                  : switchNav('account')
            }
            onPlay={openPlayer}
            onHoverAmbient={(c) => setAmbient(c || DEFAULT_AMBIENT)}
            renderCard={(item, opts) => renderPosterCard(item, opts)}
          />
        )}

        {nav === 'mylist' && !q && (
          isLoggedIn ? (
            <MyListView
              catalog={effectiveCatalog}
              continueWatching={activeCW}
              myList={myList}
              favorites={favorites}
              traktLists={traktLists}
              dismissedIds={dismissedIds}
              pinnedChannelIds={pinnedChannelIds}
              liveChannels={mergedLiveChannels}
              liveEpgRows={effectiveEpgRows}
              livePopularUpcoming={livePopularUpcoming}
              profile={tasteProfile}
              onRemoveContinueWatching={(id) => {
                removeLocalContinueWatching(id)
                setContinueWatching((prev) => prev.filter((x) => x.id !== id))
                if (currentUser && currentUser.status !== 'rejected') {
                  void ApiClient.deleteHistory(id).catch(() => {})
                }
              }}
              onToggleMyList={toggleMyList}
              onToggleFavorite={toggleFavorite}
              onManageChannels={() => {
                setPinVisibleLimit(80)
                channelDialogRef.current?.showModal()
              }}
              onTogglePinChannel={togglePinChannel}
              onDismissRecommendation={(id) => {
                setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
                if (currentUser && currentUser.status !== 'rejected') {
                  void ApiClient.dismissRecommendation(id).catch(() => {})
                }
              }}
              onPlay={openPlayer}
              onHoverAmbient={(c) => setAmbient(c || DEFAULT_AMBIENT)}
              renderCard={(item, opts) => renderPosterCard(item, opts)}
            />
          ) : (
            <AccountView
              user={currentUser}
              supabaseEnabled={supabaseEnabled}
              supabaseUrl={supabaseUrl}
              traktEnabled={traktEnabled}
              traktOAuthEnabled={traktOAuthEnabled}
              catalog={effectiveCatalog}
              topGenres={recTopGenres.length > 0 ? recTopGenres : tasteProfile.topGenres}
              loginPrompt={loginPrompt || 'Sign in to view and manage My List.'}
              userPrefs={userPrefs}
              onUpdateUserPrefs={persistUserPrefs}
              onOpenSetupWizard={() => setForceSetupOpen(true)}
              onAuthChange={(u) => void syncUserState(u)}
              onTraktConfigChange={() => void refreshAuthConfig()}
              onCatalogRefresh={() => Promise.all([refreshBackendCatalog(), refreshPrivateIPTV()]).then(() => {})}
            />
          )
        )}

        {nav === 'account' && !q && (
          <AccountView
            user={currentUser}
            supabaseEnabled={supabaseEnabled}
            supabaseUrl={supabaseUrl}
            traktEnabled={traktEnabled}
            traktOAuthEnabled={traktOAuthEnabled}
            catalog={effectiveCatalog}
            topGenres={recTopGenres.length > 0 ? recTopGenres : tasteProfile.topGenres}
            loginPrompt={loginPrompt}
            userPrefs={userPrefs}
            onUpdateUserPrefs={persistUserPrefs}
            onOpenSetupWizard={() => setForceSetupOpen(true)}
            onAuthChange={(u) => void syncUserState(u)}
            onTraktConfigChange={() => void refreshAuthConfig()}
            onCatalogRefresh={() => Promise.all([refreshBackendCatalog(), refreshPrivateIPTV()]).then(() => {})}
          />
        )}
        </div>
        )}
      </main>

      {isApproved && (forceSetupOpen || shouldShowOnboardingWizard(currentUser, userPrefs)) && (
        <OnboardingWizard
          initialPrefs={userPrefs ?? defaultUserPreferences()}
          catalog={effectiveCatalog}
          liveChannels={mergedLiveChannels}
          saving={savingPrefs}
          onComplete={(next) => {
            void persistUserPrefs(next)
            setForceSetupOpen(false)
          }}
          onSkip={() => {
            const base = userPrefs ?? defaultUserPreferences()
            void persistUserPrefs({ ...base, onboardingSkipped: true })
            setForceSetupOpen(false)
          }}
        />
      )}

      {/* Add Channel Dialog */}
      <dialog ref={channelDialogRef} class="modal-dialog channel-dialog" closedby="any" aria-labelledby="channelDialogTitle">
        <div class="channel-modal-shell">
          <div class="player-top">
            <div>
              <h2 class="player-title" id="channelDialogTitle">
                Manage Live Channels
              </h2>
              <div class="channel-modal-sub">
                <span class="settings-source-badge">{liveSourceModeLabel}</span>
                <span>{mergedLiveChannels.length} channels available · {pinnedChannelIds.length} pinned</span>
              </div>
            </div>
            <button type="button" class="icon-btn" aria-label="Close channel manager" onClick={() => channelDialogRef.current?.close()}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div class="channel-modal-toolbar">
            <input
              type="search"
              class="settings-input"
              placeholder={`Search ${liveSourceModeLabel} stations…`}
              aria-label="Search live channels to pin"
              value={pinSearchQuery}
              onInput={(e) => {
                setPinSearchQuery((e.currentTarget as HTMLInputElement).value)
                setPinVisibleLimit(80)
              }}
            />
            <div class="channel-modal-cats" role="tablist" aria-label="Filter pin channels by group">
              {(['All', 'Favourites', 'Entertainment', 'Sports', 'Kids', 'News', 'Movies', 'Documentary', 'Music'] as const).map((cat) => (
                <button
                  key={`pin-cat-${cat}`}
                  type="button"
                  role="tab"
                  aria-selected={pinCategoryFilter === cat}
                  class={`channel-cat-tab${pinCategoryFilter === cat ? ' active' : ''}`}
                  onClick={() => {
                    setPinCategoryFilter(cat)
                    setPinVisibleLimit(80)
                  }}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
          <div class="channel-picker-list">
            {(() => {
              const qLow = pinSearchQuery.trim().toLowerCase()
              const filtered = rankDirectoryChannels(mergedLiveChannels, pinnedChannelIds, tasteProfile.topChannels).filter((ch) => {
                const pinned = pinnedChannelIds.includes(ch.id)
                if (pinCategoryFilter === 'Favourites' && !pinned) return false
                if (pinCategoryFilter !== 'All' && pinCategoryFilter !== 'Favourites') {
                  if (classifyLiveChannelTabCategory(ch) !== pinCategoryFilter) return false
                }
                if (qLow) {
                  return (
                    (ch.name ?? '').toLowerCase().includes(qLow) ||
                    (ch.category ?? '').toLowerCase().includes(qLow) ||
                    (ch.nowPlaying ?? '').toLowerCase().includes(qLow)
                  )
                }
                return true
              })
              const shown = filtered.slice(0, pinVisibleLimit)
              return (
                <>
                  {shown.length === 0 ? (
                    <div class="cinema-epg-empty" style="padding: 18px 0">
                      No stations match “{pinSearchQuery.trim() || pinCategoryFilter}”.
                    </div>
                  ) : (
                    shown.map((ch) => {
                      const pinned = pinnedChannelIds.includes(ch.id)
                      const tabCat = classifyLiveChannelTabCategory(ch)
                      const qCount = ch.mirrors?.length ?? 0
                      return (
                        <div key={ch.id} class="channel-picker-item">
                          <div class="channel-picker-info">
                            <span class="channel-picker-name">{ch.name}</span>
                            <span class="channel-picker-meta">
                              {tabCat}
                              {qCount > 1 ? ` · ${qCount} qualities` : ''}
                              {ch.nowPlaying ? ` · ${ch.nowPlaying}` : ''}
                            </span>
                          </div>
                          <button
                            type="button"
                            class={`channel-toggle-btn${pinned ? ' active' : ''}`}
                            onClick={() => togglePinChannel(ch.id)}
                          >
                            {pinned ? 'Pinned ✓' : '+ Pin'}
                          </button>
                        </div>
                      )
                    })
                  )}
                  {filtered.length > pinVisibleLimit && (
                    <div class="channel-picker-more">
                      <button
                        type="button"
                        class="btn-secondary compact-btn"
                        onClick={() => setPinVisibleLimit((c) => c + 80)}
                      >
                        Show More ({filtered.length - pinVisibleLimit} remaining)
                      </button>
                    </div>
                  )}
                </>
              )
            })()}
          </div>
        </div>
      </dialog>
    </>
  )
}

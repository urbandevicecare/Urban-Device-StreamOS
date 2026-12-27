import { useEffect, useMemo, useRef, useState, type FC } from 'hono/jsx'
import {
  ApiClient,
  type ApiMediaItem,
  type AuthUser,
  type EpgRowDTO,
  type FavoriteTeamDTO,
  type LiveChannelDTO,
  type LivePopularUpcomingItemDTO,
  type MatchFixtureDTO,
  type MatchHighlightDTO,
  type MatchReminderDTO,
  type MatchReplayDTO,
  type PrivateIPTVItemDTO,
  type UserIPTVSourceHealthDTO,
} from '../data/apiClient'
import { stopAllActivePlayback } from '../data/activePlayback'
import type { BrowseNavTab } from '../data/browseProps'
import type { ContinueWatchingItem, SportGame, TitleItem } from '../data/catalog'
import { buildTitleDetailUrl } from '../data/freeStreams'
import { hideIfFallbackImage, sanitizeImageUrl } from '../data/imageUrl'
import {
  findDeepLinkChannel,
  findDeepLinkFixture,
  findDeepLinkReplay,
  parsePendingLauncherDeepLink,
  type PendingLauncherDeepLink,
} from '../data/launcherDeepLink'
import {
  classifyLiveChannelTabCategory,
  deduplicateCatalogItems,
  matchesGenreKeywords,
  selectRealMoviesForView,
  selectRealSeriesForView,
} from '../data/mediaSeparation'
import {
  computeTasteProfile,
  emptyWatchPrefs,
  loadWatchPrefs,
  recordChannelWatch,
  recordLeagueWatch,
  recordTitleWatch,
  saveWatchPrefs,
  type WatchPrefs,
} from '../data/personalization'
import { isPlaceholderDescription } from '../data/playerMeta'
import { isProviderAlertDismissed } from '../data/providerAlerts'
import {
  getNavigatorDownlinkMbps,
  loadPreferredStreamQuality,
  orderMirrorsForQualityPreference,
} from '../data/qualityPreference'
import { useRotatingSpotlight } from '../data/spotlightCarousel'
import { switchToYouTubeTvApp, tvScrollBehavior } from '../data/tvEnv'
import { focusInitialTvTarget } from '../data/tvSpatialNav'
import { preloadTvArtwork, readTvSpaCache, writeTvSpaCache } from '../data/tvSpaCache'
import {
  getLocalShowRecord,
  getSavedEpisodeResumeSeconds,
  listLocalContinueWatching,
  mergeContinueWatchingLists,
  saveLocalEpisodeProgress,
} from '../data/watchHistory'
import type { ActivePlayerPayload } from './MediaPlayerStage'
import type { PlayerLaunchPayload } from './views/LiveTvView'

const MAX_TV_ROW_ITEMS = 20

const NAV_PATHS: Record<BrowseNavTab, string> = {
  all: '/',
  channels: '/live-tv',
  sports: '/sports',
  anime: '/anime',
  series: '/series',
  movies: '/movies',
  mylist: '/my-list',
  account: '/account',
}

const TV_NAV_ITEMS: Array<[BrowseNavTab, string]> = [
  ['all', 'Home'],
  ['channels', 'Live TV'],
  ['sports', 'Sports'],
  ['movies', 'Movies'],
  ['series', 'Series'],
  ['anime', 'Anime'],
  ['mylist', 'My List'],
]

const TV_GENRE_FILTERS: Array<{ label: string; keywords: readonly string[] }> = [
  { label: 'All', keywords: [] },
  { label: 'Action', keywords: ['action', 'adventure', 'martial'] },
  { label: 'Comedy', keywords: ['comedy'] },
  { label: 'Drama', keywords: ['drama', 'romance'] },
  { label: 'Sci-Fi', keywords: ['sci-fi', 'science fiction', 'cyberpunk', 'mecha'] },
  { label: 'Thriller', keywords: ['thriller', 'crime', 'mystery', 'horror'] },
  { label: 'Fantasy', keywords: ['fantasy', 'cultivation', 'xianxia', 'magic'] },
]

function navFromPath(pathname: string): BrowseNavTab {
  if (pathname === '/tv' || pathname === '/tv/') return 'all'
  const entry = (Object.entries(NAV_PATHS) as Array<[BrowseNavTab, string]>).find(([, p]) => p === pathname)
  return entry ? entry[0] : 'all'
}

function mapPrivateItemToMedia(v: PrivateIPTVItemDTO): ApiMediaItem {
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
  const has4k = mirrorSources.some((s) => s.quality === '4K' || s.label.toLowerCase().includes('4k'))
  return {
    id: v.id,
    title: v.name,
    type: isSeries ? 'Series' : 'Movie',
    category: isSeries ? 'series' : 'movies',
    format: isSeries ? 'series' : 'movie',
    origin: 'real',
    provider: 'iptv',
    badge: v.groupTitle || (v.provider === 'viu' ? 'Viu' : 'SkyCast'),
    genres: [v.groupTitle || 'IPTV', isSeries ? 'Series' : 'Movie'],
    rating: has4k ? '4K' : 'HD',
    year: 2025,
    episodesCount: 1,
    seasonsCount: 1,
    duration: isSeries ? 'Series' : 'Movie',
    studio: v.provider === 'viu' ? 'Viu' : v.provider === 'xtream' ? 'SkyCast' : 'My IPTV',
    quality: has4k ? '4K' : 'HD',
    desc: (v.description ?? '').trim(),
    poster: v.logoUrl || '',
    backdrop: v.backdrop || v.logoUrl || '',
    ambient: 'rgba(64, 112, 184, 0.28)',
    suggestions: [],
    sources: mirrorSources,
  }
}

function mapPrivateChannelToLive(ch: PrivateIPTVItemDTO, idx: number): LiveChannelDTO {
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

function deriveSportsFromChannels(channels: LiveChannelDTO[]): SportGame[] {
  return channels
    .filter((ch) => (ch.category ?? '').toLowerCase() === 'sports')
    .slice(0, 12)
    .map((ch, idx) => ({
      id: ch.id,
      title: ch.name,
      subtitle: ch.nowPlaying || 'Live Sports Broadcast',
      status: 'live' as const,
      cssClass: ['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4],
      ambient: 'rgba(16, 135, 92, 0.3)',
      league: ch.category || 'Sports',
      channelName: ch.name,
    }))
}

function renderRailIcon(kind: string) {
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
          <path d="M7 3v18M17 3v18M3 12h18" />
        </svg>
      )
    case 'mylist':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
        </svg>
      )
    case 'yt':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M23 7s-.2-1.6-.9-2.3c-.9-.9-1.9-.9-2.4-1C16.4 3.5 12 3.5 12 3.5s-4.4 0-7.7.2c-.5.1-1.5.1-2.4 1C1.2 5.4 1 7 1 7S.8 8.9.8 10.7v1.7C.8 14.3 1 16.2 1 16.2s.2 1.6.9 2.3c.9.9 2.1.9 2.6 1 1.9.2 7.5.2 7.5.2s4.4 0 7.7-.2c.5-.1 1.5-.1 2.4-1 .7-.7.9-2.3.9-2.3s.2-1.9.2-3.8v-1.7C23.2 8.9 23 7 23 7zM9.8 14.7V8.3l6.1 3.2-6.1 3.2z" />
        </svg>
      )
    default:
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20c1.5-4 14.5-4 16 0" />
        </svg>
      )
  }
}

interface TvPosterCardProps {
  item: TitleItem
  onFocusArtwork: (url: string) => void
  onPrivateOpen?: (item: TitleItem) => void
}

function TvPosterCard({ item, onFocusArtwork, onPrivateOpen }: TvPosterCardProps) {
  const apiItem = item as ApiMediaItem
  const isTraktPreview = apiItem.provider === 'trakt_preview'
  const detailHref = isTraktPreview || apiItem.provider === 'cinehd' ? buildTitleDetailUrl(apiItem) : `/title/${item.id}`
  const artSrc = item.poster || item.backdrop
  const focusArt = item.backdrop || item.poster
  return (
    <a
      href={onPrivateOpen ? '#' : detailHref}
      tabIndex={0}
      class="poster-card interactive-card"
      onClick={
        onPrivateOpen
          ? (e: Event) => {
              e.preventDefault()
              onPrivateOpen(item)
            }
          : undefined
      }
      onFocus={() => {
        if (focusArt) onFocusArtwork(focusArt)
      }}
    >
      <div class="card-frame poster-frame">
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
        {item.badge && <span class={`poster-badge${item.badgeType === 'new' ? ' new' : ''}`}>{item.badge}</span>}
      </div>
      <div class="poster-name">{item.title}</div>
    </a>
  )
}

function TvShelf({ title, eyebrow, children }: { title: string; eyebrow?: string; children: unknown }) {
  return (
    <section class="content-section">
      <div class="section-header">
        <div>
          {eyebrow && <div class="eyebrow-tag">{eyebrow}</div>}
          <h2 class="section-title">{title}</h2>
        </div>
      </div>
      <div class="row-carousel">
        <div class="row-track">{children}</div>
      </div>
    </section>
  )
}

type AccountViewComp = typeof import('./views/AccountView').default
type LiveTvViewComp = typeof import('./views/LiveTvView').default
type SportsViewComp = typeof import('./views/SportsView').default
type WatchPlayerViewComp = typeof import('./WatchPlayerView').default

export interface TvBrowseShellProps {
  initialNav?: BrowseNavTab
}

export default function TvBrowseShell({ initialNav = 'all' }: TvBrowseShellProps) {
  const [nav, setNav] = useState<BrowseNavTab>(initialNav)
  const [catalog, setCatalog] = useState<ApiMediaItem[]>([])
  const [liveChannels, setLiveChannels] = useState<LiveChannelDTO[]>([])
  const [privateIptvLive, setPrivateIptvLive] = useState<LiveChannelDTO[]>([])
  const [privateIptvVod, setPrivateIptvVod] = useState<ApiMediaItem[]>([])
  const [privateIptvEpgRows, setPrivateIptvEpgRows] = useState<EpgRowDTO[]>([])
  const [providerAlerts, setProviderAlerts] = useState<UserIPTVSourceHealthDTO[]>([])
  const [providerAlertDismissed, setProviderAlertDismissed] = useState<boolean>(false)
  const [liveEpgRows, setLiveEpgRows] = useState<EpgRowDTO[]>([])
  const [livePopularUpcoming, setLivePopularUpcoming] = useState<LivePopularUpcomingItemDTO[]>([])
  const [matchReplays, setMatchReplays] = useState<MatchReplayDTO[]>([])
  const [matchHighlights, setMatchHighlights] = useState<MatchHighlightDTO[]>([])
  const [matchFixtures, setMatchFixtures] = useState<MatchFixtureDTO[]>([])
  const [upcomingFixtures, setUpcomingFixtures] = useState<MatchFixtureDTO[]>([])
  const [favoriteTeams, setFavoriteTeams] = useState<FavoriteTeamDTO[]>([])
  const [matchReminders, setMatchReminders] = useState<MatchReminderDTO[]>([])
  const [replayLeagues, setReplayLeagues] = useState<string[]>([])
  const [replaysRefreshing, setReplaysRefreshing] = useState<boolean>(false)
  const [continueWatching, setContinueWatching] = useState<ContinueWatchingItem[]>([])
  const [myList, setMyList] = useState<string[]>([])
  const [favorites, setFavorites] = useState<string[]>([])
  const [pinnedChannelIds, setPinnedChannelIds] = useState<string[]>([])
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null)
  const [authResolved, setAuthResolved] = useState<boolean>(false)
  const [supabaseEnabled, setSupabaseEnabled] = useState<boolean>(false)
  const [supabaseUrl, setSupabaseUrl] = useState<string | undefined>(undefined)
  const [traktEnabled, setTraktEnabled] = useState<boolean>(false)
  const [traktOAuthEnabled, setTraktOAuthEnabled] = useState<boolean>(false)
  const [inAndroidHub, setInAndroidHub] = useState<boolean>(false)
  const [watchPrefs, setWatchPrefs] = useState<WatchPrefs>(emptyWatchPrefs)
  const [genreIdx, setGenreIdx] = useState<number>(0)
  const [searchOpen, setSearchOpen] = useState<boolean>(false)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [searchLoading, setSearchLoading] = useState<boolean>(false)
  const [remoteSearchItems, setRemoteSearchItems] = useState<ApiMediaItem[]>([])
  const [activeWatch, setActiveWatch] = useState<ActivePlayerPayload | null>(null)

  const [AccountComp, setAccountComp] = useState<AccountViewComp | null>(null)
  const [LiveTvComp, setLiveTvComp] = useState<LiveTvViewComp | null>(null)
  const [SportsComp, setSportsComp] = useState<SportsViewComp | null>(null)
  const [WatchComp, setWatchComp] = useState<WatchPlayerViewComp | null>(null)

  const catalogWarmAtRef = useRef<number>(0)
  const liveTvWarmAtRef = useRef<number>(0)
  const sportsWarmAtRef = useRef<number>(0)
  const inFlightWarmRef = useRef<{
    catalog: Promise<void> | null
    livetv: Promise<void> | null
    sports: Promise<void> | null
  }>({ catalog: null, livetv: null, sports: null })
  const currentUserRef = useRef<AuthUser | null>(null)
  const myListRef = useRef<string[]>([])
  const favoritesRef = useRef<string[]>([])
  const lastFocusedBeforeWatchRef = useRef<HTMLElement | null>(null)
  const focusArtTimerRef = useRef<number | null>(null)
  const idleWarmTimerRef = useRef<number | null>(null)
  const idleChunkTimerRef = useRef<number | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const pendingLauncherLinkRef = useRef<PendingLauncherDeepLink | null>(null)

  currentUserRef.current = currentUser
  myListRef.current = myList
  favoritesRef.current = favorites

  const isApproved = Boolean(currentUser && currentUser.status === 'approved')
  const isLoggedIn = Boolean(currentUser)

  const loadAccountChunk = () => {
    if (AccountComp) return
    void import('./views/AccountView').then((mod) => setAccountComp(() => mod.default))
  }
  const loadLiveTvChunk = () => {
    if (LiveTvComp) return
    void import('./views/LiveTvView').then((mod) => setLiveTvComp(() => mod.default))
  }
  const loadSportsChunk = () => {
    if (SportsComp) return
    void import('./views/SportsView').then((mod) => setSportsComp(() => mod.default))
  }
  const loadWatchChunk = () => {
    if (WatchComp) return
    void import('./WatchPlayerView').then((mod) => setWatchComp(() => mod.default))
  }

  useEffect(() => {
    if (nav === 'channels') loadLiveTvChunk()
    if (nav === 'sports') loadSportsChunk()
    if (nav === 'account' || (authResolved && !isApproved)) loadAccountChunk()
  }, [nav, authResolved, isApproved])

  useEffect(() => {
    if (activeWatch) loadWatchChunk()
  }, [activeWatch])

  const scheduleFocusArtworkPreload = (rawUrl: string) => {
    if (typeof window === 'undefined' || !rawUrl) return
    if (focusArtTimerRef.current !== null) {
      window.clearTimeout(focusArtTimerRef.current)
    }
    focusArtTimerRef.current = window.setTimeout(() => {
      focusArtTimerRef.current = null
      preloadTvArtwork([sanitizeImageUrl(rawUrl)], 1)
    }, 300)
  }

  const warmCatalogSlice = (): Promise<void> => {
    if (inFlightWarmRef.current.catalog) return inFlightWarmRef.current.catalog
    const task = ApiClient.getCatalog()
      .then((res) => {
        if (res.ok && Array.isArray(res.items) && res.items.length > 0) {
          catalogWarmAtRef.current = Date.now()
          setCatalog(res.items)
          writeTvSpaCache({ catalog: res.items })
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
          writeTvSpaCache(patch)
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
        writeTvSpaCache(patch)
      })
      .catch(() => {})
      .finally(() => {
        inFlightWarmRef.current.sports = null
      })
    inFlightWarmRef.current.sports = task
    return task
  }

  const ensureTvTabDataWarm = async (targetNav: BrowseNavTab, preloadRemaining = false) => {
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
    if (tasks.length > 0) await Promise.all(tasks)
    if (preloadRemaining && typeof window !== 'undefined') {
      if (idleWarmTimerRef.current !== null) window.clearTimeout(idleWarmTimerRef.current)
      idleWarmTimerRef.current = window.setTimeout(() => {
        idleWarmTimerRef.current = null
        if (catalogWarmAtRef.current === 0) void warmCatalogSlice()
        if (liveTvWarmAtRef.current === 0) void warmLiveTvSlice()
        if (sportsWarmAtRef.current === 0) void warmSportsSlice()
      }, 1200)
    }
  }

  const refreshPrivateIPTV = async () => {
    try {
      const res = await ApiClient.getUserIPTVPlaylist()
      if (!res?.ok) return
      const live = Array.isArray(res.live) ? res.live : []
      const vod = Array.isArray(res.vod) ? res.vod : []
      setPrivateIptvLive(live.map((ch, idx) => mapPrivateChannelToLive(ch, idx)))
      setPrivateIptvEpgRows(Array.isArray(res.epgRows) ? res.epgRows : [])
      setPrivateIptvVod(deduplicateCatalogItems(vod.map(mapPrivateItemToMedia)))
      if (Array.isArray(res.sourceStatuses)) {
        const broken = res.sourceStatuses.filter((s) => s.status === 'unavailable')
        setProviderAlerts(broken)
        setProviderAlertDismissed(broken.length > 0 && isProviderAlertDismissed(broken))
      }
    } catch {
      // keep existing catalog
    }
  }

  const refreshUserLists = async () => {
    try {
      const [cwRes, listRes] = await Promise.all([
        ApiClient.getContinueWatching().catch(() => null),
        ApiClient.getLists().catch(() => null),
      ])
      if (cwRes?.ok && Array.isArray(cwRes.items)) {
        setContinueWatching(mergeContinueWatchingLists(cwRes.items, listLocalContinueWatching()))
      }
      if (listRes?.ok) {
        if (Array.isArray(listRes.myList)) setMyList(listRes.myList)
        if (Array.isArray(listRes.favorites)) setFavorites(listRes.favorites)
      }
    } catch {
      // ignore
    }
  }

  const refreshSportsPrefs = async () => {
    if (!currentUserRef.current || currentUserRef.current.status !== 'approved') return
    try {
      const res = await ApiClient.getSportsPreferences()
      if (res?.ok) {
        if (Array.isArray(res.favoriteTeams)) setFavoriteTeams(res.favoriteTeams)
        if (Array.isArray(res.reminders)) setMatchReminders(res.reminders)
      }
    } catch {
      // ignore
    }
  }

  const syncUserState = async (user: AuthUser | null) => {
    setCurrentUser(user)
    if (user && user.status !== 'rejected') {
      await Promise.all([refreshUserLists(), refreshPrivateIPTV(), refreshSportsPrefs()])
    } else {
      setContinueWatching(listLocalContinueWatching())
      setMyList([])
      setFavorites([])
      setPrivateIptvLive([])
      setPrivateIptvVod([])
      setPrivateIptvEpgRows([])
      setProviderAlerts([])
      setFavoriteTeams([])
      setMatchReminders([])
    }
  }

  const switchNav = (nextNav: BrowseNavTab) => {
    stopAllActivePlayback()
    setActiveWatch(null)
    setSearchOpen(false)
    setSearchQuery('')
    setGenreIdx(0)
    if (nextNav === 'mylist' && !isLoggedIn) {
      setNav('account')
      loadAccountChunk()
      if (typeof window !== 'undefined') {
        window.history.pushState({ nav: 'account' }, '', '/account?next=%2Fmy-list')
      }
      return
    }
    setNav(nextNav)
    if (nextNav === 'channels') loadLiveTvChunk()
    if (nextNav === 'sports') loadSportsChunk()
    if (nextNav === 'account') loadAccountChunk()
    if (typeof window !== 'undefined') {
      const targetPath = NAV_PATHS[nextNav]
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ nav: nextNav }, '', targetPath)
      }
      void ensureTvTabDataWarm(nextNav, false)
      window.scrollTo({ top: 0, behavior: tvScrollBehavior() })
      window.requestAnimationFrame(() => {
        const active = document.activeElement
        if (!active || active === document.body || active === document.documentElement) {
          focusInitialTvTarget()
        }
      })
    }
  }

  const closeActiveWatch = () => {
    stopAllActivePlayback()
    setActiveWatch(null)
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const prev = lastFocusedBeforeWatchRef.current
        if (prev && prev.isConnected) {
          prev.focus({ preventScroll: true })
        } else {
          focusInitialTvTarget()
        }
      })
    }
  }

  const effectiveCatalog = useMemo(
    () => (privateIptvVod.length > 0 ? deduplicateCatalogItems([...privateIptvVod, ...catalog]) : catalog),
    [privateIptvVod, catalog],
  )

  const mergedLiveChannels = useMemo(() => {
    if (privateIptvLive.length === 0) return liveChannels
    const seen = new Set(privateIptvLive.map((c) => c.id))
    return [...privateIptvLive, ...liveChannels.filter((c) => !seen.has(c.id))]
  }, [privateIptvLive, liveChannels])

  const mergedEpgRows = useMemo(() => {
    if (privateIptvEpgRows.length === 0) return liveEpgRows
    const seen = new Set(privateIptvEpgRows.map((r) => r.channel.id))
    return [...privateIptvEpgRows, ...liveEpgRows.filter((r) => !seen.has(r.channel.id))]
  }, [privateIptvEpgRows, liveEpgRows])

  const openPlayer = (data: PlayerLaunchPayload, item?: TitleItem) => {
    const mediaId = item?.id ?? data.mediaItemId
    const apiItem = (item ?? (mediaId ? effectiveCatalog.find((x) => x.id === mediaId) : undefined)) as ApiMediaItem | undefined
    const isPrivateIPTV =
      apiItem?.provider === 'iptv' ||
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

    const primarySource = apiItem?.sources?.[0]
    const allSources = apiItem?.sources ?? []
    const itemMirrors = allSources.map((s) => s.url).filter(Boolean)
    const itemMirrorLabels = allSources.map((s) => s.label).filter(Boolean)
    const localRec = mediaId ? getLocalShowRecord(mediaId) : null
    const resumeEpNum = localRec?.lastEpisode ?? primarySource?.episode ?? 1
    const resumeSeconds =
      !data.channelId && mediaId
        ? getSavedEpisodeResumeSeconds(mediaId, localRec?.lastSeason ?? 1, resumeEpNum)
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
      mediaItemId: mediaId,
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
    if (currentUserRef.current && currentUserRef.current.status !== 'rejected') {
      void ApiClient.recordProgress({
        mediaItemId: enriched.mediaItemId,
        channelId: enriched.channelId,
        progressPct: Math.max(15, enriched.progress || 15),
      }).catch(() => {})
    }
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      lastFocusedBeforeWatchRef.current = document.activeElement
    }
    loadWatchChunk()
    setActiveWatch(() => {
      stopAllActivePlayback()
      return enriched
    })
  }

  const toggleMyList = async (id: string) => {
    if (!isLoggedIn) {
      switchNav('account')
      return
    }
    try {
      const res = await ApiClient.toggleList(id, 'mylist')
      if (res.ok && Array.isArray(res.myList)) setMyList(res.myList)
    } catch {
      // ignore
    }
  }

  const handleToggleFavoriteTeam = async (teamName: string, teamLogo?: string) => {
    if (!isApproved) return
    try {
      const res = await ApiClient.toggleFavoriteTeam(teamName, teamLogo)
      if (res.ok && Array.isArray(res.favoriteTeams)) setFavoriteTeams(res.favoriteTeams)
    } catch {
      // ignore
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
    if (!isApproved) return
    try {
      const res = await ApiClient.toggleMatchReminder(payload)
      if (res.ok && Array.isArray(res.reminders)) setMatchReminders(res.reminders)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    setWatchPrefs(loadWatchPrefs())
    setContinueWatching(listLocalContinueWatching())
    if (typeof window !== 'undefined') {
      if (window.AndroidHub) setInAndroidHub(true)
      const params = new URLSearchParams(window.location.search)
      const deepLink = parsePendingLauncherDeepLink(window.location.pathname, window.location.search)
      if (deepLink) {
        pendingLauncherLinkRef.current = deepLink
        setNav(deepLink.nav === 'livetv' ? 'channels' : 'sports')
      }
      const qParam = params.get('q')
      if (qParam && qParam.trim() !== '') {
        setSearchOpen(true)
        setSearchQuery(qParam.trim())
      }
      try {
        const rawPinned = localStorage.getItem('streamos_pinned_channels_v1')
        if (rawPinned) {
          const parsed = JSON.parse(rawPinned) as unknown
          if (Array.isArray(parsed)) setPinnedChannelIds(parsed.filter((x): x is string => typeof x === 'string'))
        }
      } catch {
        // ignore
      }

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

      const initialTarget = deepLink
        ? deepLink.nav === 'livetv'
          ? 'channels'
          : 'sports'
        : navFromPath(window.location.pathname)
      void ensureTvTabDataWarm(initialTarget, true)

      idleChunkTimerRef.current = window.setTimeout(() => {
        idleChunkTimerRef.current = null
        loadLiveTvChunk()
      }, 1500)

      window.requestAnimationFrame(() => {
        const active = document.activeElement
        if (!active || active === document.body || active === document.documentElement) {
          focusInitialTvTarget()
        }
      })
    }

    const initAuth = async () => {
      try {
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
              // ignore invalid token
            }
          }
        }
        const me = await ApiClient.getMe()
        setSupabaseEnabled(Boolean(me.supabaseEnabled))
        setSupabaseUrl(me.supabaseUrl)
        setTraktEnabled(Boolean(me.traktEnabled))
        setTraktOAuthEnabled(Boolean(me.traktOAuthEnabled))
        await syncUserState(me.authenticated && me.user ? me.user : null)
      } catch {
        // offline
      } finally {
        setAuthResolved(true)
      }
    }
    void initAuth()

    const onPopState = () => {
      stopAllActivePlayback()
      setActiveWatch(null)
      setSearchOpen(false)
      setSearchQuery('')
      setNav(navFromPath(window.location.pathname))
    }

    const onTvLinkClick = (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return
      const target = ev.target as HTMLElement | null
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return
      const href = anchor.getAttribute('href') || ''
      if (!href.startsWith('/')) return
      try {
        const url = new URL(href, window.location.origin)
        if (url.origin !== window.location.origin) return
        if (new Set(Object.values(NAV_PATHS)).has(url.pathname)) {
          ev.preventDefault()
          switchNav(navFromPath(url.pathname))
        }
      } catch {
        // ignore
      }
    }

    window.addEventListener('popstate', onPopState)
    document.addEventListener('click', onTvLinkClick, true)
    return () => {
      window.removeEventListener('popstate', onPopState)
      document.removeEventListener('click', onTvLinkClick, true)
      if (focusArtTimerRef.current !== null) window.clearTimeout(focusArtTimerRef.current)
      if (idleWarmTimerRef.current !== null) window.clearTimeout(idleWarmTimerRef.current)
      if (idleChunkTimerRef.current !== null) window.clearTimeout(idleChunkTimerRef.current)
    }
  }, [])

  useEffect(() => {
    window.handleBack = () => {
      if (activeWatch) {
        closeActiveWatch()
        return true
      }
      if (searchOpen) {
        setSearchOpen(false)
        setSearchQuery('')
        return true
      }
      return false
    }
    return () => {
      delete window.handleBack
    }
  }, [activeWatch, searchOpen])

  useEffect(() => {
    if (!searchOpen) return
    const q = searchQuery.trim()
    if (q.length < 2) {
      setRemoteSearchItems([])
      setSearchLoading(false)
      return
    }
    const timer = window.setTimeout(() => {
      setSearchLoading(true)
      Promise.all([
        ApiClient.searchCatalog(q).catch(() => null),
        ApiClient.searchFreeStreams(q, undefined, 1).catch(() => null),
      ])
        .then(([catRes, freeRes]) => {
          const merged = [
            ...(catRes?.ok && Array.isArray(catRes.items) ? catRes.items : []),
            ...(freeRes?.ok && Array.isArray(freeRes.items) ? freeRes.items : []),
          ]
          setRemoteSearchItems(deduplicateCatalogItems(merged))
        })
        .finally(() => setSearchLoading(false))
    }, 280)
    return () => window.clearTimeout(timer)
  }, [searchOpen, searchQuery])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.AndroidHub?.syncWatchNextMyList) return
    const items = myList
      .map((id) => effectiveCatalog.find((x) => x.id === id))
      .filter((it): it is ApiMediaItem => Boolean(it))
      .slice(0, 12)
      .map((it) => ({
        id: it.id,
        title: it.title,
        subtitle: it.desc || it.type,
        posterUrl: sanitizeImageUrl(it.backdrop || it.poster),
        deepLinkPath: buildTitleDetailUrl(it, true),
        year: it.year || 0,
      }))
    try {
      window.AndroidHub.syncWatchNextMyList(JSON.stringify(items))
    } catch {
      // ignore
    }
  }, [myList, effectiveCatalog])

  useEffect(() => {
    const pending = pendingLauncherLinkRef.current
    if (!pending) return
    const consume = () => {
      pendingLauncherLinkRef.current = null
      if (typeof window !== 'undefined') window.history.replaceState(null, '', window.location.pathname)
    }
    if (pending.nav === 'livetv') {
      const ch = findDeepLinkChannel(pending, mergedLiveChannels)
      if (!ch?.streamUrl) return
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
      if (fx?.matchedChannels?.[0]?.streamUrl) {
        const mc = fx.matchedChannels[0]
        consume()
        openPlayer({
          title: fx.title,
          subtitle: `${fx.competition} • ${mc.channelName}`,
          backdrop: fx.coverUrl || mc.logoUrl || '',
          progress: 0,
          timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
          channelId: mc.channelId,
          league: fx.competition,
          streamUrl: mc.streamUrl,
          autoFullscreen: true,
        })
        return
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
          sportsReplayMirrors: (rp.mirrors ?? []).map((m) => ({ label: m.label, url: m.url, embedUrl: m.embedUrl })),
          autoFullscreen: true,
        })
      }
    }
  }, [mergedLiveChannels, matchFixtures, upcomingFixtures, matchReplays])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const urls: Array<string | undefined> = []
      if (nav === 'channels' || nav === 'sports') {
        for (const ch of mergedLiveChannels.slice(0, 12)) {
          urls.push(sanitizeImageUrl(ch.logoUrl || ch.nowIcon || ''))
        }
      } else {
        const pool: ApiMediaItem[] =
          nav === 'movies'
            ? effectiveCatalog.filter((i) => i.format === 'movie' && i.category !== 'anime')
            : nav === 'series'
              ? effectiveCatalog.filter((i) => i.format === 'series' && i.category !== 'anime')
              : nav === 'anime'
                ? effectiveCatalog.filter((i) => i.category === 'anime')
                : effectiveCatalog
        for (const it of pool.slice(0, 12)) {
          urls.push(sanitizeImageUrl(it.poster || it.backdrop))
        }
      }
      preloadTvArtwork(urls, 3)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [nav, effectiveCatalog.length, mergedLiveChannels.length])

  const tasteProfile = useMemo(
    () => computeTasteProfile(effectiveCatalog, watchPrefs, continueWatching, myList, favorites),
    [effectiveCatalog, watchPrefs, continueWatching, myList, favorites],
  )
  const hasConnectedPrivateVod = privateIptvVod.length > 0
  const moviesPool = useMemo(
    () => selectRealMoviesForView(catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile).items as ApiMediaItem[],
    [catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile],
  )
  const seriesPool = useMemo(
    () => selectRealSeriesForView(catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile).items as ApiMediaItem[],
    [catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile],
  )
  const animePool = useMemo(
    () => effectiveCatalog.filter((i) => i.category === 'anime'),
    [effectiveCatalog],
  )
  const savedPool = useMemo(
    () => myList.map((id) => effectiveCatalog.find((x) => x.id === id)).filter((x): x is ApiMediaItem => Boolean(x)),
    [myList, effectiveCatalog],
  )
  const favoritesPool = useMemo(
    () => favorites.map((id) => effectiveCatalog.find((x) => x.id === id)).filter((x): x is ApiMediaItem => Boolean(x)),
    [favorites, effectiveCatalog],
  )
  const sportsFromChannels = useMemo(() => deriveSportsFromChannels(mergedLiveChannels), [mergedLiveChannels])

  const activeCategoryPool: ApiMediaItem[] = useMemo(() => {
    if (nav === 'movies') return moviesPool
    if (nav === 'series') return seriesPool
    if (nav === 'anime') return animePool
    if (nav === 'mylist') return [...savedPool, ...favoritesPool]
    return effectiveCatalog
  }, [nav, moviesPool, seriesPool, animePool, savedPool, favoritesPool, effectiveCatalog])

  const filteredCategoryPool: ApiMediaItem[] = useMemo(() => {
    const gf = TV_GENRE_FILTERS[genreIdx % TV_GENRE_FILTERS.length]
    if (!gf || gf.keywords.length === 0) return activeCategoryPool
    const kw = [...gf.keywords]
    return activeCategoryPool.filter((it) => matchesGenreKeywords(it, kw))
  }, [activeCategoryPool, genreIdx])

  const heroCandidates: ApiMediaItem[] = useMemo(
    () => activeCategoryPool.filter((i) => Boolean(i.backdrop || i.poster)).slice(0, 6),
    [activeCategoryPool],
  )
  const spotlight = useRotatingSpotlight(heroCandidates, 0)
  const heroItem = spotlight.activeItem

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    const localItems = effectiveCatalog.filter(
      (i) => i.title.toLowerCase().includes(q) || (i.genres ?? []).some((g) => g.toLowerCase().includes(q)),
    )
    return deduplicateCatalogItems([...localItems, ...remoteSearchItems]).slice(0, 30)
  }, [searchQuery, effectiveCatalog, remoteSearchItems])

  const channelMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    return mergedLiveChannels.filter((ch) => ch.name.toLowerCase().includes(q)).slice(0, 12)
  }, [searchQuery, mergedLiveChannels])

  const handleTogglePinChannel = (channelId: string) => {
    setPinnedChannelIds((prev) => {
      const next = prev.includes(channelId) ? prev.filter((id) => id !== channelId) : [channelId, ...prev]
      try {
        localStorage.setItem('streamos_pinned_channels_v1', JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }

  const renderHero = (item: ApiMediaItem | undefined) => {
    if (!item) return null
    const art = item.backdrop || item.poster
    return (
      <section class="hero">
        {art && (
          <div class="hero-art" aria-hidden="true">
            <img src={sanitizeImageUrl(art)} alt={item.title} decoding="async" fetchPriority="high" />
          </div>
        )}
        <div class="hero-content">
          <div class="hero-badge-row">
            {item.badge && <span class="badge-tag">{item.badge}</span>}
            {(item.genres ?? []).length > 0 && (
              <span class="badge-genre">{(item.genres ?? []).slice(0, 3).join(' • ').toUpperCase()}</span>
            )}
          </div>
          <h1 class="hero-title">{item.title}</h1>
          <div class="hero-meta">
            {item.year} &nbsp;•&nbsp; {item.rating || item.quality || 'HD'}
          </div>
          {!isPlaceholderDescription(item.desc) && <p class="hero-desc">{item.desc}</p>}
          <div class="hero-actions">
            <button
              type="button"
              class="btn-primary"
              onClick={() =>
                openPlayer(
                  {
                    title: item.title,
                    subtitle: item.format === 'series' ? 'Episode 1' : item.type,
                    backdrop: art,
                    progress: 0,
                    timeText: item.duration || 'HD',
                  },
                  item,
                )
              }
            >
              ▶ PLAY
            </button>
            <a href={buildTitleDetailUrl(item)} class="btn-ghost">
              Details
            </a>
          </div>
        </div>
      </section>
    )
  }

  const renderSearchResults = () => (
    <main class="view-container">
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">SEARCH</div>
            <h2 class="section-title">
              {searchQuery.trim() ? `Results for "${searchQuery.trim()}"` : 'Type to search catalog & channels'}
            </h2>
          </div>
        </div>
        {searchLoading && <p class="hero-meta">Searching…</p>}
        {channelMatches.length > 0 && (
          <TvShelf title="Live Channels">
            {channelMatches.map((ch) => (
              <button
                key={ch.id}
                type="button"
                class="poster-card interactive-card channel-tile-expandable"
                onClick={() =>
                  openPlayer({
                    title: ch.nowPlaying || ch.name,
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
                }
              >
                <div class="card-frame poster-frame">
                  {(ch.logoUrl || ch.nowIcon) && (
                    <img src={sanitizeImageUrl(ch.logoUrl || ch.nowIcon || '')} alt={ch.name} loading="lazy" decoding="async" />
                  )}
                </div>
                <div class="poster-name">{ch.name}</div>
              </button>
            ))}
          </TvShelf>
        )}
        {searchMatches.length > 0 && (
          <div class="row-track" style="flex-wrap:wrap;gap:14px;overflow:visible;">
            {searchMatches.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </div>
        )}
      </section>
    </main>
  )

  const renderMainContent = () => {
    if (!authResolved && !currentUser && catalog.length === 0 && mergedLiveChannels.length === 0) {
      return (
        <main class="view-container">
          <section class="content-section">
            <div class="eyebrow-tag">STREAMOS TV</div>
            <p class="hero-meta">Loading your TV library…</p>
          </section>
        </main>
      )
    }

    if (searchOpen && searchQuery.trim().length > 0) {
      return renderSearchResults()
    }

    if (nav === 'account' || (authResolved && !isApproved)) {
      if (!AccountComp) {
        return (
          <main class="view-container">
            <section class="content-section">
              <p class="hero-meta">Loading Account…</p>
            </section>
          </main>
        )
      }
      return (
        <main class="view-container">
          <AccountComp
            user={currentUser}
            supabaseEnabled={supabaseEnabled}
            supabaseUrl={supabaseUrl}
            traktEnabled={traktEnabled}
            traktOAuthEnabled={traktOAuthEnabled}
            catalog={effectiveCatalog}
            topGenres={tasteProfile.topGenres}
            onAuthChange={(u) => {
              void syncUserState(u)
            }}
            onCatalogRefresh={async () => {
              await warmCatalogSlice()
            }}
          />
        </main>
      )
    }

    if (nav === 'channels') {
      if (!LiveTvComp) {
        return (
          <main class="view-container">
            <section class="content-section">
              <p class="hero-meta">Loading Live TV…</p>
            </section>
          </main>
        )
      }
      return (
        <main class="view-container">
          <LiveTvComp
            allChannels={[]}
            liveChannels={mergedLiveChannels}
            liveEpgRows={mergedEpgRows}
            popularUpcomingItems={livePopularUpcoming}
            pinnedChannelIds={pinnedChannelIds}
            matchFixtures={matchFixtures}
            upcomingFixtures={upcomingFixtures}
            matchReminders={matchReminders}
            onToggleMatchReminder={handleToggleMatchReminder}
            guidePrograms={[]}
            liveAndUpcomingSports={sportsFromChannels}
            recentReplays={[]}
            profile={tasteProfile}
            onPlay={(payload) => openPlayer(payload)}
            onTogglePinChannel={handleTogglePinChannel}
            onManageChannels={() => switchNav('account')}
            onHoverAmbient={() => {}}
          />
        </main>
      )
    }

    if (nav === 'sports') {
      if (!SportsComp) {
        return (
          <main class="view-container">
            <section class="content-section">
              <p class="hero-meta">Loading Sports…</p>
            </section>
          </main>
        )
      }
      return (
        <main class="view-container">
          <SportsComp
            liveChannels={mergedLiveChannels}
            liveEpgRows={mergedEpgRows}
            liveAndUpcoming={sportsFromChannels}
            replays={[]}
            matchFixtures={matchFixtures}
            upcomingFixtures={upcomingFixtures}
            favoriteTeams={favoriteTeams}
            matchReminders={matchReminders}
            onToggleFavoriteTeam={handleToggleFavoriteTeam}
            onToggleMatchReminder={handleToggleMatchReminder}
            matchReplays={matchReplays}
            matchHighlights={matchHighlights}
            replayLeagues={replayLeagues}
            replaysRefreshing={replaysRefreshing}
            onRefreshReplays={() => {
              setReplaysRefreshing(true)
              void warmSportsSlice().finally(() => setReplaysRefreshing(false))
            }}
            profile={tasteProfile}
            onPlay={(payload) => openPlayer(payload)}
            onHoverAmbient={() => {}}
          />
        </main>
      )
    }

    if (nav === 'all') {
      return (
        <main class="view-container">
          {renderHero(heroItem)}
          {continueWatching.length > 0 && (
            <TvShelf title="Continue Watching" eyebrow="PICK UP WHERE YOU LEFT OFF">
              {continueWatching.slice(0, MAX_TV_ROW_ITEMS).map((cw) => {
                const match = effectiveCatalog.find((it) => it.id === cw.id)
                if (!match) return null
                return <TvPosterCard key={cw.id} item={match} onFocusArtwork={scheduleFocusArtworkPreload} />
              })}
            </TvShelf>
          )}
          {mergedLiveChannels.length > 0 && (
            <TvShelf title="Live TV On Now" eyebrow="LIVE BROADCAST">
              {mergedLiveChannels.slice(0, MAX_TV_ROW_ITEMS).map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  class="poster-card interactive-card channel-tile-expandable"
                  onClick={() =>
                    openPlayer({
                      title: ch.nowPlaying || ch.name,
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
                  }
                >
                  <div class="card-frame poster-frame">
                    {(ch.logoUrl || ch.nowIcon) && (
                      <img src={sanitizeImageUrl(ch.logoUrl || ch.nowIcon || '')} alt={ch.name} loading="lazy" decoding="async" />
                    )}
                    <span class="poster-badge new">LIVE</span>
                  </div>
                  <div class="poster-name">{ch.nowPlaying || ch.name}</div>
                </button>
              ))}
            </TvShelf>
          )}
          {moviesPool.length > 0 && (
            <TvShelf title="Trending Movies" eyebrow="MOVIES">
              {moviesPool.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
                <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
              ))}
            </TvShelf>
          )}
          {seriesPool.length > 0 && (
            <TvShelf title="Popular Series" eyebrow="SERIES">
              {seriesPool.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
                <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
              ))}
            </TvShelf>
          )}
          {animePool.length > 0 && (
            <TvShelf title="Latest Anime & Donghua" eyebrow="ANIME">
              {animePool.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
                <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
              ))}
            </TvShelf>
          )}
        </main>
      )
    }

    if (nav === 'mylist') {
      return (
        <main class="view-container">
          {renderHero(heroItem)}
          <TvShelf title={`Saved Queue (${savedPool.length})`} eyebrow="MY LIST">
            {savedPool.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
          {favoritesPool.length > 0 && (
            <TvShelf title={`Favorites (${favoritesPool.length})`} eyebrow="LIKED">
              {favoritesPool.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
                <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
              ))}
            </TvShelf>
          )}
        </main>
      )
    }

    const sectionLabel = nav === 'movies' ? 'Movies' : nav === 'series' ? 'Series' : 'Anime & Donghua'
    return (
      <main class="view-container">
        {renderHero(heroItem)}
        <section class="content-section">
          <div class="genre-filter-group">
            <div class="filter-pill" role="tablist" aria-label={`Filter ${sectionLabel} by genre`}>
              {TV_GENRE_FILTERS.map((gf, idx) => (
                <button
                  key={gf.label}
                  type="button"
                  role="tab"
                  aria-selected={idx === genreIdx ? 'true' : 'false'}
                  class={`filter-btn${idx === genreIdx ? ' active' : ''}`}
                  onClick={() => setGenreIdx(idx)}
                >
                  {gf.label}
                </button>
              ))}
            </div>
          </div>
        </section>
        {filteredCategoryPool.length > 0 && (
          <TvShelf title={`Featured & Trending ${sectionLabel}`} eyebrow={TV_GENRE_FILTERS[genreIdx]?.label.toUpperCase()}>
            {filteredCategoryPool.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
        {filteredCategoryPool.length > MAX_TV_ROW_ITEMS && (
          <TvShelf title="Top Rated">
            {filteredCategoryPool.slice(MAX_TV_ROW_ITEMS, MAX_TV_ROW_ITEMS * 2).map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
        {filteredCategoryPool.length > MAX_TV_ROW_ITEMS * 2 && (
          <TvShelf title="More to Explore">
            {filteredCategoryPool.slice(MAX_TV_ROW_ITEMS * 2, MAX_TV_ROW_ITEMS * 3).map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
      </main>
    )
  }

  return (
    <>
      {!activeWatch && (
        <>
          <nav class="tv-side-rail" aria-label="TV navigation">
            <button
              type="button"
              class={`tv-rail-item${searchOpen ? ' active' : ''}`}
              aria-label="Search"
              onClick={() => {
                if (searchOpen) setSearchQuery('')
                setSearchOpen(!searchOpen)
                if (!searchOpen) {
                  window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
                }
              }}
            >
              <span class="tv-rail-icon">{renderRailIcon('search')}</span>
              <span class="tv-rail-label">Search</span>
            </button>
            {TV_NAV_ITEMS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                class={`tv-rail-item${nav === key ? ' active' : ''}`}
                aria-label={label}
                aria-current={nav === key ? 'page' : undefined}
                onClick={() => switchNav(key)}
              >
                <span class="tv-rail-icon">{renderRailIcon(key)}</span>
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
                <span class="tv-rail-icon">{renderRailIcon('yt')}</span>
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
                {renderRailIcon('account')}
                {providerAlerts.length > 0 && !providerAlertDismissed && (
                  <span class="account-notif-bubble tv-rail-alert-dot" aria-label={`${providerAlerts.length} provider connection alert`}>
                    {providerAlerts.length}
                  </span>
                )}
              </span>
              <span class="tv-rail-label">
                {currentUser ? currentUser.displayName || currentUser.email.split('@')[0] : 'Sign In'}
              </span>
            </button>
          </nav>
          {searchOpen && (
            <div class="tv-floating-search">
              <input
                ref={searchInputRef}
                type="search"
                class="search-input"
                placeholder="Search catalog & live channels…"
                value={searchQuery}
                onInput={(e: Event) => setSearchQuery((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
          )}
        </>
      )}

      {activeWatch && WatchComp ? (
        <WatchComp
          initial={activeWatch}
          liveChannels={mergedLiveChannels}
          liveEpgRows={mergedEpgRows}
          relatedItems={effectiveCatalog.slice(0, 12)}
          isLoggedIn={isLoggedIn}
          inMyList={Boolean(activeWatch.mediaItemId && myList.includes(activeWatch.mediaItemId))}
          isAdmin={currentUser?.role === 'admin'}
          onToggleMyList={(id) => void toggleMyList(id)}
          onSelectChannel={(ch) =>
            openPlayer({
              title: ch.nowPlaying || ch.name,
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
          }
          onSelectItem={(it) =>
            openPlayer(
              {
                title: it.title,
                subtitle: it.format === 'series' ? 'Episode 1' : it.type,
                backdrop: it.backdrop || it.poster,
                progress: 0,
                timeText: it.duration || 'HD',
              },
              it,
            )
          }
          onClose={closeActiveWatch}
        />
      ) : (
        renderMainContent()
      )}
    </>
  )
}

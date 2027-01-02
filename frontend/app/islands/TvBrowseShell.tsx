import { useEffect, useMemo, useRef, useState, type FC } from 'hono/jsx'
import {
  ApiClient,
  buildHomepageFootballFeed,
  isExcludedFootballText,
  isFixtureLiveOrStartingSoon,
  isMajorEuropeanLeagueName,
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
  type UserIPTVSourceHealthDTO,
} from '../data/apiClient'
import { stopAllActivePlayback } from '../data/activePlayback'
import type { BrowseNavTab } from '../data/browseProps'
import type { ContinueWatchingItem, SportGame, TitleItem } from '../data/catalog'
import { buildTitleDetailUrl } from '../data/freeStreams'
import { fallbackImageWithProxyOnError, fallbackToOriginalImageOnError, hideIfFallbackImage, sanitizeImageUrl, upgradeHeroImageUrl, upgradePosterImageUrl } from '../data/imageUrl'
import {
  findDeepLinkChannel,
  findDeepLinkFixture,
  findDeepLinkReplay,
  parsePendingLauncherDeepLink,
  type PendingLauncherDeepLink,
} from '../data/launcherDeepLink'
import {
  classifyLiveChannelTabCategory,
  cleanDisplayTitle,
  dedupeChannelsByFamily,
  dedupeLiveHighlightsByFamily,
  deduplicateCatalogItems,
  findBestPlayableSearchMatch,
  isNonEnglishBroadcastChannel,
  matchesNavSearchFilter,
  rankDirectoryChannels,
  resolveNavSearchConfig,
  selectAfricanItemsForHome,
  selectNetflixTopRatedForHome,
  selectRealMoviesForView,
  selectRealSeriesForView,
} from '../data/mediaSeparation'
import {
  computeTasteProfile,
  emptyWatchPrefs,
  loadWatchPrefs,
  rankAdaptiveForYouTitles,
  rankLatestAndPopular,
  recordChannelWatch,
  recordLeagueWatch,
  recordTitleWatch,
  saveWatchPrefs,
  type WatchPrefs,
} from '../data/personalization'
import {
  ANIME_GENRE_SHELVES,
  buildLiveTvDiscoveryShelves,
  buildMyListUpcomingOnLiveTv,
  buildUniqueGenreShelves,
  buildViuCuratedShelves,
  HOME_GENRE_SHELVES,
  HOME_SECTIONS_EVENT,
  HOME_SECTIONS_STORAGE_KEY,
  loadHomeSectionPrefs,
  MOVIE_GENRE_SHELVES,
  normalizeShelfTitleKey,
  selectCriticallyAcclaimed,
  selectNewMovieArrivals,
  selectRecentlyAddedMovies,
  selectRecentEpisodesSeries,
  selectViuSpotlightRow,
  SERIES_GENRE_SHELVES,
  takeUniqueShelfItems,
  type HomeSectionPrefs,
} from '../data/shelfBuilder'
import {
  buildBalancedLiveTvAndFootballRow,
  buildHomeOnNowStrip,
  formatLocalClockTime,
  formatLocalScheduleLabel,
} from '../data/homeSpotlight'
import { buildHeroDescription, isPlaceholderDescription, truncateHeroDescription } from '../data/playerMeta'
import { isProviderAlertDismissed } from '../data/providerAlerts'
import {
  getNavigatorDownlinkMbps,
  loadPreferredStreamQuality,
  orderMirrorsForQualityPreference,
} from '../data/qualityPreference'
import { cleanChannelDisplayName, isDedicatedSportsChannel } from '../data/sportsSearch'
import { switchToYouTubeTvApp, tvScrollBehavior } from '../data/tvEnv'
import { resolveTvBackAction } from '../data/tvBackNav'
import { focusInitialTvTarget } from '../data/tvSpatialNav'
import { preloadTvArtwork, readTvSpaCache, writeTvSpaCache } from '../data/tvSpaCache'
import {
  filterUnwatchedTimelineItems,
  getLocalShowRecord,
  getSavedEpisodeResumeSeconds,
  listLocalContinueWatching,
  mergeContinueWatchingLists,
  readWatchHistoryMap,
  saveLocalEpisodeProgress,
} from '../data/watchHistory'
import type { ActivePlayerPayload } from './MediaPlayerStage'
import type { PlayerLaunchPayload } from './views/LiveTvView'
import MatchPosterCard from './views/MatchPosterCard'
import OnboardingWizard from './views/OnboardingWizard'
import {
  ALL_CONFIGURABLE_PAGES,
  applyOnboardingToWatchPrefs,
  composeBalancedAdaptiveRow,
  defaultUserPreferences,
  filterAndRankSportsByPreferences,
  filterVisibleNavTabs,
  getRegionLabel,
  isConfigurablePageEnabled,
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

interface TvHeroSlide {
  id: string
  badge?: string
  genre?: string
  title: string
  meta?: string
  desc: string
  art: string
  primaryLabel: string
  onPrimary: () => void
  detailsHref?: string
}

function TvCssHeroCarousel({ slides }: { slides: TvHeroSlide[] }) {
  if (slides.length === 0) return null
  const shown = slides.slice(0, 4)
  const count = shown.length
  return (
    <section
      class="hero tv-css-hero"
      aria-label="Featured"
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === 'ArrowUp') {
          const firstAlertBtn = document.querySelector<HTMLButtonElement>('.kickoff-alert-banner button:not(:disabled)')
          if (firstAlertBtn) {
            e.preventDefault()
            e.stopPropagation()
            firstAlertBtn.focus({ preventScroll: true })
          }
        }
      }}
    >
      <div class="hero-art tv-css-hero-slides" aria-hidden="true">
        {shown.map((slide, idx) =>
          slide.art ? (
            <img
              key={slide.id}
              src={upgradeHeroImageUrl(slide.art)}
              alt=""
              class={count > 1 ? `tv-css-carousel-slide slide-${count}-${idx}` : 'tv-css-carousel-static'}
              decoding="async"
              fetchPriority={idx === 0 ? 'high' : 'low'}
              onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, slide.art)}
            />
          ) : null,
        )}
      </div>
      <div class="tv-css-hero-copy-stack">
        {shown.map((slide, idx) => (
          <div
            key={`copy-${slide.id}`}
            class={count > 1 ? `hero-content tv-css-carousel-copy copy-slide-${count}-${idx}` : 'hero-content tv-css-hero-copy-static'}
          >
            <div class="hero-badge-row">
              {slide.badge && <span class="badge-tag">{slide.badge}</span>}
              {slide.genre && <span class="badge-genre">{slide.genre}</span>}
            </div>
            <h1 class="hero-title">{slide.title}</h1>
            {slide.meta && <div class="hero-meta">{slide.meta}</div>}
            {slide.desc && <p class="hero-desc">{slide.desc}</p>}
            <div class="hero-actions">
              <button type="button" class="btn-primary" onClick={slide.onPrimary}>
                {slide.primaryLabel}
              </button>
              {slide.detailsHref && (
                <a href={slide.detailsHref} class="btn-ghost">
                  Details
                </a>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function navFromPath(pathname: string): BrowseNavTab {
  if (pathname === '/tv' || pathname === '/tv/' || pathname === '/vidaa' || pathname === '/vidaa/') return 'all'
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
    case 'refresh':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <polyline points="21 3 21 9 15 9" />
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
  removeMode?: boolean
  onRemove?: (item: TitleItem) => void
}

function TvPosterCard({ item, onFocusArtwork, onPrivateOpen, removeMode = false, onRemove }: TvPosterCardProps) {
  const apiItem = item as ApiMediaItem
  const isTraktPreview = apiItem.provider === 'trakt_preview'
  const detailHref = isTraktPreview || apiItem.provider === 'cinehd' ? buildTitleDetailUrl(apiItem) : `/title/${item.id}`
  const artSrc = item.poster || item.backdrop
  const focusArt = item.backdrop || item.poster
  const focusMetaParts: string[] = []
  if (item.year > 1900) focusMetaParts.push(String(item.year))
  if (item.rating && item.rating !== 'HD') focusMetaParts.push(item.rating)
  else if ((item.genres ?? []).length > 0) focusMetaParts.push(item.genres[0])
  const focusMetaText = focusMetaParts.join(' · ')
  const longPressTimerRef = useRef<number | null>(null)
  const longPressTriggeredRef = useRef<boolean>(false)

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  const triggerRemoveWithNeighborFocus = (cardEl: HTMLElement | null) => {
    if (!onRemove) return
    const nextFocus =
      (cardEl?.nextElementSibling as HTMLElement | null) ??
      (cardEl?.previousElementSibling as HTMLElement | null)
    onRemove(item)
    if (nextFocus && typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        if (nextFocus.isConnected) {
          nextFocus.focus({ preventScroll: true })
        }
      })
    }
  }

  return (
    <a
      href={removeMode || onPrivateOpen ? '#' : detailHref}
      tabIndex={0}
      class={`poster-card interactive-card${removeMode ? ' is-tv-remove-mode' : ''}`}
      aria-label={removeMode ? `Remove ${item.title} from My List` : item.title}
      onClick={(e: Event) => {
        if (longPressTriggeredRef.current) {
          longPressTriggeredRef.current = false
          e.preventDefault()
          return
        }
        if (removeMode && onRemove) {
          e.preventDefault()
          e.stopPropagation()
          triggerRemoveWithNeighborFocus(e.currentTarget as HTMLElement)
          return
        }
        if (onPrivateOpen) {
          e.preventDefault()
          onPrivateOpen(item)
        }
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (removeMode || !onRemove || e.repeat) return
        if (e.key === 'Enter' || e.key === ' ') {
          const cardEl = e.currentTarget as HTMLElement
          longPressTriggeredRef.current = false
          clearLongPress()
          if (typeof window !== 'undefined') {
            longPressTimerRef.current = window.setTimeout(() => {
              longPressTimerRef.current = null
              longPressTriggeredRef.current = true
              triggerRemoveWithNeighborFocus(cardEl)
            }, 550)
          }
        }
      }}
      onKeyUp={(e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          clearLongPress()
        }
      }}
      onFocus={() => {
        if (focusArt) onFocusArtwork(focusArt)
      }}
      onBlur={() => {
        clearLongPress()
        longPressTriggeredRef.current = false
      }}
    >
      <div class="card-frame poster-frame">
        {artSrc && (
          <img
            src={upgradePosterImageUrl(artSrc)}
            alt={item.title}
            loading="lazy"
            decoding="async"
            onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
            onError={(e: Event) => fallbackImageWithProxyOnError(e.currentTarget as HTMLImageElement, artSrc)}
          />
        )}
        {removeMode && onRemove ? (
          <span class="tv-mylist-remove-badge" aria-hidden="true">× Remove</span>
        ) : (
          item.badge && <span class={`poster-badge${item.badgeType === 'new' ? ' new' : ''}`}>{item.badge}</span>
        )}
        <div class="poster-cover-title-bar">
          <span class="poster-cover-title">{item.title}</span>
          {focusMetaText && <span class="poster-cover-sub">{focusMetaText}</span>}
        </div>
      </div>
    </a>
  )
}

function TvShelf({ title, eyebrow, action, children }: { title: string; eyebrow?: string; action?: unknown; children: unknown }) {
  return (
    <section class="content-section">
      <div class="section-header">
        <div>
          {eyebrow && <div class="eyebrow-tag">{eyebrow}</div>}
          <h2 class="section-title">{title}</h2>
        </div>
        {action}
      </div>
      <div class="row-carousel">
        <div class="row-track">{children}</div>
      </div>
    </section>
  )
}

type AccountViewComp = typeof import('./views/AccountView').default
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
  const [dueMatchAlerts, setDueMatchAlerts] = useState<DueMatchAlertDTO[]>([])
  const [dismissedAlertIds, setDismissedAlertIds] = useState<string[]>([])
  const kickoffAlertRef = useRef<HTMLDivElement | null>(null)
  const [replayLeagues, setReplayLeagues] = useState<string[]>([])
  const [replaysRefreshing, setReplaysRefreshing] = useState<boolean>(false)
  const [continueWatching, setContinueWatching] = useState<ContinueWatchingItem[]>([])
  const [myList, setMyList] = useState<string[]>([])
  const [favorites, setFavorites] = useState<string[]>([])
  const [myListEditMode, setMyListEditMode] = useState<boolean>(false)
  const [tvListToast, setTvListToast] = useState<string>('')
  const [pinnedChannelIds, setPinnedChannelIds] = useState<string[]>([])
  const [pinCategoryFilter, setPinCategoryFilter] = useState<string>('All')
  const [pinVisibleLimit, setPinVisibleLimit] = useState<number>(60)
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null)
  const [authResolved, setAuthResolved] = useState<boolean>(false)
  const [supabaseEnabled, setSupabaseEnabled] = useState<boolean>(false)
  const [supabaseUrl, setSupabaseUrl] = useState<string | undefined>(undefined)
  const [traktEnabled, setTraktEnabled] = useState<boolean>(false)
  const [traktOAuthEnabled, setTraktOAuthEnabled] = useState<boolean>(false)
  const [inAndroidHub, setInAndroidHub] = useState<boolean>(false)
  const [watchPrefs, setWatchPrefs] = useState<WatchPrefs>(emptyWatchPrefs)
  const [homeSectionPrefs, setHomeSectionPrefs] = useState<HomeSectionPrefs>({ showAnimeOnHome: false })
  const [userPrefs, setUserPrefs] = useState<UserOnboardingPreferences | null>(null)
  const [forceSetupOpen, setForceSetupOpen] = useState<boolean>(false)
  const [savingPrefs, setSavingPrefs] = useState<boolean>(false)
  const [searchOpen, setSearchOpen] = useState<boolean>(false)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [searchLoading, setSearchLoading] = useState<boolean>(false)
  const [remoteSearchItems, setRemoteSearchItems] = useState<ApiMediaItem[]>([])
  const [activeWatch, setActiveWatch] = useState<ActivePlayerPayload | null>(null)
  const [tvMenuOpen, setTvMenuOpen] = useState<boolean>(false)
  const [exitToastVisible, setExitToastVisible] = useState<boolean>(false)

  const [AccountComp, setAccountComp] = useState<AccountViewComp | null>(null)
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
  const activeWatchRef = useRef<ActivePlayerPayload | null>(null)
  const myListRef = useRef<string[]>([])
  const favoritesRef = useRef<string[]>([])
  const lastFocusedBeforeWatchRef = useRef<HTMLElement | null>(null)
  const lastFocusedBeforeMenuRef = useRef<HTMLElement | null>(null)
  const tvRailRef = useRef<HTMLElement | null>(null)
  const navRef = useRef<BrowseNavTab>(nav)
  const navHistoryRef = useRef<BrowseNavTab[]>([])
  const poppingHistoryRef = useRef<boolean>(false)
  const exitToastTimerRef = useRef<number | null>(null)
  const exitConfirmPendingRef = useRef<boolean>(false)
  const myListEditModeRef = useRef<boolean>(false)
  const tvListToastTimerRef = useRef<number | null>(null)
  const channelDialogRef = useRef<HTMLDialogElement | null>(null)
  const focusArtTimerRef = useRef<number | null>(null)
  const idleWarmTimerRef = useRef<number | null>(null)
  const idleChunkTimerRef = useRef<number | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const pendingLauncherLinkRef = useRef<PendingLauncherDeepLink | null>(null)

  currentUserRef.current = currentUser
  activeWatchRef.current = activeWatch
  myListRef.current = myList
  favoritesRef.current = favorites
  myListEditModeRef.current = myListEditMode
  navRef.current = nav

  const showTvListToast = (message: string) => {
    setTvListToast(message)
    if (tvListToastTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(tvListToastTimerRef.current)
    }
    if (typeof window !== 'undefined') {
      tvListToastTimerRef.current = window.setTimeout(() => {
        tvListToastTimerRef.current = null
        setTvListToast('')
      }, 2400)
    }
  }

  const clearExitConfirm = () => {
    if (exitToastTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(exitToastTimerRef.current)
      exitToastTimerRef.current = null
    }
    exitConfirmPendingRef.current = false
    setExitToastVisible(false)
  }

  const openTvMenu = (): boolean => {
    if (activeWatchRef.current) return false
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

  const isApproved = Boolean(currentUser && currentUser.status === 'approved')
  const isLoggedIn = Boolean(currentUser)

  const loadAccountChunk = () => {
    if (AccountComp) return
    void import('./views/AccountView').then((mod) => setAccountComp(() => mod.default))
  }
  const loadWatchChunk = () => {
    if (WatchComp) return
    void import('./WatchPlayerView').then((mod) => setWatchComp(() => mod.default))
  }

  useEffect(() => {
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
      preloadTvArtwork([upgradeHeroImageUrl(rawUrl)], 1)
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
        if (Array.isArray(res.dueAlerts)) setDueMatchAlerts(res.dueAlerts)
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
      setDueMatchAlerts([])
    }
  }

  const switchNav = (nextNav: BrowseNavTab) => {
    stopAllActivePlayback()
    clearExitConfirm()
    setTvMenuOpen(false)
    setActiveWatch(null)
    setSearchOpen(false)
    setSearchQuery('')
    setMyListEditMode(false)
    const currentNav = navRef.current
    if (nextNav === 'mylist' && !isLoggedIn) {
      if (currentNav !== 'account' && navHistoryRef.current.at(-1) !== currentNav) {
        navHistoryRef.current = [...navHistoryRef.current.slice(-19), currentNav]
      }
      setNav('account')
      loadAccountChunk()
      if (typeof window !== 'undefined') {
        window.history.pushState({ nav: 'account' }, '', '/account?next=%2Fmy-list')
      }
      return
    }
    if (nextNav !== currentNav && navHistoryRef.current.at(-1) !== currentNav) {
      navHistoryRef.current = [...navHistoryRef.current.slice(-19), currentNav]
    }
    setNav(nextNav)
    if (nextNav === 'account') loadAccountChunk()
    if (typeof window !== 'undefined') {
      const targetPath = NAV_PATHS[nextNav]
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ nav: nextNav }, '', targetPath)
      }
      void ensureTvTabDataWarm(nextNav, false)
      window.scrollTo({ top: 0, behavior: 'auto' })
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: 0, behavior: 'auto' })
          focusInitialTvTarget()
        })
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
      const targetMeta = apiItem ?? (item as ApiMediaItem | undefined)
      if (targetMeta?.title && privateIptvVod.length > 0) {
        const localHit = findBestPlayableSearchMatch(
          targetMeta.title,
          targetMeta.format,
          privateIptvVod.map((v) => ({ id: v.id, name: v.title, format: v.format })),
        )
        if (localHit) {
          window.location.href = `/title/${localHit.id}?autoplay=1`
          return
        }
      }
      window.location.href = targetMeta ? buildTitleDetailUrl(targetMeta, true) : `/title/${mediaId}?autoplay=1`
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

  const toggleFavorite = async (id: string) => {
    if (!isLoggedIn) {
      switchNav('account')
      return
    }
    try {
      const res = await ApiClient.toggleList(id, 'favorite')
      if (res.ok && Array.isArray(res.favorites)) setFavorites(res.favorites)
    } catch {
      // ignore
    }
  }

  const removeFromSaved = async (item: TitleItem) => {
    if (!isLoggedIn) {
      switchNav('account')
      return
    }
    const inMyList = myListRef.current.includes(item.id)
    const inFavorites = favoritesRef.current.includes(item.id)
    if (!inMyList && !inFavorites) return
    if (inMyList) {
      setMyList((prev) => prev.filter((x) => x !== item.id))
      if (typeof window !== 'undefined' && window.AndroidHub?.removeWatchNextItem) {
        try {
          window.AndroidHub.removeWatchNextItem(item.id)
        } catch {
          // Ignore AndroidHub failure
        }
      }
    }
    if (inFavorites) {
      setFavorites((prev) => prev.filter((x) => x !== item.id))
    }
    showTvListToast(`Removed "${item.title}"`)
    await Promise.all([
      inMyList ? toggleMyList(item.id) : Promise.resolve(),
      inFavorites ? toggleFavorite(item.id) : Promise.resolve(),
    ])
  }

  const togglePinChannel = (id: string, displayName?: string) => {
    setPinnedChannelIds((prev) => {
      const wasPinned = prev.includes(id)
      const next = wasPinned ? prev.filter((x) => x !== id) : [...prev, id]
      try {
        localStorage.setItem('streamos_pinned_channels_v1', JSON.stringify(next))
      } catch {
        // Ignore storage errors
      }
      if (displayName) {
        showTvListToast(`${wasPinned ? 'Unpinned' : 'Pinned'} "${displayName}"`)
      }
      return next
    })
  }

  const openChannelPicker = () => {
    setPinVisibleLimit(60)
    channelDialogRef.current?.showModal()
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const dlg = channelDialogRef.current
        if (!dlg) return
        const target =
          (dlg.querySelector('.channel-cat-tab.active') as HTMLElement | null) ??
          (dlg.querySelector('.channel-cat-tab') as HTMLElement | null) ??
          (dlg.querySelector('.channel-toggle-btn') as HTMLElement | null)
        target?.focus({ preventScroll: true })
      })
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
    if (typeof window !== 'undefined') {
      window.addEventListener(HOME_SECTIONS_EVENT, onHomeSectionsChanged)
      window.addEventListener('storage', onHomeSectionsStorage)
    }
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
        loadWatchChunk()
      }, 1800)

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
      clearExitConfirm()
      setTvMenuOpen(false)
      setActiveWatch(null)
      setSearchOpen(false)
      setSearchQuery('')
      const nextNav = navFromPath(window.location.pathname)
      if (poppingHistoryRef.current) {
        poppingHistoryRef.current = false
      } else if (navHistoryRef.current.at(-1) === nextNav) {
        navHistoryRef.current.pop()
      }
      setNav(nextNav)
      void ensureTvTabDataWarm(nextNav, false)
      window.scrollTo({ top: 0, behavior: 'auto' })
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: 0, behavior: 'auto' })
          focusInitialTvTarget()
        })
      })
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
      window.removeEventListener(HOME_SECTIONS_EVENT, onHomeSectionsChanged)
      window.removeEventListener('storage', onHomeSectionsStorage)
      document.removeEventListener('click', onTvLinkClick, true)
      if (focusArtTimerRef.current !== null) window.clearTimeout(focusArtTimerRef.current)
      if (idleWarmTimerRef.current !== null) window.clearTimeout(idleWarmTimerRef.current)
      if (idleChunkTimerRef.current !== null) window.clearTimeout(idleChunkTimerRef.current)
      if (exitToastTimerRef.current !== null) window.clearTimeout(exitToastTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const rail = tvRailRef.current
    if (!rail) return
    rail.inert = !tvMenuOpen
  }, [tvMenuOpen, activeWatch])

  useEffect(() => {
    if (typeof window === 'undefined') return
    window.__streamos_openTvMenu = () => openTvMenu()
    window.__streamos_closeTvMenu = (restoreFocus = true) => closeTvMenu(restoreFocus)
    window.__streamos_toggleTvMenu = () => (tvMenuOpen ? closeTvMenu(true) : openTvMenu())
    return () => {
      delete window.__streamos_openTvMenu
      delete window.__streamos_closeTvMenu
      delete window.__streamos_toggleTvMenu
    }
  }, [tvMenuOpen])

  useEffect(() => {
    if (typeof window === 'undefined' || window.AndroidHub) return
    const initialBuildId = document.querySelector('meta[name="streamos-build"]')?.getAttribute('content') ?? ''
    if (!initialBuildId || initialBuildId === 'dev') return
    let lastHiddenAt = 0
    const MIN_HIDDEN_MS = 10 * 60 * 1000
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        lastHiddenAt = Date.now()
        return
      }
      if (document.visibilityState !== 'visible' || activeWatchRef.current) return
      if (!lastHiddenAt || Date.now() - lastHiddenAt < MIN_HIDDEN_MS) return
      lastHiddenAt = 0
      void fetch('/api/v1/web-version', { cache: 'no-store' })
        .then((res) => (res.ok ? (res.json() as Promise<unknown>) : null))
        .then((raw: unknown) => {
          if (!raw || typeof raw !== 'object') return
          const data = raw as { ok?: unknown; buildId?: unknown }
          if (
            data.ok === true &&
            typeof data.buildId === 'string' &&
            data.buildId !== 'dev' &&
            data.buildId !== initialBuildId
          ) {
            window.location.reload()
          }
        })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  const tvBatchResolvedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!isLoggedIn || (privateIptvVod.length === 0 && privateIptvLive.length === 0)) return
    if (catalog.length === 0) return
    const pending: Array<{ id: string; title: string; format?: string }> = []
    const refById = new Map<string, ApiMediaItem>()
    for (const it of catalog as ApiMediaItem[]) {
      if (!it?.id || !it?.title) continue
      const prov = (it.provider ?? '').toLowerCase()
      if (prov !== 'trakt_preview' && prov !== 'cinehd') continue
      if (tvBatchResolvedRef.current.has(it.id)) continue
      if (
        findBestPlayableSearchMatch(
          it.title,
          it.format,
          privateIptvVod.map((v) => ({ id: v.id, name: v.title, format: v.format })),
        )
      ) {
        tvBatchResolvedRef.current.add(it.id)
        continue
      }
      tvBatchResolvedRef.current.add(it.id)
      refById.set(it.id, it)
      pending.push({ id: it.id, title: cleanDisplayTitle(it.title) || it.title, format: it.format })
      if (pending.length >= 40) break
    }
    if (pending.length === 0) return
    let cancelled = false
    void ApiClient.resolveUserIPTVTitles(pending)
      .then((res) => {
        if (cancelled || !res?.ok) return
        const entries = Object.entries(res.resolved ?? {})
        if (entries.length === 0) return
        const upgraded = entries.map(([srcId, dto]) => {
          const mapped = mapPrivateItemToMedia(dto)
          const ref = refById.get(srcId)
          return ref
            ? {
                ...mapped,
                poster: mapped.poster || ref.poster,
                backdrop: mapped.backdrop || ref.backdrop,
                desc: mapped.desc || ref.desc,
                genres: mapped.genres?.length ? mapped.genres : ref.genres,
                year: mapped.year || ref.year,
                tmdbId: mapped.tmdbId || ref.tmdbId,
              }
            : mapped
        })
        setPrivateIptvVod((prev) => deduplicateCatalogItems([...upgraded, ...prev]))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isLoggedIn, catalog, privateIptvLive.length])

  useEffect(() => {
    window.handleBack = () => {
      const openDialog =
        typeof document !== 'undefined' ? (document.querySelector('dialog[open]') as HTMLDialogElement | null) : null
      if (!openDialog && !activeWatch && !searchOpen && !tvMenuOpen && myListEditModeRef.current) {
        setMyListEditMode(false)
        return true
      }
      const decision = resolveTvBackAction({
        hasOpenDialog: Boolean(openDialog),
        hasActiveWatch: Boolean(activeWatch),
        searchOpen,
        menuOpen: tvMenuOpen,
        nav,
        hasTabHistory: navHistoryRef.current.length > 0,
        scrollY: typeof window !== 'undefined' ? window.scrollY || 0 : 0,
        exitConfirmPending: exitConfirmPendingRef.current,
      })

      switch (decision) {
        case 'close_dialog':
          openDialog?.close()
          return true
        case 'close_watch':
          closeActiveWatch()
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
          if (typeof window !== 'undefined' && window.history.length > 1) {
            poppingHistoryRef.current = true
            window.history.back()
          } else if (prevTab) {
            setNav(prevTab)
            if (typeof window !== 'undefined') {
              window.history.replaceState({ nav: prevTab }, '', NAV_PATHS[prevTab])
              window.scrollTo({ top: 0, behavior: 'auto' })
              window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => {
                  window.scrollTo({ top: 0, behavior: 'auto' })
                  focusInitialTvTarget()
                })
              })
            }
          }
          return true
        }
        case 'go_home':
          clearExitConfirm()
          setTvMenuOpen(false)
          navHistoryRef.current = []
          setNav('all')
          if (typeof window !== 'undefined') {
            window.history.replaceState({ nav: 'all' }, '', '/')
            window.scrollTo({ top: 0, behavior: 'auto' })
            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => {
                window.scrollTo({ top: 0, behavior: 'auto' })
                focusInitialTvTarget()
              })
            })
          }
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
          if (typeof window !== 'undefined' && window.AndroidHub?.exitApp) {
            window.AndroidHub.exitApp()
            return true
          }
          return false
      }
    }
    return () => {
      delete window.handleBack
    }
  }, [activeWatch, searchOpen, tvMenuOpen, nav])

  const searchConfig = resolveNavSearchConfig(nav)

  useEffect(() => {
    if (!searchOpen) return
    const q = searchQuery.trim()
    if (q.length < 2 || searchConfig.scope === 'live') {
      setRemoteSearchItems([])
      setSearchLoading(false)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setSearchLoading(true)
      const iptvPromise =
        isLoggedIn && searchConfig.includeUserIptvVod
          ? ApiClient.searchUserIPTV(q, 'vod', searchConfig.format)
              .then((res) => (res?.ok ? (res.vod ?? []).map(mapPrivateItemToMedia) : []))
              .catch(() => [] as ApiMediaItem[])
          : Promise.resolve([] as ApiMediaItem[])
      const catPromise = ApiClient.searchCatalog(q)
        .then((res) => (res?.ok && Array.isArray(res.items) ? res.items : []))
        .catch(() => [] as ApiMediaItem[])
      const animePromise = searchConfig.includeAnimeApi
        ? fetch(`/api/v1/anime/search?q=${encodeURIComponent(q)}`)
            .then(async (r) => {
              if (!r.ok) return [] as ApiMediaItem[]
              const res = (await r.json()) as {
                ok?: boolean
                items?: Array<{ id: string; provider: string; type: string; title: string; genre: string; rating: string; duration: string; desc: string; poster: string; banner: string; detailUrl: string; totalEps: number; badge: string }>
              }
              if (!res?.ok || !Array.isArray(res.items)) return [] as ApiMediaItem[]
              return res.items.map((it): ApiMediaItem => ({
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
            })
            .catch(() => [] as ApiMediaItem[])
        : Promise.resolve([] as ApiMediaItem[])
      const freePromise = searchConfig.includeFreeStreamsApi
        ? ApiClient.searchFreeStreams(q, searchConfig.format, 1)
            .then((res) => (res?.ok && Array.isArray(res.items) ? res.items : []))
            .catch(() => [] as ApiMediaItem[])
        : Promise.resolve([] as ApiMediaItem[])

      Promise.all([iptvPromise, catPromise, animePromise, freePromise])
        .then(([iptvItems, catItems, animeItems, freeItems]) => {
          if (cancelled) return
          const merged = deduplicateCatalogItems([
            ...iptvItems,
            ...catItems,
            ...animeItems,
            ...freeItems,
          ]).filter((item) => matchesNavSearchFilter(item, nav))
          setRemoteSearchItems(merged)
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false)
        })
    }, 280)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [searchOpen, searchQuery, nav, isLoggedIn])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.AndroidHub?.syncWatchNextMyList) return
    const items = myList
      .map((id) => effectiveCatalog.find((x) => x.id === id))
      .filter((it): it is ApiMediaItem => Boolean(it && (it.backdrop || it.poster)))
      .slice(0, 12)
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
          urls.push(upgradePosterImageUrl(it.poster || it.backdrop))
        }
      }
      preloadTvArtwork(urls, 3)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [nav, effectiveCatalog.length, mergedLiveChannels.length])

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
      // Keep local preference state active
    } finally {
      setSavingPrefs(false)
    }
  }

  const effectiveWatchPrefs = useMemo(
    () => applyOnboardingToWatchPrefs(watchPrefs, userPrefs, effectiveCatalog),
    [watchPrefs, userPrefs, effectiveCatalog],
  )
  const tasteProfile = useMemo(
    () => computeTasteProfile(effectiveCatalog, effectiveWatchPrefs, continueWatching, myList, favorites),
    [effectiveCatalog, effectiveWatchPrefs, continueWatching, myList, favorites],
  )
  const enabledPages = userPrefs?.enabledPages ?? ALL_CONFIGURABLE_PAGES
  const prefGenres = userPrefs?.preferredGenres ?? []
  const effectiveRegion = resolveEffectiveRegion(userPrefs)
  const includeLocal = userPrefs?.includeLocalContent !== false
  const showMoviesPage = isConfigurablePageEnabled('movies', enabledPages)
  const showSeriesPage = isConfigurablePageEnabled('series', enabledPages)
  const showAnimePage = isConfigurablePageEnabled('anime', enabledPages)
  const showChannelsPage = isConfigurablePageEnabled('channels', enabledPages)
  const showSportsPage = isConfigurablePageEnabled('sports', enabledPages)
  const showAnimeOnTvHome = showAnimePage && (homeSectionPrefs.showAnimeOnHome || (!showMoviesPage && !showSeriesPage))
  const visibleTvNavItems = filterVisibleNavTabs(TV_NAV_ITEMS, enabledPages)
  const watchHistoryMap = useMemo(() => readWatchHistoryMap(), [continueWatching, activeWatch])
  const inProgressIdSet = useMemo(() => new Set(continueWatching.map((c) => c.id)), [continueWatching])
  const hasConnectedPrivateVod = privateIptvVod.length > 0
  const rawMoviesPool = useMemo(
    () =>
      filterUnwatchedTimelineItems(
        selectRealMoviesForView(catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile).items as ApiMediaItem[],
        watchHistoryMap,
        inProgressIdSet,
      ),
    [catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile, watchHistoryMap, inProgressIdSet],
  )
  const moviesPool = useMemo(
    () => prioritizeAndFilterByPreferredGenres(rawMoviesPool, prefGenres),
    [rawMoviesPool, prefGenres],
  )
  const rawSeriesPool = useMemo(
    () =>
      filterUnwatchedTimelineItems(
        selectRealSeriesForView(catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile).items as ApiMediaItem[],
        watchHistoryMap,
        inProgressIdSet,
      ),
    [catalog, privateIptvVod, hasConnectedPrivateVod, tasteProfile, watchHistoryMap, inProgressIdSet],
  )
  const seriesPool = useMemo(
    () => prioritizeAndFilterByPreferredGenres(rawSeriesPool, prefGenres),
    [rawSeriesPool, prefGenres],
  )
  const rawAnimePool = useMemo(
    () =>
      filterUnwatchedTimelineItems(
        effectiveCatalog.filter((i) => i.category === 'anime'),
        watchHistoryMap,
        inProgressIdSet,
      ),
    [effectiveCatalog, watchHistoryMap, inProgressIdSet],
  )
  const animePool = useMemo(
    () => prioritizeAndFilterByPreferredGenres(rawAnimePool, prefGenres),
    [rawAnimePool, prefGenres],
  )
  const savedPool = useMemo(
    () => myList.map((id) => effectiveCatalog.find((x) => x.id === id)).filter((x): x is ApiMediaItem => Boolean(x)),
    [myList, effectiveCatalog],
  )
  const favoritesPool = useMemo(
    () => favorites.map((id) => effectiveCatalog.find((x) => x.id === id)).filter((x): x is ApiMediaItem => Boolean(x)),
    [favorites, effectiveCatalog],
  )
  const unwatchedCatalog = useMemo(
    () => filterUnwatchedTimelineItems(effectiveCatalog, watchHistoryMap, inProgressIdSet),
    [effectiveCatalog, watchHistoryMap, inProgressIdSet],
  )
  const homePinnedChannels = useMemo(() => {
    if (!showChannelsPage) return []
    const pinned = pinnedChannelIds
      .map((id) => mergedLiveChannels.find((c) => c.id === id))
      .filter((c): c is LiveChannelDTO => Boolean(c))
    const seen = new Set(pinned.map((c) => c.id))
    const merged = [...pinned, ...mergedLiveChannels.filter((c) => !seen.has(c.id))]
    return merged.slice(0, MAX_TV_ROW_ITEMS)
  }, [showChannelsPage, pinnedChannelIds, mergedLiveChannels])

  const homeMatchFixtures = useMemo(
    () =>
      showSportsPage
        ? filterAndRankSportsByPreferences(
            matchFixtures,
            (fx) => ({ title: fx.title, competition: fx.competition, homeTeam: fx.homeTeam, awayTeam: fx.awayTeam }),
            userPrefs,
            false,
          )
        : [],
    [showSportsPage, matchFixtures, userPrefs],
  )
  const homeUpcomingFixtures = useMemo(
    () =>
      showSportsPage
        ? filterAndRankSportsByPreferences(
            upcomingFixtures,
            (fx) => ({ title: fx.title, competition: fx.competition, homeTeam: fx.homeTeam, awayTeam: fx.awayTeam }),
            userPrefs,
            false,
          )
        : [],
    [showSportsPage, upcomingFixtures, userPrefs],
  )

  const homeOnNowItems = useMemo(
    () =>
      buildHomeOnNowStrip({
        liveFixtures: homeMatchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx)),
        popularUpcoming: showChannelsPage ? livePopularUpcoming : [],
        epgRows: showChannelsPage ? mergedEpgRows : [],
        channels: showChannelsPage ? mergedLiveChannels : [],
        maxItems: 10,
      }),
    [homeMatchFixtures, showChannelsPage, livePopularUpcoming, mergedEpgRows, mergedLiveChannels],
  )

  const homeCombinedTvFootballRow = useMemo(() => {
    const footballEntries = showSportsPage
      ? buildHomepageFootballFeed(
          filterAndRankSportsByPreferences(matchHighlights, (hl) => ({ title: hl.title, league: hl.league }), userPrefs, false),
          filterAndRankSportsByPreferences(matchReplays, (rp) => ({ title: rp.title, league: rp.league }), userPrefs, false),
          6,
          8,
        ).map((e) => ({ ...e, id: `${e.kind}-${e.item.id}` }))
      : []
    return buildBalancedLiveTvAndFootballRow({
      liveFixtures: homeMatchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx)),
      upcomingFixtures: homeUpcomingFixtures,
      popularUpcoming: showChannelsPage ? livePopularUpcoming : [],
      channels: showChannelsPage ? mergedLiveChannels : [],
      footballReplaysAndHighlights: footballEntries,
      tasteProfile,
      savedIds: new Set(myList),
      maxCards: MAX_TV_ROW_ITEMS,
    })
  }, [showSportsPage, showChannelsPage, homeMatchFixtures, homeUpcomingFixtures, livePopularUpcoming, mergedLiveChannels, matchReplays, matchHighlights, userPrefs, tasteProfile, myList])

  const activeCategoryPool: ApiMediaItem[] = useMemo(() => {
    if (nav === 'movies') return moviesPool
    if (nav === 'series') return seriesPool
    if (nav === 'anime') return animePool
    if (nav === 'mylist') return [...savedPool, ...favoritesPool]
    const homeHeroSource = [
      ...(showMoviesPage ? moviesPool : []),
      ...(showSeriesPage ? seriesPool : []),
      ...(showAnimePage && !showMoviesPage && !showSeriesPage ? animePool : []),
    ]
    return homeHeroSource.length > 0 ? homeHeroSource : unwatchedCatalog
  }, [nav, moviesPool, seriesPool, animePool, savedPool, favoritesPool, showMoviesPage, showSeriesPage, showAnimePage, unwatchedCatalog])

  const heroCandidates: ApiMediaItem[] = useMemo(
    () => activeCategoryPool.filter((i) => Boolean(i.backdrop || i.poster)).slice(0, 60),
    [activeCategoryPool],
  )

  const makeMediaHeroSlides = (items: ApiMediaItem[]): TvHeroSlide[] => {
    const scoreHeroArt = (it: ApiMediaItem): number => {
      const bd = it.backdrop || ''
      const art = bd || it.poster || ''
      const hasWide = Boolean(bd && bd !== it.poster)
      let score = 0
      if (hasWide && bd.includes('image.tmdb.org')) score += 120
      else if (hasWide) score += 70
      if (art.includes('image.tmdb.org') || art.includes('animexin.dev') || art.includes('luciferdonghua.in')) {
        score += 30
      }
      if (art.includes('animeheaven.me/image.php')) score -= 60
      if (!isPlaceholderDescription(it.desc)) score += 10
      return score
    }
    const ranked = [...items].sort((a, b) => scoreHeroArt(b) - scoreHeroArt(a))
    return ranked.slice(0, 4).map((it) => {
      const art = it.backdrop || it.poster
      return {
        id: `hero-${it.id}`,
        badge: it.badge,
        genre: (it.genres ?? []).slice(0, 3).join(' • ').toUpperCase(),
        title: it.title,
        meta: `${it.year > 1900 ? `${it.year} • ` : ''}${it.rating || it.quality || 'HD'}`,
        desc: buildHeroDescription(it, 145),
        art,
        primaryLabel: '▶ Play',
        detailsHref: buildTitleDetailUrl(it),
        onPrimary: () =>
          openPlayer(
            {
              title: it.title,
              subtitle: it.format === 'series' ? 'Episode 1' : it.type,
              backdrop: art,
              progress: 0,
              timeText: it.duration || 'HD',
            },
            it,
          ),
      }
    })
  }

  const launchFixtureQuick = (fx: MatchFixtureDTO) => {
    const mc = fx.matchedChannels?.[0]
    if (mc?.streamUrl) {
      openPlayer({
        title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
        subtitle: `${fx.competition} • ${mc.channelName}`,
        backdrop: fx.coverUrl || mc.logoUrl || '',
        progress: 0,
        timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
        channelId: mc.channelId,
        league: fx.competition,
        streamUrl: mc.streamUrl,
        sourceType: (mc.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
        mirrors: mc.mirrors?.map((m) => m.streamUrl).filter(Boolean),
        mirrorLabels: mc.mirrors?.map((m) => m.label).filter(Boolean),
        autoFullscreen: true,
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
      autoFullscreen: true,
    })
  }

  const launchLiveChannelQuick = (ch: LiveChannelDTO, subtitle?: string, backdrop?: string) => {
    openPlayer({
      title: subtitle || ch.nowPlaying || ch.name,
      subtitle: ch.name,
      backdrop: backdrop || ch.nowIcon || ch.logoUrl || '',
      progress: ch.nowProgressPct ?? 0,
      timeText: 'LIVE',
      channelId: ch.id,
      streamUrl: ch.streamUrl,
      sourceType: ch.sourceType ?? 'hls',
      mirrors: ch.mirrors?.map((m) => m.streamUrl).filter(Boolean),
      mirrorLabels: ch.mirrors?.map((m) => m.label).filter(Boolean),
      autoFullscreen: true,
    })
  }

  const renderTvLiveTvView = () => {
    const activeFx = matchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx))
    const allFx = [...activeFx, ...upcomingFixtures.filter((fx) => !fx.isLive)]
    const heroSlides: TvHeroSlide[] = []
    for (const fx of allFx.slice(0, 2)) {
      const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
      const localSchedule = fx.isLive
        ? fx.statusText || '● LIVE'
        : formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
      heroSlides.push({
        id: `lv-hero-fx-${fx.id}`,
        badge: fx.isLive ? '● LIVE MATCH' : 'UPCOMING MATCH',
        genre: fx.competition.toUpperCase(),
        title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
        meta: localSchedule,
        desc: truncateHeroDescription(`Watch ${fx.homeTeam} vs ${fx.awayTeam} live in HD with automatic stream switching.`, 145),
        art: fx.coverUrl || '/static/football-poster.jpg',
        primaryLabel: fx.isLive ? '▶ Watch Live' : '▶ Open Match',
        onPrimary: () => launchFixtureQuick(fx),
      })
    }
    const englishPopular = livePopularUpcoming.filter(
      (p) => Boolean(p.channelId) && !isNonEnglishBroadcastChannel({ name: p.channelName, category: p.category, title: p.title }),
    )
    const heroPopSource = englishPopular.length > 0 ? englishPopular : livePopularUpcoming.filter((p) => Boolean(p.channelId))
    for (const pop of dedupeLiveHighlightsByFamily(heroPopSource).slice(0, 4 - heroSlides.length)) {
      const ch = mergedLiveChannels.find((c) => c.id === pop.channelId)
      if (!ch) continue
      const popSchedule = pop.isLiveNow
        ? '● ON NOW'
        : formatLocalScheduleLabel({ iso: pop.startTime, isLive: false, fallback: pop.timeLabel || 'UPCOMING' })
      heroSlides.push({
        id: `lv-hero-pop-${pop.id}`,
        badge: popSchedule,
        genre: (pop.category || 'LIVE TV').toUpperCase(),
        title: pop.title,
        meta: cleanChannelDisplayName(pop.channelName),
        desc: truncateHeroDescription(
          !isPlaceholderDescription(pop.description)
            ? pop.description!.trim()
            : `Streaming on ${cleanChannelDisplayName(pop.channelName)} — tune in live in HD.`,
          145,
        ),
        art: pop.backdrop || pop.posterUrl || ch.nowIcon || ch.logoUrl || '',
        primaryLabel: '▶ Watch Live',
        onPrimary: () => launchLiveChannelQuick(ch, pop.title, pop.backdrop || pop.posterUrl),
      })
    }
    if (heroSlides.length === 0) {
      const ch0 =
        mergedLiveChannels.find((c) => !isNonEnglishBroadcastChannel({ name: c.name, category: c.category, title: c.nowPlaying })) ??
        mergedLiveChannels[0]
      if (ch0) {
        heroSlides.push({
          id: `lv-hero-ch-${ch0.id}`,
          badge: '● LIVE TV',
          genre: (ch0.category || 'LIVE').toUpperCase(),
          title: ch0.nowPlaying || ch0.name,
          meta: cleanChannelDisplayName(ch0.name),
          desc: truncateHeroDescription(ch0.nowDescription || `Live broadcast on ${cleanChannelDisplayName(ch0.name)}.`, 145),
          art: ch0.nowIcon || ch0.logoUrl || '',
          primaryLabel: '▶ Watch Live',
          onPrimary: () => launchLiveChannelQuick(ch0),
        })
      }
    }

    const sportsChs = dedupeChannelsByFamily(
      mergedLiveChannels.filter((ch) => classifyLiveChannelTabCategory(ch) === 'Sports'),
    ).slice(0, MAX_TV_ROW_ITEMS)
    const entChs = dedupeChannelsByFamily(
      mergedLiveChannels.filter((ch) => {
        const c = classifyLiveChannelTabCategory(ch)
        return c === 'Movies' || c === 'Entertainment'
      }),
    ).slice(0, MAX_TV_ROW_ITEMS)
    const newsDocChs = dedupeChannelsByFamily(
      mergedLiveChannels.filter((ch) => {
        const c = classifyLiveChannelTabCategory(ch)
        return c === 'News' || c === 'Documentary'
      }),
    ).slice(0, MAX_TV_ROW_ITEMS)
    const filteredPop = dedupeLiveHighlightsByFamily(
      livePopularUpcoming.filter((p) => Boolean(p.channelId)),
    ).slice(0, MAX_TV_ROW_ITEMS)

    const liveDiscovery = buildLiveTvDiscoveryShelves({
      channels: mergedLiveChannels,
      epgRows: mergedEpgRows,
      popularUpcoming: livePopularUpcoming,
      maxPerRow: MAX_TV_ROW_ITEMS,
    })

    return (
      <main class="view-container">
        <TvCssHeroCarousel key={`tv-hero-${nav}`} slides={heroSlides} />

        {liveDiscovery.onNowMoviesSeries.length > 0 && (
          <TvShelf title="On Now — Movies & Series" eyebrow="AIRING RIGHT NOW">
            {liveDiscovery.onNowMoviesSeries.map((card, idx) => {
              const ch = mergedLiveChannels.find((c) => c.id === card.channelId)
              return (
                <MatchPosterCard
                  key={`tv-onnow-${card.id}`}
                  wide={false}
                  title={card.title}
                  subtitle={`${card.channelName} • ${card.description}`}
                  statusText={card.badge}
                  statusTone="live"
                  rightBadge={card.category.slice(0, 10).toUpperCase()}
                  coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                  fallbackCoverUrl=""
                  channelLogo={card.channelLogo || ch?.logoUrl}
                  programCategory={card.category}
                  variantClass={['sport-cl', 'sport-nba', 'sport-pl', 'sport-f1'][idx % 4]}
                  onClick={() => {
                    if (ch) launchLiveChannelQuick(ch, card.title, card.backdrop)
                  }}
                />
              )
            })}
          </TvShelf>
        )}

        {liveDiscovery.startingNext2h.length > 0 && (
          <TvShelf title="Starting Next (Next 2 Hours)" eyebrow="COMING UP SHORTLY">
            {liveDiscovery.startingNext2h.map((card, idx) => {
              const ch = mergedLiveChannels.find((c) => c.id === card.channelId)
              return (
                <MatchPosterCard
                  key={`tv-next2h-${card.id}`}
                  wide={false}
                  title={card.title}
                  subtitle={`${card.channelName} • ${card.description}`}
                  statusText={card.badge}
                  statusTone="upcoming"
                  rightBadge={card.category.slice(0, 10).toUpperCase()}
                  coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                  fallbackCoverUrl=""
                  channelLogo={card.channelLogo || ch?.logoUrl}
                  programCategory={card.category}
                  variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                  onClick={() => {
                    if (ch) launchLiveChannelQuick(ch, card.title, card.backdrop)
                  }}
                />
              )
            })}
          </TvShelf>
        )}

        {liveDiscovery.tonightPrimetime.length > 0 && (
          <TvShelf title="Tonight's Primetime" eyebrow="NEXT 2–8 HOURS">
            {liveDiscovery.tonightPrimetime.map((card, idx) => {
              const ch = mergedLiveChannels.find((c) => c.id === card.channelId)
              return (
                <MatchPosterCard
                  key={`tv-prime-${card.id}`}
                  wide={false}
                  title={card.title}
                  subtitle={`${card.channelName} • ${card.description}`}
                  statusText={card.badge}
                  statusTone="upcoming"
                  rightBadge={card.category.slice(0, 10).toUpperCase()}
                  coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                  fallbackCoverUrl=""
                  channelLogo={card.channelLogo || ch?.logoUrl}
                  programCategory={card.category}
                  variantClass={['sport-nba', 'sport-f1', 'sport-cl', 'sport-pl'][idx % 4]}
                  onClick={() => {
                    if (ch) launchLiveChannelQuick(ch, card.title, card.backdrop)
                  }}
                />
              )
            })}
          </TvShelf>
        )}

        {(allFx.length > 0 || liveDiscovery.ppvChannels.length > 0) && (
          <TvShelf title="Live Sports & PPV Events" eyebrow="FOOTBALL & PPV">
            {allFx.slice(0, Math.max(4, MAX_TV_ROW_ITEMS - 6)).map((fx, idx) => {
              const mc = fx.matchedChannels?.[0]
              const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
              const localStatus = fx.isLive
                ? fx.statusText || '● LIVE'
                : formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
              return (
                <MatchPosterCard
                  key={`tv-lv-fx-${fx.id}`}
                  wide={false}
                  title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                  subtitle={`${fx.competition} • ${mc ? cleanChannelDisplayName(mc.channelName) : localStatus}`}
                  statusText={localStatus}
                  statusTone={fx.isLive ? 'live' : 'upcoming'}
                  rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                  coverUrl={fx.coverUrl || '/static/football-poster.jpg'}
                  homeLogo={fx.homeLogo}
                  awayLogo={fx.awayLogo}
                  competitionLogo={fx.competitionLogo}
                  variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                  onClick={() => launchFixtureQuick(fx)}
                />
              )
            })}
            {liveDiscovery.ppvChannels.slice(0, 6).map((ch, idx) => (
              <MatchPosterCard
                key={`tv-lv-ppv-${ch.id}`}
                wide={false}
                title={ch.nowPlaying || cleanChannelDisplayName(ch.name)}
                subtitle={cleanChannelDisplayName(ch.name)}
                statusText={ch.nowPlaying ? '● LIVE' : 'PPV'}
                statusTone={ch.nowPlaying ? 'live' : 'upcoming'}
                rightBadge="PPV"
                coverUrl={ch.nowIcon && ch.nowIcon !== ch.logoUrl ? ch.nowIcon : ''}
                fallbackCoverUrl="/static/football-poster.jpg"
                channelLogo={ch.logoUrl}
                programCategory="Sports"
                variantClass={['sport-cl', 'sport-f1', 'sport-pl', 'sport-nba'][idx % 4]}
                onClick={() => launchLiveChannelQuick(ch)}
              />
            ))}
          </TvShelf>
        )}

        {filteredPop.length > 0 && liveDiscovery.onNowMoviesSeries.length === 0 && (
          <TvShelf title="On Now & Popular TV" eyebrow="LIVE BROADCAST">
            {filteredPop.map((item, idx) => {
              const ch = mergedLiveChannels.find((c) => c.id === item.channelId)
              const cleanStation = cleanChannelDisplayName(item.channelName)
              const art = item.backdrop || item.posterUrl || ch?.nowIcon || ch?.logoUrl || ''
              return (
                <MatchPosterCard
                  key={`tv-lv-pop-${item.id}`}
                  wide={false}
                  title={item.title}
                  subtitle={`${cleanStation}${item.description ? ` • ${item.description}` : ''}`}
                  statusText={item.isLiveNow ? '● ON NOW' : formatLocalScheduleLabel({ iso: item.startTime, isLive: false, fallback: item.timeLabel || 'UPCOMING' })}
                  statusTone={item.isLiveNow ? 'live' : 'upcoming'}
                  rightBadge={item.category?.slice(0, 10).toUpperCase() || 'TV'}
                  coverUrl={art && art !== ch?.logoUrl ? art : ''}
                  fallbackCoverUrl=""
                  channelLogo={ch?.logoUrl}
                  programCategory={item.category || ''}
                  variantClass={['sport-cl', 'sport-nba', 'sport-pl', 'sport-f1'][idx % 4]}
                  onClick={() => {
                    if (ch) launchLiveChannelQuick(ch, item.title, art)
                  }}
                />
              )
            })}
          </TvShelf>
        )}

        <TvShelf title="All Live Channels" eyebrow="CHANNELS">
          {mergedLiveChannels.slice(0, MAX_TV_ROW_ITEMS).map((ch) => (
            <button
              key={`tv-lv-ch-${ch.id}`}
              type="button"
              class="channel-tile"
              onClick={() => launchLiveChannelQuick(ch)}
            >
              <div class="channel-box">
                <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                {ch.logoUrl ? (
                  <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                ) : (
                  <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                )}
              </div>
              <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
            </button>
          ))}
        </TvShelf>

        {sportsChs.length > 0 && (
          <TvShelf title="Sports Channels" eyebrow="SPORTS">
            {sportsChs.map((ch) => (
              <button key={`tv-sp-ch-${ch.id}`} type="button" class="channel-tile" onClick={() => launchLiveChannelQuick(ch)}>
                <div class="channel-box">
                  <span class="live-dot" />
                  {ch.logoUrl ? (
                    <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                  ) : (
                    <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                  )}
                </div>
                <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
              </button>
            ))}
          </TvShelf>
        )}

        {entChs.length > 0 && (
          <TvShelf title="Movies & Entertainment" eyebrow="ENTERTAINMENT">
            {entChs.map((ch) => (
              <button key={`tv-ent-ch-${ch.id}`} type="button" class="channel-tile" onClick={() => launchLiveChannelQuick(ch)}>
                <div class="channel-box">
                  <span class="live-dot" />
                  {ch.logoUrl ? (
                    <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                  ) : (
                    <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                  )}
                </div>
                <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
              </button>
            ))}
          </TvShelf>
        )}

        {newsDocChs.length > 0 && (
          <TvShelf title="News & Documentary" eyebrow="NEWS & DOCS">
            {newsDocChs.map((ch) => (
              <button key={`tv-nd-ch-${ch.id}`} type="button" class="channel-tile" onClick={() => launchLiveChannelQuick(ch)}>
                <div class="channel-box">
                  <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                  {ch.logoUrl ? (
                    <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                  ) : (
                    <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                  )}
                </div>
                <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
              </button>
            ))}
          </TvShelf>
        )}
      </main>
    )
  }

  const renderTvSportsView = () => {
    const activeFx = filterAndRankSportsByPreferences(
      matchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx)),
      (fx) => ({ title: fx.title, competition: fx.competition, homeTeam: fx.homeTeam, awayTeam: fx.awayTeam }),
      userPrefs,
      false,
    )
    const upcomingFx = filterAndRankSportsByPreferences(
      upcomingFixtures.filter((fx) => !fx.isLive && !isExcludedFootballText(`${fx.title} ${fx.competition}`)),
      (fx) => ({ title: fx.title, competition: fx.competition, homeTeam: fx.homeTeam, awayTeam: fx.awayTeam }),
      userPrefs,
      false,
    )
    const replaysPoolBase = (matchReplays.filter((r) => isMajorEuropeanLeagueName(r.league)).length > 0
      ? matchReplays.filter((r) => isMajorEuropeanLeagueName(r.league))
      : matchReplays
    ).filter((r) => !isExcludedFootballText(`${r.title} ${r.league}`))
    const replaysPool = filterAndRankSportsByPreferences(
      replaysPoolBase,
      (r) => ({ title: r.title, league: r.league }),
      userPrefs,
      false,
    )
    const highlightsPool = filterAndRankSportsByPreferences(
      matchHighlights.filter((hl) => !isExcludedFootballText(`${hl.title} ${hl.league}`)),
      (hl) => ({ title: hl.title, league: hl.league }),
      userPrefs,
      false,
    )
    const sportsChsRaw = dedupeChannelsByFamily(
      mergedLiveChannels.filter((ch) => Boolean(ch.streamUrl) && isDedicatedSportsChannel(ch)),
    )
    const sportsChsMatched = filterAndRankSportsByPreferences(
      sportsChsRaw,
      (ch) => ({ channelName: ch.name, title: ch.nowPlaying, league: ch.category }),
      userPrefs,
      false,
    )
    const sportsChs = sportsChsMatched.length >= 4 ? sportsChsMatched : sportsChsRaw

    const heroSlides: TvHeroSlide[] = [...activeFx, ...upcomingFx].slice(0, 4).map((fx) => {
      const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
      const localSchedule = fx.isLive
        ? fx.statusText || '● LIVE'
        : formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
      return {
        id: `sp-hero-${fx.id}`,
        badge: fx.isLive ? '● LIVE NOW' : 'UPCOMING',
        genre: fx.competition.toUpperCase(),
        title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
        meta: localSchedule,
        desc: truncateHeroDescription(`Watch ${fx.homeTeam} vs ${fx.awayTeam} live in HD with multi-server failover.`, 145),
        art: fx.coverUrl || '/static/football-poster.jpg',
        primaryLabel: fx.isLive ? '▶ Watch Live' : '▶ Open Match',
        onPrimary: () => launchFixtureQuick(fx),
      }
    })
    if (heroSlides.length === 0) {
      const ch0 =
        sportsChs.find((c) => !isNonEnglishBroadcastChannel({ name: c.name, category: c.category, title: c.nowPlaying })) ??
        sportsChs[0]
      if (ch0) {
        heroSlides.push({
          id: `sp-hero-ch-${ch0.id}`,
          badge: '● LIVE SPORTS',
          genre: 'SPORTS NETWORKS',
          title: ch0.name,
          meta: ch0.nowPlaying || 'Live Sports Broadcast',
          desc: truncateHeroDescription('Stream live football, analysis, and sports coverage in HD.', 145),
          art: ch0.nowIcon || '/static/football-poster.jpg',
          primaryLabel: '▶ Watch Live',
          onPrimary: () => launchLiveChannelQuick(ch0),
        })
      }
    }

    const sportDiscovery = buildLiveTvDiscoveryShelves({
      channels: mergedLiveChannels,
      epgRows: mergedEpgRows,
      popularUpcoming: livePopularUpcoming,
      maxPerRow: MAX_TV_ROW_ITEMS,
    })

    return (
      <main class="view-container">
        <TvCssHeroCarousel key={`tv-hero-${nav}`} slides={heroSlides} />

        {(activeFx.length > 0 || sportDiscovery.liveSportsOnNow.length > 0) && (
          <TvShelf title="Live Now" eyebrow="LIVE FOOTBALL & SPORTS">
            {activeFx.slice(0, MAX_TV_ROW_ITEMS).map((fx, idx) => {
              const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
              const localStatus = fx.isLive
                ? fx.statusText || '● LIVE'
                : formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
              return (
                <MatchPosterCard
                  key={`tv-sp-fx-${fx.id}`}
                  wide={false}
                  title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                  subtitle={`${fx.competition} • ${fx.matchedChannels?.[0]?.channelName || localStatus}`}
                  statusText={localStatus}
                  statusTone={fx.isLive ? 'live' : 'upcoming'}
                  rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                  coverUrl={fx.coverUrl || '/static/football-poster.jpg'}
                  homeLogo={fx.homeLogo}
                  awayLogo={fx.awayLogo}
                  competitionLogo={fx.competitionLogo}
                  variantClass={['sport-pl', 'sport-cl', 'sport-nba', 'sport-f1'][idx % 4]}
                  onClick={() => launchFixtureQuick(fx)}
                />
              )
            })}
            {sportDiscovery.liveSportsOnNow.slice(0, Math.max(4, MAX_TV_ROW_ITEMS - activeFx.length)).map((card, idx) => {
              const ch = mergedLiveChannels.find((c) => c.id === card.channelId)
              return (
                <MatchPosterCard
                  key={`tv-sp-now-${card.id}`}
                  wide={false}
                  title={card.title}
                  subtitle={`${card.channelName} • ${card.description}`}
                  statusText={card.badge}
                  statusTone="live"
                  rightBadge="LIVE"
                  coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                  fallbackCoverUrl="/static/football-poster.jpg"
                  channelLogo={card.channelLogo || ch?.logoUrl}
                  programCategory={card.category || 'Sports'}
                  variantClass={['sport-cl', 'sport-pl', 'sport-f1', 'sport-nba'][idx % 4]}
                  onClick={() => {
                    if (ch) launchLiveChannelQuick(ch, card.title, card.backdrop)
                  }}
                />
              )
            })}
          </TvShelf>
        )}

        {(upcomingFx.length > 0 || sportDiscovery.upcomingSports24h.length > 0) && (
          <TvShelf title="Starting Soon & Today's Schedule" eyebrow="NEXT 24 HOURS">
            {upcomingFx.slice(0, MAX_TV_ROW_ITEMS).map((fx, idx) => {
              const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
              const localStatus = formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: false, fallback: localClock || fx.statusText })
              return (
                <MatchPosterCard
                  key={`tv-sp-up-${fx.id}`}
                  wide={false}
                  title={fx.title}
                  subtitle={`${fx.competition} • ${fx.matchedChannels?.[0]?.channelName || fx.broadcasters?.[0] || localStatus}`}
                  statusText={localStatus}
                  statusTone="upcoming"
                  rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                  coverUrl={fx.coverUrl || '/static/football-poster.jpg'}
                  homeLogo={fx.homeLogo}
                  awayLogo={fx.awayLogo}
                  competitionLogo={fx.competitionLogo}
                  variantClass={['sport-cl', 'sport-pl', 'sport-f1', 'sport-nba'][idx % 4]}
                  onClick={() => launchFixtureQuick(fx)}
                />
              )
            })}
            {sportDiscovery.upcomingSports24h.slice(0, 10).map((card, idx) => {
              const ch = mergedLiveChannels.find((c) => c.id === card.channelId)
              return (
                <MatchPosterCard
                  key={`tv-sp-soon-${card.id}`}
                  wide={false}
                  title={card.title}
                  subtitle={`${card.channelName} • ${card.description}`}
                  statusText={card.badge}
                  statusTone="upcoming"
                  rightBadge="SOON"
                  coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                  fallbackCoverUrl="/static/football-poster.jpg"
                  channelLogo={card.channelLogo || ch?.logoUrl}
                  programCategory={card.category || 'Sports'}
                  variantClass={['sport-f1', 'sport-nba', 'sport-cl', 'sport-pl'][idx % 4]}
                  onClick={() => {
                    if (ch) launchLiveChannelQuick(ch, card.title, card.backdrop)
                  }}
                />
              )
            })}
          </TvShelf>
        )}

        {sportDiscovery.ppvChannels.length > 0 && (
          <TvShelf title="PPV & Live Events" eyebrow="UFC • BOXING • F1 • TENNIS">
            {sportDiscovery.ppvChannels.map((ch, idx) => (
              <MatchPosterCard
                key={`tv-sp-ppv-${ch.id}`}
                wide={false}
                title={ch.nowPlaying || cleanChannelDisplayName(ch.name)}
                subtitle={cleanChannelDisplayName(ch.name)}
                statusText={ch.nowPlaying ? '● LIVE' : 'PPV'}
                statusTone={ch.nowPlaying ? 'live' : 'upcoming'}
                rightBadge="PPV"
                coverUrl={ch.nowIcon && ch.nowIcon !== ch.logoUrl ? ch.nowIcon : ''}
                fallbackCoverUrl="/static/football-poster.jpg"
                channelLogo={ch.logoUrl}
                programCategory="Sports"
                variantClass={['sport-cl', 'sport-f1', 'sport-pl', 'sport-nba'][idx % 4]}
                onClick={() => launchLiveChannelQuick(ch)}
              />
            ))}
          </TvShelf>
        )}

        {replaysPool.length > 0 && (
          <TvShelf title="Full Match Replays" eyebrow="REPLAYS">
            {replaysPool.slice(0, MAX_TV_ROW_ITEMS).map((rp, idx) => (
              <MatchPosterCard
                key={`tv-sp-rp-${rp.id}`}
                wide={false}
                title={rp.title}
                subtitle={`${rp.league} • ${rp.dateLabel}`}
                statusText={rp.daysAgo <= 0 ? 'TODAY' : rp.daysAgo === 1 ? 'YESTERDAY' : `${rp.daysAgo}D AGO`}
                statusTone={rp.daysAgo <= 1 ? 'live' : 'ended'}
                rightBadge={`${rp.mirrors.length} SRV`}
                coverUrl={rp.coverUrl || '/static/football-poster.jpg'}
                homeLogo={rp.homeLogo}
                awayLogo={rp.awayLogo}
                competitionLogo={rp.competitionLogo}
                variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                onClick={() =>
                  openPlayer({
                    title: rp.title,
                    subtitle: `${rp.league} • Full Match Replay`,
                    backdrop: rp.coverUrl || rp.homeLogo || '',
                    progress: 0,
                    timeText: rp.dateLabel || 'REPLAY',
                    league: rp.league,
                    sportsReplayMirrors: rp.mirrors.map((m) => ({ label: m.label, url: m.url, embedUrl: m.embedUrl })),
                    autoFullscreen: true,
                  })
                }
              />
            ))}
          </TvShelf>
        )}

        {highlightsPool.length > 0 && (
          <TvShelf title="Match Highlights" eyebrow="HIGHLIGHTS">
            {highlightsPool.slice(0, MAX_TV_ROW_ITEMS).map((hl, idx) => (
              <MatchPosterCard
                key={`tv-sp-hl-${hl.id}`}
                wide={false}
                title={hl.title}
                subtitle={`${hl.league} • ${hl.channel}`}
                statusText={hl.isExtended ? 'EXTENDED' : 'HIGHLIGHTS'}
                statusTone={hl.isExtended ? 'live' : 'upcoming'}
                rightBadge={hl.dateLabel}
                coverUrl={hl.thumbnail || '/static/football-poster.jpg'}
                homeLogo={hl.homeLogo}
                awayLogo={hl.awayLogo}
                competitionLogo={hl.competitionLogo}
                variantClass={['sport-pl', 'sport-f1', 'sport-cl', 'sport-nba'][idx % 4]}
                onClick={() =>
                  openPlayer({
                    title: hl.title,
                    subtitle: `${hl.league} • ${hl.channel}`,
                    backdrop: hl.thumbnail || '',
                    progress: 0,
                    timeText: hl.dateLabel,
                    league: hl.league,
                    sportsHighlightVideoId: hl.mirrors?.length ? undefined : hl.videoId,
                    sportsHighlightFallbackUrl: hl.mirrors?.length ? undefined : hl.embedUrl,
                    sportsReplayMirrors: hl.mirrors?.map((m) => ({ label: m.label, url: m.url, embedUrl: m.embedUrl })),
                    autoFullscreen: true,
                  })
                }
              />
            ))}
          </TvShelf>
        )}

        {sportsChs.length > 0 && (
          <TvShelf title="Live Sports Channels" eyebrow="CHANNELS">
            {sportsChs.slice(0, MAX_TV_ROW_ITEMS).map((ch, idx) => (
              <MatchPosterCard
                key={`tv-sp-lch-${ch.id}`}
                wide={false}
                title={ch.nowPlaying || cleanChannelDisplayName(ch.name)}
                subtitle={cleanChannelDisplayName(ch.name)}
                statusText="● LIVE"
                statusTone="live"
                rightBadge={`CH ${ch.number ?? 101 + idx}`}
                coverUrl={ch.nowIcon && ch.nowIcon !== ch.logoUrl ? ch.nowIcon : ''}
                fallbackCoverUrl="/static/football-poster.jpg"
                channelLogo={ch.logoUrl}
                programCategory="Sports"
                variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                onClick={() => launchLiveChannelQuick(ch)}
              />
            ))}
          </TvShelf>
        )}
      </main>
    )
  }

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q || searchConfig.scope === 'live') return []
    const localItems = effectiveCatalog.filter(
      (i) => i.title.toLowerCase().includes(q) || (i.genres ?? []).some((g) => g.toLowerCase().includes(q)),
    )
    return deduplicateCatalogItems([...localItems, ...remoteSearchItems])
      .filter((item) => matchesNavSearchFilter(item, nav))
      .slice(0, 30)
  }, [searchQuery, effectiveCatalog, remoteSearchItems, nav, searchConfig.scope])

  const channelMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q || !searchConfig.includeChannels) return []
    return mergedLiveChannels.filter((ch) => ch.name.toLowerCase().includes(q)).slice(0, 12)
  }, [searchQuery, mergedLiveChannels, searchConfig.includeChannels])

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

  const renderHero = (_item: ApiMediaItem | undefined) => {
    return <TvCssHeroCarousel key={`tv-hero-${nav}`} slides={makeMediaHeroSlides(heroCandidates)} />
  }

  const renderSearchResults = () => (
    <main class="view-container">
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">SEARCH</div>
            <h2 class="section-title">
              {searchQuery.trim() ? `Results for "${searchQuery.trim()}"` : searchConfig.emptyHeading}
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
            userPrefs={userPrefs}
            onUpdateUserPrefs={persistUserPrefs}
            onOpenSetupWizard={() => setForceSetupOpen(true)}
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
      return renderTvLiveTvView()
    }

    if (nav === 'sports') {
      return renderTvSportsView()
    }

    if (nav === 'all') {
      return (
        <main class="view-container">
          <TvCssHeroCarousel key={`tv-hero-${nav}`} slides={makeMediaHeroSlides(heroCandidates)} />
          {showChannelsPage && homePinnedChannels.length > 0 && (
            <section class="content-section">
              <div class="section-header">
                <h2 class="section-title">My Channels &amp; Live TV</h2>
              </div>
              <div class="row-carousel">
                <div class="row-track channels-row">
                  {homePinnedChannels.map((ch) => (
                    <button
                      key={`hm-ch-${ch.id}`}
                      type="button"
                      class="channel-tile"
                      onClick={() => launchLiveChannelQuick(ch)}
                    >
                      <div class="channel-box">
                        <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                        {ch.logoUrl ? (
                          <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                        ) : (
                          <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                        )}
                      </div>
                      <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
                    </button>
                  ))}
                </div>
              </div>
              {homeOnNowItems.length > 0 && (
                <div class="home-guide-strip" aria-label="On Now Live TV Strip">
                  {homeOnNowItems.map((prog) => (
                    <button
                      key={prog.id}
                      type="button"
                      class="home-guide-pill interactive-card"
                      onClick={() => {
                        if (prog.fixture) {
                          launchFixtureQuick(prog.fixture)
                          return
                        }
                        const ch = mergedLiveChannels.find((c) => c.id === prog.channelId)
                        if (ch) launchLiveChannelQuick(ch, prog.title, prog.backdrop)
                      }}
                    >
                      {prog.isLiveNow ? (
                        <span class="guide-live-dot" aria-label="On Now" />
                      ) : (
                        <span class="guide-time-pill">{prog.timeSlot}</span>
                      )}
                      <span class="home-guide-title">{prog.title}</span>
                      <span class="home-guide-ch">{cleanChannelDisplayName(prog.channelName)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
          {continueWatching.length > 0 && (
            <TvShelf title="Continue Watching" eyebrow="PICK UP WHERE YOU LEFT OFF">
              {continueWatching.slice(0, MAX_TV_ROW_ITEMS).map((cw) => {
                const match = effectiveCatalog.find((it) => it.id === cw.id)
                if (!match) return null
                return <TvPosterCard key={cw.id} item={match} onFocusArtwork={scheduleFocusArtworkPreload} />
              })}
            </TvShelf>
          )}
          {(showChannelsPage || showSportsPage) && homeCombinedTvFootballRow.length > 0 && (
            <TvShelf title="On TV & Football • Live, Upcoming & Replays" eyebrow="ON NOW • UPCOMING • FOOTBALL">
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
                      title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                      subtitle={`${fx.competition} • ${fx.isLive ? 'Live' : localClock}`}
                      statusText={localStatus}
                      statusTone={fx.isLive ? 'live' : 'upcoming'}
                      rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                      coverUrl={fx.coverUrl || '/static/football-poster.jpg'}
                      homeLogo={fx.homeLogo}
                      awayLogo={fx.awayLogo}
                      competitionLogo={fx.competitionLogo}
                      variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                      onClick={() => launchFixtureQuick(fx)}
                    />
                  )
                }
                if (card.kind === 'live_show') {
                  const sh = card.item
                  const ch = card.channel
                  const cleanStation = cleanChannelDisplayName(sh.channelName)
                  const realCover = sh.backdrop || sh.posterUrl || ch?.nowIcon || ch?.logoUrl || ''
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
                      subtitle={`${cleanStation}${sh.description ? ` • ${sh.description}` : ''}`}
                      statusText={localSchedule}
                      statusTone={sh.isLiveNow ? 'live' : 'upcoming'}
                      rightBadge={sh.category?.slice(0, 10).toUpperCase() || 'TV'}
                      coverUrl={realCover && realCover !== ch?.logoUrl ? realCover : ''}
                      fallbackCoverUrl=""
                      channelLogo={ch?.logoUrl}
                      programCategory={sh.category || ''}
                      variantClass={['sport-cl', 'sport-nba', 'sport-pl', 'sport-f1'][idx % 4]}
                      onClick={() => {
                        if (ch) launchLiveChannelQuick(ch, sh.title, realCover)
                      }}
                    />
                  )
                }
                if (card.entry.kind === 'replay') {
                  const rp = card.entry.item as MatchReplayDTO
                  return (
                    <MatchPosterCard
                      key={card.id}
                      wide={false}
                      title={rp.title}
                      subtitle={`${rp.league} • ${rp.dateLabel}`}
                      statusText="REPLAY"
                      statusTone="ended"
                      rightBadge={`${rp.mirrors.length} SRV`}
                      coverUrl={rp.coverUrl || '/static/football-poster.jpg'}
                      homeLogo={rp.homeLogo}
                      awayLogo={rp.awayLogo}
                      competitionLogo={rp.competitionLogo}
                      variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                      onClick={() =>
                        openPlayer({
                          title: rp.title,
                          subtitle: `${rp.league} • Full Match Replay`,
                          backdrop: rp.coverUrl || rp.homeLogo || '',
                          progress: 0,
                          timeText: rp.dateLabel || 'REPLAY',
                          league: rp.league,
                          sportsReplayMirrors: rp.mirrors.map((m) => ({ label: m.label, url: m.url, embedUrl: m.embedUrl })),
                          autoFullscreen: true,
                        })
                      }
                    />
                  )
                }
                const hl = card.entry.item as MatchHighlightDTO
                return (
                  <MatchPosterCard
                    key={card.id}
                    wide={false}
                    title={hl.title}
                    subtitle={`${hl.league} • ${hl.channel}`}
                    statusText={hl.isExtended ? 'EXTENDED' : 'HIGHLIGHTS'}
                    statusTone="upcoming"
                    rightBadge={hl.dateLabel}
                    coverUrl={hl.thumbnail || '/static/football-poster.jpg'}
                    homeLogo={hl.homeLogo}
                    awayLogo={hl.awayLogo}
                    competitionLogo={hl.competitionLogo}
                    variantClass={['sport-pl', 'sport-f1', 'sport-cl', 'sport-nba'][idx % 4]}
                    onClick={() =>
                      openPlayer({
                        title: hl.title,
                        subtitle: `${hl.league} • ${hl.channel}`,
                        backdrop: hl.thumbnail || '',
                        progress: 0,
                        timeText: hl.dateLabel,
                        league: hl.league,
                        sportsHighlightVideoId: hl.mirrors?.length ? undefined : hl.videoId,
                        sportsHighlightFallbackUrl: hl.mirrors?.length ? undefined : hl.embedUrl,
                        sportsReplayMirrors: hl.mirrors?.map((m) => ({ label: m.label, url: m.url, embedUrl: m.embedUrl })),
                        autoFullscreen: true,
                      })
                    }
                  />
                )
              })}
            </TvShelf>
          )}
          {(() => {
            const homeSeen = new Set<string>()
            const fullOrderedMovies = showMoviesPage ? orderByPreferredGenresFirst(rawMoviesPool, prefGenres) : []
            const fullOrderedSeries = showSeriesPage ? orderByPreferredGenresFirst(rawSeriesPool, prefGenres) : []
            const fullNonAnimeVod = [...fullOrderedMovies, ...fullOrderedSeries]
            const myFavorites = isLoggedIn ? favoritesPool.slice(0, MAX_TV_ROW_ITEMS) : []
            const viuSpotlight = selectViuSpotlightRow(fullNonAnimeVod, homeSeen, MAX_TV_ROW_ITEMS)
            const newMovieArrivals = showMoviesPage
              ? selectNewMovieArrivals(fullOrderedMovies, homeSeen, MAX_TV_ROW_ITEMS, tasteProfile)
              : []
            const recentlyAddedMovies = showMoviesPage
              ? selectRecentlyAddedMovies(fullOrderedMovies, homeSeen, MAX_TV_ROW_ITEMS, tasteProfile)
              : []
            const recentEpisodes = showSeriesPage
              ? selectRecentEpisodesSeries(fullOrderedSeries, homeSeen, MAX_TV_ROW_ITEMS, tasteProfile)
              : []
            const criticallyAcclaimed = selectCriticallyAcclaimed(fullNonAnimeVod, homeSeen, MAX_TV_ROW_ITEMS, tasteProfile)
            const trendingNearYou = takeUniqueShelfItems(
              selectRegionalItemsForUser(fullNonAnimeVod, {
                region: effectiveRegion,
                includeLocalContent: includeLocal,
                limit: 30,
                profile: tasteProfile,
              }) as ApiMediaItem[],
              homeSeen,
              MAX_TV_ROW_ITEMS,
            )
            const netflixTopRated = takeUniqueShelfItems(
              selectNetflixTopRatedForHome(fullNonAnimeVod, 24, tasteProfile) as ApiMediaItem[],
              homeSeen,
              MAX_TV_ROW_ITEMS,
            )
            const homeSeriesRow = showSeriesPage
              ? takeUniqueShelfItems(
                  composeBalancedAdaptiveRow(seriesPool, { profile: tasteProfile, preferredGenres: prefGenres, limit: 32 }),
                  homeSeen,
                  MAX_TV_ROW_ITEMS,
                )
              : []
            const homeMoviesRow = showMoviesPage
              ? takeUniqueShelfItems(
                  composeBalancedAdaptiveRow(moviesPool, { profile: tasteProfile, preferredGenres: prefGenres, limit: 32 }),
                  homeSeen,
                  MAX_TV_ROW_ITEMS,
                )
              : []
            const animeRow = showAnimeOnTvHome
              ? takeUniqueShelfItems(
                  composeBalancedAdaptiveRow(animePool, { profile: tasteProfile, preferredGenres: prefGenres, limit: 28 }),
                  homeSeen,
                  MAX_TV_ROW_ITEMS,
                )
              : []
            const exploreGenreShelves = buildUniqueGenreShelves(
              [...fullNonAnimeVod, ...(showAnimePage ? orderByPreferredGenresFirst(rawAnimePool, prefGenres) : [])],
              HOME_GENRE_SHELVES,
              homeSeen,
              {
                maxShelves: 6,
                maxItems: MAX_TV_ROW_ITEMS,
                minItems: 4,
                preferredGenres: prefGenres,
              },
            )
            return (
              <>
                {myFavorites.length > 0 && (
                  <TvShelf title="My Favorites" eyebrow="SAVED">
                    {myFavorites.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {viuSpotlight && viuSpotlight.items.length > 0 && (
                  <TvShelf title={viuSpotlight.title} eyebrow={viuSpotlight.eyebrow}>
                    {viuSpotlight.items.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {showMoviesPage && newMovieArrivals.length > 0 && (
                  <TvShelf title="New Movie Arrivals" eyebrow="FRESH RELEASES">
                    {newMovieArrivals.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {showMoviesPage && recentlyAddedMovies.length > 0 && (
                  <TvShelf title="Recently Added Movies" eyebrow="JUST ADDED">
                    {recentlyAddedMovies.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {showSeriesPage && recentEpisodes.length > 0 && (
                  <TvShelf title="Recent Episodes" eyebrow="NEW EPISODES">
                    {recentEpisodes.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {criticallyAcclaimed.length > 0 && (
                  <TvShelf title="Critically Acclaimed" eyebrow="TOP RATED">
                    {criticallyAcclaimed.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {trendingNearYou.length > 0 && (
                  <TvShelf title="Trending Near You" eyebrow={`LOCAL PULSE • ${getRegionLabel(effectiveRegion).toUpperCase()}`}>
                    {trendingNearYou.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {netflixTopRated.length > 0 && (
                  <TvShelf title="Netflix Top Rated" eyebrow="NETFLIX • TOP RATED & POPULAR">
                    {netflixTopRated.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {showSeriesPage && homeSeriesRow.length > 0 && (
                  <TvShelf title="Series" eyebrow="POPULAR SERIES">
                    {homeSeriesRow.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {showMoviesPage && homeMoviesRow.length > 0 && (
                  <TvShelf title="Movies" eyebrow="FEATURE FILMS">
                    {homeMoviesRow.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {showAnimeOnTvHome && animeRow.length > 0 && (
                  <TvShelf title="Trending Anime & Donghua" eyebrow="ANIME">
                    {animeRow.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                )}
                {exploreGenreShelves.map((shelf) => (
                  <TvShelf key={shelf.key} title={shelf.title} eyebrow={shelf.eyebrow}>
                    {shelf.items.map((item) => (
                      <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
                    ))}
                  </TvShelf>
                ))}
              </>
            )
          })()}
        </main>
      )
    }

    if (nav === 'mylist') {
      const savedSeen = new Set<string>()
      const combinedSaved = [...savedPool, ...favoritesPool].filter((it) => {
        const key = normalizeShelfTitleKey(it)
        if (savedSeen.has(key)) return false
        savedSeen.add(key)
        return true
      })
      const savedMovies = combinedSaved.filter((it) => it.format === 'movie' && it.category !== 'anime')
      const savedSeriesAnime = combinedSaved.filter((it) => it.format !== 'movie' || it.category === 'anime')
      const hasSavedTitles = savedMovies.length > 0 || savedSeriesAnime.length > 0
      const effectiveEditMode = myListEditMode && hasSavedTitles
      if (myListEditMode && !hasSavedTitles) {
        window.requestAnimationFrame(() => setMyListEditMode(false))
      }
      const manageAction = hasSavedTitles ? (
        <button
          type="button"
          class={`tv-mylist-edit-btn${effectiveEditMode ? ' active' : ''}`}
          onClick={() => setMyListEditMode((v) => !v)}
        >
          {effectiveEditMode ? 'Done Removing' : 'Manage / Remove'}
        </button>
      ) : undefined
      const pinnedChannels = pinnedChannelIds
        .map((id) => mergedLiveChannels.find((ch) => ch.id === id))
        .filter((ch): ch is LiveChannelDTO => Boolean(ch))
      const upcomingOnLive = buildMyListUpcomingOnLiveTv({
        savedItems: combinedSaved,
        pinnedChannelIds,
        channels: mergedLiveChannels,
        epgRows: mergedEpgRows,
        popularUpcoming: livePopularUpcoming,
        limit: MAX_TV_ROW_ITEMS,
      })

      return (
        <main class="view-container">
          {renderHero(undefined)}
          <TvShelf
            title={`Saved Movies (${savedMovies.length})`}
            eyebrow="MY LIST"
            action={savedMovies.length > 0 ? manageAction : undefined}
          >
            {savedMovies.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
              <TvPosterCard
                key={item.id}
                item={item}
                removeMode={effectiveEditMode}
                onRemove={(it) => void removeFromSaved(it)}
                onFocusArtwork={scheduleFocusArtworkPreload}
              />
            ))}
          </TvShelf>
          {savedSeriesAnime.length > 0 && (
            <TvShelf
              title={`Saved Series & Anime (${savedSeriesAnime.length})`}
              eyebrow="SHOWS & ANIMATION"
              action={savedMovies.length === 0 ? manageAction : undefined}
            >
              {savedSeriesAnime.slice(0, MAX_TV_ROW_ITEMS).map((item) => (
                <TvPosterCard
                  key={item.id}
                  item={item}
                  removeMode={effectiveEditMode}
                  onRemove={(it) => void removeFromSaved(it)}
                  onFocusArtwork={scheduleFocusArtworkPreload}
                />
              ))}
            </TvShelf>
          )}
          {(pinnedChannels.length > 0 || mergedLiveChannels.length > 0) && (
            <TvShelf title={`Pinned Live Channels (${pinnedChannels.length})`} eyebrow="QUICK TUNE">
              <button
                type="button"
                tabIndex={0}
                class="channel-tile"
                aria-label="Add live channels to Pinned Live Channels"
                onClick={openChannelPicker}
              >
                <div class="channel-box add-tile">+</div>
                <div class="ch-name">Add Channel</div>
              </button>
              {pinnedChannels.map((ch) => (
                <button
                  key={`tv-ml-pin-${ch.id}`}
                  type="button"
                  class={`channel-tile${effectiveEditMode ? ' is-tv-remove-mode' : ''}`}
                  aria-label={effectiveEditMode ? `Unpin ${cleanChannelDisplayName(ch.name)}` : cleanChannelDisplayName(ch.name)}
                  onClick={(e: Event) => {
                    if (effectiveEditMode) {
                      const tileEl = e.currentTarget as HTMLElement
                      const nextFocus =
                        (tileEl.nextElementSibling as HTMLElement | null) ??
                        (tileEl.previousElementSibling as HTMLElement | null)
                      togglePinChannel(ch.id, cleanChannelDisplayName(ch.name))
                      if (nextFocus && typeof window !== 'undefined') {
                        window.requestAnimationFrame(() => {
                          if (nextFocus.isConnected) nextFocus.focus({ preventScroll: true })
                        })
                      }
                      return
                    }
                    launchLiveChannelQuick(ch)
                  }}
                >
                  <div class="channel-box">
                    <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                    {ch.logoUrl ? (
                      <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                    ) : (
                      <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                    )}
                    {effectiveEditMode && (
                      <span class="tv-mylist-remove-badge" aria-hidden="true">× Unpin</span>
                    )}
                  </div>
                  <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
                </button>
              ))}
            </TvShelf>
          )}
          {upcomingOnLive.length > 0 && (
            <TvShelf title="Upcoming on Live TV (From Your List)" eyebrow="LIVE & UPCOMING">
              {upcomingOnLive.map((card, idx) => {
                const ch = mergedLiveChannels.find((c) => c.id === card.channelId)
                return (
                  <MatchPosterCard
                    key={`tv-ml-up-${card.id}`}
                    wide={false}
                    title={card.title}
                    subtitle={`${card.channelName} • ${card.description}`}
                    statusText={card.badge}
                    statusTone={card.isLiveNow ? 'live' : 'upcoming'}
                    rightBadge={card.category.slice(0, 10).toUpperCase()}
                    coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                    fallbackCoverUrl=""
                    channelLogo={card.channelLogo || ch?.logoUrl}
                    programCategory={card.category}
                    variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                    onClick={() => {
                      if (ch) launchLiveChannelQuick(ch, card.title, card.backdrop)
                    }}
                  />
                )
              })}
            </TvShelf>
          )}
        </main>
      )
    }

    const sectionLabel = nav === 'movies' ? 'Movies' : nav === 'series' ? 'Series' : 'Anime & Donghua'
    const rawCategoryPool = nav === 'movies' ? rawMoviesPool : nav === 'series' ? rawSeriesPool : rawAnimePool
    const orderedCategoryPool = orderByPreferredGenresFirst(rawCategoryPool, prefGenres)
    const catSeen = new Set<string>()
    const likedSet = new Set<string>([...myList, ...favorites])
    const catLatestPopular = takeUniqueShelfItems(
      composeBalancedAdaptiveRow(rankLatestAndPopular(activeCategoryPool, tasteProfile), {
        profile: tasteProfile,
        preferredGenres: prefGenres,
        limit: 32,
      }),
      catSeen,
      MAX_TV_ROW_ITEMS,
    )
    const catRecommended = takeUniqueShelfItems(
      composeBalancedAdaptiveRow(rankAdaptiveForYouTitles(activeCategoryPool, tasteProfile, likedSet), {
        profile: tasteProfile,
        preferredGenres: prefGenres,
        limit: 32,
      }),
      catSeen,
      MAX_TV_ROW_ITEMS,
    )
    const catNearYou = takeUniqueShelfItems(
      selectRegionalItemsForUser(orderedCategoryPool, {
        region: effectiveRegion,
        includeLocalContent: includeLocal,
        limit: 36,
        profile: tasteProfile,
      }),
      catSeen,
      MAX_TV_ROW_ITEMS,
    )
    const catGlobalTop = takeUniqueShelfItems(
      selectNetflixTopRatedForHome(orderedCategoryPool, 36, tasteProfile),
      catSeen,
      MAX_TV_ROW_ITEMS,
    )
    const catGlobalFallback =
      catGlobalTop.length > 0
        ? catGlobalTop
        : selectCriticallyAcclaimed(orderedCategoryPool, catSeen, MAX_TV_ROW_ITEMS, tasteProfile)
    const catViuShelves = buildViuCuratedShelves(orderedCategoryPool, catSeen, {
      maxShelves: 4,
      maxItems: MAX_TV_ROW_ITEMS,
      minItems: 4,
    })
    const catGenreSpecs =
      nav === 'movies' ? MOVIE_GENRE_SHELVES : nav === 'series' ? SERIES_GENRE_SHELVES : ANIME_GENRE_SHELVES
    const catGenreShelves = buildUniqueGenreShelves(orderedCategoryPool, catGenreSpecs, catSeen, {
      maxItems: MAX_TV_ROW_ITEMS,
      minItems: 4,
      preferredGenres: prefGenres,
    })

    return (
      <main class="view-container">
        {renderHero(undefined)}
        {catLatestPopular.length > 0 && (
          <TvShelf title={`Latest & Popular ${sectionLabel}`} eyebrow="NEW & TRENDING">
            {catLatestPopular.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
        {catRecommended.length > 0 && (
          <TvShelf title="Recommended" eyebrow="FOR YOU">
            {catRecommended.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
        {catNearYou.length > 0 && (
          <TvShelf title="Trending Near You" eyebrow={`LOCAL PULSE • ${getRegionLabel(effectiveRegion).toUpperCase()}`}>
            {catNearYou.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
        {catGlobalFallback.length > 0 && (
          <TvShelf title="Global Top Rated & Netflix Hits" eyebrow="CRITICALLY ACCLAIMED">
            {catGlobalFallback.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        )}
        {catViuShelves.map((shelf) => (
          <TvShelf key={shelf.key} title={shelf.title} eyebrow={shelf.eyebrow}>
            {shelf.items.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        ))}
        {catGenreShelves.map((shelf) => (
          <TvShelf key={shelf.key} title={shelf.title} eyebrow={shelf.eyebrow}>
            {shelf.items.map((item) => (
              <TvPosterCard key={item.id} item={item} onFocusArtwork={scheduleFocusArtworkPreload} />
            ))}
          </TvShelf>
        ))}
      </main>
    )
  }

  return (
    <>
      {!activeWatch && (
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
              <span class="tv-rail-icon">{renderRailIcon('search')}</span>
              <span class="tv-rail-label">Search</span>
            </button>
            {visibleTvNavItems.map(([key, label]) => (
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
            {inAndroidHub ? (
              <button
                type="button"
                class="tv-rail-item"
                aria-label="Switch to YouTube"
                onClick={() => switchToYouTubeTvApp()}
              >
                <span class="tv-rail-icon">{renderRailIcon('yt')}</span>
                <span class="tv-rail-label">YouTube</span>
              </button>
            ) : (
              <button
                type="button"
                class="tv-rail-item"
                aria-label="Check for updates and refresh app"
                onClick={() => {
                  try {
                    localStorage.removeItem('streamos_tv_spa_cache_v1')
                  } catch {
                    // ignore storage errors
                  }
                  window.location.reload()
                }}
              >
                <span class="tv-rail-icon">{renderRailIcon('refresh')}</span>
                <span class="tv-rail-label">Refresh</span>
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
                onInput={(e: Event) => setSearchQuery((e.currentTarget as HTMLInputElement).value)}
              />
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
                        autoFullscreen: true,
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
          {exitToastVisible && (
            <div class="tv-exit-toast" role="status" aria-live="polite">
              Press Back again to exit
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
          isAdmin={false}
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
      <dialog ref={channelDialogRef} class="modal-dialog channel-dialog" closedby="any" aria-labelledby="tvChannelDialogTitle">
        <div class="channel-modal-shell">
          <div class="player-top">
            <div>
              <h2 class="player-title" id="tvChannelDialogTitle">
                Manage Live Channels
              </h2>
              <div class="channel-modal-sub">
                <span>{mergedLiveChannels.length} channels available · {pinnedChannelIds.length} pinned</span>
              </div>
            </div>
            <button
              type="button"
              class="icon-btn"
              aria-label="Close channel manager"
              onClick={() => channelDialogRef.current?.close()}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div class="channel-modal-toolbar">
            <div class="channel-modal-cats" role="tablist" aria-label="Filter pin channels by group">
              {(['All', 'Favourites', 'Entertainment', 'Sports', 'Kids', 'News', 'Movies', 'Documentary', 'Music'] as const).map((cat) => (
                <button
                  key={`tv-pin-cat-${cat}`}
                  type="button"
                  role="tab"
                  aria-selected={pinCategoryFilter === cat}
                  class={`channel-cat-tab${pinCategoryFilter === cat ? ' active' : ''}`}
                  onClick={() => {
                    setPinCategoryFilter(cat)
                    setPinVisibleLimit(60)
                  }}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
          <div class="channel-picker-list">
            {(() => {
              const filtered = rankDirectoryChannels(mergedLiveChannels, pinnedChannelIds, tasteProfile.topChannels).filter((ch) => {
                const pinned = pinnedChannelIds.includes(ch.id)
                if (pinCategoryFilter === 'Favourites' && !pinned) return false
                if (pinCategoryFilter !== 'All' && pinCategoryFilter !== 'Favourites') {
                  if (classifyLiveChannelTabCategory(ch) !== pinCategoryFilter) return false
                }
                return true
              })
              const shown = filtered.slice(0, pinVisibleLimit)
              return (
                <>
                  {shown.length === 0 ? (
                    <div class="cinema-epg-empty" style="padding: 18px 0">
                      No stations in {pinCategoryFilter}.
                    </div>
                  ) : (
                    shown.map((ch) => {
                      const pinned = pinnedChannelIds.includes(ch.id)
                      const tabCat = classifyLiveChannelTabCategory(ch)
                      const cleanName = cleanChannelDisplayName(ch.name)
                      return (
                        <div key={`tv-pick-${ch.id}`} class="channel-picker-item">
                          <div class="channel-picker-info">
                            <span class="channel-picker-name">{cleanName}</span>
                            <span class="channel-picker-meta">
                              {tabCat}
                              {ch.nowPlaying ? ` · ${ch.nowPlaying}` : ''}
                            </span>
                          </div>
                          <button
                            type="button"
                            class={`channel-toggle-btn${pinned ? ' active' : ''}`}
                            onClick={() => togglePinChannel(ch.id, cleanName)}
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
                        onClick={() => setPinVisibleLimit((c) => c + 60)}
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
      {tvListToast && (
        <div class="tv-exit-toast" role="status" aria-live="polite">
          {tvListToast}
        </div>
      )}
    </>
  )
}

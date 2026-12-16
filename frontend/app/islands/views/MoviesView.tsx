import { useEffect, useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import {
  deduplicateCatalogItems,
  isAfricanSpotlightItem,
  selectAfricanItemsForHome,
  selectNetflixTopRatedForHome,
  selectRealMoviesForView,
} from '../../data/mediaSeparation'
import {
  buildRotatingSpotlightPool,
  getRotationEpoch,
  isFocusLeavingSpotlight,
  rotateWindowSlice,
  useRotatingSpotlight,
} from '../../data/spotlightCarousel'
import type { TasteProfile } from '../../data/personalization'
import {
  orderGenreBucketsByPreference,
  rankAdaptiveForYouTitles,
  rankLatestAndPopular,
  rankTitlesByTaste,
} from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import { ApiClient, type ApiMediaItem } from '../../data/apiClient'
import FilterSelect from '../FilterSelect'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { AdaptiveGenreCarouselSection, ScrollableRow, type AdaptiveGenreBucket } from './ScrollableRow'

interface MoviesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  continueWatching?: ContinueWatchingItem[]
  profile: TasteProfile
  isLoggedIn?: boolean
  myList: string[]
  favorites?: string[]
  onToggleMyList: (id: string) => void
  onConnectAccount?: (item?: TitleItem) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (
    item: TitleItem,
    opts: { frameClass: string; cardStyle?: 'normal' | 'netflix-expand' | 'wide'; showSeriesOverlay?: boolean },
  ) => Child
}

type MovieFilterValue = 'all' | '4k' | 'africa' | 'popular' | 'top_rated' | 'now_playing' | 'action' | 'comedy' | 'drama'

export default function MoviesView({
  catalog,
  privateVod = [],
  hasPrivateAccount = false,
  continueWatching = [],
  profile,
  isLoggedIn = false,
  myList,
  favorites = [],
  onToggleMyList,
  onConnectAccount,
  onPlay,
  onHoverAmbient,
  renderCard,
}: MoviesViewProps) {
  const [filter, setFilter] = useState<MovieFilterValue>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)
  const [discoverItems, setDiscoverItems] = useState<ApiMediaItem[]>([])
  const [discoverPage, setDiscoverPage] = useState<number>(0)
  const [discoverHasMore, setDiscoverHasMore] = useState<boolean>(false)
  const [discoverLoading, setDiscoverLoading] = useState<boolean>(false)

  const selection = selectRealMoviesForView(catalog, privateVod, hasPrivateAccount, profile)
  const isFreeCineHdMode = selection.mode === 'trakt_preview'
  const rawMovies = deduplicateCatalogItems(selection.items as ApiMediaItem[])
  const allMovies = selection.mode === 'connected' ? rawMovies : rankTitlesByTaste(rawMovies, profile)
  const likedAndListed = new Set<string>([...myList, ...favorites])

  useEffect(() => {
    if (!isFreeCineHdMode || hasPrivateAccount) return
    const preset = filter === 'all' || filter === '4k' ? null : filter
    if (!preset) {
      setDiscoverItems([])
      setDiscoverPage(0)
      setDiscoverHasMore(true)
      setDiscoverLoading(false)
      return
    }
    let cancelled = false
    setDiscoverLoading(true)
    setDiscoverItems([])
    void ApiClient.discoverFreeStreams({ format: 'movie', preset, page: 1 })
      .then((res) => {
        if (cancelled) return
        if (res?.ok && Array.isArray(res.items)) {
          setDiscoverItems(res.items)
          setDiscoverPage(res.page ?? 1)
          setDiscoverHasMore(Boolean(res.hasMore))
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setDiscoverLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [filter, isFreeCineHdMode, hasPrivateAccount])

  const loadMoreDiscoverMovies = async () => {
    if (!isFreeCineHdMode || discoverLoading) return
    const preset = filter === 'all' || filter === '4k' ? 'popular' : filter
    const nextPage = discoverPage + 1
    setDiscoverLoading(true)
    try {
      const res = await ApiClient.discoverFreeStreams({ format: 'movie', preset, page: nextPage })
      if (res?.ok && Array.isArray(res.items)) {
        setDiscoverItems((prev) => deduplicateCatalogItems([...prev, ...res.items]))
        setDiscoverPage(res.page ?? nextPage)
        setDiscoverHasMore(Boolean(res.hasMore))
        setVisibleLimit((c) => c + res.items.length)
      } else {
        setDiscoverHasMore(false)
      }
    } catch {
      // Keep current items cleanly
    } finally {
      setDiscoverLoading(false)
    }
  }

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2

  const latestPopularMovies = rotateWindowSlice(
    rankLatestAndPopular(rawMovies, profile),
    epoch,
    adaptivePinFirst,
    3,
    28,
  ).slice(0, 18)

  const forYouMovies = rotateWindowSlice(
    rankAdaptiveForYouTitles(rawMovies, profile, likedAndListed),
    epoch,
    adaptivePinFirst,
    3,
    28,
  ).slice(0, 18)

  const globalTopKeys = new Set<string>(latestPopularMovies.slice(0, 5).map((i) => `movie:${i.title.toLowerCase()}`))
  const localMovies = rotateWindowSlice(
    selectAfricanItemsForHome(rawMovies, 24, globalTopKeys, profile),
    epoch,
    adaptivePinFirst,
    3,
    24,
  ).slice(0, 18)

  const netflixTopMovies = rotateWindowSlice(
    selectNetflixTopRatedForHome(rawMovies, 24, profile),
    epoch,
    adaptivePinFirst,
    3,
    24,
  ).slice(0, 18)

  const internationalMovies = rotateWindowSlice(
    rankLatestAndPopular(
      rawMovies.filter((i) => !isAfricanSpotlightItem(i)),
      profile,
    ),
    epoch,
    adaptivePinFirst,
    3,
    28,
  ).slice(0, 18)

  const matchGenre = (item: TitleItem, keywords: string[]) => {
    const hay = `${(item.genres ?? []).join(' ')} ${item.badge ?? ''} ${item.desc ?? ''}`.toLowerCase()
    return keywords.some((kw) => hay.includes(kw))
  }

  const rawGenreBuckets: AdaptiveGenreBucket<ApiMediaItem>[] = [
    {
      label: 'Action & Adventure',
      keywords: ['action', 'adventure'],
      items: rankAdaptiveForYouTitles(
        rawMovies.filter((i) => matchGenre(i, ['action', 'adventure'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Sci-Fi & Thriller',
      keywords: ['sci-fi', 'thriller', 'mystery', 'crime'],
      items: rankAdaptiveForYouTitles(
        rawMovies.filter((i) => matchGenre(i, ['sci-fi', 'thriller', 'mystery', 'crime'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Drama & Romance',
      keywords: ['drama', 'romance'],
      items: rankAdaptiveForYouTitles(
        rawMovies.filter((i) => matchGenre(i, ['drama', 'romance'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Comedy & Family',
      keywords: ['comedy', 'family', 'animation'],
      items: rankAdaptiveForYouTitles(
        rawMovies.filter((i) => matchGenre(i, ['comedy', 'family'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Local & Regional Cinema',
      keywords: ['kenya', 'africa', 'south africa', 'nollywood'],
      items: localMovies,
    },
    {
      label: 'International & Blockbusters',
      keywords: ['international', '4k'],
      items: internationalMovies,
    },
  ].filter((b) => b.items.length > 0)

  const orderedGenreBuckets = orderGenreBucketsByPreference(rawGenreBuckets, profile)

  const africanMovies = allMovies.filter(isAfricanSpotlightItem)
  const marqueePool = buildRotatingSpotlightPool(
    [
      rotateWindowSlice(allMovies, epoch, 0, 2, 24),
      rotateWindowSlice(africanMovies, epoch, 0, 2, 16),
    ],
    7,
  )
  const marqueeCarousel = useRotatingSpotlight(marqueePool, 7500)
  const marquee = marqueeCarousel.activeItem ?? allMovies[0]

  const moviesCw = continueWatching
    .map((cw) => ({ cw, item: allMovies.find((t) => t.id === cw.id) }))
    .filter((x): x is { cw: ContinueWatchingItem; item: ApiMediaItem } => Boolean(x.item))

  const baseFiltered = rotateWindowSlice(
    allMovies.filter((item) => {
      if (filter === 'africa') return isAfricanSpotlightItem(item)
      if (filter === '4k') {
        const has4kSrc = item.sources?.some(
          (s) => s.quality?.toLowerCase().includes('4k') || s.label?.toLowerCase().includes('4k'),
        )
        return item.quality.toLowerCase().includes('4k') || item.title.toLowerCase().includes('4k') || Boolean(has4kSrc)
      }
      return true
    }),
    epoch,
    adaptivePinFirst,
    4,
    36,
  )
  const filtered: TitleItem[] =
    isFreeCineHdMode && discoverItems.length > 0
      ? filter === 'all' || filter === 'africa'
        ? deduplicateCatalogItems([...baseFiltered, ...discoverItems])
        : discoverItems
      : baseFiltered

  return (
    <div class="page-stack">
      {/* Homepage-Style Full-Bleed Rotating Movie Hero */}
      {marquee && (
        <section
          class="hero"
          aria-label="Featured Movies"
          aria-roledescription="carousel"
          onMouseEnter={() => {
            onHoverAmbient(marquee.ambient)
            marqueeCarousel.pause()
          }}
          onMouseLeave={() => {
            onHoverAmbient('')
            marqueeCarousel.resume()
          }}
          onFocusCapture={() => marqueeCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) marqueeCarousel.resume()
          }}
        >
          <div key={`mq-art-${marquee.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={sanitizeImageUrl(marquee.backdrop || marquee.poster)}
              alt={marquee.title}
              decoding="async"
              fetchPriority="high"
            />
          </div>
          <div key={`mq-info-${marquee.id}`} class="hero-content spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{isAfricanSpotlightItem(marquee) ? 'POPULAR LOCALLY' : "TONIGHT'S FEATURE"}</span>
              <span class="badge-genre">{marquee.quality.toUpperCase()}</span>
            </div>
            <h1 class="hero-title">{marquee.title}</h1>
            <div class="hero-meta">
              {marquee.year} &nbsp;•&nbsp; {marquee.rating} &nbsp;•&nbsp; {marquee.duration ?? '2h+'} &nbsp;•&nbsp;{' '}
              {marquee.studio}
            </div>
            {!isPlaceholderDescription(marquee.desc) && <p class="hero-desc">{marquee.desc}</p>}
            <div class="hero-actions">
              <button
                type="button"
                class="btn-primary"
                onClick={() =>
                  onPlay(
                    {
                      title: marquee.title,
                      subtitle: `${marquee.year} • ${marquee.duration ?? 'Feature Film'}`,
                      backdrop: marquee.backdrop || marquee.poster,
                      progress: 0,
                      timeText: marquee.duration ?? '2h 15m',
                    },
                    marquee,
                  )
                }
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                WATCH FILM
              </button>
              {isLoggedIn && (
                <button type="button" class="btn-secondary" onClick={() => onToggleMyList(marquee.id)}>
                  {myList.includes(marquee.id) ? '✓ SAVED' : '+ MY LIST'}
                </button>
              )}
              {marquee.provider === 'trakt_preview' && hasPrivateAccount ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.(marquee)}>
                  Watch / Details
                </button>
              ) : (
                <a href={buildTitleDetailUrl(marquee)} class="btn-ghost">
                  Details
                </a>
              )}
            </div>
          </div>
          <SpotlightDots
            total={marqueeCarousel.total}
            activeIndex={marqueeCarousel.activeIndex}
            label="Movie marquee slides"
            onSelect={marqueeCarousel.goTo}
            onPrev={marqueeCarousel.prev}
            onNext={marqueeCarousel.next}
          />
        </section>
      )}

      {/* Continue Watching Films */}
      {moviesCw.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <h2 class="section-title">Resume Your Films</h2>
          </div>
          <ScrollableRow label="Resume Your Films">
            {moviesCw.map(({ cw, item }) => (
              <a
                key={item.id}
                href={`/title/${item.id}`}
                class="cw-card interactive-card"
                onMouseEnter={() => onHoverAmbient(item.ambient)}
                onMouseLeave={() => onHoverAmbient('')}
              >
                <div class="cw-thumb">
                  <img src={sanitizeImageUrl(item.backdrop || item.poster)} alt={item.title} loading="lazy" decoding="async" />
                  <div class="cw-play-dot">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="#fff">
                      <polygon points="6 4 20 12 6 20 6 4" />
                    </svg>
                  </div>
                  <div class="cw-progress-track">
                    <div class="cw-progress-fill" style={`width: ${cw.progress}%`} />
                  </div>
                </div>
                <div class="cw-label">
                  <span>{cw.label}</span>
                  <span class="cw-sub">{cw.remaining}</span>
                </div>
              </a>
            ))}
          </ScrollableRow>
        </section>
      )}

      {/* 1. Latest Releases & Box Office Popular (Netflix Expanding Cards) */}
      {latestPopularMovies.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">NEW RELEASES &amp; TRENDING FILMS</div>
              <h2 class="section-title">Latest &amp; Popular Movies</h2>
            </div>
          </div>
          <ScrollableRow label="Latest and Popular Movies">
            {latestPopularMovies.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 2. Adapted To Your Watch History, Favorites & My List (Tall 2:3 Posters) */}
      {forYouMovies.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">
                {profile.topGenres.length > 0
                  ? `ADAPTED TO YOUR WATCHLIST & LIKES: ${profile.topGenres.join(' • ').toUpperCase()}`
                  : 'POPULAR & TOP PICKS FOR TONIGHT'}
              </div>
              <h2 class="section-title">Picked For You</h2>
            </div>
          </div>
          <ScrollableRow label="Movies Picked For You">
            {forYouMovies.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 3. Local & Regional Hits (Tall 2:3 Posters) */}
      {localMovies.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">LOCAL PULSE • POPULAR IN YOUR REGION</div>
              <h2 class="section-title">Trending Near You</h2>
            </div>
          </div>
          <ScrollableRow label="Trending Near You Movies">
            {localMovies.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 4. Netflix Top Rated & International Hits (Netflix Expanding Cards) */}
      {(netflixTopMovies.length > 0 || internationalMovies.length > 0) && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">INTERNATIONAL • TOP RATED CINEMA</div>
              <h2 class="section-title">Netflix Top Rated &amp; Global Hits</h2>
            </div>
          </div>
          <ScrollableRow label="Netflix Top Rated Movies">
            {(netflixTopMovies.length > 0 ? netflixTopMovies : internationalMovies).map((item) =>
              renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }),
            )}
          </ScrollableRow>
        </section>
      )}

      {/* 5. Explore Movies by Genre (Auto-ordered by user preference) */}
      <AdaptiveGenreCarouselSection
        title="Explore Movies by Genre"
        eyebrow={profile.topGenres.length > 0 ? 'AUTO-ORDERED BY YOUR WATCHLIST & LIKES' : 'BROWSE BY FILM GENRE'}
        buckets={orderedGenreBuckets}
        renderItem={(item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' })}
      />

      {/* 6. Full Theatrical Filterable Poster Grid */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {selection.mode === 'connected'
                ? 'YOUR VIU / SKYCAST MOVIES • PRIORITIZED BY TRAKT'
                : 'FREE HD STREAMING • CINEHD & TRAKT'}
            </div>
            <h2 class="section-title">Browse All Films</h2>
          </div>
          <FilterSelect
            label="Filter Movies"
            value={filter}
            options={
              isFreeCineHdMode
                ? [
                    { value: 'all', label: 'Trending & All Films' },
                    { value: 'now_playing', label: 'In Theaters Now' },
                    { value: 'popular', label: 'Popular Films' },
                    { value: 'top_rated', label: 'Top Rated' },
                    { value: 'africa', label: 'Trending Near You' },
                    { value: 'action', label: 'Action & Thriller' },
                    { value: 'comedy', label: 'Comedy' },
                    { value: 'drama', label: 'Drama' },
                  ]
                : [
                    { value: 'all', label: 'All Films' },
                    { value: 'africa', label: 'Trending Near You' },
                    { value: '4k', label: '4K UHD' },
                  ]
            }
            onChange={(val) => {
              setVisibleLimit(36)
              setFilter(val as MovieFilterValue)
            }}
          />
        </div>
        {discoverLoading && filtered.length === 0 ? (
          <p class="auth-subtitle" style="margin-top: 12px">Loading CineHD movie catalog…</p>
        ) : (
          <div class="movies-tall-grid">
            {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </div>
        )}
        {(filtered.length > visibleLimit || (isFreeCineHdMode && discoverHasMore)) && (
          <div class="grid-load-more-wrap">
            <button
              type="button"
              class="btn-secondary"
              disabled={discoverLoading}
              onClick={() => {
                if (isFreeCineHdMode && discoverHasMore && visibleLimit >= filtered.length) {
                  void loadMoreDiscoverMovies()
                } else {
                  setVisibleLimit((c) => c + 30)
                  if (isFreeCineHdMode && discoverHasMore && filtered.length - visibleLimit < 30) {
                    void loadMoreDiscoverMovies()
                  }
                }
              }}
            >
              {discoverLoading
                ? 'Loading more films…'
                : filtered.length > visibleLimit
                  ? `Load More (${filtered.length - visibleLimit} loaded)`
                  : 'Load More Films'}
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

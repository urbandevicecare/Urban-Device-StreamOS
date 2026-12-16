import { useEffect, useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import {
  deduplicateCatalogItems,
  isAfricanSpotlightItem,
  selectAfricanItemsForHome,
  selectNetflixTopRatedForHome,
  selectRealSeriesForView,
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

interface SeriesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  continueWatching: ContinueWatchingItem[]
  profile: TasteProfile
  isLoggedIn?: boolean
  myList?: string[]
  favorites?: string[]
  onToggleMyList?: (id: string) => void
  onConnectAccount?: (item?: TitleItem) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (
    item: TitleItem,
    opts: { frameClass: string; cardStyle?: 'normal' | 'netflix-expand' | 'wide'; showSeriesOverlay?: boolean },
  ) => Child
}

type SeriesFilterValue = 'all' | '4k' | 'africa' | 'popular' | 'top_rated' | 'now_playing' | 'action' | 'comedy' | 'drama'

export default function SeriesView({
  catalog,
  privateVod = [],
  hasPrivateAccount = false,
  continueWatching,
  profile,
  isLoggedIn = false,
  myList = [],
  favorites = [],
  onToggleMyList,
  onConnectAccount,
  onPlay,
  onHoverAmbient,
  renderCard,
}: SeriesViewProps) {
  const [filter, setFilter] = useState<SeriesFilterValue>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)
  const [discoverItems, setDiscoverItems] = useState<ApiMediaItem[]>([])
  const [discoverPage, setDiscoverPage] = useState<number>(0)
  const [discoverHasMore, setDiscoverHasMore] = useState<boolean>(false)
  const [discoverLoading, setDiscoverLoading] = useState<boolean>(false)

  const selection = selectRealSeriesForView(catalog, privateVod, hasPrivateAccount, profile)
  const isFreeCineHdMode = selection.mode === 'trakt_preview'
  const rawSeries = deduplicateCatalogItems(selection.items as ApiMediaItem[])
  const allSeries = selection.mode === 'connected' ? rawSeries : rankTitlesByTaste(rawSeries, profile)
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
    void ApiClient.discoverFreeStreams({ format: 'series', preset, page: 1 })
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

  const loadMoreDiscoverSeries = async () => {
    if (!isFreeCineHdMode || discoverLoading) return
    const preset = filter === 'all' || filter === '4k' ? 'popular' : filter
    const nextPage = discoverPage + 1
    setDiscoverLoading(true)
    try {
      const res = await ApiClient.discoverFreeStreams({ format: 'series', preset, page: nextPage })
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

  const latestPopularSeries = rotateWindowSlice(
    rankLatestAndPopular(rawSeries, profile),
    epoch,
    adaptivePinFirst,
    3,
    28,
  ).slice(0, 18)

  const forYouSeries = rotateWindowSlice(
    rankAdaptiveForYouTitles(rawSeries, profile, likedAndListed),
    epoch,
    adaptivePinFirst,
    3,
    28,
  ).slice(0, 18)

  const globalTopKeys = new Set<string>(latestPopularSeries.slice(0, 5).map((i) => `series:${i.title.toLowerCase()}`))
  const localSeries = rotateWindowSlice(
    selectAfricanItemsForHome(rawSeries, 24, globalTopKeys, profile),
    epoch,
    adaptivePinFirst,
    3,
    24,
  ).slice(0, 18)

  const netflixTopSeries = rotateWindowSlice(
    selectNetflixTopRatedForHome(rawSeries, 24, profile),
    epoch,
    adaptivePinFirst,
    3,
    24,
  ).slice(0, 18)

  const internationalSeries = rotateWindowSlice(
    rankLatestAndPopular(
      rawSeries.filter((i) => !isAfricanSpotlightItem(i)),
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
      label: 'Drama & Crime',
      keywords: ['drama', 'crime', 'mystery', 'legal'],
      items: rankAdaptiveForYouTitles(
        rawSeries.filter((i) => matchGenre(i, ['drama', 'crime', 'mystery', 'thriller'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Action & Sci-Fi',
      keywords: ['action', 'sci-fi', 'fantasy', 'adventure'],
      items: rankAdaptiveForYouTitles(
        rawSeries.filter((i) => matchGenre(i, ['action', 'sci-fi', 'adventure', 'fantasy'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Comedy',
      keywords: ['comedy', 'sitcom'],
      items: rankAdaptiveForYouTitles(
        rawSeries.filter((i) => matchGenre(i, ['comedy', 'sitcom'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Local & Regional Series',
      keywords: ['kenya', 'africa', 'south africa', 'nollywood'],
      items: localSeries,
    },
    {
      label: 'Limited & Critically Acclaimed',
      keywords: ['limited', 'documentary', 'history'],
      items: internationalSeries,
    },
  ].filter((b) => b.items.length > 0)

  const orderedGenreBuckets = orderGenreBucketsByPreference(rawGenreBuckets, profile)

  const africanSeries = allSeries.filter(isAfricanSpotlightItem)
  const featuredPool = buildRotatingSpotlightPool(
    [
      rotateWindowSlice(allSeries, epoch, 0, 2, 24),
      rotateWindowSlice(africanSeries, epoch, 0, 2, 16),
    ],
    7,
  )
  const featuredCarousel = useRotatingSpotlight(featuredPool, 7500)
  const featured = featuredCarousel.activeItem ?? allSeries[0]
  const seriesCw = continueWatching
    .map((cw) => ({ cw, item: allSeries.find((t) => t.id === cw.id) }))
    .filter((x): x is { cw: ContinueWatchingItem; item: ApiMediaItem } => Boolean(x.item))

  const baseFiltered = rotateWindowSlice(
    allSeries.filter((item) => {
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
      {/* Homepage-Style Full-Bleed Rotating Hero */}
      {featured && (
        <section
          class="hero"
          aria-label="Featured Series"
          aria-roledescription="carousel"
          onMouseEnter={() => {
            onHoverAmbient(featured.ambient)
            featuredCarousel.pause()
          }}
          onMouseLeave={() => {
            onHoverAmbient('')
            featuredCarousel.resume()
          }}
          onFocusCapture={() => featuredCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) featuredCarousel.resume()
          }}
        >
          <div key={`ser-bg-${featured.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={sanitizeImageUrl(featured.backdrop || featured.poster)}
              alt={featured.title}
              decoding="async"
              fetchPriority="high"
            />
          </div>
          <div key={`ser-content-${featured.id}`} class="hero-content spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{isAfricanSpotlightItem(featured) ? 'POPULAR LOCALLY' : 'BINGE PICK FOR YOU'}</span>
              <span class="badge-genre">{(featured.genres ?? []).join(' • ').toUpperCase()}</span>
            </div>
            <h1 class="hero-title">{featured.title}</h1>
            <div class="hero-meta">
              {featured.seasonsCount ?? 1} Season{(featured.seasonsCount ?? 1) > 1 ? 's' : ''} &nbsp;•&nbsp;{' '}
              {featured.episodesCount} Episodes &nbsp;•&nbsp; {featured.studio}
            </div>
            {!isPlaceholderDescription(featured.desc) && <p class="hero-desc">{featured.desc}</p>}
            <div class="hero-actions">
              <button
                type="button"
                class="btn-primary"
                onClick={() =>
                  onPlay(
                    {
                      title: featured.title,
                      subtitle: 'S1 E01 • Resume Series',
                      backdrop: featured.backdrop || featured.poster,
                      progress: 22,
                      timeText: '11:20 / 48:00',
                    },
                    featured,
                  )
                }
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                PLAY EPISODE 1
              </button>
              {isLoggedIn && onToggleMyList && (
                <button type="button" class="btn-secondary" onClick={() => onToggleMyList(featured.id)}>
                  {myList.includes(featured.id) ? '✓ IN MY LIST' : '+ MY LIST'}
                </button>
              )}
              {featured.provider === 'trakt_preview' && hasPrivateAccount ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.(featured)}>
                  Watch / Details
                </button>
              ) : (
                <a href={buildTitleDetailUrl(featured)} class="btn-ghost">
                  All Episodes
                </a>
              )}
            </div>
          </div>
          <SpotlightDots
            total={featuredCarousel.total}
            activeIndex={featuredCarousel.activeIndex}
            label="Series showcase slides"
            onSelect={featuredCarousel.goTo}
            onPrev={featuredCarousel.prev}
            onNext={featuredCarousel.next}
          />
        </section>
      )}

      {/* Up Next in Your Series */}
      {seriesCw.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">JUMP BACK IN</div>
              <h2 class="section-title">Your Active Series</h2>
            </div>
          </div>
          <ScrollableRow label="Your Active Series">
            {seriesCw.map(({ cw, item }) => (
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

      {/* 1. Latest & Popular Series (Netflix Expanding Cards) */}
      {latestPopularSeries.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">ON AIR NOW • LATEST &amp; TRENDING</div>
              <h2 class="section-title">Latest &amp; Popular Series</h2>
            </div>
          </div>
          <ScrollableRow label="Latest and Popular Series">
            {latestPopularSeries.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 2. Adapted To Your Taste (Normal Cards) */}
      {forYouSeries.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">
                {profile.topGenres.length > 0
                  ? `TUNED TO WHAT YOU WATCH & SAVE: ${profile.topGenres.join(' • ').toUpperCase()}`
                  : 'POPULAR & TOP RATED FOR YOU'}
              </div>
              <h2 class="section-title">Recommended Series</h2>
            </div>
          </div>
          <ScrollableRow label="Recommended Series">
            {forYouSeries.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 3. Local & Regional Hits (Normal Tall Cards) */}
      {localSeries.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">LOCAL PULSE • POPULAR IN YOUR REGION</div>
              <h2 class="section-title">Trending Near You</h2>
            </div>
          </div>
          <ScrollableRow label="Trending Near You Series">
            {localSeries.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 4. Netflix Top Rated & International Series (Netflix Expanding Cards) */}
      {(netflixTopSeries.length > 0 || internationalSeries.length > 0) && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">INTERNATIONAL • CRITICALLY ACCLAIMED</div>
              <h2 class="section-title">Global Top Rated &amp; Netflix Hits</h2>
            </div>
          </div>
          <ScrollableRow label="Global Top Rated Series">
            {(netflixTopSeries.length > 0 ? netflixTopSeries : internationalSeries).map((item) =>
              renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }),
            )}
          </ScrollableRow>
        </section>
      )}

      {/* 5. Explore Series by Genre (Auto-ordered by user preferences) */}
      <AdaptiveGenreCarouselSection
        title="Explore Series by Genre"
        eyebrow={profile.topGenres.length > 0 ? 'AUTO-ORDERED BY YOUR WATCHLIST & LIKES' : 'BROWSE SERIES BY GENRE'}
        buckets={orderedGenreBuckets}
        renderItem={(item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'wide', showSeriesOverlay: true })}
      />

      {/* 6. Full Widescreen Filterable Series Catalog */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {selection.mode === 'connected'
                ? 'YOUR VIU / SKYCAST SERIES • PRIORITIZED BY TRAKT'
                : 'FREE HD STREAMING • CINEHD & TRAKT'}
            </div>
            <h2 class="section-title">Series &amp; Limited Runs</h2>
          </div>
          <FilterSelect
            label="Filter Series"
            value={filter}
            options={
              isFreeCineHdMode
                ? [
                    { value: 'all', label: 'Trending & All Series' },
                    { value: 'now_playing', label: 'On The Air Now' },
                    { value: 'popular', label: 'Popular Series' },
                    { value: 'top_rated', label: 'Top Rated' },
                    { value: 'africa', label: 'Trending Near You' },
                    { value: 'action', label: 'Action & Sci-Fi' },
                    { value: 'comedy', label: 'Comedy' },
                    { value: 'drama', label: 'Drama & Crime' },
                  ]
                : [
                    { value: 'all', label: 'All Series' },
                    { value: 'africa', label: 'Trending Near You' },
                    { value: '4k', label: '4K UHD' },
                  ]
            }
            onChange={(val) => {
              setVisibleLimit(36)
              setFilter(val as SeriesFilterValue)
            }}
          />
        </div>
        {discoverLoading && filtered.length === 0 ? (
          <p class="auth-subtitle" style="margin-top: 12px">Loading CineHD series catalog…</p>
        ) : (
          <div class="series-wide-grid">
            {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'series-wide-frame', showSeriesOverlay: true }))}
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
                  void loadMoreDiscoverSeries()
                } else {
                  setVisibleLimit((c) => c + 30)
                  if (isFreeCineHdMode && discoverHasMore && filtered.length - visibleLimit < 30) {
                    void loadMoreDiscoverSeries()
                  }
                }
              }}
            >
              {discoverLoading
                ? 'Loading more series…'
                : filtered.length > visibleLimit
                  ? `Load More (${filtered.length - visibleLimit} loaded)`
                  : 'Load More Series'}
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

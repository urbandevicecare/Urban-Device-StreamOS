import type { Child } from 'hono/jsx'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import type { TitleItem } from '../../data/catalog'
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
import type { ApiMediaItem } from '../../data/apiClient'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { AdaptiveGenreCarouselSection, ScrollableRow, type AdaptiveGenreBucket } from './ScrollableRow'

interface SeriesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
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
  const selection = selectRealSeriesForView(catalog, privateVod, hasPrivateAccount, profile)
  const rawSeries = deduplicateCatalogItems(selection.items as ApiMediaItem[])
  const allSeries = selection.mode === 'connected' ? rawSeries : rankTitlesByTaste(rawSeries, profile)
  const likedAndListed = new Set<string>([...myList, ...favorites])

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
              src={upgradeHeroImageUrl(featured.backdrop || featured.poster)}
              alt={featured.title}
              decoding="async"
              fetchPriority="high"
              onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, featured.backdrop || featured.poster)}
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
    </div>
  )
}

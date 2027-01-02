import type { Child } from 'hono/jsx'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import type { TitleItem } from '../../data/catalog'
import {
  deduplicateCatalogItems,
  isAfricanSpotlightItem,
  selectNetflixTopRatedForHome,
  selectRealSeriesForView,
} from '../../data/mediaSeparation'
import {
  composeBalancedAdaptiveRow,
  getRegionLabel,
  orderByPreferredGenresFirst,
  prioritizeAndFilterByPreferredGenres,
  resolveEffectiveRegion,
  selectRegionalItemsForUser,
  type UserOnboardingPreferences,
} from '../../data/userPreferences'
import {
  buildRotatingSpotlightPool,
  getRotationEpoch,
  isFocusLeavingSpotlight,
  rotateWindowSlice,
  useRotatingSpotlight,
} from '../../data/spotlightCarousel'
import type { TasteProfile } from '../../data/personalization'
import {
  rankAdaptiveForYouTitles,
  rankLatestAndPopular,
  rankTitlesByTaste,
} from '../../data/personalization'
import {
  buildUniqueGenreShelves,
  buildViuCuratedShelves,
  SERIES_GENRE_SHELVES,
  takeUniqueShelfItems,
} from '../../data/shelfBuilder'
import { buildHeroDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import type { ApiMediaItem } from '../../data/apiClient'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { ScrollableRow } from './ScrollableRow'

interface SeriesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  profile: TasteProfile
  userPrefs?: UserOnboardingPreferences | null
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
  userPrefs,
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
  const prefGenres = userPrefs?.preferredGenres ?? []
  const effectiveRegion = resolveEffectiveRegion(userPrefs)
  const includeLocal = userPrefs?.includeLocalContent !== false
  const orderedSeries = orderByPreferredGenresFirst(rawSeries, prefGenres)
  const filteredSeries = prioritizeAndFilterByPreferredGenres(rawSeries, prefGenres)
  const allSeries = selection.mode === 'connected' ? filteredSeries : rankTitlesByTaste(filteredSeries, profile)
  const likedAndListed = new Set<string>([...myList, ...favorites])

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2
  const seen = new Set<string>()

  const latestPopularSeries = takeUniqueShelfItems(
    composeBalancedAdaptiveRow(
      rotateWindowSlice(rankLatestAndPopular(filteredSeries, profile), epoch, adaptivePinFirst, 3, 40),
      { profile, preferredGenres: prefGenres, limit: 24 },
    ),
    seen,
    18,
  )

  const forYouSeries = takeUniqueShelfItems(
    composeBalancedAdaptiveRow(
      rotateWindowSlice(rankAdaptiveForYouTitles(filteredSeries, profile, likedAndListed), epoch, adaptivePinFirst, 3, 40),
      { profile, preferredGenres: prefGenres, limit: 24 },
    ),
    seen,
    18,
  )

  const globalTopKeys = new Set<string>(latestPopularSeries.slice(0, 5).map((i) => `series:${i.title.toLowerCase()}`))
  const localSeries = takeUniqueShelfItems(
    rotateWindowSlice(
      selectRegionalItemsForUser(orderedSeries, {
        region: effectiveRegion,
        includeLocalContent: includeLocal,
        limit: 36,
        excludeKeys: globalTopKeys,
        profile,
      }),
      epoch,
      adaptivePinFirst,
      3,
      36,
    ),
    seen,
    18,
  )

  const netflixTopSeries = takeUniqueShelfItems(
    rotateWindowSlice(selectNetflixTopRatedForHome(orderedSeries, 36, profile), epoch, adaptivePinFirst, 3, 36),
    seen,
    18,
  )

  const internationalSeries =
    netflixTopSeries.length > 0
      ? []
      : takeUniqueShelfItems(
          rotateWindowSlice(
            rankLatestAndPopular(
              orderedSeries.filter((i) => !isAfricanSpotlightItem(i)),
              profile,
            ),
            epoch,
            adaptivePinFirst,
            3,
            36,
          ),
          seen,
          18,
        )

  const viuSeriesShelves = buildViuCuratedShelves(orderedSeries, seen, {
    maxShelves: 4,
    maxItems: 18,
    minItems: 4,
  })
  const genreShelves = buildUniqueGenreShelves(
    rankAdaptiveForYouTitles(rawSeries, profile, likedAndListed),
    SERIES_GENRE_SHELVES,
    seen,
    { maxItems: 18, minItems: 4, preferredGenres: prefGenres },
  )

  const regionalHeroItems =
    includeLocal && effectiveRegion !== 'global'
      ? selectRegionalItemsForUser(allSeries, {
          region: effectiveRegion,
          includeLocalContent: includeLocal,
          limit: 16,
          profile,
        })
      : []
  const featuredPool = buildRotatingSpotlightPool(
    [
      rotateWindowSlice(allSeries, epoch, 0, 2, 24),
      ...(regionalHeroItems.length > 0 ? [rotateWindowSlice(regionalHeroItems, epoch, 0, 2, 16)] : []),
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
            <p class="hero-desc">{buildHeroDescription(featured)}</p>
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
              <div class="eyebrow-tag">{`LOCAL PULSE • ${getRegionLabel(effectiveRegion).toUpperCase()}`}</div>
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

      {/* 5. Viu Curated Series Collections (unique titles) */}
      {viuSeriesShelves.map((shelf) => (
        <section key={shelf.key} class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">{shelf.eyebrow}</div>
              <h2 class="section-title">{shelf.title}</h2>
            </div>
          </div>
          <ScrollableRow label={shelf.title}>
            {shelf.items.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'wide', showSeriesOverlay: true }))}
          </ScrollableRow>
        </section>
      ))}

      {/* 6. Unique Series Genre Shelves (no title repeats across sections) */}
      {genreShelves.map((shelf) => (
        <section key={shelf.key} class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">{shelf.eyebrow}</div>
              <h2 class="section-title">{shelf.title}</h2>
            </div>
          </div>
          <ScrollableRow label={shelf.title}>
            {shelf.items.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'wide', showSeriesOverlay: true }))}
          </ScrollableRow>
        </section>
      ))}
    </div>
  )
}

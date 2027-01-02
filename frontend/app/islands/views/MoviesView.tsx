import type { Child } from 'hono/jsx'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import type { TitleItem } from '../../data/catalog'
import {
  deduplicateCatalogItems,
  isAfricanSpotlightItem,
  selectNetflixTopRatedForHome,
  selectRealMoviesForView,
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
  MOVIE_GENRE_SHELVES,
  takeUniqueShelfItems,
} from '../../data/shelfBuilder'
import { buildHeroDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import type { ApiMediaItem } from '../../data/apiClient'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { ScrollableRow } from './ScrollableRow'

interface MoviesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  profile: TasteProfile
  userPrefs?: UserOnboardingPreferences | null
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
  profile,
  userPrefs,
  isLoggedIn = false,
  myList,
  favorites = [],
  onToggleMyList,
  onConnectAccount,
  onPlay,
  onHoverAmbient,
  renderCard,
}: MoviesViewProps) {
  const selection = selectRealMoviesForView(catalog, privateVod, hasPrivateAccount, profile)
  const rawMovies = deduplicateCatalogItems(selection.items as ApiMediaItem[])
  const prefGenres = userPrefs?.preferredGenres ?? []
  const effectiveRegion = resolveEffectiveRegion(userPrefs)
  const includeLocal = userPrefs?.includeLocalContent !== false
  const orderedMovies = orderByPreferredGenresFirst(rawMovies, prefGenres)
  const filteredMovies = prioritizeAndFilterByPreferredGenres(rawMovies, prefGenres)
  const allMovies = selection.mode === 'connected' ? filteredMovies : rankTitlesByTaste(filteredMovies, profile)
  const likedAndListed = new Set<string>([...myList, ...favorites])

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2
  const seen = new Set<string>()

  const latestPopularMovies = takeUniqueShelfItems(
    composeBalancedAdaptiveRow(
      rotateWindowSlice(rankLatestAndPopular(filteredMovies, profile), epoch, adaptivePinFirst, 3, 40),
      { profile, preferredGenres: prefGenres, limit: 24 },
    ),
    seen,
    18,
  )

  const forYouMovies = takeUniqueShelfItems(
    composeBalancedAdaptiveRow(
      rotateWindowSlice(rankAdaptiveForYouTitles(filteredMovies, profile, likedAndListed), epoch, adaptivePinFirst, 3, 40),
      { profile, preferredGenres: prefGenres, limit: 24 },
    ),
    seen,
    18,
  )

  const globalTopKeys = new Set<string>(latestPopularMovies.slice(0, 5).map((i) => `movie:${i.title.toLowerCase()}`))
  const localMovies = takeUniqueShelfItems(
    rotateWindowSlice(
      selectRegionalItemsForUser(orderedMovies, {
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

  const netflixTopMovies = takeUniqueShelfItems(
    rotateWindowSlice(selectNetflixTopRatedForHome(orderedMovies, 36, profile), epoch, adaptivePinFirst, 3, 36),
    seen,
    18,
  )

  const internationalMovies =
    netflixTopMovies.length > 0
      ? []
      : takeUniqueShelfItems(
          rotateWindowSlice(
            rankLatestAndPopular(
              orderedMovies.filter((i) => !isAfricanSpotlightItem(i)),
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

  const viuMovieShelves = buildViuCuratedShelves(orderedMovies, seen, {
    maxShelves: 4,
    maxItems: 18,
    minItems: 4,
  })
  const genreShelves = buildUniqueGenreShelves(
    rankAdaptiveForYouTitles(rawMovies, profile, likedAndListed),
    MOVIE_GENRE_SHELVES,
    seen,
    { maxItems: 18, minItems: 4, preferredGenres: prefGenres },
  )

  const regionalHeroItems =
    includeLocal && effectiveRegion !== 'global'
      ? selectRegionalItemsForUser(allMovies, {
          region: effectiveRegion,
          includeLocalContent: includeLocal,
          limit: 16,
          profile,
        })
      : []
  const marqueePool = buildRotatingSpotlightPool(
    [
      rotateWindowSlice(allMovies, epoch, 0, 2, 24),
      ...(regionalHeroItems.length > 0 ? [rotateWindowSlice(regionalHeroItems, epoch, 0, 2, 16)] : []),
    ],
    7,
  )
  const marqueeCarousel = useRotatingSpotlight(marqueePool, 7500)
  const marquee = marqueeCarousel.activeItem ?? allMovies[0]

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
              src={upgradeHeroImageUrl(marquee.backdrop || marquee.poster)}
              alt={marquee.title}
              decoding="async"
              fetchPriority="high"
              onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, marquee.backdrop || marquee.poster)}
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
            <p class="hero-desc">{buildHeroDescription(marquee)}</p>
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
              <h2 class="section-title">Recommended Movies</h2>
            </div>
          </div>
          <ScrollableRow label="Recommended Movies">
            {forYouMovies.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 3. Local & Regional Hits (Tall 2:3 Posters) */}
      {localMovies.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">{`LOCAL PULSE • ${getRegionLabel(effectiveRegion).toUpperCase()}`}</div>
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
              <h2 class="section-title">Global Top Rated &amp; Netflix Hits</h2>
            </div>
          </div>
          <ScrollableRow label="Global Top Rated and Netflix Hits">
            {(netflixTopMovies.length > 0 ? netflixTopMovies : internationalMovies).map((item) =>
              renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }),
            )}
          </ScrollableRow>
        </section>
      )}

      {/* 5. Viu Curated Movie Collections (unique titles) */}
      {viuMovieShelves.map((shelf) => (
        <section key={shelf.key} class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">{shelf.eyebrow}</div>
              <h2 class="section-title">{shelf.title}</h2>
            </div>
          </div>
          <ScrollableRow label={shelf.title}>
            {shelf.items.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      ))}

      {/* 6. Unique Movie Genre Shelves (no title repeats across sections) */}
      {genreShelves.map((shelf) => (
        <section key={shelf.key} class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">{shelf.eyebrow}</div>
              <h2 class="section-title">{shelf.title}</h2>
            </div>
          </div>
          <ScrollableRow label={shelf.title}>
            {shelf.items.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      ))}
    </div>
  )
}

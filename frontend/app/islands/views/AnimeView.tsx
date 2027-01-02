import type { Child } from 'hono/jsx'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import type { ApiMediaItem } from '../../data/apiClient'
import type { TitleItem } from '../../data/catalog'
import { deduplicateCatalogItems } from '../../data/mediaSeparation'
import {
  composeBalancedAdaptiveRow,
  orderByPreferredGenresFirst,
  prioritizeAndFilterByPreferredGenres,
  type UserOnboardingPreferences,
} from '../../data/userPreferences'
import {
  balanceAnimeProviders,
  rankAdaptiveForYouTitles,
  rankLatestAndPopular,
  rankTitlesByTaste,
  resolveAnimeProviderBucket,
  type TasteProfile,
} from '../../data/personalization'
import {
  ANIME_GENRE_SHELVES,
  buildUniqueGenreShelves,
  buildViuCuratedShelves,
  selectCriticallyAcclaimed,
  takeUniqueShelfItems,
} from '../../data/shelfBuilder'
import { buildHeroDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import {
  buildRotatingSpotlightPool,
  getRotationEpoch,
  isFocusLeavingSpotlight,
  rotateWindowSlice,
  useRotatingSpotlight,
} from '../../data/spotlightCarousel'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { ScrollableRow } from './ScrollableRow'

interface AnimeViewProps {
  catalog: ApiMediaItem[]
  profile: TasteProfile
  userPrefs?: UserOnboardingPreferences | null
  myList: string[]
  favorites?: string[]
  isLoggedIn?: boolean
  onToggleMyList: (id: string) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (
    item: TitleItem,
    opts: { frameClass: string; cardStyle?: 'normal' | 'netflix-expand' | 'wide'; isSpotlight?: boolean; showSeriesOverlay?: boolean },
  ) => Child
}

export default function AnimeView({
  catalog,
  profile,
  userPrefs,
  myList,
  favorites = [],
  isLoggedIn = false,
  onToggleMyList,
  onPlay,
  onHoverAmbient,
  renderCard,
}: AnimeViewProps) {
  const animeRaw = deduplicateCatalogItems(catalog.filter((item) => item.origin === 'anime')) as ApiMediaItem[]
  const prefGenres = userPrefs?.preferredGenres ?? []
  const orderedAnime = orderByPreferredGenresFirst(animeRaw, prefGenres)
  const filteredAnime = prioritizeAndFilterByPreferredGenres(animeRaw, prefGenres)
  const animeAll = rankTitlesByTaste(filteredAnime, profile)
  const likedAndListed = new Set<string>([...myList, ...favorites])

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2
  const seen = new Set<string>()

  const latestPopularPool = rankLatestAndPopular(filteredAnime, profile)
  const latestAnimeRow = takeUniqueShelfItems(
    composeBalancedAdaptiveRow(
      rotateWindowSlice(latestPopularPool, epoch, adaptivePinFirst, 3, 40),
      { profile, preferredGenres: prefGenres, limit: 24 },
    ),
    seen,
    18,
  )

  const adaptivePool = rankAdaptiveForYouTitles(filteredAnime, profile, likedAndListed)
  const forYouAnimeRow = takeUniqueShelfItems(
    composeBalancedAdaptiveRow(
      rotateWindowSlice(adaptivePool, epoch, adaptivePinFirst, 3, 40),
      { profile, preferredGenres: prefGenres, limit: 24 },
    ),
    seen,
    18,
  )

  const donghuaRow = takeUniqueShelfItems(
    rankLatestAndPopular(
      orderedAnime.filter((i) => resolveAnimeProviderBucket(i as { provider?: string; studio?: string }) === 'ld' || (i.genres ?? []).some((g) => g.toLowerCase().includes('donghua'))),
      profile,
    ),
    seen,
    18,
  )
  const topRatedAnimeRow = selectCriticallyAcclaimed(orderedAnime, seen, 18, profile)

  const viuAnimeShelves = buildViuCuratedShelves(orderedAnime, seen, {
    maxShelves: 4,
    maxItems: 18,
    minItems: 4,
  })
  const genreShelves = buildUniqueGenreShelves(
    rankAdaptiveForYouTitles(animeRaw, profile, likedAndListed),
    ANIME_GENRE_SHELVES,
    seen,
    { maxItems: 18, minItems: 4, preferredGenres: prefGenres },
  )

  // Rotate across balanced Popular Today / Latest Release Anime & Donghua
  const animeSpotlightCandidates = balanceAnimeProviders(
    latestPopularPool.filter(
      (i) =>
        i.format === 'series' &&
        (i.priorityTags?.includes('popular_today') || i.priorityTags?.includes('latest_release')),
    ),
    profile.donghuaAffinity,
  )
  const animePool = buildRotatingSpotlightPool(
    [
      rotateWindowSlice(animeSpotlightCandidates, epoch, 0, 2, 24),
      rotateWindowSlice(
        balanceAnimeProviders(
          animeAll.filter((i) => i.format === 'series'),
          profile.donghuaAffinity,
        ),
        epoch,
        0,
        2,
        24,
      ),
      rotateWindowSlice(animeAll, epoch, 0, 2, 24),
    ],
    7,
  )
  const spotlightCarousel = useRotatingSpotlight(animePool, 7500)
  const spotlight = spotlightCarousel.activeItem ?? animeAll[0]

  const spotlightEp = spotlight ? Math.max(spotlight.latestEpisode ?? 0, spotlight.episodesCount ?? 0, 1) : 1
  const spotlightBadge = spotlight?.priorityTags?.includes('popular_today')
    ? `POPULAR TODAY${spotlightEp > 1 ? ` • EP ${spotlightEp}` : ''}`
    : spotlight?.priorityTags?.includes('latest_release')
      ? `LATEST RELEASE${spotlightEp > 1 ? ` • EP ${spotlightEp}` : ''}`
      : 'ANIME SPOTLIGHT'

  return (
    <div class="page-stack">
      {/* Homepage-Style Full-Bleed Rotating Hero */}
      {spotlight && (
        <section
          class="hero"
          aria-label="Featured Anime & Donghua"
          aria-roledescription="carousel"
          onMouseEnter={() => {
            onHoverAmbient(spotlight.ambient)
            spotlightCarousel.pause()
          }}
          onMouseLeave={() => {
            onHoverAmbient('')
            spotlightCarousel.resume()
          }}
          onFocusCapture={() => spotlightCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) spotlightCarousel.resume()
          }}
        >
          <div key={`an-art-${spotlight.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={upgradeHeroImageUrl(spotlight.backdrop || spotlight.poster)}
              alt={spotlight.title}
              decoding="async"
              fetchPriority="high"
              onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, spotlight.backdrop || spotlight.poster)}
            />
          </div>
          <div key={`an-info-${spotlight.id}`} class="hero-content spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{spotlightBadge}</span>
              <span class="badge-genre">{(spotlight.genres ?? []).join(' • ').toUpperCase()}</span>
            </div>
            <h1 class="hero-title">{spotlight.title}</h1>
            <div class="hero-meta">
              {spotlight.studio} &nbsp;•&nbsp; {spotlight.year} &nbsp;•&nbsp;{' '}
              {spotlight.format === 'series' && spotlightEp > 1 ? `Episode ${spotlightEp} • ` : ''}
              {spotlight.quality}
            </div>
            <p class="hero-desc">{buildHeroDescription(spotlight)}</p>
            <div class="hero-actions">
              <button
                type="button"
                class="btn-primary"
                onClick={() =>
                  onPlay(
                    {
                      title: spotlight.title,
                      subtitle: spotlight.format === 'series' ? `Episode ${spotlightEp} • Now Streaming` : 'Feature Film',
                      backdrop: spotlight.backdrop || spotlight.poster,
                      progress: 12,
                      timeText: spotlight.duration ?? '24:00',
                    },
                    spotlight,
                  )
                }
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                WATCH NOW
              </button>
              {isLoggedIn && (
                <button type="button" class="btn-secondary" onClick={() => onToggleMyList(spotlight.id)}>
                  {myList.includes(spotlight.id) ? '✓ IN MY LIST' : '+ MY LIST'}
                </button>
              )}
              <a href={buildTitleDetailUrl(spotlight)} class="btn-ghost">
                Episodes &amp; Info
              </a>
            </div>
          </div>
          <SpotlightDots
            total={spotlightCarousel.total}
            activeIndex={spotlightCarousel.activeIndex}
            label="Anime spotlight slides"
            onSelect={spotlightCarousel.goTo}
            onPrev={spotlightCarousel.prev}
            onNext={spotlightCarousel.next}
          />
        </section>
      )}

      {/* 1. Latest Releases & Trending (Netflix Expanding Cards) */}
      {latestAnimeRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">LATEST EPISODES &amp; POPULAR TODAY</div>
              <h2 class="section-title">Latest &amp; Popular Anime &amp; Donghua</h2>
            </div>
          </div>
          <ScrollableRow label="Latest and Popular Anime">
            {latestAnimeRow.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 2. Picked For You (Normal Portrait Cards — auto-adapts to watched/liked/My List while keeping Latest/Popular) */}
      {forYouAnimeRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">
                {profile.topGenres.length > 0
                  ? `ADAPTED TO YOUR WATCHLIST & LIKES: ${profile.topGenres.join(' • ').toUpperCase()}`
                  : 'POPULAR ANIME & TOP RATINGS'}
              </div>
              <h2 class="section-title">Recommended</h2>
            </div>
          </div>
          <ScrollableRow label="Recommended Anime For You">
            {forYouAnimeRow.map((item) => renderCard(item, { frameClass: 'poster-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 3. Donghua & Trending Near You (no repeats) */}
      {donghuaRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">CHINESE ANIMATION &amp; MARTIAL FANTASY</div>
              <h2 class="section-title">Trending Near You • Donghua</h2>
            </div>
          </div>
          <ScrollableRow label="Trending Near You Donghua">
            {donghuaRow.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 4. Global Top Rated & Fan Favorites (no repeats) */}
      {topRatedAnimeRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">HIGHEST RATED ANIME &amp; DONGHUA</div>
              <h2 class="section-title">Global Top Rated &amp; Fan Favorites</h2>
            </div>
          </div>
          <ScrollableRow label="Global Top Rated Anime">
            {topRatedAnimeRow.map((item) => renderCard(item, { frameClass: 'poster-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 5. Viu Curated Animation Collections */}
      {viuAnimeShelves.map((shelf) => (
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

      {/* 6. Unique Anime Genre Shelves (no title repeats across sections) */}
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

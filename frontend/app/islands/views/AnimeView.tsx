import { useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { ApiMediaItem } from '../../data/apiClient'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import { deduplicateCatalogItems } from '../../data/mediaSeparation'
import {
  balanceAnimeProviders,
  orderGenreBucketsByPreference,
  rankAdaptiveForYouTitles,
  rankLatestAndPopular,
  rankTitlesByTaste,
  resolveAnimeProviderBucket,
  type TasteProfile,
} from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import {
  buildRotatingSpotlightPool,
  getRotationEpoch,
  isFocusLeavingSpotlight,
  rotateWindowSlice,
  useRotatingSpotlight,
} from '../../data/spotlightCarousel'
import FilterSelect from '../FilterSelect'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { AdaptiveGenreCarouselSection, ScrollableRow, type AdaptiveGenreBucket } from './ScrollableRow'

interface AnimeViewProps {
  catalog: ApiMediaItem[]
  continueWatching?: ContinueWatchingItem[]
  profile: TasteProfile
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
  continueWatching = [],
  profile,
  myList,
  favorites = [],
  isLoggedIn = false,
  onToggleMyList,
  onPlay,
  onHoverAmbient,
  renderCard,
}: AnimeViewProps) {
  const [mood, setMood] = useState<string>('All')
  const [format, setFormat] = useState<'all' | 'series' | 'movie'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)

  const animeRaw = deduplicateCatalogItems(catalog.filter((item) => item.origin === 'anime')) as ApiMediaItem[]
  const animeAll = rankTitlesByTaste(animeRaw, profile)
  const likedAndListed = new Set<string>([...myList, ...favorites])

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2

  const latestPopularPool = rankLatestAndPopular(animeRaw, profile)
  const latestAnimeRow = rotateWindowSlice(latestPopularPool, epoch, adaptivePinFirst, 3, 28).slice(0, 18)

  const adaptivePool = rankAdaptiveForYouTitles(animeRaw, profile, likedAndListed)
  const forYouAnimeRow = rotateWindowSlice(adaptivePool, epoch, adaptivePinFirst, 3, 28).slice(0, 18)

  const japaneseAnimeRow = rankLatestAndPopular(
    animeRaw.filter((i) => resolveAnimeProviderBucket(i as { provider?: string; studio?: string }) === 'ah' || !(i.genres ?? []).some((g) => g.toLowerCase().includes('donghua'))),
    profile,
  ).slice(0, 18)
  const donghuaRow = rankLatestAndPopular(
    animeRaw.filter((i) => resolveAnimeProviderBucket(i as { provider?: string; studio?: string }) === 'ld' || (i.genres ?? []).some((g) => g.toLowerCase().includes('donghua'))),
    profile,
  ).slice(0, 18)
  const animeMovies = balanceAnimeProviders(
    rankLatestAndPopular(
      animeRaw.filter((i) => i.format === 'movie'),
      profile,
    ),
    profile.donghuaAffinity,
  ).slice(0, 18)

  const animeCw = continueWatching
    .map((cw) => ({ cw, item: animeAll.find((t) => t.id === cw.id) }))
    .filter((x): x is { cw: ContinueWatchingItem; item: ApiMediaItem } => Boolean(x.item))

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

  const matchGenre = (item: TitleItem, keywords: string[]) => {
    const hay = `${(item.genres ?? []).join(' ')} ${item.badge ?? ''} ${item.desc ?? ''}`.toLowerCase()
    return keywords.some((kw) => hay.includes(kw))
  }

  const rawGenreBuckets: AdaptiveGenreBucket<ApiMediaItem>[] = [
    {
      label: 'Action & Shonen',
      keywords: ['action', 'adventure', 'martial', 'shonen'],
      items: rankAdaptiveForYouTitles(
        animeRaw.filter((i) => matchGenre(i, ['action', 'adventure', 'shonen', 'martial'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Dark Fantasy',
      keywords: ['dark fantasy', 'fantasy', 'supernatural'],
      items: rankAdaptiveForYouTitles(
        animeRaw.filter((i) => matchGenre(i, ['dark fantasy', 'fantasy', 'supernatural', 'demon'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Donghua Cultivation',
      keywords: ['donghua', 'cultivation', 'wuxia'],
      items: donghuaRow,
    },
    {
      label: 'Sci-Fi & Thriller',
      keywords: ['sci-fi', 'mecha', 'thriller', 'cyber'],
      items: rankAdaptiveForYouTitles(
        animeRaw.filter((i) => matchGenre(i, ['sci-fi', 'mecha', 'thriller', 'mystery', 'cyber'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'Drama & Romance',
      keywords: ['drama', 'romance', 'slice of life'],
      items: rankAdaptiveForYouTitles(
        animeRaw.filter((i) => matchGenre(i, ['drama', 'romance', 'slice of life', 'comedy'])),
        profile,
        likedAndListed,
      ).slice(0, 18),
    },
    {
      label: 'All Anime & Films',
      keywords: ['anime'],
      items: animeAll.slice(0, 18),
    },
  ].filter((b) => b.items.length > 0)

  const orderedGenreBuckets = orderGenreBucketsByPreference(rawGenreBuckets, profile)

  const moods = ['All', 'Anime', 'Donghua', 'Dark Fantasy', 'Action', 'Fantasy']
  const filtered = rotateWindowSlice(
    balanceAnimeProviders(
      animeAll.filter((item) => {
        if (format !== 'all' && item.format !== format) return false
        if (mood !== 'All' && !(item.genres ?? []).includes(mood)) return false
        return true
      }),
      profile.donghuaAffinity,
    ),
    epoch,
    adaptivePinFirst,
    4,
    36,
  )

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
              src={sanitizeImageUrl(spotlight.backdrop || spotlight.poster)}
              alt={spotlight.title}
              decoding="async"
              fetchPriority="high"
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
            {!isPlaceholderDescription(spotlight.desc) && <p class="hero-desc">{spotlight.desc}</p>}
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

      {/* Jump Back In */}
      {animeCw.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <h2 class="section-title">Continue Watching Anime</h2>
          </div>
          <ScrollableRow label="Continue Watching Anime">
            {animeCw.map(({ cw, item }) => (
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

      {/* 1. Latest Releases & Trending (Netflix Expanding Cards) */}
      {latestAnimeRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">LATEST EPISODES &amp; POPULAR TODAY</div>
              <h2 class="section-title">Latest &amp; Trending Now</h2>
            </div>
          </div>
          <ScrollableRow label="Latest and Trending Anime">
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
              <h2 class="section-title">Recommended For You</h2>
            </div>
          </div>
          <ScrollableRow label="Recommended Anime For You">
            {forYouAnimeRow.map((item) => renderCard(item, { frameClass: 'poster-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 3. Japanese Anime Flagships (Normal Cards) */}
      {japaneseAnimeRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">INTERNATIONAL • JAPANESE SIMULCASTS</div>
              <h2 class="section-title">Anime Series</h2>
            </div>
          </div>
          <ScrollableRow label="Anime Series">
            {japaneseAnimeRow.map((item) => renderCard(item, { frameClass: 'poster-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 4. Donghua & Cultivation Features (Netflix Expanding Cards) */}
      {donghuaRow.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">CHINESE ANIMATION &amp; MARTIAL FANTASY</div>
              <h2 class="section-title">Donghua &amp; Fantasy</h2>
            </div>
          </div>
          <ScrollableRow label="Donghua and Fantasy">
            {donghuaRow.map((item) => renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 5. Anime Movies & Films (Tall 2:3 Posters) */}
      {animeMovies.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">THEATRICAL ANIME &amp; DONGHUA FEATURES</div>
              <h2 class="section-title">Anime Movies &amp; Films</h2>
            </div>
          </div>
          <ScrollableRow label="Anime Movies and Films">
            {animeMovies.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* 6. Explore by Genre (Auto-ordered by Watch History, Favorites & My List) */}
      <AdaptiveGenreCarouselSection
        title="Explore Anime by Genre"
        eyebrow={profile.topGenres.length > 0 ? 'AUTO-SORTED BY YOUR PREFERENCES' : 'BROWSE BY MOOD & STYLE'}
        buckets={orderedGenreBuckets}
        renderItem={(item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' })}
      />

      {/* 7. Full Filterable Catalog Grid */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">FULL CATALOG • LATEST &amp; POPULAR</div>
            <h2 class="section-title">Browse All Anime &amp; Donghua</h2>
          </div>
          <div class="tv-filter-controls">
            <FilterSelect
              label="Filter Anime Format"
              value={format}
              options={[
                { value: 'all', label: 'All Formats' },
                { value: 'series', label: 'Series' },
                { value: 'movie', label: 'Films' },
              ]}
              onChange={(val) => {
                setVisibleLimit(30)
                setFormat(val as 'all' | 'series' | 'movie')
              }}
            />
            <FilterSelect
              label="Filter Anime Genre"
              value={mood}
              options={moods.map((m) => ({ value: m, label: m === 'All' ? 'All Genres' : m }))}
              onChange={(val) => {
                setVisibleLimit(30)
                setMood(val)
              }}
            />
          </div>
        </div>

        <div class="poster-grid">
          {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'poster-frame', cardStyle: 'normal' }))}
        </div>
        {filtered.length > visibleLimit && (
          <div class="grid-load-more-wrap">
            <button type="button" class="btn-secondary" onClick={() => setVisibleLimit((c) => c + 30)}>
              Load More ({filtered.length - visibleLimit} remaining)
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

import { useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { ApiMediaItem } from '../../data/apiClient'
import type { TitleItem } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { balanceAnimeProviders, rankTitlesByTaste } from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import { buildRotatingSpotlightPool, getRotationEpoch, isFocusLeavingSpotlight, rotateWindowSlice, useRotatingSpotlight } from '../../data/spotlightCarousel'
import FilterSelect from '../FilterSelect'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'

interface AnimeViewProps {
  catalog: ApiMediaItem[]
  profile: TasteProfile
  myList: string[]
  isLoggedIn?: boolean
  onToggleMyList: (id: string) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (item: TitleItem, opts: { frameClass: string; isSpotlight?: boolean }) => Child
}

export default function AnimeView({
  catalog,
  profile,
  myList,
  isLoggedIn = false,
  onToggleMyList,
  onPlay,
  onHoverAmbient,
  renderCard,
}: AnimeViewProps) {
  const [mood, setMood] = useState<string>('All')
  const [format, setFormat] = useState<'all' | 'series' | 'movie'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)
  const [moviesLimit, setMoviesLimit] = useState<number>(18)

  const animeAll = rankTitlesByTaste(
    catalog.filter((item) => item.origin === 'anime'),
    profile,
  )
  const animeMovies = balanceAnimeProviders(
    animeAll.filter((i) => i.format === 'movie'),
    profile.donghuaAffinity,
  )

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2
  // Rotate across balanced active Popular Today / Latest Release Anime & Donghua series
  const animeSpotlightCandidates = balanceAnimeProviders(
    animeAll.filter(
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
      {/* Asymmetric Editorial Spotlight */}
      {spotlight && (
        <section
          class="anime-spotlight-split"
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
          <div key={`an-info-${spotlight.id}`} class="anime-split-info spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{spotlightBadge}</span>
              <span class="badge-genre">{(spotlight.genres ?? []).join(' • ').toUpperCase()}</span>
            </div>
            <h1 class="split-hero-title">{spotlight.title}</h1>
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
              <a href={`/title/${spotlight.id}`} class="btn-ghost">
                Episodes &amp; Info
              </a>
            </div>
          </div>
          <a
            key={`an-art-${spotlight.id}`}
            href={`/title/${spotlight.id}`}
            tabIndex={0}
            class="anime-split-art interactive-card spotlight-fade-stage"
          >
            <img
              src={sanitizeImageUrl(spotlight.backdrop || spotlight.poster)}
              alt={spotlight.title}
              decoding="async"
              fetchPriority="high"
            />
          </a>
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

      {/* Personalized Taste + Popular Today / Latest Release Collection */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {profile.topGenres.length > 0
                ? `ADAPTED TO YOUR TASTE: ${profile.topGenres.join(' • ').toUpperCase()}`
                : 'POPULAR TODAY & LATEST RELEASES FIRST'}
            </div>
            <h2 class="section-title">Anime &amp; Donghua Collection</h2>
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
          {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'poster-frame' }))}
        </div>
        {filtered.length > visibleLimit && (
          <div class="grid-load-more-wrap">
            <button type="button" class="btn-secondary" onClick={() => setVisibleLimit((c) => c + 30)}>
              Load More ({filtered.length - visibleLimit} remaining)
            </button>
          </div>
        )}
      </section>

      {/* Dedicated Anime & Donghua Movies Section */}
      {animeMovies.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">THEATRICAL ANIME &amp; DONGHUA FEATURES</div>
              <h2 class="section-title">Anime Movies &amp; Films</h2>
            </div>
          </div>
          <div class="poster-grid">
            {animeMovies.slice(0, moviesLimit).map((item) => renderCard(item, { frameClass: 'movie-tall-frame' }))}
          </div>
          {animeMovies.length > moviesLimit && (
            <div class="grid-load-more-wrap">
              <button type="button" class="btn-secondary" onClick={() => setMoviesLimit((c) => c + 18)}>
                Load More Anime Films ({animeMovies.length - moviesLimit} remaining)
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

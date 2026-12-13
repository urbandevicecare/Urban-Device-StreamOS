import { useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { TitleItem } from '../../data/catalog'
import { isAfricanSpotlightItem, selectRealMoviesForView } from '../../data/mediaSeparation'
import { buildRotatingSpotlightPool, getRotationEpoch, isFocusLeavingSpotlight, rotateWindowSlice, useRotatingSpotlight } from '../../data/spotlightCarousel'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import FilterSelect from '../FilterSelect'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'

interface MoviesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  profile: TasteProfile
  isLoggedIn?: boolean
  myList: string[]
  onToggleMyList: (id: string) => void
  onConnectAccount?: (item?: TitleItem) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (item: TitleItem, opts: { frameClass: string }) => Child
}

export default function MoviesView({
  catalog,
  privateVod = [],
  hasPrivateAccount = false,
  profile,
  isLoggedIn = false,
  myList,
  onToggleMyList,
  onConnectAccount,
  onPlay,
  onHoverAmbient,
  renderCard,
}: MoviesViewProps) {
  const [filter, setFilter] = useState<'all' | '4k' | 'africa'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)

  const selection = selectRealMoviesForView(catalog, privateVod, hasPrivateAccount, profile)
  const allMovies =
    selection.mode === 'connected' ? selection.items : rankTitlesByTaste(selection.items, profile)

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2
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

  const filtered = rotateWindowSlice(
    allMovies.filter((item) => {
      if (filter === 'africa') return isAfricanSpotlightItem(item)
      if (filter === '4k') {
        const has4kSrc = (item as { sources?: Array<{ label?: string; quality?: string }> }).sources?.some(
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

  return (
    <div class="page-stack">
      {selection.mode === 'trakt_preview' && (
        <section class="account-connect-banner">
          <div class="account-connect-copy">
            <div class="eyebrow-tag">TRAKT TRENDING PREVIEW • REAL MOVIES</div>
            <h2 class="account-connect-title">Connect Viu or SkyCast to Stream Real Movies</h2>
            <p class="account-connect-desc">
              Movies are powered by your personal Viu or SkyCast (Xtream / M3U) account. Browse trending Trakt movies below — sign in and connect your account to populate playable feeds prioritized by Trakt.
            </p>
          </div>
          {onConnectAccount && (
            <button type="button" class="btn-primary" onClick={() => onConnectAccount?.()}>
              Connect Viu / SkyCast Account
            </button>
          )}
        </section>
      )}
      {/* Theatrical Marquee */}
      {marquee && (
        <section
          class="cinema-marquee"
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
          <a
            key={`mq-art-${marquee.id}`}
            href={
              (marquee as { provider?: string }).provider === 'trakt_preview'
                ? '#'
                : `/title/${marquee.id}`
            }
            tabIndex={0}
            class="cinema-marquee-poster interactive-card spotlight-fade-stage"
            onClick={
              (marquee as { provider?: string }).provider === 'trakt_preview'
                ? (e) => {
                    e.preventDefault()
                    onConnectAccount?.(marquee)
                  }
                : undefined
            }
          >
            <img src={sanitizeImageUrl(marquee.poster)} alt={marquee.title} decoding="async" />
          </a>
          <div key={`mq-info-${marquee.id}`} class="cinema-marquee-info spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{isAfricanSpotlightItem(marquee) ? 'POPULAR LOCALLY' : "TONIGHT'S FEATURE"}</span>
              <span class="badge-genre">{marquee.quality.toUpperCase()}</span>
            </div>
            <h1 class="split-hero-title">{marquee.title}</h1>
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
              {(marquee as { provider?: string }).provider === 'trakt_preview' ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.(marquee)}>
                  {hasPrivateAccount ? 'Watch / Details' : 'Connect Account'}
                </button>
              ) : (
                <a href={`/title/${marquee.id}`} class="btn-ghost">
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

      {/* Theatrical Poster Gallery */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {selection.mode === 'connected'
                ? 'YOUR VIU / SKYCAST MOVIES • PRIORITIZED BY TRAKT'
                : 'TRENDING ON TRAKT • CONNECT VIU OR SKYCAST TO STREAM'}
            </div>
            <h2 class="section-title">Movies</h2>
          </div>
          <FilterSelect
            label="Filter Movies"
            value={filter}
            options={[
              { value: 'all', label: 'All Movies' },
              { value: 'africa', label: 'Trending Near You' },
              { value: '4k', label: '4K UHD' },
            ]}
            onChange={(val) => {
              setVisibleLimit(30)
              setFilter(val as 'all' | '4k' | 'africa')
            }}
          />
        </div>
        <div class="poster-grid">
          {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'movie-tall-frame' }))}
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

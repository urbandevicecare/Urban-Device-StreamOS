import { useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import { isAfricanSpotlightItem, selectRealSeriesForView } from '../../data/mediaSeparation'
import { buildRotatingSpotlightPool, getRotationEpoch, isFocusLeavingSpotlight, rotateWindowSlice, useRotatingSpotlight } from '../../data/spotlightCarousel'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import FilterSelect from '../FilterSelect'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'

interface SeriesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  continueWatching: ContinueWatchingItem[]
  profile: TasteProfile
  onConnectAccount?: (item?: TitleItem) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (item: TitleItem, opts: { frameClass: string; showSeriesOverlay?: boolean }) => Child
}

export default function SeriesView({
  catalog,
  privateVod = [],
  hasPrivateAccount = false,
  continueWatching,
  profile,
  onConnectAccount,
  onPlay,
  onHoverAmbient,
  renderCard,
}: SeriesViewProps) {
  const [filter, setFilter] = useState<'all' | '4k' | 'africa'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)

  const selection = selectRealSeriesForView(catalog, privateVod, hasPrivateAccount, profile)
  const allSeries =
    selection.mode === 'connected' ? selection.items : rankTitlesByTaste(selection.items, profile)

  const epoch = getRotationEpoch()
  const adaptivePinFirst = (profile.signalStrength ?? 0) >= 6 ? 5 : 2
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
    .filter((x): x is { cw: ContinueWatchingItem; item: TitleItem } => Boolean(x.item))

  const filtered = rotateWindowSlice(
    allSeries.filter((item) => {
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
            <div class="eyebrow-tag">TRAKT TRENDING PREVIEW • REAL SERIES</div>
            <h2 class="account-connect-title">Connect Viu or SkyCast to Stream Real Series</h2>
            <p class="account-connect-desc">
              Series are powered by your personal Viu or SkyCast (Xtream / M3U) account. Browse trending Trakt series below — sign in and connect your account to populate full episodes prioritized by Trakt.
            </p>
          </div>
          {onConnectAccount && (
            <button type="button" class="btn-primary" onClick={() => onConnectAccount?.()}>
              Connect Viu / SkyCast Account
            </button>
          )}
        </section>
      )}
      {/* Widescreen Series Showcase */}
      {featured && (
        <section
          class="series-showcase-banner"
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
          <img
            key={`ser-bg-${featured.id}`}
            src={sanitizeImageUrl(featured.backdrop || featured.poster)}
            alt={featured.title}
            class="series-showcase-bg spotlight-fade-stage"
            decoding="async"
          />
          <div class="series-showcase-scrim" />
          <div key={`ser-content-${featured.id}`} class="series-showcase-content spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{isAfricanSpotlightItem(featured) ? 'POPULAR LOCALLY' : 'BINGE PICK FOR YOU'}</span>
              <span class="badge-genre">{(featured.genres ?? []).join(' • ').toUpperCase()}</span>
            </div>
            <h1 class="split-hero-title">{featured.title}</h1>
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
              {(featured as { provider?: string }).provider === 'trakt_preview' ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.(featured)}>
                  {hasPrivateAccount ? 'Watch / Details' : 'Connect Account'}
                </button>
              ) : (
                <a href={`/title/${featured.id}`} class="btn-ghost">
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
          <div class="series-wide-grid">
            {seriesCw.map(({ cw, item }) => (
              <a
                key={item.id}
                href={`/title/${item.id}`}
                class="cw-card wide-cw-card interactive-card"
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
          </div>
        </section>
      )}

      {/* Widescreen 16:9 Series Grid */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {selection.mode === 'connected'
                ? 'YOUR VIU / SKYCAST SERIES • PRIORITIZED BY TRAKT'
                : 'TRENDING ON TRAKT • CONNECT VIU OR SKYCAST TO STREAM'}
            </div>
            <h2 class="section-title">Series &amp; Limited Runs</h2>
          </div>
          <FilterSelect
            label="Filter Series"
            value={filter}
            options={[
              { value: 'all', label: 'All Series' },
              { value: 'africa', label: 'Trending Near You' },
              { value: '4k', label: '4K UHD' },
            ]}
            onChange={(val) => {
              setVisibleLimit(30)
              setFilter(val as 'all' | '4k' | 'africa')
            }}
          />
        </div>
        <div class="series-wide-grid">
          {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'series-wide-frame', showSeriesOverlay: true }))}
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

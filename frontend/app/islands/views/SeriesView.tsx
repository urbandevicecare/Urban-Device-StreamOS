import { useEffect, useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import { deduplicateCatalogItems, isAfricanSpotlightItem, selectRealSeriesForView } from '../../data/mediaSeparation'
import { buildRotatingSpotlightPool, getRotationEpoch, isFocusLeavingSpotlight, rotateWindowSlice, useRotatingSpotlight } from '../../data/spotlightCarousel'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import { ApiClient, type ApiMediaItem } from '../../data/apiClient'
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

type SeriesFilterValue = 'all' | '4k' | 'africa' | 'popular' | 'top_rated' | 'now_playing' | 'action' | 'comedy' | 'drama'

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
  const [filter, setFilter] = useState<SeriesFilterValue>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)
  const [discoverItems, setDiscoverItems] = useState<ApiMediaItem[]>([])
  const [discoverPage, setDiscoverPage] = useState<number>(0)
  const [discoverHasMore, setDiscoverHasMore] = useState<boolean>(false)
  const [discoverLoading, setDiscoverLoading] = useState<boolean>(false)

  const selection = selectRealSeriesForView(catalog, privateVod, hasPrivateAccount, profile)
  const isFreeCineHdMode = selection.mode === 'trakt_preview'
  const allSeries =
    selection.mode === 'connected' ? selection.items : rankTitlesByTaste(selection.items, profile)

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

  const baseFiltered = rotateWindowSlice(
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
  const filtered: TitleItem[] =
    isFreeCineHdMode && discoverItems.length > 0
      ? filter === 'all' || filter === 'africa'
        ? deduplicateCatalogItems([...(baseFiltered as ApiMediaItem[]), ...discoverItems])
        : discoverItems
      : baseFiltered

  return (
    <div class="page-stack">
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
            fetchPriority="high"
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
              {(featured as { provider?: string }).provider === 'trakt_preview' && hasPrivateAccount ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.(featured)}>
                  Watch / Details
                </button>
              ) : (
                <a href={buildTitleDetailUrl(featured as ApiMediaItem)} class="btn-ghost">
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
            {filtered.length > visibleLimit ? (
              <button type="button" class="btn-secondary" onClick={() => setVisibleLimit((c) => c + 30)}>
                Load More ({filtered.length - visibleLimit} remaining)
              </button>
            ) : (
              <button
                type="button"
                class="btn-secondary"
                disabled={discoverLoading}
                onClick={() => void loadMoreDiscoverSeries()}
              >
                {discoverLoading ? 'Loading more series…' : 'Load More from CineHD / TMDB'}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

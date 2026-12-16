import { useEffect, useState, type Child } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { TitleItem } from '../../data/catalog'
import { deduplicateCatalogItems, isAfricanSpotlightItem, selectRealMoviesForView } from '../../data/mediaSeparation'
import { buildRotatingSpotlightPool, getRotationEpoch, isFocusLeavingSpotlight, rotateWindowSlice, useRotatingSpotlight } from '../../data/spotlightCarousel'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { isPlaceholderDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import { ApiClient, type ApiMediaItem } from '../../data/apiClient'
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

type MovieFilterValue = 'all' | '4k' | 'africa' | 'popular' | 'top_rated' | 'now_playing' | 'action' | 'comedy' | 'drama'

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
  const [filter, setFilter] = useState<MovieFilterValue>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)
  const [discoverItems, setDiscoverItems] = useState<ApiMediaItem[]>([])
  const [discoverPage, setDiscoverPage] = useState<number>(0)
  const [discoverHasMore, setDiscoverHasMore] = useState<boolean>(false)
  const [discoverLoading, setDiscoverLoading] = useState<boolean>(false)

  const selection = selectRealMoviesForView(catalog, privateVod, hasPrivateAccount, profile)
  const isFreeCineHdMode = selection.mode === 'trakt_preview'
  const allMovies =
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
    void ApiClient.discoverFreeStreams({ format: 'movie', preset, page: 1 })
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

  const loadMoreDiscoverMovies = async () => {
    if (!isFreeCineHdMode || discoverLoading) return
    const preset = filter === 'all' || filter === '4k' ? 'popular' : filter
    const nextPage = discoverPage + 1
    setDiscoverLoading(true)
    try {
      const res = await ApiClient.discoverFreeStreams({ format: 'movie', preset, page: nextPage })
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

  const baseFiltered = rotateWindowSlice(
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
  const filtered: TitleItem[] =
    isFreeCineHdMode && discoverItems.length > 0
      ? filter === 'all' || filter === 'africa'
        ? deduplicateCatalogItems([...(baseFiltered as ApiMediaItem[]), ...discoverItems])
        : discoverItems
      : baseFiltered

  return (
    <div class="page-stack">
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
              (marquee as { provider?: string }).provider === 'trakt_preview' && hasPrivateAccount
                ? '#'
                : buildTitleDetailUrl(marquee as ApiMediaItem)
            }
            tabIndex={0}
            class="cinema-marquee-poster interactive-card spotlight-fade-stage"
            onClick={
              (marquee as { provider?: string }).provider === 'trakt_preview' && hasPrivateAccount
                ? (e) => {
                    e.preventDefault()
                    onConnectAccount?.(marquee)
                  }
                : undefined
            }
          >
            <img src={sanitizeImageUrl(marquee.poster)} alt={marquee.title} decoding="async" fetchPriority="high" />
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
              {(marquee as { provider?: string }).provider === 'trakt_preview' && hasPrivateAccount ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.(marquee)}>
                  Watch / Details
                </button>
              ) : (
                <a href={buildTitleDetailUrl(marquee as ApiMediaItem)} class="btn-ghost">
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
                : 'FREE HD STREAMING • CINEHD & TRAKT'}
            </div>
            <h2 class="section-title">Movies</h2>
          </div>
          <FilterSelect
            label="Filter Movies"
            value={filter}
            options={
              isFreeCineHdMode
                ? [
                    { value: 'all', label: 'Trending & All Movies' },
                    { value: 'now_playing', label: 'In Theaters (Now Playing)' },
                    { value: 'popular', label: 'Popular on TMDB' },
                    { value: 'top_rated', label: 'Top Rated' },
                    { value: 'africa', label: 'Trending Near You' },
                    { value: 'action', label: 'Action & Sci-Fi' },
                    { value: 'comedy', label: 'Comedy' },
                    { value: 'drama', label: 'Drama & Thriller' },
                  ]
                : [
                    { value: 'all', label: 'All Movies' },
                    { value: 'africa', label: 'Trending Near You' },
                    { value: '4k', label: '4K UHD' },
                  ]
            }
            onChange={(val) => {
              setVisibleLimit(36)
              setFilter(val as MovieFilterValue)
            }}
          />
        </div>
        {discoverLoading && filtered.length === 0 ? (
          <p class="auth-subtitle" style="margin-top: 12px">Loading CineHD catalog…</p>
        ) : (
          <div class="poster-grid">
            {filtered.slice(0, visibleLimit).map((item) => renderCard(item, { frameClass: 'movie-tall-frame' }))}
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
                onClick={() => void loadMoreDiscoverMovies()}
              >
                {discoverLoading ? 'Loading more movies…' : 'Load More from CineHD / TMDB'}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

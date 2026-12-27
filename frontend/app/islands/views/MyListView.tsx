import type { Child } from 'hono/jsx'
import type { ApiMediaItem, TraktCustomListDTO } from '../../data/apiClient'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import { isPlaceholderDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import { isFocusLeavingSpotlight, useRotatingSpotlight } from '../../data/spotlightCarousel'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import { ScrollableRow } from './ScrollableRow'

interface MyListViewProps {
  catalog: TitleItem[]
  continueWatching?: ContinueWatchingItem[]
  myList: string[]
  favorites: string[]
  traktLists?: TraktCustomListDTO[]
  dismissedIds?: string[]
  profile: TasteProfile
  onRemoveContinueWatching?: (id: string) => void
  onToggleMyList: (id: string) => void
  onDismissRecommendation?: (id: string) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient?: (color: string) => void
  renderCard: (
    item: TitleItem,
    opts: { frameClass: string; showHeart?: boolean; cardStyle?: 'normal' | 'netflix-expand' },
  ) => Child
}

export default function MyListView({
  catalog,
  myList,
  favorites,
  traktLists = [],
  dismissedIds = [],
  profile,
  onToggleMyList,
  onDismissRecommendation,
  onPlay,
  renderCard,
}: MyListViewProps) {
  const uniqueMyList = Array.from(new Set(myList))
  const savedItems = uniqueMyList
    .map((id) => catalog.find((item) => item.id === id))
    .filter((item): item is TitleItem => Boolean(item))
  const favoriteItems = Array.from(new Set(favorites))
    .map((id) => catalog.find((item) => item.id === id))
    .filter((item): item is TitleItem => Boolean(item))
  const recommendedItems = rankTitlesByTaste(
    catalog.filter((item) => !uniqueMyList.includes(item.id) && !favorites.includes(item.id) && !dismissedIds.includes(item.id)),
    profile,
  ).slice(0, 14)

  const seenHero = new Set<string>()
  const heroPool = [...savedItems, ...favoriteItems, ...recommendedItems]
    .filter((it) => {
      if (!it?.id || seenHero.has(it.id)) return false
      seenHero.add(it.id)
      return true
    })
    .slice(0, 7)
  const heroCarousel = useRotatingSpotlight(heroPool, 7500)
  const heroItem = heroCarousel.activeItem ?? savedItems[0] ?? favoriteItems[0] ?? recommendedItems[0]

  return (
    <div class="page-stack">
      {/* Edge-to-Edge Hero Spotlight matching Home / Movies / Series */}
      {heroItem ? (
        <section
          class="hero"
          aria-label="Featured from My List"
          aria-roledescription="carousel"
          onMouseEnter={() => heroCarousel.pause()}
          onMouseLeave={() => heroCarousel.resume()}
          onFocusCapture={() => heroCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) heroCarousel.resume()
          }}
        >
          <div key={`ml-art-${heroItem.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={upgradeHeroImageUrl(heroItem.backdrop || heroItem.poster)}
              alt={heroItem.title}
              decoding="async"
              fetchPriority="high"
              onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, heroItem.backdrop || heroItem.poster)}
            />
          </div>
          <div key={`ml-info-${heroItem.id}`} class="hero-content spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">
                {uniqueMyList.includes(heroItem.id)
                  ? 'IN MY LIST'
                  : favorites.includes(heroItem.id)
                    ? 'FAVORITED'
                    : 'PICKED FOR YOU'}
              </span>
              <span class="badge-genre">{(heroItem.genres ?? []).slice(0, 3).join(' • ').toUpperCase() || heroItem.quality.toUpperCase()}</span>
            </div>
            <h1 class="hero-title">{heroItem.title}</h1>
            <div class="hero-meta">
              {heroItem.year} &nbsp;•&nbsp; {heroItem.rating} &nbsp;•&nbsp;{' '}
              {heroItem.format === 'movie'
                ? heroItem.duration || heroItem.quality || 'HD'
                : `${heroItem.seasonsCount ?? 1} Season${(heroItem.seasonsCount ?? 1) > 1 ? 's' : ''}`}
            </div>
            {!isPlaceholderDescription(heroItem.desc) && <p class="hero-desc">{heroItem.desc}</p>}
            <div class="hero-actions">
              <button
                type="button"
                class="btn-primary"
                onClick={() =>
                  onPlay(
                    {
                      title: heroItem.title,
                      subtitle: heroItem.format === 'series' ? 'Episode 1 • Stream Now' : heroItem.type,
                      backdrop: heroItem.backdrop || heroItem.poster,
                      progress: 0,
                      timeText: heroItem.duration || 'HD',
                    },
                    heroItem,
                  )
                }
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                PLAY
              </button>
              <button type="button" class="btn-secondary" onClick={() => onToggleMyList(heroItem.id)}>
                {uniqueMyList.includes(heroItem.id) ? '✓ SAVED' : '+ MY LIST'}
              </button>
              <a href={buildTitleDetailUrl(heroItem as ApiMediaItem)} class="btn-ghost">
                Details
              </a>
            </div>
          </div>
          <SpotlightDots
            total={heroCarousel.total}
            activeIndex={heroCarousel.activeIndex}
            label="My List spotlight slides"
            onSelect={heroCarousel.goTo}
            onPrev={heroCarousel.prev}
            onNext={heroCarousel.next}
          />
        </section>
      ) : null}

      {/* Saved Queue (Horizontal Row) */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {profile.topGenres.length > 0
                ? `YOUR WATCH PROFILE: ${profile.topGenres.slice(0, 3).join(' • ').toUpperCase()}`
                : 'SAVED FOR LATER'}
            </div>
            <h2 class="section-title">Saved Queue ({savedItems.length})</h2>
          </div>
        </div>
        {savedItems.length === 0 ? (
          <div class="empty-state-box">
            Your saved queue is empty. Add titles from any page to keep them ready here.
          </div>
        ) : (
          <ScrollableRow label="Saved Queue">
            {savedItems.map((item) => (
              <div key={item.id} class="saved-card-wrap">
                {renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' })}
                <button
                  type="button"
                  tabIndex={-1}
                  class="saved-remove-pill"
                  onClick={() => onToggleMyList(item.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </ScrollableRow>
        )}
      </section>

      {/* Favorites (Horizontal Row) */}
      {favoriteItems.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">YOUR TOP RATED &amp; LIKED</div>
              <h2 class="section-title">My Favorites ({favoriteItems.length})</h2>
            </div>
          </div>
          <ScrollableRow label="My Favorites">
            {favoriteItems.map((item) => renderCard(item, { frameClass: 'fav-frame', showHeart: true, cardStyle: 'normal' }))}
          </ScrollableRow>
        </section>
      )}

      {/* Synced Custom Trakt Lists (Horizontal Rows) */}
      {traktLists
        .filter((tl) => tl.items && tl.items.length > 0)
        .map((tl) => (
          <section key={tl.slug} class="content-section">
            <div class="section-header">
              <div>
                <div class="eyebrow-tag">TRAKT CUSTOM LIST</div>
                <h2 class="section-title">{tl.name}</h2>
              </div>
              <span class="section-count">{tl.items.length} playable</span>
            </div>
            <ScrollableRow label={tl.name}>
              {tl.items.map((item) => renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' }))}
            </ScrollableRow>
          </section>
        ))}

      {/* Adaptive Recommendations (Horizontal Row) */}
      {recommendedItems.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">ADAPTIVE PICKS</div>
              <h2 class="section-title">Recommended Based on Your Taste</h2>
            </div>
          </div>
          <ScrollableRow label="Recommended Based on Your Taste">
            {recommendedItems.map((item) => (
              <div key={item.id} class="saved-card-wrap">
                {renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' })}
                {onDismissRecommendation && (
                  <button
                    type="button"
                    class="saved-remove-pill"
                    onClick={() => onDismissRecommendation(item.id)}
                  >
                    Not Interested
                  </button>
                )}
              </div>
            ))}
          </ScrollableRow>
        </section>
      )}
    </div>
  )
}

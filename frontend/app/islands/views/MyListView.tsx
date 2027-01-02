import type { Child } from 'hono/jsx'
import type { ApiMediaItem, EpgRowDTO, LiveChannelDTO, LivePopularUpcomingItemDTO, TraktCustomListDTO } from '../../data/apiClient'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import { buildHeroDescription } from '../../data/playerMeta'
import { buildTitleDetailUrl } from '../../data/freeStreams'
import {
  buildMyListUpcomingOnLiveTv,
  normalizeShelfTitleKey,
  takeUniqueShelfItems,
} from '../../data/shelfBuilder'
import { cleanChannelDisplayName } from '../../data/sportsSearch'
import { isFocusLeavingSpotlight, useRotatingSpotlight } from '../../data/spotlightCarousel'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import MatchPosterCard from './MatchPosterCard'
import { ScrollableRow } from './ScrollableRow'

interface MyListViewProps {
  catalog: TitleItem[]
  continueWatching?: ContinueWatchingItem[]
  myList: string[]
  favorites: string[]
  traktLists?: TraktCustomListDTO[]
  dismissedIds?: string[]
  pinnedChannelIds?: string[]
  liveChannels?: LiveChannelDTO[]
  liveEpgRows?: EpgRowDTO[]
  livePopularUpcoming?: LivePopularUpcomingItemDTO[]
  profile: TasteProfile
  onRemoveContinueWatching?: (id: string) => void
  onToggleMyList: (id: string) => void
  onToggleFavorite?: (id: string) => void
  onManageChannels?: () => void
  onTogglePinChannel?: (id: string) => void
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
  pinnedChannelIds = [],
  liveChannels = [],
  liveEpgRows = [],
  livePopularUpcoming = [],
  profile,
  onToggleMyList,
  onToggleFavorite,
  onManageChannels,
  onTogglePinChannel,
  onDismissRecommendation,
  onPlay,
  renderCard,
}: MyListViewProps) {
  const uniqueMyList = Array.from(new Set(myList))
  const uniqueFavorites = Array.from(new Set(favorites))
  const removeFromSaved = (id: string) => {
    if (uniqueMyList.includes(id)) onToggleMyList(id)
    if (onToggleFavorite && uniqueFavorites.includes(id)) onToggleFavorite(id)
  }
  const canRemoveFromSaved = (id: string) =>
    uniqueMyList.includes(id) || (Boolean(onToggleFavorite) && uniqueFavorites.includes(id))
  const savedItems = uniqueMyList
    .map((id) => catalog.find((item) => item.id === id))
    .filter((item): item is TitleItem => Boolean(item))
  const favoriteItems = Array.from(new Set(favorites))
    .map((id) => catalog.find((item) => item.id === id))
    .filter((item): item is TitleItem => Boolean(item))

  const combinedSavedSeen = new Set<string>()
  const combinedSaved = [...savedItems, ...favoriteItems].filter((it) => {
    const key = normalizeShelfTitleKey(it)
    if (combinedSavedSeen.has(key)) return false
    combinedSavedSeen.add(key)
    return true
  })
  const savedMovies = combinedSaved.filter((it) => it.format === 'movie' && it.category !== 'anime')
  const savedSeriesAndAnime = combinedSaved.filter((it) => it.format !== 'movie' || it.category === 'anime')
  const pinnedChannels = pinnedChannelIds
    .map((id) => liveChannels.find((ch) => ch.id === id))
    .filter((ch): ch is LiveChannelDTO => Boolean(ch))
  const upcomingOnLive = buildMyListUpcomingOnLiveTv({
    savedItems: combinedSaved as ApiMediaItem[],
    pinnedChannelIds,
    channels: liveChannels,
    epgRows: liveEpgRows,
    popularUpcoming: livePopularUpcoming,
    limit: 20,
  })

  const recSeen = new Set<string>(combinedSavedSeen)
  const recommendedItems = takeUniqueShelfItems(
    rankTitlesByTaste(
      catalog.filter((item) => !uniqueMyList.includes(item.id) && !favorites.includes(item.id) && !dismissedIds.includes(item.id)),
      profile,
    ),
    recSeen,
    14,
  )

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
            <p class="hero-desc">{buildHeroDescription(heroItem)}</p>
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

      {/* Saved Movies */}
      <section class="content-section mylist-saved-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {profile.topGenres.length > 0
                ? `YOUR WATCH PROFILE: ${profile.topGenres.slice(0, 3).join(' • ').toUpperCase()}`
                : 'SAVED FOR LATER'}
            </div>
            <h2 class="section-title">Saved Movies ({savedMovies.length})</h2>
          </div>
        </div>
        {savedMovies.length === 0 ? (
          <div class="empty-state-box">
            Your saved movies queue is empty. Add movies from any page to keep them ready here.
          </div>
        ) : (
          <ScrollableRow label="Saved Movies">
            {savedMovies.map((item) => (
              <div key={item.id} class="saved-card-wrap">
                {renderCard(item, { frameClass: 'movie-tall-frame', cardStyle: 'normal' })}
                {canRemoveFromSaved(item.id) && (
                  <button
                    type="button"
                    tabIndex={-1}
                    class="saved-remove-x"
                    title={`Remove ${item.title} from My List`}
                    aria-label={`Remove ${item.title} from My List`}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      removeFromSaved(item.id)
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </ScrollableRow>
        )}
      </section>

      {/* Saved Series & Anime */}
      {savedSeriesAndAnime.length > 0 && (
        <section class="content-section mylist-saved-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">SHOWS &amp; ANIMATION</div>
              <h2 class="section-title">Saved Series &amp; Anime ({savedSeriesAndAnime.length})</h2>
            </div>
          </div>
          <ScrollableRow label="Saved Series and Anime">
            {savedSeriesAndAnime.map((item) => (
              <div key={item.id} class="saved-card-wrap">
                {renderCard(item, { frameClass: 'series-wide-frame', cardStyle: 'netflix-expand' })}
                {canRemoveFromSaved(item.id) && (
                  <button
                    type="button"
                    tabIndex={-1}
                    class="saved-remove-x"
                    title={`Remove ${item.title} from My List`}
                    aria-label={`Remove ${item.title} from My List`}
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      removeFromSaved(item.id)
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </ScrollableRow>
        </section>
      )}

      {/* Pinned Live Channels */}
      {(pinnedChannels.length > 0 || (Boolean(onManageChannels) && liveChannels.length > 0)) && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">QUICK TUNE</div>
              <h2 class="section-title">Pinned Live Channels ({pinnedChannels.length})</h2>
            </div>
          </div>
          <ScrollableRow label="Pinned Live Channels">
            {onManageChannels && (
              <button
                type="button"
                tabIndex={0}
                class="channel-tile"
                aria-label="Add live channels to Pinned Live Channels"
                onClick={onManageChannels}
              >
                <div class="channel-box add-tile">+</div>
                <div class="ch-name">Add Channel</div>
              </button>
            )}
            {pinnedChannels.map((ch) => (
              <div key={`ml-pin-${ch.id}`} class="channel-tile-wrap">
                <button
                  type="button"
                  class="channel-tile"
                  onClick={() =>
                    onPlay({
                      title: ch.nowPlaying || ch.name,
                      subtitle: cleanChannelDisplayName(ch.name),
                      backdrop: ch.nowIcon || ch.logoUrl || '',
                      progress: ch.nowProgressPct ?? 100,
                      timeText: 'LIVE',
                      channelId: ch.id,
                      streamUrl: ch.streamUrl,
                      sourceType: ch.sourceType ?? 'hls',
                      mirrors: ch.mirrors?.map((m) => m.streamUrl),
                      mirrorLabels: ch.mirrors?.map((m) => m.label),
                    })
                  }
                >
                  <div class="channel-box">
                    <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                    {ch.logoUrl ? (
                      <img src={sanitizeImageUrl(ch.logoUrl)} alt={ch.name} class="ch-logo-img" loading="lazy" decoding="async" />
                    ) : (
                      <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                    )}
                  </div>
                  <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
                </button>
                {onTogglePinChannel && (
                  <button
                    type="button"
                    class="channel-remove-btn"
                    title={`Remove ${cleanChannelDisplayName(ch.name)} from Pinned Live Channels`}
                    aria-label={`Remove ${cleanChannelDisplayName(ch.name)} from Pinned Live Channels`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onTogglePinChannel(ch.id)
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </ScrollableRow>
        </section>
      )}

      {/* Upcoming on Live TV (From Your List) */}
      {upcomingOnLive.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">MATCHING YOUR SAVED TITLES &amp; PINNED STATIONS</div>
              <h2 class="section-title">Upcoming on Live TV (From Your List)</h2>
            </div>
          </div>
          <ScrollableRow label="Upcoming on Live TV From Your List">
            {upcomingOnLive.map((card, idx) => {
              const ch = liveChannels.find((c) => c.id === card.channelId)
              return (
                <MatchPosterCard
                  key={`ml-live-${card.id}`}
                  title={card.title}
                  subtitle={`${card.channelName} • ${card.description}`}
                  statusText={card.badge}
                  statusTone={card.isLiveNow ? 'live' : 'upcoming'}
                  rightBadge={card.category.slice(0, 10).toUpperCase()}
                  coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                  fallbackCoverUrl=""
                  channelLogo={card.channelLogo || ch?.logoUrl}
                  programCategory={card.category}
                  variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                  onClick={() => {
                    if (ch) {
                      onPlay({
                        title: card.title,
                        subtitle: card.channelName,
                        backdrop: card.backdrop || ch.logoUrl || '',
                        progress: card.progressPct,
                        timeText: card.isLiveNow ? 'LIVE' : card.badge,
                        channelId: ch.id,
                        streamUrl: ch.streamUrl,
                        sourceType: ch.sourceType ?? 'hls',
                        mirrors: ch.mirrors?.map((m) => m.streamUrl),
                        mirrorLabels: ch.mirrors?.map((m) => m.label),
                      })
                    }
                  }}
                />
              )
            })}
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

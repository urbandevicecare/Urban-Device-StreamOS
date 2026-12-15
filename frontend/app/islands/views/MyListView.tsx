import type { Child } from 'hono/jsx'
import type { TraktCustomListDTO } from '../../data/apiClient'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import { isTvEnvironment } from '../../data/tvEnv'
import { sanitizeImageUrl } from '../../data/imageUrl'
import type { PlayerLaunchPayload } from './LiveTvView'

interface MyListViewProps {
  catalog: TitleItem[]
  continueWatching: ContinueWatchingItem[]
  myList: string[]
  favorites: string[]
  traktLists?: TraktCustomListDTO[]
  dismissedIds?: string[]
  profile: TasteProfile
  onRemoveContinueWatching: (id: string) => void
  onToggleMyList: (id: string) => void
  onDismissRecommendation?: (id: string) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (item: TitleItem, opts: { frameClass: string; showHeart?: boolean }) => Child
}

export default function MyListView({
  catalog,
  continueWatching,
  myList,
  favorites,
  traktLists = [],
  dismissedIds = [],
  profile,
  onRemoveContinueWatching,
  onToggleMyList,
  onDismissRecommendation,
  onPlay,
  onHoverAmbient,
  renderCard,
}: MyListViewProps) {
  const activeCW = continueWatching.filter((c) => c.progress > 0 && c.progress < 100)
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
  ).slice(0, 6)

  return (
    <div class="page-stack">
      {/* Personal Taste Header */}
      <section class="mylist-header-panel">
        <div>
          <div class="eyebrow-tag">PERSONAL SANCTUARY</div>
          <h1 class="page-heading">My List &amp; Watch Profile</h1>
        </div>
        {profile.topGenres.length > 0 && (
          <div class="taste-dna-row">
            <span class="taste-dna-label">Your Top Genres:</span>
            {profile.topGenres.map((g) => (
              <span key={g} class="taste-dna-pill">
                {g}
              </span>
            ))}
          </div>
        )}
      </section>

      {/* Jump Back In */}
      {activeCW.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <h2 class="section-title">Jump Back In</h2>
          </div>
          <div class="series-wide-grid">
            {activeCW.map((cw) => {
              const item = catalog.find((t) => t.id === cw.id)
              if (!item) return null
              return (
                <div
                  key={cw.id}
                  class="cw-card wide-cw-card"
                  onMouseEnter={() => onHoverAmbient(item.ambient)}
                  onMouseLeave={() => onHoverAmbient('')}
                >
                  <button
                    type="button"
                    tabIndex={0}
                    class="cw-thumb interactive-card"
                    aria-label={`Resume ${cw.label}`}
                    onClick={() =>
                      onPlay(
                        {
                          title: item.title,
                          subtitle: cw.label,
                          backdrop: item.backdrop || item.poster,
                          progress: cw.progress,
                          timeText: cw.remaining,
                        },
                        item,
                      )
                    }
                  >
                    <img src={sanitizeImageUrl(item.backdrop || item.poster)} alt={item.title} loading="lazy" decoding="async" />
                    <div class="cw-play-dot">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="#fff">
                        <polygon points="6 4 20 12 6 20 6 4" />
                      </svg>
                    </div>
                    <div class="cw-progress-track">
                      <div class="cw-progress-fill" style={`width: ${cw.progress}%`} />
                    </div>
                  </button>
                  <button
                    type="button"
                    tabIndex={isTvEnvironment() ? -1 : undefined}
                    class="cw-remove-btn"
                    title="Remove from Continue Watching"
                    aria-label={`Remove ${item.title} from Continue Watching`}
                    onClick={() => onRemoveContinueWatching(cw.id)}
                  >
                    ×
                  </button>
                  <div class="cw-label">
                    <span>{item.format === 'movie' ? item.title : cw.label}</span>
                    <span class="cw-sub">{cw.remaining}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* Saved Queue */}
      <section class="content-section">
        <div class="section-header">
          <h2 class="section-title">Saved Queue ({savedItems.length})</h2>
        </div>
        {savedItems.length === 0 ? (
          <div class="empty-state-box">
            Your saved queue is empty. Add titles from any page to keep them ready here.
          </div>
        ) : (
          <div class="poster-grid">
            {savedItems.map((item) => (
              <div key={item.id} class="saved-card-wrap">
                {renderCard(item, { frameClass: 'movie-tall-frame' })}
                <button
                  type="button"
                  class="saved-remove-pill"
                  onClick={() => onToggleMyList(item.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Favorites */}
      {favoriteItems.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <h2 class="section-title">My Favorites</h2>
          </div>
          <div class="poster-grid fav-grid">
            {favoriteItems.map((item) => renderCard(item, { frameClass: 'fav-frame', showHeart: true }))}
          </div>
        </section>
      )}

      {/* Synced Custom Trakt Lists */}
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
            <div class="poster-grid">
              {tl.items.map((item) => renderCard(item, { frameClass: 'movie-tall-frame' }))}
            </div>
          </section>
        ))}

      {/* Adaptive Recommendations */}
      {recommendedItems.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">ADAPTIVE PICKS</div>
              <h2 class="section-title">Recommended Based on Your Taste</h2>
            </div>
          </div>
          <div class="poster-grid">
            {recommendedItems.map((item) => (
              <div key={item.id} class="saved-card-wrap">
                {renderCard(item, { frameClass: 'movie-tall-frame' })}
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
          </div>
        </section>
      )}
    </div>
  )
}

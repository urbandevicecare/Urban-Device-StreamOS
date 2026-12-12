import { useState, type Child } from 'hono/jsx'
import type { TitleItem } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { balanceAnimeProviders, rankTitlesByTaste } from '../../data/personalization'
import FilterSelect from '../FilterSelect'
import type { PlayerLaunchPayload } from './LiveTvView'

interface MoviesViewProps {
  catalog: TitleItem[]
  profile: TasteProfile
  isLoggedIn?: boolean
  myList: string[]
  onToggleMyList: (id: string) => void
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (item: TitleItem, opts: { frameClass: string }) => Child
}

export default function MoviesView({
  catalog,
  profile,
  isLoggedIn = false,
  myList,
  onToggleMyList,
  onPlay,
  onHoverAmbient,
  renderCard,
}: MoviesViewProps) {
  const [filter, setFilter] = useState<'all' | 'real' | 'anime' | '4k'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)

  const allMovies = rankTitlesByTaste(
    catalog.filter((item) => item.format === 'movie'),
    profile,
  )

  const marquee = allMovies[0]

  const filtered = balanceAnimeProviders(
    allMovies.filter((item) => {
      if (filter === 'real') return item.origin === 'real'
      if (filter === 'anime') return item.origin === 'anime'
      if (filter === '4k') return item.quality.toLowerCase().includes('4k')
      return true
    }),
  )

  return (
    <div class="page-stack">
      {/* Theatrical Marquee */}
      {marquee && (
        <section
          class="cinema-marquee"
          onMouseEnter={() => onHoverAmbient(marquee.ambient)}
          onMouseLeave={() => onHoverAmbient('')}
        >
          <a
            href={(marquee as { provider?: string }).provider === 'iptv' ? '#' : `/title/${marquee.id}`}
            tabIndex={0}
            class="cinema-marquee-poster interactive-card"
            onClick={
              (marquee as { provider?: string }).provider === 'iptv'
                ? (e) => {
                    e.preventDefault()
                    onPlay(
                      {
                        title: marquee.title,
                        subtitle: `${marquee.year} • ${marquee.duration ?? 'Feature Film'}`,
                        backdrop: marquee.backdrop || marquee.poster,
                        progress: 0,
                        timeText: marquee.duration ?? 'HD',
                      },
                      marquee,
                    )
                  }
                : undefined
            }
          >
            <img src={marquee.poster} alt={marquee.title} decoding="async" />
          </a>
          <div class="cinema-marquee-info">
            <div class="hero-badge-row">
              <span class="badge-tag">TONIGHT&apos;S FEATURE</span>
              <span class="badge-genre">{marquee.quality.toUpperCase()}</span>
            </div>
            <h1 class="split-hero-title">{marquee.title}</h1>
            <div class="hero-meta">
              {marquee.year} &nbsp;•&nbsp; {marquee.rating} &nbsp;•&nbsp; {marquee.duration ?? '2h+'} &nbsp;•&nbsp;{' '}
              {marquee.studio}
            </div>
            <p class="hero-desc">{marquee.desc}</p>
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
              <a href={`/title/${marquee.id}`} class="btn-ghost">
                Details
              </a>
            </div>
          </div>
        </section>
      )}

      {/* Theatrical Poster Gallery */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {profile.topGenres.length > 0
                ? `TAILORED TO YOUR HISTORY: ${profile.topGenres.join(' • ').toUpperCase()}`
                : 'THEATRICAL GALLERY'}
            </div>
            <h2 class="section-title">Movies</h2>
          </div>
          <FilterSelect
            label="Filter Movies"
            value={filter}
            options={[
              { value: 'all', label: 'All Movies' },
              { value: 'real', label: 'Live Action' },
              { value: 'anime', label: 'Animated' },
              { value: '4k', label: '4K HDR' },
            ]}
            onChange={(val) => {
              setVisibleLimit(30)
              setFilter(val as 'all' | 'real' | 'anime' | '4k')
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

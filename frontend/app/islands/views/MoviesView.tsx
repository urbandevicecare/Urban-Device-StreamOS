import { useState, type Child } from 'hono/jsx'
import type { TitleItem } from '../../data/catalog'
import { selectRealMoviesForView } from '../../data/mediaSeparation'
import type { TasteProfile } from '../../data/personalization'
import { rankTitlesByTaste } from '../../data/personalization'
import FilterSelect from '../FilterSelect'
import type { PlayerLaunchPayload } from './LiveTvView'

interface MoviesViewProps {
  catalog: TitleItem[]
  privateVod?: TitleItem[]
  hasPrivateAccount?: boolean
  profile: TasteProfile
  isLoggedIn?: boolean
  myList: string[]
  onToggleMyList: (id: string) => void
  onConnectAccount?: () => void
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
  const [filter, setFilter] = useState<'all' | '4k'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)

  const selection = selectRealMoviesForView(catalog, privateVod, hasPrivateAccount)
  const allMovies =
    selection.mode === 'connected' ? selection.items : rankTitlesByTaste(selection.items, profile)

  const marquee = allMovies[0]

  const filtered = allMovies.filter((item) => {
    if (filter === '4k') return item.quality.toLowerCase().includes('4k') || item.title.toLowerCase().includes('4k')
    return true
  })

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
            <button type="button" class="btn-primary" onClick={onConnectAccount}>
              Connect Viu / SkyCast Account
            </button>
          )}
        </section>
      )}
      {/* Theatrical Marquee */}
      {marquee && (
        <section
          class="cinema-marquee"
          onMouseEnter={() => onHoverAmbient(marquee.ambient)}
          onMouseLeave={() => onHoverAmbient('')}
        >
          <a
            href={
              (marquee as { provider?: string }).provider === 'iptv' ||
              (marquee as { provider?: string }).provider === 'trakt_preview'
                ? '#'
                : `/title/${marquee.id}`
            }
            tabIndex={0}
            class="cinema-marquee-poster interactive-card"
            onClick={
              (marquee as { provider?: string }).provider === 'trakt_preview'
                ? (e) => {
                    e.preventDefault()
                    onConnectAccount?.()
                  }
                : (marquee as { provider?: string }).provider === 'iptv'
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
              {(marquee as { provider?: string }).provider === 'trakt_preview' ? (
                <button type="button" class="btn-ghost" onClick={() => onConnectAccount?.()}>
                  Connect Account
                </button>
              ) : (
                <a href={`/title/${marquee.id}`} class="btn-ghost">
                  Details
                </a>
              )}
            </div>
          </div>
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
              { value: '4k', label: '4K UHD' },
            ]}
            onChange={(val) => {
              setVisibleLimit(30)
              setFilter(val as 'all' | '4k')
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

import { useState, type Child } from 'hono/jsx'
import type { ContinueWatchingItem, TitleItem } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { balanceAnimeProviders, rankTitlesByTaste } from '../../data/personalization'
import FilterSelect from '../FilterSelect'
import type { PlayerLaunchPayload } from './LiveTvView'

interface SeriesViewProps {
  catalog: TitleItem[]
  continueWatching: ContinueWatchingItem[]
  profile: TasteProfile
  onPlay: (payload: PlayerLaunchPayload, item?: TitleItem) => void
  onHoverAmbient: (color: string) => void
  renderCard: (item: TitleItem, opts: { frameClass: string; showSeriesOverlay?: boolean }) => Child
}

export default function SeriesView({
  catalog,
  continueWatching,
  profile,
  onPlay,
  onHoverAmbient,
  renderCard,
}: SeriesViewProps) {
  const [origin, setOrigin] = useState<'all' | 'real' | 'anime'>('all')
  const [visibleLimit, setVisibleLimit] = useState<number>(30)

  const allSeries = rankTitlesByTaste(
    catalog.filter((item) => item.format === 'series'),
    profile,
  )

  const featured = allSeries.find((s) => s.origin === 'real') ?? allSeries[0]
  const seriesCw = continueWatching
    .map((cw) => ({ cw, item: catalog.find((t) => t.id === cw.id && t.format === 'series') }))
    .filter((x): x is { cw: ContinueWatchingItem; item: TitleItem } => Boolean(x.item))

  const filtered = balanceAnimeProviders(allSeries.filter((item) => origin === 'all' || item.origin === origin))

  return (
    <div class="page-stack">
      {/* Widescreen Series Showcase */}
      {featured && (
        <section
          class="series-showcase-banner"
          onMouseEnter={() => onHoverAmbient(featured.ambient)}
          onMouseLeave={() => onHoverAmbient('')}
        >
          <img src={featured.backdrop || featured.poster} alt={featured.title} class="series-showcase-bg" decoding="async" />
          <div class="series-showcase-scrim" />
          <div class="series-showcase-content">
            <div class="hero-badge-row">
              <span class="badge-tag">BINGE PICK FOR YOU</span>
              <span class="badge-genre">{featured.genres.join(' • ').toUpperCase()}</span>
            </div>
            <h1 class="split-hero-title">{featured.title}</h1>
            <div class="hero-meta">
              {featured.seasonsCount ?? 1} Season{(featured.seasonsCount ?? 1) > 1 ? 's' : ''} &nbsp;•&nbsp;{' '}
              {featured.episodesCount} Episodes &nbsp;•&nbsp; {featured.studio}
            </div>
            <p class="hero-desc">{featured.desc}</p>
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
              <a href={`/title/${featured.id}`} class="btn-ghost">
                All Episodes
              </a>
            </div>
          </div>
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
                href={(item as { provider?: string }).provider === 'iptv' ? '#' : `/title/${item.id}`}
                class="cw-card wide-cw-card interactive-card"
                onClick={
                  (item as { provider?: string }).provider === 'iptv'
                    ? (e) => {
                        e.preventDefault()
                        onPlay(
                          {
                            title: item.title,
                            subtitle: `${item.type} • Private IPTV`,
                            backdrop: item.backdrop || item.poster,
                            progress: 5,
                            timeText: 'HD',
                          },
                          item,
                        )
                      }
                    : undefined
                }
                onMouseEnter={() => onHoverAmbient(item.ambient)}
                onMouseLeave={() => onHoverAmbient('')}
              >
                <div class="cw-thumb">
                  <img src={item.backdrop || item.poster} alt={item.title} loading="lazy" decoding="async" />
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
              {profile.topGenres.length > 0
                ? `RANKED BY YOUR TOP GENRES: ${profile.topGenres.join(' • ').toUpperCase()}`
                : 'ALL SERIES'}
            </div>
            <h2 class="section-title">Series &amp; Limited Runs</h2>
          </div>
          <FilterSelect
            label="Filter Series"
            value={origin}
            options={[
              { value: 'all', label: 'All Series' },
              { value: 'real', label: 'Live Action' },
              { value: 'anime', label: 'Anime' },
            ]}
            onChange={(val) => {
              setVisibleLimit(30)
              setOrigin(val as 'all' | 'real' | 'anime')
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

import { useState } from 'hono/jsx'
import type { LiveChannelDTO, MatchHighlightDTO, MatchReplayDTO } from '../../data/apiClient'
import type { SportGame } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { isTvEnvironment } from '../../data/tvEnv'
import FilterSelect from '../FilterSelect'
import type { PlayerLaunchPayload } from './LiveTvView'

interface SportsViewProps {
  liveChannels?: LiveChannelDTO[]
  liveAndUpcoming: SportGame[]
  replays: SportGame[]
  matchReplays?: MatchReplayDTO[]
  matchHighlights?: MatchHighlightDTO[]
  replayLeagues?: string[]
  replaysRefreshing?: boolean
  onRefreshReplays?: () => void
  profile: TasteProfile
  onPlay: (payload: PlayerLaunchPayload) => void
  onHoverAmbient: (color: string) => void
}

function formatReplayAgeBadge(daysAgo: number, dateLabel: string): string {
  if (daysAgo <= 0) return 'TODAY'
  if (daysAgo === 1) return 'YESTERDAY'
  if (daysAgo <= 7) return `${daysAgo}D AGO`
  return dateLabel.toUpperCase()
}

export default function SportsView({
  liveChannels,
  matchReplays = [],
  matchHighlights = [],
  replayLeagues = [],
  replaysRefreshing = false,
  onRefreshReplays,
  profile,
  onPlay,
  onHoverAmbient,
}: SportsViewProps) {
  const isTvEnv = isTvEnvironment()
  const [networkFilter, setNetworkFilter] = useState<'all' | 'espn' | 'football' | 'racing' | 'hd'>('all')
  const [leagueFilter, setLeagueFilter] = useState<string>('all')
  const [langFilter, setLangFilter] = useState<string>('all')
  const [replayLimit, setReplayLimit] = useState<number>(isTvEnv ? 12 : 18)
  const [highlightMode, setHighlightMode] = useState<'all' | 'extended'>('all')

  const liveSportsChannels = (liveChannels ?? []).filter(
    (ch) => (ch.category ?? '').toLowerCase() === 'sports' && Boolean(ch.streamUrl),
  )

  const hasLiveFeeds = liveSportsChannels.length > 0

  const filteredLiveChannels = liveSportsChannels.filter((ch) => {
    const n = ch.name.toLowerCase()
    if (networkFilter === 'espn') return n.includes('espn') || n.includes('fox') || n.includes('cbs') || n.includes('nbc')
    if (networkFilter === 'football') return n.includes('bein') || n.includes('football') || n.includes('soccer') || n.includes('fifa') || n.includes('premier')
    if (networkFilter === 'racing') return n.includes('racing') || n.includes('f1') || n.includes('fight') || n.includes('ufc') || n.includes('mma') || n.includes('motor')
    if (networkFilter === 'hd') return n.includes('1080') || n.includes('hd')
    return true
  })

  const availableLeagues =
    replayLeagues.length > 0
      ? replayLeagues
      : Array.from(new Set(matchReplays.map((r) => r.league).filter(Boolean))).sort()

  const filteredReplays = matchReplays.filter((r) => {
    if (leagueFilter !== 'all' && r.league.toLowerCase() !== leagueFilter.toLowerCase()) {
      return false
    }
    if (langFilter !== 'all' && !r.languages.some((l) => l.toLowerCase() === langFilter.toLowerCase())) {
      return false
    }
    return true
  })

  const visibleReplays = filteredReplays.slice(0, replayLimit)

  const filteredHighlights = matchHighlights.filter((hl) => {
    if (highlightMode === 'extended' && !hl.isExtended) return false
    if (leagueFilter !== 'all' && !hl.league.toLowerCase().includes(leagueFilter.toLowerCase())) {
      return false
    }
    return true
  })

  const featuredChannel = liveSportsChannels[0]

  const launchChannel = (ch: LiveChannelDTO) => {
    onPlay({
      title: ch.name,
      subtitle: ch.nowPlaying || 'Live Sports Broadcast',
      backdrop: ch.nowIcon || ch.logoUrl || '',
      progress: ch.nowProgressPct ?? 100,
      timeText: 'LIVE',
      channelId: ch.id,
      league: ch.category || 'Sports',
      streamUrl: ch.streamUrl,
      sourceType: ch.sourceType ?? 'hls',
    })
  }

  const launchReplay = (replay: MatchReplayDTO) => {
    const preferredMirrors =
      langFilter !== 'all'
        ? [
            ...replay.mirrors.filter((m) => m.language.toLowerCase() === langFilter.toLowerCase()),
            ...replay.mirrors.filter((m) => m.language.toLowerCase() !== langFilter.toLowerCase()),
          ]
        : replay.mirrors
    if (preferredMirrors.length === 0) return
    onPlay({
      title: replay.title,
      subtitle: `${replay.league} • ${replay.dateLabel} • Full Match Replay`,
      backdrop: '',
      progress: 0,
      timeText: replay.dateLabel,
      league: replay.league,
      sportsReplayMirrors: preferredMirrors.map((m) => ({
        label: m.label,
        url: m.url,
        embedUrl: m.embedUrl,
      })),
    })
  }

  const launchHighlight = (hl: MatchHighlightDTO) => {
    onPlay({
      title: hl.title,
      subtitle: `${hl.league} • ${hl.channel} • ${hl.dateLabel}`,
      backdrop: hl.thumbnail || '',
      progress: 0,
      timeText: hl.dateLabel,
      league: hl.league,
      sportsHighlightVideoId: hl.videoId,
      sportsHighlightFallbackUrl: hl.embedUrl,
      streamUrl: hl.videoId ? undefined : hl.embedUrl,
      sourceType: hl.videoId ? undefined : 'iframe',
      mirrorLabels: [hl.isExtended ? `${hl.channel} (Extended)` : hl.channel],
    })
  }

  return (
    <div class="page-stack">
      {/* Matchday Featured Banner */}
      {hasLiveFeeds && featuredChannel ? (
        <section
          class="sports-hero-banner sport-pl"
          onMouseEnter={() => onHoverAmbient('rgba(16, 135, 92, 0.32)')}
          onMouseLeave={() => onHoverAmbient('')}
        >
          <div class="sports-hero-inner">
            <div class="hero-badge-row">
              <span class="sport-status-pill live">● LIVE NOW • VERIFIED STREAM</span>
              <span class="badge-genre">SPORTS NETWORKS ({liveSportsChannels.length} LIVE)</span>
            </div>
            <h1 class="sports-hero-title">{featuredChannel.name}</h1>
            <p class="sports-hero-sub">{featuredChannel.nowPlaying || 'Live Sports Broadcast'}</p>
            <div class="hero-actions">
              <button type="button" class="btn-primary" onClick={() => launchChannel(featuredChannel)}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                WATCH LIVE
              </button>
            </div>
          </div>
        </section>
      ) : (
        <section class="sports-hero-banner sport-pl">
          <div class="sports-hero-inner">
            <div class="hero-badge-row">
              <span class="sport-status-pill">LIVE SPORTS</span>
            </div>
            <h1 class="sports-hero-title">Live Sports &amp; Full Match Replays</h1>
            <p class="sports-hero-sub">Stream live sports networks, rewatch recent full football matches, or catch extended highlights.</p>
          </div>
        </section>
      )}

      {/* Full Match Replays (Ranked Most Recent First) */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">MOST RECENT FIRST • PRIMARY + BACKUP ARCHIVE</div>
            <h2 class="section-title">Full Match Replays ({filteredReplays.length})</h2>
          </div>
          <div class="section-header-right">
            <FilterSelect
              label="Filter Replay League"
              value={leagueFilter}
              options={[
                { value: 'all', label: 'All Leagues' },
                ...availableLeagues.map((lg) => ({ value: lg, label: lg })),
              ]}
              onChange={(val) => {
                setReplayLimit(isTvEnv ? 12 : 18)
                setLeagueFilter(val)
              }}
            />
            <FilterSelect
              label="Filter Commentary Language"
              value={langFilter}
              options={[
                { value: 'all', label: 'All Languages' },
                { value: 'en', label: 'English (EN)' },
                { value: 'es', label: 'Español (ES)' },
                { value: 'fr', label: 'Français (FR)' },
                { value: 'de', label: 'Deutsch (DE)' },
                { value: 'it', label: 'Italiano (IT)' },
                { value: 'tr', label: 'Türkçe (TR)' },
                { value: 'ar', label: 'العربية (AR)' },
                { value: 'ru', label: 'Русский (RU)' },
              ]}
              onChange={(val) => {
                setReplayLimit(isTvEnv ? 12 : 18)
                setLangFilter(val)
              }}
            />
            {onRefreshReplays && (
              <button
                type="button"
                class="btn-secondary compact-btn"
                disabled={replaysRefreshing}
                onClick={onRefreshReplays}
              >
                {replaysRefreshing ? 'Checking…' : '↻ Check New'}
              </button>
            )}
          </div>
        </div>

        <div class="sports-priority-grid">
          {visibleReplays.length === 0 ? (
            <div class="admin-user-sub">
              {matchReplays.length === 0
                ? 'Loading recent football match replays…'
                : 'No match replays match the selected league/language filter.'}
            </div>
          ) : (
            visibleReplays.map((replay, idx) => (
              <button
                key={replay.id}
                type="button"
                tabIndex={0}
                class={`sport-card wide-sport-card interactive-card ${['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}`}
                onMouseEnter={() => onHoverAmbient('rgba(32, 74, 178, 0.3)')}
                onMouseLeave={() => onHoverAmbient('')}
                onFocus={() => onHoverAmbient('rgba(32, 74, 178, 0.3)')}
                onClick={() => launchReplay(replay)}
              >
                <div class="sport-card-top-row">
                  <span class={`sport-status-pill ${replay.daysAgo <= 1 ? 'live' : 'ended'}`}>
                    {formatReplayAgeBadge(replay.daysAgo, replay.dateLabel)}
                  </span>
                  <span class="sport-score-chip">
                    {replay.languages.slice(0, 3).map((l) => l.toUpperCase()).join(' · ') || 'HD'}
                  </span>
                </div>
                <div class="sport-title">{replay.title}</div>
                <div class="sport-sub">
                  {replay.league} • {replay.dateLabel}
                </div>
                <div class="sport-channel-foot">
                  {replay.mirrors.length} {replay.mirrors.length === 1 ? 'Server' : 'Servers'} •{' '}
                  {replay.provider === 'fullmatchshows' ? 'Backup Archive' : 'Full Match'}
                </div>
              </button>
            ))
          )}
        </div>

        {filteredReplays.length > visibleReplays.length && (
          <div class="grid-load-more-wrap">
            <button type="button" class="btn-secondary" onClick={() => setReplayLimit((c) => c + 18)}>
              Load More Replays ({filteredReplays.length - visibleReplays.length} more)
            </button>
          </div>
        )}
      </section>

      {/* Match Highlights & Extended Highlights */}
      {matchHighlights.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">OFFICIAL LEAGUE &amp; BROADCASTER FEEDS</div>
              <h2 class="section-title">Match Highlights &amp; Extended ({filteredHighlights.length})</h2>
            </div>
            <FilterSelect
              label="Filter Highlight Type"
              value={highlightMode}
              options={[
                { value: 'all', label: 'All Highlights' },
                { value: 'extended', label: 'Extended Highlights Only' },
              ]}
              onChange={(val) => setHighlightMode(val as 'all' | 'extended')}
            />
          </div>

          <div class="sports-priority-grid">
            {filteredHighlights.slice(0, isTvEnv ? 12 : 16).map((hl, idx) => (
              <button
                key={hl.id}
                type="button"
                tabIndex={0}
                class={`sport-card wide-sport-card interactive-card ${['sport-pl', 'sport-f1', 'sport-cl', 'sport-nba'][idx % 4]}`}
                onMouseEnter={() => onHoverAmbient('rgba(16, 135, 92, 0.28)')}
                onMouseLeave={() => onHoverAmbient('')}
                onFocus={() => onHoverAmbient('rgba(16, 135, 92, 0.28)')}
                onClick={() => launchHighlight(hl)}
              >
                <div class="sport-card-top-row">
                  <span class={`sport-status-pill ${hl.isExtended ? 'live' : 'upcoming'}`}>
                    {hl.isExtended ? 'EXTENDED' : 'HIGHLIGHTS'}
                  </span>
                  <span class="sport-score-chip">{hl.dateLabel}</span>
                </div>
                <div class="sport-title">{hl.title}</div>
                <div class="sport-sub">{hl.league}</div>
                <div class="sport-channel-foot">{hl.channel}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Live Sports Channels Grid */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {profile.topLeagues.length > 0
                ? `PERSONALIZED FOR ${profile.topLeagues.slice(0, 2).join(' & ').toUpperCase()}`
                : 'VERIFIED LIVE SPORTS STREAMS'}
            </div>
            <h2 class="section-title">Live Sports Networks ({filteredLiveChannels.length})</h2>
          </div>
          {hasLiveFeeds && (
            <FilterSelect
              label="Filter Sports Networks"
              value={networkFilter}
              options={[
                { value: 'all', label: 'All Networks' },
                { value: 'espn', label: 'ESPN & Fox' },
                { value: 'football', label: 'beIN & Football' },
                { value: 'racing', label: 'Racing & Fight' },
                { value: 'hd', label: '1080p / HD' },
              ]}
              onChange={(val) => setNetworkFilter(val as typeof networkFilter)}
            />
          )}
        </div>

        <div class="sports-priority-grid">
          {filteredLiveChannels.length === 0 ? (
            <div class="admin-user-sub">No verified online Sports channels match this filter right now.</div>
          ) : (
            filteredLiveChannels.map((ch, idx) => (
              <button
                key={ch.id}
                type="button"
                tabIndex={0}
                class={`sport-card wide-sport-card interactive-card ${['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}`}
                onMouseEnter={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                onMouseLeave={() => onHoverAmbient('')}
                onFocus={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                onClick={() => launchChannel(ch)}
              >
                <div class="sport-card-top-row">
                  <span class="sport-status-pill live">● LIVE</span>
                  <span class="sport-score-chip">CH {ch.number ?? 101 + idx}</span>
                </div>
                <div class="sport-title">{ch.name}</div>
                <div class="sport-sub">{ch.nowPlaying || 'Live Sports Broadcast'}</div>
                {ch.nextUp && <div class="sport-channel-foot">Next: {ch.nextUp}</div>}
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  )
}

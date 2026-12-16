import { useState } from 'hono/jsx'
import {
  isExcludedFootballText,
  isFixtureLiveOrStartingSoon,
  isMajorEuropeanLeagueName,
  type LiveChannelDTO,
  type MatchFixtureDTO,
  type MatchHighlightDTO,
  type MatchReplayDTO,
} from '../../data/apiClient'
import type { SportGame } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { isTvEnvironment } from '../../data/tvEnv'
import { isFocusLeavingSpotlight, useRotatingSpotlight } from '../../data/spotlightCarousel'
import FilterSelect from '../FilterSelect'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import MatchPosterCard from './MatchPosterCard'

interface SportsViewProps {
  liveChannels?: LiveChannelDTO[]
  liveAndUpcoming: SportGame[]
  replays: SportGame[]
  matchFixtures?: MatchFixtureDTO[]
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
  matchFixtures = [],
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
  const [fixtureFilter, setFixtureFilter] = useState<'all' | 'live' | 'epl' | 'ucl'>('all')
  const [leagueFilter, setLeagueFilter] = useState<string>('all')
  const [langFilter, setLangFilter] = useState<string>('all')
  const [teamQuery, setTeamQuery] = useState<string>('')
  const [replayLimit, setReplayLimit] = useState<number>(isTvEnv ? 18 : 24)
  const [highlightMode, setHighlightMode] = useState<'all' | 'extended' | 'epl'>('all')

  const liveSportsChannels = (liveChannels ?? []).filter(
    (ch) => (ch.category ?? '').toLowerCase() === 'sports' && Boolean(ch.streamUrl),
  )

  const hasLiveFeeds = liveSportsChannels.length > 0

  const activeFixtures = matchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx))

  const filteredFixtures = activeFixtures.filter((fx) => {
    if (fixtureFilter === 'live') return fx.isLive
    if (fixtureFilter === 'epl') return Boolean(fx.isEpl)
    if (fixtureFilter === 'ucl') return Boolean(fx.isUcl)
    if (teamQuery.trim()) {
      const q = teamQuery.trim().toLowerCase()
      return fx.title.toLowerCase().includes(q) || fx.competition.toLowerCase().includes(q)
    }
    return true
  })

  const filteredLiveChannels = liveSportsChannels.filter((ch) => {
    const n = ch.name.toLowerCase()
    if (networkFilter === 'espn') return n.includes('espn') || n.includes('fox') || n.includes('cbs') || n.includes('nbc')
    if (networkFilter === 'football') return n.includes('bein') || n.includes('football') || n.includes('soccer') || n.includes('fifa') || n.includes('premier')
    if (networkFilter === 'racing') return n.includes('racing') || n.includes('f1') || n.includes('fight') || n.includes('ufc') || n.includes('mma') || n.includes('motor')
    if (networkFilter === 'hd') return n.includes('1080') || n.includes('hd')
    return true
  })

  const rawLeagues =
    replayLeagues.length > 0
      ? replayLeagues
      : Array.from(new Set(matchReplays.map((r) => r.league).filter(Boolean)))
  const availableLeagues = rawLeagues.filter((lg) => isMajorEuropeanLeagueName(lg))

  const europeanReplays = matchReplays.filter(
    (r) => isMajorEuropeanLeagueName(r.league) && !isExcludedFootballText(`${r.title} ${r.league}`),
  )
  const replayPool = europeanReplays.length > 0 ? europeanReplays : matchReplays

  const filteredReplays = replayPool.filter((r) => {
    if (leagueFilter !== 'all' && r.league.toLowerCase() !== leagueFilter.toLowerCase()) {
      return false
    }
    if (langFilter !== 'all' && !r.languages.some((l) => l.toLowerCase() === langFilter.toLowerCase())) {
      return false
    }
    if (teamQuery.trim()) {
      const q = teamQuery.trim().toLowerCase()
      if (!r.title.toLowerCase().includes(q) && !r.league.toLowerCase().includes(q)) {
        return false
      }
    }
    return true
  })

  const visibleReplays = filteredReplays.slice(0, replayLimit)

  const filteredHighlights = matchHighlights.filter((hl) => {
    if (isExcludedFootballText(`${hl.title} ${hl.league}`)) return false
    if (highlightMode === 'extended' && !hl.isExtended) return false
    if (highlightMode === 'epl' && !hl.isEpl && !hl.isUcl) return false
    if (leagueFilter !== 'all' && !hl.league.toLowerCase().includes(leagueFilter.toLowerCase())) {
      return false
    }
    if (teamQuery.trim()) {
      const q = teamQuery.trim().toLowerCase()
      if (!hl.title.toLowerCase().includes(q) && !hl.league.toLowerCase().includes(q)) {
        return false
      }
    }
    return true
  })

  const liveFixturesPool = activeFixtures.filter((fx) => fx.isLive)
  const prioritizedFixtures = [
    ...liveFixturesPool.filter((fx) => fx.isEpl),
    ...liveFixturesPool.filter((fx) => !fx.isEpl),
  ]
  const fixtureCarousel = useRotatingSpotlight(prioritizedFixtures.slice(0, 6), 8000)
  const featuredFixture = fixtureCarousel.activeItem ?? activeFixtures[0]
  const channelCarousel = useRotatingSpotlight(liveSportsChannels.slice(0, 6), 8000)
  const featuredChannel = channelCarousel.activeItem ?? liveSportsChannels[0]

  const launchFixture = (fx: MatchFixtureDTO) => {
    const mirrors = fx.mirrors ?? []
    if (mirrors.length === 0) return
    onPlay({
      title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
      subtitle: `${fx.competition} • ${fx.statusText}`,
      backdrop: fx.coverUrl || fx.homeLogo || fx.competitionLogo || '',
      progress: 0,
      timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
      league: fx.competition,
      sportsReplayMirrors: mirrors.map((m) => ({
        label: m.label,
        url: m.url,
        embedUrl: m.embedUrl,
      })),
    })
  }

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
      backdrop: replay.coverUrl || replay.homeLogo || replay.competitionLogo || '',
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
    const mirrors = hl.mirrors ?? []
    if (mirrors.length > 0) {
      onPlay({
        title: hl.title,
        subtitle: `${hl.league} • ${hl.channel} • ${hl.dateLabel}`,
        backdrop: hl.thumbnail || hl.homeLogo || '',
        progress: 0,
        timeText: hl.dateLabel,
        league: hl.league,
        sportsReplayMirrors: mirrors.map((m) => ({
          label: m.label,
          url: m.url,
          embedUrl: m.embedUrl,
        })),
      })
      return
    }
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
      {featuredFixture && featuredFixture.isLive ? (
        <section
          class="sports-hero-banner sport-pl"
          aria-roledescription="carousel"
          onMouseEnter={() => {
            onHoverAmbient('rgba(16, 135, 92, 0.34)')
            fixtureCarousel.pause()
          }}
          onMouseLeave={() => {
            onHoverAmbient('')
            fixtureCarousel.resume()
          }}
          onFocusCapture={() => fixtureCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) fixtureCarousel.resume()
          }}
        >
          <div key={`fx-hero-${featuredFixture.id}`} class="sports-hero-inner spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="sport-status-pill live">● LIVE NOW • {featuredFixture.competition.toUpperCase()}</span>
              {featuredFixture.scoreText && <span class="badge-genre">SCORE {featuredFixture.scoreText}</span>}
            </div>
            <h1 class="sports-hero-title">{featuredFixture.title}</h1>
            <p class="sports-hero-sub">{featuredFixture.competition} • {featuredFixture.statusText} • Multiple HD Streams</p>
            <div class="hero-actions">
              <button type="button" class="btn-primary" onClick={() => launchFixture(featuredFixture)}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                WATCH LIVE
              </button>
            </div>
          </div>
          <SpotlightDots
            total={fixtureCarousel.total}
            activeIndex={fixtureCarousel.activeIndex}
            label="Live match slides"
            onSelect={fixtureCarousel.goTo}
            onPrev={fixtureCarousel.prev}
            onNext={fixtureCarousel.next}
          />
        </section>
      ) : hasLiveFeeds && featuredChannel ? (
        <section
          class="sports-hero-banner sport-pl"
          aria-roledescription="carousel"
          onMouseEnter={() => {
            onHoverAmbient('rgba(16, 135, 92, 0.32)')
            channelCarousel.pause()
          }}
          onMouseLeave={() => {
            onHoverAmbient('')
            channelCarousel.resume()
          }}
          onFocusCapture={() => channelCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) channelCarousel.resume()
          }}
        >
          <div key={`ch-hero-${featuredChannel.id}`} class="sports-hero-inner spotlight-fade-stage">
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
          <SpotlightDots
            total={channelCarousel.total}
            activeIndex={channelCarousel.activeIndex}
            label="Live sports channels"
            onSelect={channelCarousel.goTo}
            onPrev={channelCarousel.prev}
            onNext={channelCarousel.next}
          />
        </section>
      ) : (
        <section class="sports-hero-banner sport-pl">
          <div class="sports-hero-inner">
            <div class="hero-badge-row">
              <span class="sport-status-pill">PREMIER LEAGUE &amp; CHAMPIONS LEAGUE</span>
            </div>
            <h1 class="sports-hero-title">Live Football, Replays &amp; Highlights</h1>
            <p class="sports-hero-sub">Watch live EPL fixtures, rewatch full matches with multi-server failover, or catch extended highlights.</p>
          </div>
        </section>
      )}

      {/* Live & Starting Soon Football (Major European Leagues Only — Hidden when 0 games in 15m) */}
      {activeFixtures.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">PREMIER LEAGUE PRIORITY • LIVE &amp; KICKOFF WITHIN 15 MIN</div>
              <h2 class="section-title">Live &amp; Starting Soon ({filteredFixtures.length})</h2>
            </div>
            <FilterSelect
              label="Filter Matches"
              value={fixtureFilter}
              options={[
                { value: 'all', label: 'All Top Fixtures' },
                { value: 'live', label: 'Live Now Only' },
                { value: 'epl', label: 'Premier League' },
                { value: 'ucl', label: 'Champions League' },
              ]}
              onChange={(val) => setFixtureFilter(val as typeof fixtureFilter)}
            />
          </div>

          <div class="sports-priority-grid">
            {filteredFixtures.slice(0, isTvEnv ? 12 : 16).map((fx, idx) => (
              <MatchPosterCard
                key={fx.id}
                title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                subtitle={`${fx.competition} • ${fx.dateLabel}`}
                statusText={fx.statusText}
                statusTone={fx.isLive ? 'live' : 'upcoming'}
                rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : fx.timeLabel}
                footerText={fx.isLive ? 'Click to Stream Live • HD' : `Kickoff ${fx.timeLabel}`}
                coverUrl={fx.coverUrl}
                homeLogo={fx.homeLogo}
                awayLogo={fx.awayLogo}
                competitionLogo={fx.competitionLogo}
                variantClass={fx.isEpl ? 'sport-pl' : fx.isUcl ? 'sport-cl' : ['sport-pl', 'sport-cl', 'sport-nba', 'sport-f1'][idx % 4]}
                onHover={() => onHoverAmbient(fx.isEpl ? 'rgba(65, 22, 130, 0.36)' : 'rgba(16, 135, 92, 0.3)')}
                onLeave={() => onHoverAmbient('')}
                onClick={() => launchFixture(fx)}
              />
            ))}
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
            <input
              type="search"
              class="tv-filter-select sports-search-input"
              aria-label="Search club or match"
              placeholder="Search team (e.g. Arsenal)…"
              value={teamQuery}
              onInput={(e) => {
                setReplayLimit(isTvEnv ? 18 : 24)
                setTeamQuery((e.target as HTMLInputElement).value)
              }}
            />
            <FilterSelect
              label="Filter Replay League"
              value={leagueFilter}
              options={[
                { value: 'all', label: 'All Leagues' },
                ...availableLeagues.map((lg) => ({ value: lg, label: lg })),
              ]}
              onChange={(val) => {
                setReplayLimit(isTvEnv ? 18 : 24)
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
                setReplayLimit(isTvEnv ? 18 : 24)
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
                : 'No match replays match the selected team, league, or language filter.'}
            </div>
          ) : (
            visibleReplays.map((replay, idx) => (
              <MatchPosterCard
                key={replay.id}
                title={replay.title}
                subtitle={`${replay.league} • ${replay.dateLabel}`}
                statusText={formatReplayAgeBadge(replay.daysAgo, replay.dateLabel)}
                statusTone={replay.daysAgo <= 1 ? 'live' : 'ended'}
                rightBadge={replay.languages.slice(0, 3).map((l) => l.toUpperCase()).join(' · ') || 'HD'}
                footerText={`${replay.mirrors.length} ${replay.mirrors.length === 1 ? 'Server' : 'Servers'} • ${replay.provider === 'fullmatchshows' ? 'Backup Archive' : 'Full Match'}`}
                coverUrl={replay.coverUrl}
                homeLogo={replay.homeLogo}
                awayLogo={replay.awayLogo}
                competitionLogo={replay.competitionLogo}
                variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                onHover={() => onHoverAmbient('rgba(32, 74, 178, 0.3)')}
                onLeave={() => onHoverAmbient('')}
                onClick={() => launchReplay(replay)}
              />
            ))
          )}
        </div>

        {filteredReplays.length > visibleReplays.length && (
          <div class="grid-load-more-wrap">
            <button type="button" class="btn-secondary" onClick={() => setReplayLimit((c) => c + 24)}>
              Load More Replays ({filteredReplays.length - visibleReplays.length} more)
            </button>
          </div>
        )}
      </section>

      {/* Match Highlights & Extended Highlights (EPL & Champions League Priority) */}
      {matchHighlights.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">PREMIER LEAGUE &amp; CHAMPIONS LEAGUE HIGHLIGHTS</div>
              <h2 class="section-title">Match Highlights &amp; Extended ({filteredHighlights.length})</h2>
            </div>
            <FilterSelect
              label="Filter Highlight Type"
              value={highlightMode}
              options={[
                { value: 'all', label: 'All Highlights' },
                { value: 'epl', label: 'EPL & Champions League' },
                { value: 'extended', label: 'Extended Highlights Only' },
              ]}
              onChange={(val) => setHighlightMode(val as 'all' | 'extended' | 'epl')}
            />
          </div>

          <div class="sports-priority-grid">
            {filteredHighlights.slice(0, isTvEnv ? 12 : 16).map((hl, idx) => (
              <MatchPosterCard
                key={hl.id}
                title={hl.title}
                subtitle={`${hl.league} • ${hl.channel}`}
                statusText={hl.isExtended ? 'EXTENDED' : 'HIGHLIGHTS'}
                statusTone={hl.isExtended ? 'live' : 'upcoming'}
                rightBadge={hl.dateLabel}
                footerText={`${(hl.mirrors?.length ?? 1)} ${(hl.mirrors?.length ?? 1) === 1 ? 'Server' : 'Servers'} • ${hl.channel}`}
                coverUrl={hl.thumbnail}
                homeLogo={hl.homeLogo}
                awayLogo={hl.awayLogo}
                competitionLogo={hl.competitionLogo}
                variantClass={hl.isEpl ? 'sport-pl' : hl.isUcl ? 'sport-cl' : ['sport-pl', 'sport-f1', 'sport-cl', 'sport-nba'][idx % 4]}
                onHover={() => onHoverAmbient('rgba(16, 135, 92, 0.28)')}
                onLeave={() => onHoverAmbient('')}
                onClick={() => launchHighlight(hl)}
              />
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
              <MatchPosterCard
                key={ch.id}
                title={ch.name}
                subtitle={ch.nowPlaying || 'Live Sports Broadcast'}
                statusText="● LIVE"
                statusTone="live"
                rightBadge={`CH ${ch.number ?? 101 + idx}`}
                footerText={ch.nextUp ? `Next: ${ch.nextUp}` : undefined}
                coverUrl={ch.nowIcon || ch.logoUrl}
                variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                onHover={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                onLeave={() => onHoverAmbient('')}
                onClick={() => launchChannel(ch)}
              />
            ))
          )}
        </div>
      </section>
    </div>
  )
}

import { useState } from 'hono/jsx'
import { sanitizeImageUrl } from '../../data/imageUrl'
import {
  isExcludedFootballText,
  isFixtureLiveOrStartingSoon,
  isMajorEuropeanLeagueName,
  type EpgRowDTO,
  type FavoriteTeamDTO,
  type LiveChannelDTO,
  type MatchFixtureDTO,
  type MatchHighlightDTO,
  type MatchReminderDTO,
  type MatchReplayDTO,
  type MatchedBroadcastChannelDTO,
} from '../../data/apiClient'
import type { SportGame } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import { isTvEnvironment } from '../../data/tvEnv'
import { isFocusLeavingSpotlight, useRotatingSpotlight } from '../../data/spotlightCarousel'
import { findMatchingChannelsForQuery, isViuChannel, normalizeTeamKey, prioritizeViuChannels } from '../../data/sportsSearch'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import MatchPosterCard from './MatchPosterCard'

const QUICK_POPULAR_CLUBS = [
  'Arsenal',
  'Liverpool',
  'Manchester City',
  'Chelsea',
  'Manchester United',
  'Real Madrid',
  'Barcelona',
  'Bayern Munich',
  'PSG',
]

interface SportsViewProps {
  liveChannels?: LiveChannelDTO[]
  liveEpgRows?: EpgRowDTO[]
  liveAndUpcoming: SportGame[]
  replays: SportGame[]
  matchFixtures?: MatchFixtureDTO[]
  upcomingFixtures?: MatchFixtureDTO[]
  favoriteTeams?: FavoriteTeamDTO[]
  matchReminders?: MatchReminderDTO[]
  onToggleFavoriteTeam?: (teamName: string, teamLogo?: string) => void
  onToggleMatchReminder?: (payload: {
    fixtureId: string
    matchTitle: string
    competition?: string
    homeTeam?: string
    awayTeam?: string
    channelId?: string
    channelName?: string
    kickoffIso: string
  }) => void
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
  liveEpgRows = [],
  matchFixtures = [],
  upcomingFixtures = [],
  favoriteTeams = [],
  matchReminders = [],
  onToggleFavoriteTeam,
  onToggleMatchReminder,
  matchReplays = [],
  matchHighlights = [],
  replaysRefreshing = false,
  onRefreshReplays,
  profile,
  onPlay,
  onHoverAmbient,
}: SportsViewProps) {
  const isTvEnv = isTvEnvironment()
  const [teamQuery, setTeamQuery] = useState<string>('')
  const [selectedTeamFilter, setSelectedTeamFilter] = useState<string>('')
  const [replayLimit, setReplayLimit] = useState<number>(isTvEnv ? 18 : 24)
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  )

  const effectiveSearch = (selectedTeamFilter || teamQuery).trim()
  const favoriteTeamKeys = new Set(favoriteTeams.map((t) => normalizeTeamKey(t.teamName)))
  const reminderIdSet = new Set(matchReminders.map((r) => r.fixtureId))

  const allLivePlayableChannels = prioritizeViuChannels(
    (liveChannels ?? []).filter((ch) => Boolean(ch.streamUrl)),
  )
  const liveSportsChannels = allLivePlayableChannels.filter(
    (ch) => (ch.category ?? '').toLowerCase() === 'sports' || (isViuChannel(ch) && Boolean(ch.sportCategory)),
  )

  const hasLiveFeeds = liveSportsChannels.length > 0

  const allCombinedFixtures = (() => {
    const seen = new Set<string>()
    const out: MatchFixtureDTO[] = []
    for (const fx of [...matchFixtures, ...upcomingFixtures]) {
      if (fx?.id && !seen.has(fx.id)) {
        seen.add(fx.id)
        out.push(fx)
      }
    }
    return out
  })()

  const activeFixtures = matchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx))

  const matchesClubOrQuery = (title: string, competition: string, extraText = '') => {
    if (!effectiveSearch) return true
    const qLow = effectiveSearch.toLowerCase()
    const hay = `${title} ${competition} ${extraText}`.toLowerCase()
    if (hay.includes(qLow)) return true
    const qKey = normalizeTeamKey(effectiveSearch)
    if (qKey.length >= 3) {
      return normalizeTeamKey(title).includes(qKey)
    }
    return false
  }

  const filteredFixtures = activeFixtures.filter((fx) =>
    matchesClubOrQuery(fx.title, fx.competition, (fx.broadcasters ?? []).join(' ')),
  )

  const upcomingScheduleFixtures = (() => {
    const activeIds = new Set(activeFixtures.map((f) => f.id))
    const pool = (upcomingFixtures.length > 0 ? upcomingFixtures : allCombinedFixtures).filter(
      (fx) => !activeIds.has(fx.id) && !fx.isLive && !isExcludedFootballText(`${fx.title} ${fx.competition}`),
    )
    const filtered = pool.filter((fx) =>
      matchesClubOrQuery(fx.title, fx.competition, `${fx.homeTeam} ${fx.awayTeam} ${(fx.broadcasters ?? []).join(' ')}`),
    )
    return [...filtered].sort((a, b) => {
      const aFav = favoriteTeamKeys.has(normalizeTeamKey(a.homeTeam)) || favoriteTeamKeys.has(normalizeTeamKey(a.awayTeam)) ? 1 : 0
      const bFav = favoriteTeamKeys.has(normalizeTeamKey(b.homeTeam)) || favoriteTeamKeys.has(normalizeTeamKey(b.awayTeam)) ? 1 : 0
      if (aFav !== bFav) return bFav - aFav
      return (a.matchTime || 0) - (b.matchTime || 0)
    })
  })()

  const liveChannelSearchMatches = effectiveSearch
    ? findMatchingChannelsForQuery(effectiveSearch, allLivePlayableChannels, liveEpgRows, allCombinedFixtures)
    : []
  const filteredLiveChannels = effectiveSearch
    ? liveChannelSearchMatches.map((m) => ({
        ...m.channel,
        nowPlaying: m.matchReason || m.channel.nowPlaying,
      }))
    : liveSportsChannels

  const europeanReplays = matchReplays.filter(
    (r) => isMajorEuropeanLeagueName(r.league) && !isExcludedFootballText(`${r.title} ${r.league}`),
  )
  const replayPool = europeanReplays.length > 0 ? europeanReplays : matchReplays

  const filteredReplays = replayPool.filter((r) => matchesClubOrQuery(r.title, r.league))

  const visibleReplays = filteredReplays.slice(0, replayLimit)

  const filteredHighlights = matchHighlights.filter((hl) => {
    if (isExcludedFootballText(`${hl.title} ${hl.league}`)) return false
    return matchesClubOrQuery(hl.title, hl.league)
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

  const launchMatchedBroadcastChannel = (ch: MatchedBroadcastChannelDTO, fx: MatchFixtureDTO) => {
    onPlay({
      title: ch.channelName,
      subtitle: `${fx.title} • ${fx.competition}`,
      backdrop: fx.coverUrl || fx.homeLogo || ch.logoUrl || fx.competitionLogo || '',
      progress: 100,
      timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
      channelId: ch.channelId,
      league: fx.competition,
      streamUrl: ch.streamUrl,
      sourceType: (ch.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
      mirrors: ch.mirrors?.map((m) => m.streamUrl),
      mirrorLabels: ch.mirrors?.map((m) => m.label),
    })
  }

  const launchFixture = (fx: MatchFixtureDTO) => {
    const primaryMatched = fx.matchedChannels?.[0]
    if (primaryMatched?.streamUrl) {
      onPlay({
        title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
        subtitle: `${fx.competition} • ${primaryMatched.channelName} • ${fx.statusText}`,
        backdrop: fx.coverUrl || fx.homeLogo || primaryMatched.logoUrl || fx.competitionLogo || '',
        progress: 0,
        timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
        channelId: primaryMatched.channelId,
        league: fx.competition,
        streamUrl: primaryMatched.streamUrl,
        sourceType: (primaryMatched.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
        mirrors: primaryMatched.mirrors?.map((m) => m.streamUrl),
        mirrorLabels: primaryMatched.mirrors?.map((m) => m.label),
        sportsReplayMirrors: (fx.mirrors ?? []).map((m) => ({
          label: m.label,
          url: m.url,
          embedUrl: m.embedUrl,
        })),
      })
      return
    }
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
      mirrors: ch.mirrors?.map((m) => m.streamUrl),
      mirrorLabels: ch.mirrors?.map((m) => m.label),
    })
  }

  const launchReplay = (replay: MatchReplayDTO) => {
    const preferredMirrors = replay.mirrors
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
          class="hero sports-hero-banner sport-pl"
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
          <div key={`fx-art-${featuredFixture.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={sanitizeImageUrl(featuredFixture.coverUrl || '/static/football-poster.jpg')}
              alt={featuredFixture.title}
              decoding="async"
              fetchPriority="high"
            />
          </div>
          <div key={`fx-hero-${featuredFixture.id}`} class="hero-content sports-hero-inner spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="sport-status-pill live">● LIVE NOW • {featuredFixture.competition.toUpperCase()}</span>
              {featuredFixture.scoreText && <span class="badge-genre">SCORE {featuredFixture.scoreText}</span>}
            </div>
            <h1 class="hero-title sports-hero-title">{featuredFixture.title}</h1>
            <p class="hero-desc sports-hero-sub">{featuredFixture.competition} • {featuredFixture.statusText} • Multiple HD Streams</p>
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
          class="hero sports-hero-banner sport-pl"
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
          <div key={`ch-art-${featuredChannel.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={sanitizeImageUrl(featuredChannel.nowIcon || '/static/football-poster.jpg')}
              alt={featuredChannel.name}
              decoding="async"
              fetchPriority="high"
            />
          </div>
          <div key={`ch-hero-${featuredChannel.id}`} class="hero-content sports-hero-inner spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="sport-status-pill live">● LIVE NOW • VERIFIED STREAM</span>
              <span class="badge-genre">SPORTS NETWORKS ({liveSportsChannels.length} LIVE)</span>
            </div>
            <h1 class="hero-title sports-hero-title">{featuredChannel.name}</h1>
            <p class="hero-desc sports-hero-sub">{featuredChannel.nowPlaying || 'Live Sports Broadcast'}</p>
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
        <section class="hero sports-hero-banner sport-pl">
          <div class="hero-art spotlight-fade-stage">
            <img
              src="/static/football-poster.jpg"
              alt="Live Football, Replays & Highlights"
              decoding="async"
              fetchPriority="high"
            />
          </div>
          <div class="hero-content sports-hero-inner">
            <div class="hero-badge-row">
              <span class="sport-status-pill">PREMIER LEAGUE &amp; CHAMPIONS LEAGUE</span>
            </div>
            <h1 class="hero-title sports-hero-title">Live Football, Replays &amp; Highlights</h1>
            <p class="hero-desc sports-hero-sub">Watch live EPL fixtures, rewatch full matches with multi-server failover, or catch extended highlights.</p>
          </div>
        </section>
      )}

      {/* Team Search + My Teams Quick-Filter & Kickoff Alert Controls */}
      <section class="content-section sports-filter-strip-wrap">
        <div class="sports-controls-top">
          <input
            type="search"
            class="tv-filter-select sports-search-input"
            aria-label="Search club, match, or channel"
            placeholder="Search club, match, or channel (e.g. Arsenal)…"
            value={teamQuery}
            onInput={(e) => {
              setSelectedTeamFilter('')
              setReplayLimit(isTvEnv ? 18 : 24)
              setTeamQuery((e.target as HTMLInputElement).value)
            }}
          />
          {!isTvEnv && notifPerm === 'default' && (
            <button
              type="button"
              class="btn-secondary compact-btn"
              onClick={() => {
                if (typeof window !== 'undefined' && 'Notification' in window) {
                  void Notification.requestPermission().then((perm) => setNotifPerm(perm))
                }
              }}
            >
              🔔 Enable Kickoff Alerts
            </button>
          )}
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
        <div class="my-teams-strip" role="group" aria-label="My Teams & Club Filters">
          <button
            type="button"
            class={`team-pill${!effectiveSearch ? ' active' : ''}`}
            onClick={() => {
              setSelectedTeamFilter('')
              setTeamQuery('')
            }}
          >
            All Teams
          </button>
          {favoriteTeams.map((ft) => {
            const active = selectedTeamFilter === ft.teamName
            return (
              <div key={`fav-${ft.teamKey}`} class={`team-pill-group${active ? ' active' : ''}`}>
                <button
                  type="button"
                  class={`team-pill${active ? ' active' : ''}`}
                  onClick={() => setSelectedTeamFilter(active ? '' : ft.teamName)}
                >
                  ★ {ft.teamName}
                </button>
                {onToggleFavoriteTeam && (
                  <button
                    type="button"
                    class="team-star-btn"
                    title={`Unfollow ${ft.teamName}`}
                    aria-label={`Unfollow ${ft.teamName}`}
                    onClick={() => onToggleFavoriteTeam(ft.teamName, ft.teamLogo)}
                  >
                    ×
                  </button>
                )}
              </div>
            )
          })}
          {QUICK_POPULAR_CLUBS.filter((c) => !favoriteTeamKeys.has(normalizeTeamKey(c))).map((club) => {
            const active = selectedTeamFilter === club
            return (
              <div key={`quick-${club}`} class={`team-pill-group${active ? ' active' : ''}`}>
                <button
                  type="button"
                  class={`team-pill${active ? ' active' : ''}`}
                  onClick={() => setSelectedTeamFilter(active ? '' : club)}
                >
                  {club}
                </button>
                {onToggleFavoriteTeam && (
                  <button
                    type="button"
                    class="team-star-btn"
                    title={`Follow ${club} for kickoff reminders`}
                    aria-label={`Follow ${club}`}
                    onClick={() => onToggleFavoriteTeam(club)}
                  >
                    ☆
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* Live & Starting Soon Football (Major European Leagues Only — Hidden when 0 games in 15m) */}
      {filteredFixtures.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">PREMIER LEAGUE PRIORITY • LIVE &amp; KICKOFF WITHIN 15 MIN</div>
              <h2 class="section-title">Live &amp; Starting Soon ({filteredFixtures.length})</h2>
            </div>
          </div>

          <div class="sports-priority-grid">
            {filteredFixtures.slice(0, isTvEnv ? 12 : 16).map((fx, idx) => {
              const matchedCh = fx.matchedChannels?.[0]
              return (
              <MatchPosterCard
                key={fx.id}
                title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                subtitle={`${fx.competition} • ${matchedCh ? matchedCh.channelName : fx.dateLabel}`}
                statusText={fx.statusText}
                statusTone={fx.isLive ? 'live' : 'upcoming'}
                rightBadge={matchedCh ? matchedCh.channelName : fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : fx.timeLabel}
                footerText={matchedCh ? `Watch on ${matchedCh.channelName}` : fx.isLive ? 'Click to Stream Live • HD' : `Kickoff ${fx.timeLabel}`}
                coverUrl={fx.coverUrl}
                homeLogo={fx.homeLogo}
                awayLogo={fx.awayLogo}
                competitionLogo={fx.competitionLogo}
                variantClass={fx.isEpl ? 'sport-pl' : fx.isUcl ? 'sport-cl' : ['sport-pl', 'sport-cl', 'sport-nba', 'sport-f1'][idx % 4]}
                onHover={() => onHoverAmbient(fx.isEpl ? 'rgba(65, 22, 130, 0.36)' : 'rgba(16, 135, 92, 0.3)')}
                onLeave={() => onHoverAmbient('')}
                onClick={() => launchFixture(fx)}
              />
              )
            })}
          </div>
        </section>
      )}

      {/* Upcoming European Fixtures (Next 7 Days) with Exact Broadcaster Matching & Reminders */}
      {upcomingScheduleFixtures.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">EPL • UCL • LA LIGA • SERIE A • BUNDESLIGA • NEXT 7 DAYS</div>
              <h2 class="section-title">Upcoming European Fixtures ({upcomingScheduleFixtures.length})</h2>
            </div>
          </div>

          <div class="upcoming-fixtures-grid">
            {upcomingScheduleFixtures.slice(0, isTvEnv ? 12 : 18).map((fx) => {
              const isReminded = reminderIdSet.has(fx.id)
              const homeFav = favoriteTeamKeys.has(normalizeTeamKey(fx.homeTeam))
              const awayFav = favoriteTeamKeys.has(normalizeTeamKey(fx.awayTeam))
              const primaryMatched = fx.matchedChannels?.[0]
              return (
                <div key={`up-fx-${fx.id}`} class="upcoming-fixture-card">
                  <div class="upcoming-fx-top">
                    <span class={`guide-time-pill${fx.isEpl ? ' epl' : ''}`}>{fx.statusText}</span>
                    <span class="guide-cat-pill">{fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : fx.competition}</span>
                  </div>
                  <div class="upcoming-fx-teams">
                    <div class="upcoming-fx-team-row">
                      {fx.homeLogo && (
                        <img src={sanitizeImageUrl(fx.homeLogo)} alt="" class="upcoming-fx-crest" loading="lazy" decoding="async" />
                      )}
                      <span class="upcoming-fx-team-name">{fx.homeTeam}</span>
                      {onToggleFavoriteTeam && (
                        <button
                          type="button"
                          class={`fx-follow-btn${homeFav ? ' active' : ''}`}
                          title={homeFav ? `Unfollow ${fx.homeTeam}` : `Follow ${fx.homeTeam}`}
                          aria-label={homeFav ? `Unfollow ${fx.homeTeam}` : `Follow ${fx.homeTeam}`}
                          onClick={() => onToggleFavoriteTeam(fx.homeTeam, fx.homeLogo)}
                        >
                          {homeFav ? '★' : '☆'}
                        </button>
                      )}
                    </div>
                    <div class="upcoming-fx-team-row">
                      {fx.awayLogo && (
                        <img src={sanitizeImageUrl(fx.awayLogo)} alt="" class="upcoming-fx-crest" loading="lazy" decoding="async" />
                      )}
                      <span class="upcoming-fx-team-name">{fx.awayTeam}</span>
                      {onToggleFavoriteTeam && (
                        <button
                          type="button"
                          class={`fx-follow-btn${awayFav ? ' active' : ''}`}
                          title={awayFav ? `Unfollow ${fx.awayTeam}` : `Follow ${fx.awayTeam}`}
                          aria-label={awayFav ? `Unfollow ${fx.awayTeam}` : `Follow ${fx.awayTeam}`}
                          onClick={() => onToggleFavoriteTeam(fx.awayTeam, fx.awayLogo)}
                        >
                          {awayFav ? '★' : '☆'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div class="upcoming-fx-channels">
                    {fx.matchedChannels && fx.matchedChannels.length > 0 ? (
                      fx.matchedChannels.slice(0, 3).map((ch) => (
                        <button
                          key={`${fx.id}-${ch.channelId}`}
                          type="button"
                          class={`broadcaster-chip${ch.provider === 'viu' ? ' viu' : ''}`}
                          onClick={() => launchMatchedBroadcastChannel(ch, fx)}
                        >
                          ▶ {ch.channelName}
                        </button>
                      ))
                    ) : (
                      (fx.broadcasters ?? []).slice(0, 3).map((b) => (
                        <span key={`${fx.id}-${b}`} class="broadcaster-chip passive">
                          {b}
                        </span>
                      ))
                    )}
                  </div>
                  <div class="upcoming-fx-footer">
                    <span class="upcoming-fx-comp">{fx.competition}</span>
                    {onToggleMatchReminder && (
                      <button
                        type="button"
                        class={`remind-bell-btn${isReminded ? ' active' : ''}`}
                        onClick={() =>
                          onToggleMatchReminder({
                            fixtureId: fx.id,
                            matchTitle: fx.title,
                            competition: fx.competition,
                            homeTeam: fx.homeTeam,
                            awayTeam: fx.awayTeam,
                            channelId: primaryMatched?.channelId,
                            channelName: primaryMatched?.channelName || fx.broadcasters?.[0],
                            kickoffIso: fx.kickoffIso,
                          })
                        }
                      >
                        {isReminded ? '🔔 Reminder Set' : '🔔 Remind Me'}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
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
              {effectiveSearch
                ? `CHANNELS SHOWING “${effectiveSearch.toUpperCase()}”`
                : profile.topLeagues.length > 0
                  ? `PERSONALIZED FOR ${profile.topLeagues.slice(0, 2).join(' & ').toUpperCase()}`
                  : 'VERIFIED LIVE SPORTS STREAMS (VIU PRIORITY)'}
            </div>
            <h2 class="section-title">
              {effectiveSearch ? `Channels Showing ${effectiveSearch} (${filteredLiveChannels.length})` : `Live Sports Networks (${filteredLiveChannels.length})`}
            </h2>
          </div>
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

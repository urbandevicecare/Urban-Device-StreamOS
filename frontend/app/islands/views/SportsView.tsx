import { useState } from 'hono/jsx'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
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
import { dedupeSameChannelVariants, findMatchingChannelsForQuery, isDedicatedSportsChannel, normalizeTeamKey, prioritizeViuChannels } from '../../data/sportsSearch'
import { dedupeChannelsByFamily, isNonEnglishBroadcastChannel } from '../../data/mediaSeparation'
import SpotlightDots from '../SpotlightDots'
import type { PlayerLaunchPayload } from './LiveTvView'
import MatchPosterCard from './MatchPosterCard'
import { ScrollableRow } from './ScrollableRow'
import { buildLiveTvDiscoveryShelves } from '../../data/shelfBuilder'
import { formatLocalClockTime, formatLocalScheduleLabel } from '../../data/homeSpotlight'

type SportsTabKey = 'all' | 'myteams' | 'epl' | 'ucl' | 'europa' | 'laliga' | 'seriea' | 'bundesliga'

const SPORTS_TABS: Array<{ key: SportsTabKey; label: string }> = [
  { key: 'all', label: 'All Football' },
  { key: 'myteams', label: '★ My Teams' },
  { key: 'epl', label: 'Premier League' },
  { key: 'ucl', label: 'Champions League' },
  { key: 'europa', label: 'Europa League' },
  { key: 'laliga', label: 'La Liga' },
  { key: 'seriea', label: 'Serie A' },
  { key: 'bundesliga', label: 'Bundesliga' },
]

function matchesCompetitionTab(
  tab: SportsTabKey,
  competition: string,
  title: string,
  favoriteKeys: ReadonlySet<string>,
  homeTeam = '',
  awayTeam = '',
): boolean {
  if (tab === 'all') return true
  if (tab === 'myteams') {
    if (favoriteKeys.size === 0) return true
    const hk = normalizeTeamKey(homeTeam)
    const ak = normalizeTeamKey(awayTeam)
    if ((hk && favoriteKeys.has(hk)) || (ak && favoriteKeys.has(ak))) return true
    const titleKey = normalizeTeamKey(title)
    for (const fk of favoriteKeys) {
      if (fk && titleKey.includes(fk)) return true
    }
    return false
  }
  const hay = `${competition} ${title}`.toLowerCase()
  switch (tab) {
    case 'epl':
      return hay.includes('premier league') || hay.includes('epl')
    case 'ucl':
      return hay.includes('champions league') || hay.includes('ucl')
    case 'europa':
      return hay.includes('europa')
    case 'laliga':
      return hay.includes('la liga') || hay.includes('laliga')
    case 'seriea':
      return hay.includes('serie a')
    case 'bundesliga':
      return hay.includes('bundesliga')
    default:
      return true
  }
}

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
}: SportsViewProps) {
  const isTvEnv = isTvEnvironment()
  const [teamQuery, setTeamQuery] = useState<string>('')
  const [activeTab, setActiveTab] = useState<SportsTabKey>('all')
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  )

  const effectiveSearch = teamQuery.trim()
  const favoriteTeamKeys = new Set(favoriteTeams.map((t) => normalizeTeamKey(t.teamName)))
  const reminderIdSet = new Set(matchReminders.map((r) => r.fixtureId))

  const allLivePlayableChannels = dedupeSameChannelVariants(
    prioritizeViuChannels((liveChannels ?? []).filter((ch) => Boolean(ch.streamUrl))),
  )
  const liveSportsChannels = dedupeChannelsByFamily(
    allLivePlayableChannels.filter((ch) => isDedicatedSportsChannel(ch)),
    [],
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

  const matchesClubOrQuery = (title: string, competition: string, extraText = '', homeTeam = '', awayTeam = '') => {
    if (!matchesCompetitionTab(activeTab, competition, title, favoriteTeamKeys, homeTeam, awayTeam)) {
      return false
    }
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
    matchesClubOrQuery(fx.title, fx.competition, (fx.broadcasters ?? []).join(' '), fx.homeTeam, fx.awayTeam),
  )

  const upcomingScheduleFixtures = (() => {
    const activeIds = new Set(activeFixtures.map((f) => f.id))
    const pool = (upcomingFixtures.length > 0 ? upcomingFixtures : allCombinedFixtures).filter(
      (fx) => !activeIds.has(fx.id) && !fx.isLive && !isExcludedFootballText(`${fx.title} ${fx.competition}`),
    )
    const filtered = pool.filter((fx) =>
      matchesClubOrQuery(
        fx.title,
        fx.competition,
        `${fx.homeTeam} ${fx.awayTeam} ${(fx.broadcasters ?? []).join(' ')}`,
        fx.homeTeam,
        fx.awayTeam,
      ),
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

  const visibleReplays = filteredReplays.slice(0, 24)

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
  const englishSportsChannels = liveSportsChannels.filter(
    (ch) => !isNonEnglishBroadcastChannel({ name: ch.name, category: ch.category, title: ch.nowPlaying }),
  )
  const channelCarousel = useRotatingSpotlight(
    (englishSportsChannels.length > 0 ? englishSportsChannels : liveSportsChannels).slice(0, 6),
    8000,
  )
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
      autoFullscreen: isTvEnv,
    })
  }

  const launchFixture = (fx: MatchFixtureDTO, autoFs = false) => {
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
        autoFullscreen: autoFs && isTvEnv,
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
      autoFullscreen: autoFs && isTvEnv,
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
      autoFullscreen: isTvEnv,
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
            fixtureCarousel.pause()
          }}
          onMouseLeave={() => {
            fixtureCarousel.resume()
          }}
          onFocusCapture={() => fixtureCarousel.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) fixtureCarousel.resume()
          }}
        >
          <div key={`fx-art-${featuredFixture.id}`} class="hero-art spotlight-fade-stage">
            <img
              src={upgradeHeroImageUrl(featuredFixture.coverUrl || '/static/football-poster.jpg')}
              alt={featuredFixture.title}
              decoding="async"
              fetchPriority="high"
              onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, featuredFixture.coverUrl || '/static/football-poster.jpg')}
            />
          </div>
          <div key={`fx-hero-${featuredFixture.id}`} class="hero-content sports-hero-inner spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="sport-status-pill live">● LIVE NOW • {featuredFixture.competition.toUpperCase()}</span>
              {featuredFixture.scoreText && <span class="badge-genre">SCORE {featuredFixture.scoreText}</span>}
            </div>
            <h1 class="hero-title sports-hero-title">{featuredFixture.title}</h1>
            <p class="hero-desc sports-hero-sub">
              {[featuredFixture.competition, featuredFixture.statusText, 'Multiple HD Streams'].filter(Boolean).join(' • ')}
            </p>
            <div class="hero-actions">
              <button type="button" class="btn-primary" onClick={() => launchFixture(featuredFixture, true)}>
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
            channelCarousel.pause()
          }}
          onMouseLeave={() => {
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

      {/* Sleek Single-Row Competition Tabs + Compact Search Bar */}
      <section class="content-section sports-tabs-section">
        <div class="sports-tabs-bar" role="tablist" aria-label="Football competitions">
          <div class="sports-tab-pills">
            {SPORTS_TABS.map((tab) => {
              const showCount = tab.key === 'myteams' && favoriteTeams.length > 0 ? ` (${favoriteTeams.length})` : ''
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.key}
                  class={`filter-btn${activeTab === tab.key ? ' active' : ''}`}
                  onClick={() => setActiveTab(tab.key)}
                >
                  {tab.label}{showCount}
                </button>
              )
            })}
          </div>
          <div class="sports-tabs-right">
            <input
              type="search"
              class="sports-search-input compact"
              aria-label="Search team, match, or channel"
              placeholder="Search team or channel…"
              value={teamQuery}
              onInput={(e) => setTeamQuery((e.target as HTMLInputElement).value)}
            />
            {!isTvEnv && notifPerm === 'default' && (
              <button
                type="button"
                class="btn-secondary compact-btn"
                title="Enable browser kickoff alerts"
                onClick={() => {
                  if (typeof window !== 'undefined' && 'Notification' in window) {
                    void Notification.requestPermission().then((perm) => setNotifPerm(perm))
                  }
                }}
              >
                🔔 Alerts
              </button>
            )}
            {onRefreshReplays && (
              <button
                type="button"
                class="btn-secondary compact-btn"
                disabled={replaysRefreshing}
                onClick={onRefreshReplays}
              >
                {replaysRefreshing ? 'Refreshing…' : '↻ Refresh'}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Live & Starting Soon Football */}
      {filteredFixtures.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">LIVE NOW &amp; KICKOFF WITHIN 15 MIN</div>
              <h2 class="section-title">Live &amp; Kickoff Soon ({filteredFixtures.length})</h2>
            </div>
          </div>

          <ScrollableRow label="Live and Starting Soon Matches">
            {filteredFixtures.slice(0, 16).map((fx, idx) => {
              const matchedCh = fx.matchedChannels?.[0]
              const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
              const localStatus = fx.isLive
                ? fx.statusText
                : formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
              return (
                <MatchPosterCard
                  key={fx.id}
                  title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                  subtitle={`${fx.competition} • ${matchedCh ? matchedCh.channelName : localStatus}`}
                  statusText={localStatus}
                  statusTone={fx.isLive ? 'live' : 'upcoming'}
                  rightBadge={matchedCh ? matchedCh.channelName : fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                  footerText={matchedCh ? `Watch on ${matchedCh.channelName}` : fx.isLive ? 'Watch Live • HD' : `Kickoff ${localClock}`}
                  coverUrl={fx.coverUrl}
                  homeLogo={fx.homeLogo}
                  awayLogo={fx.awayLogo}
                  competitionLogo={fx.competitionLogo}
                  variantClass={fx.isEpl ? 'sport-pl' : fx.isUcl ? 'sport-cl' : ['sport-pl', 'sport-cl', 'sport-nba', 'sport-f1'][idx % 4]}
                  onClick={() => launchFixture(fx, true)}
                />
              )
            })}
          </ScrollableRow>
        </section>
      )}

      {/* Upcoming European Fixtures (Horizontal Carousel) */}
      {upcomingScheduleFixtures.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">NEXT 7 DAYS • BROADCAST CHANNELS &amp; REMINDERS</div>
              <h2 class="section-title">Upcoming Matchweek ({upcomingScheduleFixtures.length})</h2>
            </div>
          </div>

          <ScrollableRow label="Upcoming Matchweek Fixtures">
            {upcomingScheduleFixtures.slice(0, 20).map((fx) => {
              const isReminded = reminderIdSet.has(fx.id)
              const homeFav = favoriteTeamKeys.has(normalizeTeamKey(fx.homeTeam))
              const awayFav = favoriteTeamKeys.has(normalizeTeamKey(fx.awayTeam))
              const primaryMatched = fx.matchedChannels?.[0]
              return (
                <div key={`up-fx-${fx.id}`} class="upcoming-fixture-card">
                  <div class="upcoming-fx-top">
                    <span class={`guide-time-pill${fx.isEpl ? ' epl' : ''}`}>
                      {formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: fx.statusText })}
                    </span>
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
                      fx.matchedChannels.slice(0, 2).map((ch) => (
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
                      (fx.broadcasters ?? []).slice(0, 2).map((b) => (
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
                        {isReminded ? '🔔 Reminded' : '🔔 Remind'}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </ScrollableRow>
        </section>
      )}

      {/* Full Match Replays (Horizontal Carousel) */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">RECENT MATCHES • MULTI-SERVER</div>
            <h2 class="section-title">Full Match Replays ({filteredReplays.length})</h2>
          </div>
        </div>

        <ScrollableRow label="Full Match Replays">
          {visibleReplays.length === 0 ? (
            <div class="admin-user-sub">
              {matchReplays.length === 0
                ? 'Loading recent football match replays…'
                : 'No match replays match the selected competition or search.'}
            </div>
          ) : (
            visibleReplays.map((replay, idx) => (
              <MatchPosterCard
                key={replay.id}
                title={replay.title}
                subtitle={`${replay.league} • ${replay.dateLabel}`}
                statusText={formatReplayAgeBadge(replay.daysAgo, replay.dateLabel)}
                statusTone={replay.daysAgo <= 1 ? 'live' : 'ended'}
                rightBadge={replay.languages.slice(0, 2).map((l) => l.toUpperCase()).join(' · ') || 'HD'}
                footerText={`${replay.mirrors.length} ${replay.mirrors.length === 1 ? 'Server' : 'Servers'}`}
                coverUrl={replay.coverUrl}
                homeLogo={replay.homeLogo}
                awayLogo={replay.awayLogo}
                competitionLogo={replay.competitionLogo}
                variantClass={['sport-cl', 'sport-pl', 'sport-nba', 'sport-f1'][idx % 4]}
                onClick={() => launchReplay(replay)}
              />
            ))
          )}
        </ScrollableRow>
      </section>

      {/* Match Highlights & Extended Highlights (Horizontal Carousel) */}
      {matchHighlights.length > 0 && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">EPL &amp; CHAMPIONS LEAGUE HIGHLIGHTS</div>
              <h2 class="section-title">Match Highlights &amp; Extended ({filteredHighlights.length})</h2>
            </div>
          </div>

          <ScrollableRow label="Match Highlights and Extended">
            {filteredHighlights.slice(0, 18).map((hl, idx) => (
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
                onClick={() => launchHighlight(hl)}
              />
            ))}
          </ScrollableRow>
        </section>
      )}

      {/* PPV & Live Events */}
      {(() => {
        const safeChannels = liveChannels ?? []
        const sportDiscovery = buildLiveTvDiscoveryShelves({
          channels: safeChannels,
          epgRows: liveEpgRows,
          popularUpcoming: [],
          maxPerRow: 20,
        })
        return (
          <>
            {sportDiscovery.liveSportsOnNow.length > 0 && (
              <section class="content-section">
                <div class="section-header">
                  <div>
                    <div class="eyebrow-tag">AIRING RIGHT NOW</div>
                    <h2 class="section-title">Live Sports Broadcasts ({sportDiscovery.liveSportsOnNow.length})</h2>
                  </div>
                </div>
                <ScrollableRow label="Live Sports Broadcasts">
                  {sportDiscovery.liveSportsOnNow.map((card, idx) => {
                    const ch = safeChannels.find((c) => c.id === card.channelId)
                    return (
                      <MatchPosterCard
                        key={card.id}
                        title={card.title}
                        subtitle={`${card.channelName} • ${card.description}`}
                        statusText={card.badge}
                        statusTone="live"
                        rightBadge={card.category.slice(0, 10).toUpperCase()}
                        coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                        fallbackCoverUrl="/static/football-poster.jpg"
                        channelLogo={card.channelLogo || ch?.logoUrl}
                        programCategory={card.category || 'Sports'}
                        variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                        onClick={() => {
                          if (ch) launchChannel(ch)
                        }}
                      />
                    )
                  })}
                </ScrollableRow>
              </section>
            )}

            {sportDiscovery.upcomingSports24h.length > 0 && (
              <section class="content-section">
                <div class="section-header">
                  <div>
                    <div class="eyebrow-tag">NEXT 24 HOURS</div>
                    <h2 class="section-title">Starting Soon &amp; Today&apos;s Sports ({sportDiscovery.upcomingSports24h.length})</h2>
                  </div>
                </div>
                <ScrollableRow label="Starting Soon and Today's Sports">
                  {sportDiscovery.upcomingSports24h.map((card, idx) => {
                    const ch = safeChannels.find((c) => c.id === card.channelId)
                    return (
                      <MatchPosterCard
                        key={card.id}
                        title={card.title}
                        subtitle={`${card.channelName} • ${card.description}`}
                        statusText={card.badge}
                        statusTone="upcoming"
                        rightBadge={card.category.slice(0, 10).toUpperCase()}
                        coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                        fallbackCoverUrl="/static/football-poster.jpg"
                        channelLogo={card.channelLogo || ch?.logoUrl}
                        programCategory={card.category || 'Sports'}
                        variantClass={['sport-cl', 'sport-nba', 'sport-pl', 'sport-f1'][idx % 4]}
                        onClick={() => {
                          if (ch) launchChannel(ch)
                        }}
                      />
                    )
                  })}
                </ScrollableRow>
              </section>
            )}

            {sportDiscovery.ppvChannels.length > 0 && (
              <section class="content-section">
                <div class="section-header">
                  <div>
                    <div class="eyebrow-tag">PPV • UFC • BOXING • F1 • TENNIS</div>
                    <h2 class="section-title">PPV &amp; Live Events ({sportDiscovery.ppvChannels.length})</h2>
                  </div>
                </div>
                <ScrollableRow label="PPV and Live Events">
                  {sportDiscovery.ppvChannels.map((ch, idx) => (
                    <MatchPosterCard
                      key={`sp-ppv-${ch.id}`}
                      title={ch.nowPlaying || ch.name}
                      subtitle={ch.name}
                      statusText={ch.nowPlaying ? '● LIVE' : 'EVENT'}
                      statusTone={ch.nowPlaying ? 'live' : 'upcoming'}
                      rightBadge="PPV"
                      coverUrl={ch.nowIcon && ch.nowIcon !== ch.logoUrl ? ch.nowIcon : ''}
                      fallbackCoverUrl="/static/football-poster.jpg"
                      channelLogo={ch.logoUrl}
                      programCategory="Sports"
                      variantClass={['sport-cl', 'sport-f1', 'sport-pl', 'sport-nba'][idx % 4]}
                      onClick={() => launchChannel(ch)}
                    />
                  ))}
                </ScrollableRow>
              </section>
            )}
          </>
        )
      })()}

      {/* Live Sports Channels (Horizontal Carousel) */}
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
              {effectiveSearch ? `Channels Showing ${effectiveSearch} (${filteredLiveChannels.length})` : `Live Sports Channels (${filteredLiveChannels.length})`}
            </h2>
          </div>
        </div>

        <ScrollableRow label="Live Sports Channels">
          {filteredLiveChannels.length === 0 ? (
            <div class="admin-user-sub">No verified online Sports channels match this filter right now.</div>
          ) : (
            filteredLiveChannels.slice(0, 24).map((ch, idx) => (
              <MatchPosterCard
                key={ch.id}
                title={ch.nowPlaying || ch.name}
                subtitle={ch.name}
                statusText="● LIVE"
                statusTone="live"
                rightBadge={`CH ${ch.number ?? 101 + idx}`}
                footerText={ch.nextUp ? `Next: ${ch.nextUp}` : undefined}
                coverUrl={ch.nowIcon && ch.nowIcon !== ch.logoUrl ? ch.nowIcon : ''}
                fallbackCoverUrl="/static/football-poster.jpg"
                channelLogo={ch.logoUrl}
                programCategory="Sports"
                variantClass={['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                onClick={() => launchChannel(ch)}
              />
            ))
          )}
        </ScrollableRow>
      </section>
    </div>
  )
}

import { useEffect, useRef, useState } from 'hono/jsx'
import { isFixtureLiveOrStartingSoon, type EpgRowDTO, type LiveChannelDTO, type MatchFixtureDTO } from '../../data/apiClient'
import type { ChannelItem, SportGame, TvGuideProgram } from '../../data/catalog'
import { computeTimelineSlotGeometry, formatIsoTime, formatSlotTime } from '../../data/epg'
import type { TasteProfile } from '../../data/personalization'
import { rankChannelsByPopularityAndTaste, rankProgramsByTaste } from '../../data/personalization'
import { isTvEnvironment, tvScrollBehavior } from '../../data/tvEnv'
import { hideIfFallbackImage, sanitizeImageUrl } from '../../data/imageUrl'
import FilterSelect from '../FilterSelect'
import MatchPosterCard from './MatchPosterCard'

export interface PlayerLaunchPayload {
  title: string
  subtitle: string
  backdrop: string
  progress: number
  timeText: string
  channelId?: string
  league?: string
  mediaItemId?: string
  streamUrl?: string
  sourceType?: 'iframe' | 'hls' | 'direct_url' | 'video'
  mirrors?: string[]
  mirrorLabels?: string[]
  sportsReplayMirrors?: Array<{ label: string; url: string; embedUrl: string }>
  sportsHighlightVideoId?: string
  sportsHighlightFallbackUrl?: string
}

interface LiveTvViewProps {
  allChannels: ChannelItem[]
  liveChannels?: LiveChannelDTO[]
  liveEpgRows?: EpgRowDTO[]
  matchFixtures?: MatchFixtureDTO[]
  guidePrograms: TvGuideProgram[]
  liveAndUpcomingSports: SportGame[]
  recentReplays: SportGame[]
  profile: TasteProfile
  onPlay: (payload: PlayerLaunchPayload) => void
  onManageChannels: () => void
  onHoverAmbient: (color: string) => void
}

const CHANNEL_BATCH_SIZE = 30

export default function LiveTvView({
  liveChannels = [],
  liveEpgRows = [],
  matchFixtures = [],
  profile,
  onPlay,
  onManageChannels,
  onHoverAmbient,
}: LiveTvViewProps) {
  const activeFixtures = matchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx))
  const isTvEnv = isTvEnvironment()
  const initialChannelBatch = isTvEnv ? 18 : CHANNEL_BATCH_SIZE
  const [guideFilter, setGuideFilter] = useState<'all' | 'now' | 'Sports' | 'News' | 'Movies' | 'Entertainment'>('all')
  const [channelCategory, setChannelCategory] = useState<string>('All')
  const [visibleCount, setVisibleCount] = useState<number>(initialChannelBatch)
  const [showAllEpg, setShowAllEpg] = useState<boolean>(false)
  const [flipLeftKey, setFlipLeftKey] = useState<string | null>(null)
  const FIXED_CYCLES = isTvEnv ? 1 : 2
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const horizTrackRef = useRef<HTMLDivElement | null>(null)
  const horizSentinelRef = useRef<HTMLDivElement | null>(null)
  const replayTrackRef = useRef<HTMLDivElement | null>(null)
  const replaySentinelRef = useRef<HTMLDivElement | null>(null)
  const chWallRef = useRef<HTMLDivElement | null>(null)
  const timelineScrollRef = useRef<HTMLDivElement | null>(null)

  const PX_PER_MIN = 6 // 180px per 30 mins -> spacious & readable
  const TOTAL_MINS = 360 // Next 6 hours
  const baseTime = new Date()
  baseTime.setMinutes(baseTime.getMinutes() < 30 ? 0 : 30, 0, 0)
  const windowStartMs = baseTime.getTime()
  const nowNeedlePx = Math.max(
    0,
    Math.min(TOTAL_MINS * PX_PER_MIN, ((Date.now() - windowStartMs) / 60000) * PX_PER_MIN),
  )
  const timeTicks = Array.from({ length: TOTAL_MINS / 30 }, (_, i) => i * 30)
  const effectiveChannels: LiveChannelDTO[] = liveChannels

  const epgRows = liveEpgRows.filter((row) => {
    const slots = row.slots ?? []
    if (guideFilter === 'all') return true
    if (guideFilter === 'now') return slots.some((s) => s.isLiveNow)
    const chCat = (row.channel?.category ?? '').toLowerCase()
    if (chCat === guideFilter.toLowerCase()) return true
    return slots.some((s) => (s.category ?? '').toLowerCase().includes(guideFilter.toLowerCase()))
  })

  const scrollTimeline = (dir: -1 | 1) => {
    const el = timelineScrollRef.current
    if (!el) return
    el.scrollBy({ left: dir * 360, behavior: tvScrollBehavior() })
  }

  const liveGuideFromEpg: Array<TvGuideProgram & { startLabel?: string; endLabel?: string }> = liveEpgRows.flatMap((row) =>
    (row.slots ?? []).slice(0, 2).map((slot) => {
      const startLbl = formatIsoTime(slot.startTime)
      const endLbl = formatIsoTime(slot.endTime)
      const isNow = Boolean(slot.isLiveNow)
      return {
        id: slot.id,
        channelId: row.channel.id,
        channelName: row.channel.name,
        channelLogoText: row.channel.logoText,
        channelLogoClass: row.channel.logoClass,
        title: slot.title,
        timeSlot: isNow ? 'ON NOW' : startLbl || formatSlotTime(baseTime, slot.startOffsetMins),
        category: (slot.category === 'Movie' || slot.category === 'Series' || slot.category === 'Anime' || slot.category === 'Documentary'
          ? slot.category
          : 'Live Event') as TvGuideProgram['category'],
        description: slot.description || `${row.channel.name} • Live broadcast`,
        isLiveNow: isNow,
        ambient: slot.ambient,
        backdrop: slot.backdrop || row.channel.logoUrl || '',
        startLabel: startLbl,
        endLabel: endLbl,
      }
    }),
  )

  const orderedPrograms = rankProgramsByTaste(liveGuideFromEpg, profile)
    .filter((p) => {
      if (guideFilter === 'all') return true
      if (guideFilter === 'now') return Boolean(p.isLiveNow)
      return p.category.toLowerCase().includes(guideFilter.toLowerCase()) ||
        p.channelName.toLowerCase().includes(guideFilter.toLowerCase())
    })
    .slice(0, isTvEnv ? 16 : 60)

  const orderedChannels = rankChannelsByPopularityAndTaste(effectiveChannels, profile).filter(
    (ch) => channelCategory === 'All' || ch.category === channelCategory,
  ) as LiveChannelDTO[]

  const visibleEpgRows = isTvEnv && !showAllEpg ? epgRows.slice(0, 12) : epgRows
  const visibleChannels = orderedChannels.slice(0, visibleCount)
  const hasMoreChannels = visibleCount < orderedChannels.length

  useEffect(() => {
    setVisibleCount(initialChannelBatch)
  }, [channelCategory, initialChannelBatch])

  useEffect(() => {
    const sentinel = sentinelRef.current
    const chRoot = chWallRef.current
    if (FIXED_CYCLES <= 1 || !sentinel || !chRoot || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          if (hasMoreChannels) {
            setVisibleCount((prev) => Math.min(prev + 12, orderedChannels.length))
          } else if (chRoot.scrollWidth > chRoot.clientWidth * 1.2) {
            chRoot.scrollLeft = Math.max(0, chRoot.scrollLeft - chRoot.scrollWidth / FIXED_CYCLES)
          }
        }
      },
      { root: chRoot, rootMargin: '0px 180px 0px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [FIXED_CYCLES, hasMoreChannels, orderedChannels.length])

  const updateFlipDirection = (key: string, el: HTMLElement) => {
    if (isTvEnv) return
    const wall = chWallRef.current
    if (!wall) return
    const tileRect = el.getBoundingClientRect()
    const wallRect = wall.getBoundingClientRect()
    const rightBound = Math.min(wallRect.right, window.innerWidth)
    const spaceRight = rightBound - tileRect.right
    const spaceLeft = tileRect.left - Math.max(wallRect.left, 0)
    setFlipLeftKey(spaceRight < 275 && spaceLeft >= 220 ? key : null)
  }

  const openStation = (channelId: string, channelName: string, programTitle?: string, backdrop?: string) => {
    const matched = effectiveChannels.find((c) => c.id === channelId)
    const chMirrors = matched?.mirrors?.map((m) => m.streamUrl).filter(Boolean)
    const chLabels = matched?.mirrors?.map((m) => m.label).filter(Boolean)
    onPlay({
      title: channelName,
      subtitle: programTitle || matched?.nowPlaying || 'Live Broadcast',
      backdrop: backdrop || matched?.nowIcon || matched?.logoUrl || '',
      progress: matched?.nowProgressPct ?? 100,
      timeText: 'LIVE',
      channelId,
      streamUrl: matched?.streamUrl,
      sourceType: matched?.sourceType ?? (matched?.streamUrl ? 'hls' : undefined),
      mirrors: chMirrors && chMirrors.length > 0 ? chMirrors : undefined,
      mirrorLabels: chLabels && chLabels.length > 0 ? chLabels : undefined,
    })
  }

  const liveSportsList = effectiveChannels.filter((c) => (c.category ?? '').toLowerCase() === 'sports')
  const primarySportsCards = liveSportsList.slice(0, 4)
  const secondarySportsCards = liveSportsList.slice(4, 18)

  const categories = ['All', 'Sports', 'News', 'Anime', 'Movies', 'Entertainment', 'Documentary']

  useEffect(() => {
    const hSentinel = horizSentinelRef.current
    const hRoot = horizTrackRef.current
    if (FIXED_CYCLES <= 1 || !hSentinel || !hRoot || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && hRoot.scrollWidth > hRoot.clientWidth * 1.2) {
          hRoot.scrollLeft = Math.max(0, hRoot.scrollLeft - hRoot.scrollWidth / FIXED_CYCLES)
        }
      },
      { root: hRoot, rootMargin: '0px 180px 0px 0px' },
    )
    observer.observe(hSentinel)
    return () => observer.disconnect()
  }, [FIXED_CYCLES, primarySportsCards.length, orderedPrograms.length])

  useEffect(() => {
    const rSentinel = replaySentinelRef.current
    const rRoot = replayTrackRef.current
    if (FIXED_CYCLES <= 1 || !rSentinel || !rRoot || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && rRoot.scrollWidth > rRoot.clientWidth * 1.2) {
          rRoot.scrollLeft = Math.max(0, rRoot.scrollLeft - rRoot.scrollWidth / FIXED_CYCLES)
        }
      },
      { root: rRoot, rootMargin: '0px 180px 0px 0px' },
    )
    observer.observe(rSentinel)
    return () => observer.disconnect()
  }, [FIXED_CYCLES, secondarySportsCards.length])

  return (
    <div class="page-stack">
      {/* 1. Real XMLTV Live TV Timeline Guide */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              LIVE XMLTV GUIDE • {liveEpgRows.length} ACTIVE SCHEDULES
              {profile.topGenres.length > 0 ? ` • FOR YOU: ${profile.topGenres[0].toUpperCase()}` : ''}
            </div>
            <h1 class="page-heading">Live TV Guide &amp; Schedule</h1>
          </div>
          <div class="section-header-right">
            <FilterSelect
              label="Filter Live Guide"
              value={guideFilter}
              options={[
                { value: 'all', label: 'All Schedules' },
                { value: 'now', label: 'On Now' },
                { value: 'Sports', label: 'Sports' },
                { value: 'News', label: 'News' },
                { value: 'Movies', label: 'Movies' },
                { value: 'Entertainment', label: 'Entertainment' },
              ]}
              onChange={(val) => setGuideFilter(val as typeof guideFilter)}
            />
            <button type="button" class="btn-secondary compact-btn" onClick={onManageChannels}>
              + Pin Stations
            </button>
          </div>
        </div>

        <div class="epg-shell">
          <div class="epg-toolbar">
            <div class="epg-toolbar-left">
              <span class="guide-time-pill live">● LIVE TIMELINE</span>
              <span class="epg-toolbar-sub">Real broadcast schedule (next 6 hours) • Click any channel or show to watch</span>
            </div>
            <div class="epg-scroll-controls">
              <button type="button" class="genre-cycle-btn" aria-label="Scroll timeline earlier" onClick={() => scrollTimeline(-1)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <button type="button" class="genre-cycle-btn" aria-label="Scroll timeline later" onClick={() => scrollTimeline(1)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            </div>
          </div>

          {epgRows.length === 0 ? (
            <div class="cinema-epg-empty">
              {liveChannels.length === 0
                ? 'Loading verified Live TV channels…'
                : 'No published EPG guide entries match this filter right now. Select any station below to stream live.'}
            </div>
          ) : (
            <div class="epg-grid-wrap">
              {/* Sticky Left Vertical Axis: TV Channels */}
              <div class="epg-channels-col">
                <div class="epg-corner-cell">Channels</div>
                {visibleEpgRows.map(({ channel }) => (
                  <button
                    key={channel.id}
                    type="button"
                    tabIndex={0}
                    class="epg-channel-cell interactive-card"
                    onClick={() => openStation(channel.id, channel.name, channel.nowPlaying, channel.nowIcon || channel.logoUrl)}
                  >
                    <span class={`live-dot ${channel.dot === 'red' ? 'red' : ''}`} />
                    <div class="epg-ch-meta">
                      <span class="epg-ch-name">{channel.name}</span>
                      <span class="epg-ch-num">{channel.category || 'Live'}</span>
                    </div>
                  </button>
                ))}
              </div>

              {/* Horizontally Scrollable Exact-Minute Time & Program Tracks */}
              <div ref={timelineScrollRef} class="epg-timeline-scroll">
                <div class="epg-timeline-canvas" style={`width: ${TOTAL_MINS * PX_PER_MIN}px`}>
                  <div class="epg-time-header">
                    {timeTicks.map((mins) => (
                      <div key={mins} class="epg-time-tick" style={`width: ${30 * PX_PER_MIN}px`}>
                        <span>{mins === 0 ? `NOW • ${formatSlotTime(baseTime, 0)}` : formatSlotTime(baseTime, mins)}</span>
                      </div>
                    ))}
                  </div>

                  {visibleEpgRows.map(({ channel, slots }) => (
                    <div key={channel.id} class="epg-track-row">
                      <div class="epg-now-needle" style={`left: ${nowNeedlePx}px`} aria-hidden="true" />
                      {(slots ?? []).map((slot) => {
                        const geom = computeTimelineSlotGeometry(
                          slot.startTime,
                          slot.endTime,
                          slot.startOffsetMins,
                          slot.durationMins,
                          windowStartMs,
                          TOTAL_MINS,
                          PX_PER_MIN,
                        )
                        if (!geom) return null
                        const matchesTaste =
                          profile.preferredOrigin === 'anime' && slot.category === 'Anime'
                        return (
                          <button
                            key={slot.id}
                            type="button"
                            tabIndex={0}
                            class={`epg-program-block interactive-card${geom.isLiveNow ? ' is-now' : ''}`}
                            style={`left: ${geom.leftPx}px; width: ${geom.widthPx}px`}
                            title={slot.description || slot.title}
                            onMouseEnter={() => onHoverAmbient(slot.ambient)}
                            onMouseLeave={() => onHoverAmbient('')}
                            onFocus={() => onHoverAmbient(slot.ambient)}
                            onClick={() => openStation(channel.id, channel.name, slot.title, slot.backdrop)}
                          >
                            <div class="epg-prog-top">
                              <span class="epg-prog-time">
                                {geom.isLiveNow
                                  ? `● ON NOW • ${geom.startLabel}–${geom.endLabel}`
                                  : `${geom.startLabel}–${geom.endLabel}`}
                              </span>
                              {matchesTaste ? (
                                <span class="taste-tag">FOR YOU</span>
                              ) : (
                                <span class="epg-prog-cat">{slot.category}</span>
                              )}
                            </div>
                            <div class="epg-prog-title">{slot.title}</div>
                            {geom.isLiveNow && (
                              <div class="epg-prog-progress" aria-hidden="true">
                                <span style={`width: ${geom.progressPct}%`} />
                              </div>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          {isTvEnv && epgRows.length > visibleEpgRows.length && (
            <div class="grid-load-more-wrap">
              <button type="button" class="btn-secondary" onClick={() => setShowAllEpg(true)}>
                Show All Guide Channels ({epgRows.length - visibleEpgRows.length} more)
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 2. Merged Row: Live & Upcoming Football (<=30m) + Live Sports Networks + Currently Showing Programs */}
      {(activeFixtures.length > 0 || primarySportsCards.length > 0 || orderedPrograms.length > 0) && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">ON NOW • LIVE MATCHES &amp; ACTIVE BROADCASTS</div>
              <h2 class="section-title">Live &amp; Upcoming Today</h2>
            </div>
          </div>
          <div class="row-carousel">
            <div ref={horizTrackRef} class="row-track">
              {activeFixtures.map((fx, idx) => (
                <MatchPosterCard
                  key={`fx-livetv-${fx.id}`}
                  wide={false}
                  title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                  subtitle={`${fx.competition} • ${fx.dateLabel}`}
                  statusText={fx.statusText}
                  statusTone={fx.isLive ? 'live' : 'upcoming'}
                  rightBadge={fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : fx.timeLabel}
                  footerText={fx.isLive ? 'Stream Live Now • HD' : `Kickoff ${fx.timeLabel}`}
                  coverUrl={fx.coverUrl}
                  homeLogo={fx.homeLogo}
                  awayLogo={fx.awayLogo}
                  competitionLogo={fx.competitionLogo}
                  variantClass={fx.isEpl ? 'sport-pl' : fx.isUcl ? 'sport-cl' : ['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}
                  onHover={() => onHoverAmbient(fx.isEpl ? 'rgba(65, 22, 130, 0.36)' : 'rgba(16, 135, 92, 0.32)')}
                  onLeave={() => onHoverAmbient('')}
                  onClick={() =>
                    onPlay({
                      title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
                      subtitle: `${fx.competition} • ${fx.statusText}`,
                      backdrop: fx.coverUrl || fx.homeLogo || fx.competitionLogo || '',
                      progress: 0,
                      timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
                      league: fx.competition,
                      sportsReplayMirrors: (fx.mirrors ?? []).map((m) => ({
                        label: m.label,
                        url: m.url,
                        embedUrl: m.embedUrl,
                      })),
                    })
                  }
                />
              ))}
              {Array.from({ length: FIXED_CYCLES }, (_, cycleIdx) => cycleIdx).flatMap((cycleIdx) => [
                ...primarySportsCards.map((ch, idx) => (
                    <button
                      key={`sport-live-${cycleIdx}-${ch.id}`}
                      type="button"
                      tabIndex={0}
                      class={`sport-card live-merged-card interactive-card ${['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}`}
                      onMouseEnter={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                      onMouseLeave={() => onHoverAmbient('')}
                      onFocus={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                      onClick={() => openStation(ch.id, ch.name, ch.nowPlaying, ch.nowIcon || ch.logoUrl)}
                    >
                      <div class="sport-card-top-row">
                        <span class="sport-status-pill live">● LIVE</span>
                        <span class="sport-score-chip">CH {ch.number ?? 101}</span>
                      </div>
                      <div class="sport-title">{ch.name}</div>
                      <div class="sport-sub">{ch.nowPlaying || 'Live Sports Broadcast'}</div>
                    </button>
                )),
                ...orderedPrograms.map((prog) => (
                    <button
                      key={`prog-${cycleIdx}-${prog.id}`}
                      type="button"
                      tabIndex={0}
                      class="guide-card live-merged-guide interactive-card"
                      onMouseEnter={() => onHoverAmbient(prog.ambient)}
                      onMouseLeave={() => onHoverAmbient('')}
                      onFocus={() => onHoverAmbient(prog.ambient)}
                      onClick={() => openStation(prog.channelId, prog.channelName, prog.title, prog.backdrop)}
                    >
                      <div class={`guide-card-bg${prog.backdrop ? '' : ' no-art'}`}>
                        {prog.backdrop && (
                          <img
                            src={sanitizeImageUrl(prog.backdrop)}
                            alt={prog.title}
                            loading="lazy"
                            decoding="async"
                            onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                            onError={(e: Event) => {
                              ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                            }}
                          />
                        )}
                        <div class="guide-card-scrim" />
                      </div>
                      <div class="guide-card-body">
                        <div class="guide-card-top">
                          <span class={`guide-time-pill${prog.isLiveNow ? ' live' : ''}`}>
                            {prog.isLiveNow ? '● ON NOW' : prog.timeSlot}
                          </span>
                          <span class="guide-cat-pill">{prog.category}</span>
                        </div>
                        <div class="guide-card-bottom">
                          <div class="guide-station-row">
                            <span class={`ch-logo mini-logo ${prog.channelLogoClass}`}>{prog.channelLogoText}</span>
                            <span class="guide-station-name">{prog.channelName}</span>
                          </div>
                          <div class="guide-program-title">{prog.title}</div>
                        </div>
                      </div>
                    </button>
                )),
              ])}
              <div ref={horizSentinelRef} class="horiz-sentinel" aria-hidden="true" />
            </div>
          </div>
        </section>
      )}

      {/* 3. More Verified Live Sports Streams */}
      {secondarySportsCards.length > 0 && (
        <section class="content-section replay-compact-section">
          <div class="row-carousel">
            <div ref={replayTrackRef} class="row-track">
              {Array.from({ length: FIXED_CYCLES }, (_, cycleIdx) =>
                secondarySportsCards.map((ch, idx) => (
                  <button
                    key={`sport-sec-${cycleIdx}-${ch.id}`}
                    type="button"
                    tabIndex={0}
                    class={`sport-card replay-compact-card interactive-card ${['sport-cl', 'sport-f1', 'sport-nba', 'sport-pl'][idx % 4]}`}
                    onMouseEnter={() => onHoverAmbient('rgba(32, 74, 178, 0.28)')}
                    onMouseLeave={() => onHoverAmbient('')}
                    onFocus={() => onHoverAmbient('rgba(32, 74, 178, 0.28)')}
                    onClick={() => openStation(ch.id, ch.name, ch.nowPlaying, ch.nowIcon || ch.logoUrl)}
                  >
                    <div class="sport-card-top-row">
                      <span class="sport-status-pill live">LIVE SPORTS</span>
                      <span class="sport-score-chip">CH {ch.number ?? 105}</span>
                    </div>
                    <div class="replay-compact-title">{ch.name}</div>
                    <div class="replay-compact-sub">{ch.nowPlaying || ch.nextUp || 'Live Broadcast'}</div>
                  </button>
                )),
              )}
              <div ref={replaySentinelRef} class="horiz-sentinel" aria-hidden="true" />
            </div>
          </div>
        </section>
      )}

      {/* 4. 3-Row Infinite Horizontal Wall of All Verified Channels */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">ALL STATIONS • POPULAR FIRST ({orderedChannels.length} ONLINE)</div>
            <h2 class="section-title">Channel Directory</h2>
          </div>
          <FilterSelect
            label="Filter Channels"
            value={channelCategory}
            options={categories.map((cat) => ({ value: cat, label: cat === 'All' ? 'All Categories' : cat }))}
            onChange={setChannelCategory}
          />
        </div>

        <div class="row-carousel">
          {isTvEnv ? (
            <>
              <div class="channels-row">
                {visibleChannels.map((ch) => (
                  <button
                    key={`ch-tv-${ch.id}`}
                    type="button"
                    tabIndex={0}
                    class="channel-tile"
                    onClick={() => openStation(ch.id, ch.name, ch.nowPlaying, ch.nowIcon || ch.logoUrl)}
                  >
                    <div class="channel-box">
                      <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                      {ch.logoUrl ? (
                        <img
                          src={sanitizeImageUrl(ch.logoUrl)}
                          alt={ch.name}
                          class="ch-logo-img"
                          loading="lazy"
                          decoding="async"
                          onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                          onError={(e: Event) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      ) : (
                        <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                      )}
                    </div>
                    <div class="ch-name">{ch.name}</div>
                  </button>
                ))}
              </div>
              {hasMoreChannels && (
                <div class="grid-load-more-wrap">
                  <button type="button" class="btn-secondary" onClick={() => setVisibleCount((c) => c + 18)}>
                    Load More Channels ({orderedChannels.length - visibleChannels.length} remaining)
                  </button>
                </div>
              )}
            </>
          ) : (
            <div ref={chWallRef} class="channel-wall-track">
            {Array.from({ length: FIXED_CYCLES }, (_, cycleIdx) =>
              visibleChannels.map((ch) => {
                const tileKey = `ch-${cycleIdx}-${ch.id}`
                const isFlipped = flipLeftKey === tileKey
                return (
                  <div
                    key={tileKey}
                    class={`channel-tile-slot${isFlipped ? ' flip-left' : ''}`}
                    onMouseEnter={(e) => updateFlipDirection(tileKey, e.currentTarget as HTMLElement)}
                    onMouseLeave={() => setFlipLeftKey((curr) => (curr === tileKey ? null : curr))}
                  >
                    <button
                      type="button"
                      tabIndex={0}
                      class="channel-tile-expandable interactive-card"
                      onFocus={(e) => updateFlipDirection(tileKey, (e.currentTarget as HTMLElement).parentElement ?? (e.currentTarget as HTMLElement))}
                      onBlur={() => setFlipLeftKey((curr) => (curr === tileKey ? null : curr))}
                      onClick={() => openStation(ch.id, ch.name, ch.nowPlaying, ch.nowIcon || ch.logoUrl)}
                    >
                      <div class="channel-tile-face">
                        <div class="channel-box">
                          <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                          {ch.logoUrl ? (
                            <img
                              src={sanitizeImageUrl(ch.logoUrl)}
                              alt={ch.name}
                              class="ch-logo-img"
                              loading="lazy"
                              decoding="async"
                              onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                              onError={(e: Event) => {
                                ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                              }}
                            />
                          ) : (
                            <div class={`ch-logo ${ch.logoClass}`}>{ch.logoText}</div>
                          )}
                        </div>
                      </div>
                      <div class="channel-expand-drawer">
                        <div class="channel-expand-top">
                          <span class="channel-expand-title">{ch.name}</span>
                          {ch.number && <span class="channel-expand-num">CH {ch.number}</span>}
                        </div>
                        <div class="channel-expand-now">
                          {ch.nowPlaying ? `Now: ${ch.nowPlaying}` : 'Live Broadcast'}
                        </div>
                        {ch.nextUp && <div class="channel-expand-next">Next: {ch.nextUp}</div>}
                        <div class="channel-expand-meta">
                          {ch.popular && <span class="popular-tag">POPULAR</span>}
                          {profile.topChannels.includes(ch.id) && <span class="taste-tag">FREQUENT</span>}
                          {ch.category && <span class="channel-cat-badge">{ch.category}</span>}
                        </div>
                      </div>
                    </button>
                  </div>
                )
              }),
            )}
            <div ref={sentinelRef} class="horiz-sentinel" aria-hidden="true" />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

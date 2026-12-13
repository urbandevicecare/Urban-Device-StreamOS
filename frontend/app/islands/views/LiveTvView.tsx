import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
import { isFixtureLiveOrStartingSoon, type EpgRowDTO, type LiveChannelDTO, type MatchFixtureDTO } from '../../data/apiClient'
import type { ChannelItem, SportGame, TvGuideProgram } from '../../data/catalog'
import { computeTimelineSlotGeometry, formatIsoTime, formatSlotTime } from '../../data/epg'
import { formatLiveTimeWindowLabel, formatMinutesLeftLabel, resolveLiveBackdropArt } from '../../data/playerMeta'
import type { TasteProfile } from '../../data/personalization'
import { rankChannelsByPopularityAndTaste, rankProgramsByTaste } from '../../data/personalization'
import { isFocusLeavingSpotlight, useRotatingSpotlight } from '../../data/spotlightCarousel'
import { isTvEnvironment, tvScrollBehavior } from '../../data/tvEnv'
import { hideIfFallbackImage, sanitizeImageUrl } from '../../data/imageUrl'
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

type HuluLiveTab = 'all' | 'recent' | 'News' | 'Sports' | 'Kids' | 'Movies' | 'Entertainment' | 'Documentary'

interface LiveSpotlightSlide {
  id: string
  timeWindowLabel: string
  title: string
  metaLine: string
  description: string
  progressPct: number
  backdrop: string
  isLogoBackdrop?: boolean
  channelName: string
  channelLogo?: string
  ambient: string
  launch: () => void
}

const CHANNEL_BATCH_SIZE = 30

const HULU_LIVE_TABS: ReadonlyArray<{ key: HuluLiveTab; label: string }> = [
  { key: 'all', label: 'ALL CHANNELS' },
  { key: 'recent', label: 'RECENT' },
  { key: 'News', label: 'NEWS' },
  { key: 'Sports', label: 'SPORTS' },
  { key: 'Kids', label: 'KIDS' },
  { key: 'Movies', label: 'MOVIES' },
  { key: 'Entertainment', label: 'ENTERTAINMENT' },
  { key: 'Documentary', label: 'DOCUMENTARY' },
]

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
  const [activeTab, setActiveTab] = useState<HuluLiveTab>('all')
  const [visibleCount, setVisibleCount] = useState<number>(initialChannelBatch)
  const [showAllEpg, setShowAllEpg] = useState<boolean>(false)
  const [flipLeftKey, setFlipLeftKey] = useState<string | null>(null)
  const [highlightedSlide, setHighlightedSlide] = useState<LiveSpotlightSlide | null>(null)
  const FIXED_CYCLES = isTvEnv ? 1 : 2
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const horizTrackRef = useRef<HTMLDivElement | null>(null)
  const horizSentinelRef = useRef<HTMLDivElement | null>(null)
  const chWallRef = useRef<HTMLDivElement | null>(null)
  const timelineScrollRef = useRef<HTMLDivElement | null>(null)

  const PX_PER_MIN = 6 // 180px per 30 mins
  const TOTAL_MINS = 360 // Next 6 hours
  const baseTime = new Date()
  baseTime.setMinutes(baseTime.getMinutes() < 30 ? 0 : 30, 0, 0)
  const windowStartMs = baseTime.getTime()
  const nowNeedlePx = Math.max(
    0,
    Math.min(TOTAL_MINS * PX_PER_MIN, ((Date.now() - windowStartMs) / 60000) * PX_PER_MIN),
  )
  const timeTicks = Array.from({ length: TOTAL_MINS / 30 }, (_, i) => i * 30)
  const currentClockLabel = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const effectiveChannels: LiveChannelDTO[] = liveChannels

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

  // Merge XMLTV EPG schedule rows with popular stations so every flagship channel appears in the guide
  const combinedGuideRows = useMemo<EpgRowDTO[]>(() => {
    const rowByChId = new Map<string, EpgRowDTO>()
    for (const row of liveEpgRows) {
      if (row?.channel?.id) rowByChId.set(row.channel.id, row)
    }
    const merged: EpgRowDTO[] = [...liveEpgRows]
    const rankedPopular = rankChannelsByPopularityAndTaste(effectiveChannels, profile) as LiveChannelDTO[]
    for (const ch of rankedPopular) {
      if (rowByChId.has(ch.id)) continue
      const syntheticSlot = {
        id: `${ch.id}-live-now`,
        title: ch.nowPlaying || `${ch.name} Live`,
        description: ch.nowDescription || `${ch.category || 'Live'} broadcast on ${ch.name}`,
        category: ch.category || 'Entertainment',
        startOffsetMins: 0,
        durationMins: 60,
        startTime: new Date(windowStartMs).toISOString(),
        endTime: ch.nowEnd || new Date(windowStartMs + 60 * 60000).toISOString(),
        progressPct: ch.nowProgressPct ?? 35,
        isLiveNow: true,
        backdrop: ch.nowIcon || ch.logoUrl || '',
        ambient: 'rgba(28, 231, 131, 0.22)',
      }
      const nextRow: EpgRowDTO = { channel: ch, slots: [syntheticSlot] }
      rowByChId.set(ch.id, nextRow)
      merged.push(nextRow)
      if (merged.length >= 60) break
    }
    return merged
  }, [liveEpgRows, effectiveChannels, profile, windowStartMs])

  const epgRows = combinedGuideRows.filter((row) => {
    const ch = row.channel
    const slots = row.slots ?? []
    if (activeTab === 'all') return true
    if (activeTab === 'recent') {
      return Boolean(ch?.popular || profile.topChannels.includes(ch?.id ?? '') || slots.some((s) => s.isLiveNow))
    }
    const chCat = (ch?.category ?? '').toLowerCase()
    if (chCat === activeTab.toLowerCase()) return true
    return slots.some((s) => (s.category ?? '').toLowerCase().includes(activeTab.toLowerCase()))
  })

  const sportsHeroFallback = activeFixtures[0]?.coverUrl || '/static/football-poster.jpg'

  const buildChannelSpotlightSlide = (
    ch: LiveChannelDTO,
    slot?: EpgRowDTO['slots'][number],
  ): LiveSpotlightSlide => {
    const progTitle = slot?.title || ch.nowPlaying || `${ch.name} Live`
    const art = resolveLiveBackdropArt({
      slotBackdrop: slot?.backdrop,
      channelNowIcon: ch.nowIcon,
      channelLogoUrl: ch.logoUrl,
      channelCategory: ch.category || slot?.category,
      fallbackPoster: sportsHeroFallback,
    })
    return {
      id: slot?.id ? `ch-${ch.id}-${slot.id}` : `ch-${ch.id}`,
      timeWindowLabel: slot
        ? formatLiveTimeWindowLabel(slot.startTime, slot.endTime)
        : 'ON NOW • LIVE BROADCAST',
      title: progTitle,
      metaLine: `${ch.name} • ${slot?.category || ch.category || 'Live TV'}`,
      description: slot?.description || ch.nowDescription || `Streaming live now on ${ch.name}.`,
      progressPct: slot?.progressPct ?? ch.nowProgressPct ?? 35,
      backdrop: art.url,
      isLogoBackdrop: art.isLogoOnly,
      channelName: ch.name,
      channelLogo: ch.logoUrl,
      ambient: slot?.ambient || 'rgba(28, 231, 131, 0.25)',
      launch: () => openStation(ch.id, ch.name, progTitle, art.url || ch.logoUrl),
    }
  }

  const buildFixtureSpotlightSlide = (fx: MatchFixtureDTO, idx = 0): LiveSpotlightSlide => {
    const label = fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title
    const coverArt = fx.coverUrl || '/static/football-poster.jpg'
    return {
      id: `fx-${fx.id}`,
      timeWindowLabel: fx.isLive ? `ON NOW • ${fx.statusText}` : `UPCOMING • ${fx.timeLabel}`,
      title: label,
      metaLine: `${fx.competition} • ${fx.dateLabel}`,
      description: `Live ${fx.competition} coverage featuring ${fx.homeTeam} vs ${fx.awayTeam} with multi-server HD streaming.`,
      progressPct: fx.isLive ? 45 : 10,
      backdrop: coverArt,
      isLogoBackdrop: false,
      channelName: fx.competition,
      channelLogo: fx.competitionLogo || fx.homeLogo,
      ambient: fx.isEpl
        ? 'rgba(65, 22, 130, 0.36)'
        : fx.isUcl || idx % 2 === 0
          ? 'rgba(16, 135, 92, 0.32)'
          : 'rgba(37, 99, 235, 0.32)',
      launch: () =>
        onPlay({
          title: label,
          subtitle: `${fx.competition} • ${fx.statusText}`,
          backdrop: coverArt,
          progress: 0,
          timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
          league: fx.competition,
          sportsReplayMirrors: (fx.mirrors ?? []).map((m) => ({
            label: m.label,
            url: m.url,
            embedUrl: m.embedUrl,
          })),
        }),
    }
  }

  // Featured Live Spotlight slides (matches Home Page unboxed backdrop hero)
  const spotlightSlides = useMemo<LiveSpotlightSlide[]>(() => {
    const slides: LiveSpotlightSlide[] = []
    const seenIds = new Set<string>()

    activeFixtures.slice(0, 4).forEach((fx, idx) => {
      if (seenIds.has(fx.id)) return
      seenIds.add(fx.id)
      slides.push(buildFixtureSpotlightSlide(fx, idx))
    })

    for (const row of combinedGuideRows) {
      const ch = row.channel
      const slot = (row.slots ?? []).find((s) => s.isLiveNow) ?? (row.slots ?? [])[0]
      if (!ch || !slot) continue
      const isGeneric = slot.title === `${ch.name} Live` && !ch.nowPlaying
      if (isGeneric && slides.length >= 2) continue
      if (seenIds.has(ch.id)) continue
      seenIds.add(ch.id)
      slides.push(buildChannelSpotlightSlide(ch, slot))
      if (slides.length >= 8) break
    }
    return slides
  }, [activeFixtures, combinedGuideRows])

  const heroSpotlight = useRotatingSpotlight(spotlightSlides, 8000)
  const activeSlide = heroSpotlight.activeItem ?? spotlightSlides[0] ?? null
  const displaySlide = highlightedSlide ?? activeSlide

  const highlightStation = (slide: LiveSpotlightSlide) => {
    setHighlightedSlide(slide)
    onHoverAmbient(slide.ambient)
    heroSpotlight.pause()
  }

  const findPrimarySlotForChannel = (channelId: string) => {
    const row = combinedGuideRows.find((r) => r.channel.id === channelId)
    return (row?.slots ?? []).find((s) => s.isLiveNow) ?? (row?.slots ?? [])[0]
  }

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
      if (activeTab === 'all') return true
      if (activeTab === 'recent') return Boolean(p.isLiveNow)
      return p.category.toLowerCase().includes(activeTab.toLowerCase()) ||
        p.channelName.toLowerCase().includes(activeTab.toLowerCase())
    })
    .slice(0, isTvEnv ? 16 : 60)

  const orderedChannels = rankChannelsByPopularityAndTaste(effectiveChannels, profile).filter((ch) => {
    if (activeTab === 'all') return true
    if (activeTab === 'recent') return Boolean(ch.popular || profile.topChannels.includes(ch.id))
    return (ch.category ?? '').toLowerCase() === activeTab.toLowerCase()
  }) as LiveChannelDTO[]

  const visibleEpgRows = isTvEnv && !showAllEpg ? epgRows.slice(0, 12) : epgRows.slice(0, showAllEpg ? epgRows.length : 30)
  const visibleChannels = orderedChannels.slice(0, visibleCount)
  const hasMoreChannels = visibleCount < orderedChannels.length

  useEffect(() => {
    setVisibleCount(initialChannelBatch)
  }, [activeTab, initialChannelBatch])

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

  const liveSportsList = effectiveChannels.filter((c) => (c.category ?? '').toLowerCase() === 'sports')
  const primarySportsCards = liveSportsList.slice(0, 4)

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

  return (
    <div class="page-stack hulu-live-page">
      {/* 1. Home-style Full-Bleed Backdrop Hero for Highlighted Channel/Station */}
      {displaySlide && (
        <section
          class="hero hulu-live-hero"
          aria-label="Featured Live Broadcast"
          onMouseEnter={() => {
            onHoverAmbient(displaySlide.ambient)
            heroSpotlight.pause()
          }}
          onMouseLeave={() => {
            onHoverAmbient('')
            heroSpotlight.resume()
          }}
          onFocusCapture={() => heroSpotlight.pause()}
          onBlurCapture={(e) => {
            if (isFocusLeavingSpotlight(e)) heroSpotlight.resume()
          }}
        >
          {displaySlide.backdrop && (
            <div key={`hulu-bg-${displaySlide.id}`} class="hero-art hulu-live-hero-art spotlight-fade-stage" aria-hidden="true">
              <img
                src={sanitizeImageUrl(displaySlide.backdrop)}
                alt=""
                class={displaySlide.isLogoBackdrop ? 'is-station-logo-art' : ''}
                decoding="async"
                onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                onError={(e: Event) => {
                  ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                }}
              />
            </div>
          )}

          <div key={`hulu-copy-${displaySlide.id}`} class="hero-content hulu-live-hero-copy spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{displaySlide.timeWindowLabel}</span>
              <div class="hulu-hero-network-pill">
                {displaySlide.channelLogo ? (
                  <img src={sanitizeImageUrl(displaySlide.channelLogo)} alt={displaySlide.channelName} class="hulu-hero-network-logo" />
                ) : (
                  <span class="hulu-hero-network-text">{displaySlide.channelName}</span>
                )}
              </div>
            </div>
            <h1 class="hero-title hulu-hero-title">{displaySlide.title}</h1>
            <div class="hero-meta hulu-hero-meta">{displaySlide.metaLine}</div>
            <p class="hero-desc hulu-hero-desc">{displaySlide.description}</p>

            <div class="hulu-hero-progress-track" aria-hidden="true">
              <div
                class="hulu-hero-progress-fill"
                style={`width: ${Math.max(8, Math.min(100, displaySlide.progressPct))}%`}
              />
            </div>

            <div class="hero-actions hulu-hero-actions">
              <button type="button" class="btn-primary hulu-watch-live-btn" onClick={displaySlide.launch}>
                <span class="hulu-play-circle" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                    <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                </span>
                <span>WATCH LIVE</span>
              </button>

              {heroSpotlight.total > 1 && (
                <div class="hulu-hero-switcher" role="group" aria-label="Switch featured live show">
                  <button
                    type="button"
                    class="hulu-switch-arrow"
                    aria-label="Previous live show"
                    onClick={() => {
                      setHighlightedSlide(null)
                      heroSpotlight.prev()
                    }}
                  >
                    ‹
                  </button>
                  <div class="hulu-switch-dots">
                    {Array.from({ length: Math.min(4, heroSpotlight.total) }, (_, idx) => (
                      <button
                        key={`hd-${idx}`}
                        type="button"
                        class={`hulu-switch-dot${!highlightedSlide && idx === heroSpotlight.activeIndex % Math.min(4, heroSpotlight.total) ? ' active' : ''}`}
                        aria-label={`Show slide ${idx + 1}`}
                        onClick={() => {
                          setHighlightedSlide(null)
                          heroSpotlight.goTo(idx)
                        }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    class="hulu-switch-arrow"
                    aria-label="Next live show"
                    onClick={() => {
                      setHighlightedSlide(null)
                      heroSpotlight.next()
                    }}
                  >
                    ›
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 2. Hulu-Style Underline Category Tabs Bar + Timeline Pager */}
      <section class="content-section hulu-guide-section">
        <div class="hulu-tabs-bar">
          <div class="hulu-tabs-scroll" role="tablist" aria-label="Filter Live TV Channels">
            {HULU_LIVE_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={activeTab === t.key}
                class={`hulu-cat-tab${activeTab === t.key ? ' active' : ''}`}
                onClick={() => setActiveTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div class="hulu-tabs-actions">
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
            <button type="button" class="btn-secondary compact-btn" onClick={onManageChannels}>
              + Pin Stations
            </button>
          </div>
        </div>

        {/* 3. Hulu EPG Timeline Grid */}
        <div class="epg-shell hulu-epg-shell">
          {epgRows.length === 0 ? (
            <div class="cinema-epg-empty">
              {liveChannels.length === 0
                ? 'Loading verified Live TV channels & online EPG schedules…'
                : 'No channels match this category filter right now. Switch tabs or open a station below.'}
            </div>
          ) : (
            <div class="epg-grid-wrap">
              <div class="epg-channels-col">
                <div class="epg-corner-cell hulu-corner-cell">CHANNELS</div>
                {visibleEpgRows.map(({ channel }) => (
                  <button
                    key={channel.id}
                    type="button"
                    tabIndex={0}
                    class="epg-channel-cell hulu-channel-cell interactive-card"
                    onMouseEnter={() => highlightStation(buildChannelSpotlightSlide(channel, findPrimarySlotForChannel(channel.id)))}
                    onMouseLeave={() => heroSpotlight.resume()}
                    onFocus={() => highlightStation(buildChannelSpotlightSlide(channel, findPrimarySlotForChannel(channel.id)))}
                    onClick={() => openStation(channel.id, channel.name, channel.nowPlaying, channel.nowIcon || channel.logoUrl)}
                  >
                    <div class="hulu-ch-circle">
                      {channel.logoUrl ? (
                        <img
                          src={sanitizeImageUrl(channel.logoUrl)}
                          alt={channel.name}
                          loading="lazy"
                          decoding="async"
                          onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                          onError={(e: Event) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      ) : (
                        <span>{channel.logoText}</span>
                      )}
                    </div>
                    <div class="epg-ch-meta">
                      <span class="epg-ch-name">{channel.name}</span>
                      <span class="epg-ch-num">{channel.category || 'Live'}</span>
                    </div>
                  </button>
                ))}
              </div>

              <div ref={timelineScrollRef} class="epg-timeline-scroll">
                <div class="epg-timeline-canvas" style={`width: ${TOTAL_MINS * PX_PER_MIN}px`}>
                  <div class="epg-time-header hulu-time-header">
                    {timeTicks.map((mins) => (
                      <div
                        key={mins}
                        class={`epg-time-tick${mins === 0 ? ' hulu-on-now-tick' : ''}`}
                        style={`width: ${30 * PX_PER_MIN}px`}
                      >
                        {mins === 0 ? (
                          <span class="hulu-on-now-label">
                            <strong>ON NOW</strong> <span>{currentClockLabel}</span>
                          </span>
                        ) : (
                          <span>{formatSlotTime(baseTime, mins)}</span>
                        )}
                      </div>
                    ))}
                  </div>

                  {visibleEpgRows.map(({ channel, slots }) => (
                    <div key={channel.id} class="epg-track-row">
                      <div class="epg-now-needle hulu-now-needle" style={`left: ${nowNeedlePx}px`} aria-hidden="true" />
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
                        const remLabel = geom.isLiveNow ? formatMinutesLeftLabel(slot.endTime) : ''
                        return (
                          <button
                            key={slot.id}
                            type="button"
                            tabIndex={0}
                            class={`epg-program-block hulu-program-block interactive-card${geom.isLiveNow ? ' is-now' : ''}`}
                            style={`left: ${geom.leftPx}px; width: ${geom.widthPx}px`}
                            title={slot.description || slot.title}
                            onMouseEnter={() => highlightStation(buildChannelSpotlightSlide(channel, slot))}
                            onMouseLeave={() => {
                              onHoverAmbient('')
                              heroSpotlight.resume()
                            }}
                            onFocus={() => highlightStation(buildChannelSpotlightSlide(channel, slot))}
                            onClick={() => openStation(channel.id, channel.name, slot.title, slot.backdrop)}
                          >
                            <div class="epg-prog-top">
                              <span class="epg-prog-time">
                                {geom.isLiveNow ? remLabel || 'ON NOW' : `${geom.startLabel}–${geom.endLabel}`}
                              </span>
                              {geom.isLiveNow ? (
                                <span class="hulu-live-mini-tag">● LIVE</span>
                              ) : (
                                <span class="epg-prog-cat">{slot.category}</span>
                              )}
                            </div>
                            <div class="epg-prog-title">{slot.title}</div>
                          </button>
                        )
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          {epgRows.length > visibleEpgRows.length && (
            <div class="grid-load-more-wrap">
              <button type="button" class="btn-secondary" onClick={() => setShowAllEpg(true)}>
                Show All Guide Channels ({epgRows.length - visibleEpgRows.length} more)
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 4. Merged Live Matches & Active Broadcast Highlights */}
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
                  onHover={() => highlightStation(buildFixtureSpotlightSlide(fx, idx))}
                  onLeave={() => {
                    onHoverAmbient('')
                    heroSpotlight.resume()
                  }}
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
                    onMouseEnter={() => highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))}
                    onMouseLeave={() => {
                      onHoverAmbient('')
                      heroSpotlight.resume()
                    }}
                    onFocus={() => highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))}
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
                    onMouseEnter={() => {
                      const matched = effectiveChannels.find((c) => c.id === prog.channelId)
                      if (matched) {
                        highlightStation(
                          buildChannelSpotlightSlide(matched, {
                            id: prog.id,
                            title: prog.title,
                            description: prog.description,
                            category: prog.category,
                            startOffsetMins: 0,
                            durationMins: 60,
                            startTime: new Date(windowStartMs).toISOString(),
                            endTime: new Date(windowStartMs + 60 * 60000).toISOString(),
                            progressPct: matched.nowProgressPct ?? 35,
                            isLiveNow: Boolean(prog.isLiveNow),
                            backdrop: prog.backdrop,
                            ambient: prog.ambient,
                          }),
                        )
                      } else {
                        onHoverAmbient(prog.ambient)
                      }
                    }}
                    onMouseLeave={() => {
                      onHoverAmbient('')
                      heroSpotlight.resume()
                    }}
                    onFocus={() => {
                      const matched = effectiveChannels.find((c) => c.id === prog.channelId)
                      if (matched) {
                        highlightStation(buildChannelSpotlightSlide(matched, findPrimarySlotForChannel(matched.id)))
                      } else {
                        onHoverAmbient(prog.ambient)
                      }
                    }}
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

      {/* 5. Popular Channel Directory Wall (De-duplicated & Popular-First) */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">POPULAR CHANNELS • REDUNDANT CLONES FILTERED ({orderedChannels.length} ONLINE)</div>
            <h2 class="section-title">Channel Directory</h2>
          </div>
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
                    onFocus={() => highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))}
                    onMouseEnter={() => highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))}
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
                      onMouseEnter={(e) => {
                        updateFlipDirection(tileKey, e.currentTarget as HTMLElement)
                        highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))
                      }}
                      onMouseLeave={() => {
                        setFlipLeftKey((curr) => (curr === tileKey ? null : curr))
                        heroSpotlight.resume()
                      }}
                    >
                      <button
                        type="button"
                        tabIndex={0}
                        class="channel-tile-expandable interactive-card"
                        onFocus={(e) => {
                          updateFlipDirection(tileKey, (e.currentTarget as HTMLElement).parentElement ?? (e.currentTarget as HTMLElement))
                          highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))
                        }}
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

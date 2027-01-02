import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
import { ApiClient, isFixtureLiveOrStartingSoon, type EpgRowDTO, type LiveChannelDTO, type LivePopularUpcomingItemDTO, type LiveProgramMetaDTO, type MatchFixtureDTO, type MatchReminderDTO } from '../../data/apiClient'
import { cleanChannelDisplayName, findMatchingChannelsForQuery, isViuChannel, prioritizeViuChannels } from '../../data/sportsSearch'
import type { ChannelItem, SportGame, TvGuideProgram } from '../../data/catalog'
import { computeTimelineLayoutSlots, formatIsoTime, formatSlotTime } from '../../data/epg'
import { formatLocalClockTime, formatLocalScheduleLabel } from '../../data/homeSpotlight'
import { formatLiveTimeWindowLabel, formatMinutesLeftLabel, isPlaceholderDescription, resolveLiveBackdropArt } from '../../data/playerMeta'
import {
  classifyLiveChannelFamily,
  classifyLiveChannelTabCategory,
  dedupeChannelsByFamily,
  dedupeLiveHighlightsByFamily,
  isLocalLiveChannel,
  isNonEnglishBroadcastChannel,
  rankAllChannelsWithPriority,
  rankDirectoryChannels,
  scoreChannelFamilyRepresentative,
  selectEpgChannelsWithPinnedPriority,
  selectRecentChannels,
} from '../../data/mediaSeparation'
import type { TasteProfile } from '../../data/personalization'
import { rankProgramsByTaste } from '../../data/personalization'
import { isFocusLeavingSpotlight, useRotatingSpotlight } from '../../data/spotlightCarousel'
import { isTvEnvironment, tvScrollBehavior } from '../../data/tvEnv'
import { fallbackToOriginalImageOnError, hideIfFallbackImage, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import {
  getNavigatorDownlinkMbps,
  loadPreferredStreamQuality,
  orderMirrorsForQualityPreference,
} from '../../data/qualityPreference'
import MatchPosterCard from './MatchPosterCard'
import { ScrollableRow } from './ScrollableRow'
import { buildLiveTvDiscoveryShelves } from '../../data/shelfBuilder'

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
  autoFullscreen?: boolean
}

interface LiveTvViewProps {
  allChannels: ChannelItem[]
  liveChannels?: LiveChannelDTO[]
  liveEpgRows?: EpgRowDTO[]
  popularUpcomingItems?: LivePopularUpcomingItemDTO[]
  pinnedChannelIds?: string[]
  matchFixtures?: MatchFixtureDTO[]
  upcomingFixtures?: MatchFixtureDTO[]
  matchReminders?: MatchReminderDTO[]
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
  guidePrograms: TvGuideProgram[]
  liveAndUpcomingSports: SportGame[]
  recentReplays: SportGame[]
  profile: TasteProfile
  onPlay: (payload: PlayerLaunchPayload) => void
  onTogglePinChannel?: (channelId: string) => void
  onManageChannels: () => void
  sourceModeLabel?: string
  onHoverAmbient: (color: string) => void
}

type HuluLiveTab = 'all' | 'favourites' | 'recent' | 'News' | 'Sports' | 'Kids' | 'Movies' | 'Entertainment' | 'Documentary' | 'Music'

interface LiveSpotlightSlide {
  id: string
  timeWindowLabel: string
  title: string
  metaLine: string
  description: string
  category?: string
  progressPct: number
  backdrop: string
  posterUrl?: string
  isLogoBackdrop?: boolean
  channelName: string
  channelLogo?: string
  ambient: string
  launch: () => void
}

function isGenericLiveDescription(desc: string | undefined, chName?: string): boolean {
  const d = (desc ?? '').trim().toLowerCase()
  if (!d || d.length < 12) return true
  if (
    d.startsWith('streaming live now on') ||
    d.startsWith('streaming live on') ||
    d.startsWith('live broadcast on') ||
    d.startsWith('broadcast on ') ||
    d.startsWith('no epg schedule') ||
    d === 'live tv' ||
    d === (chName ?? '').trim().toLowerCase()
  ) {
    return true
  }
  return false
}

const DIRECTORY_INITIAL_VISIBLE = 10
const DIRECTORY_MAX_CHANNELS = 150
const DEFAULT_EPG_CHANNEL_COUNT = 10

const HULU_LIVE_TABS: ReadonlyArray<{ key: HuluLiveTab; label: string }> = [
  { key: 'all', label: 'ALL CHANNELS' },
  { key: 'favourites', label: 'FAVOURITES' },
  { key: 'recent', label: 'RECENT' },
  { key: 'News', label: 'NEWS' },
  { key: 'Sports', label: 'SPORTS' },
  { key: 'Kids', label: 'KIDS' },
  { key: 'Movies', label: 'MOVIES' },
  { key: 'Entertainment', label: 'ENTERTAINMENT' },
  { key: 'Documentary', label: 'DOCUMENTARY' },
  { key: 'Music', label: 'MUSIC' },
]

export default function LiveTvView({
  liveChannels = [],
  liveEpgRows = [],
  popularUpcomingItems = [],
  pinnedChannelIds = [],
  matchFixtures = [],
  upcomingFixtures = [],
  matchReminders = [],
  onToggleMatchReminder,
  profile,
  onPlay,
  onTogglePinChannel,
  onManageChannels,
  sourceModeLabel = 'Free Channels',
  onHoverAmbient,
}: LiveTvViewProps) {
  const activeFixtures = matchFixtures.filter((fx) => isFixtureLiveOrStartingSoon(fx))
  const isTvEnv = isTvEnvironment()
  const [activeTab, setActiveTab] = useState<HuluLiveTab>('all')
  const [liveSearchQuery, setLiveSearchQuery] = useState<string>('')
  const [visibleCount, setVisibleCount] = useState<number>(DIRECTORY_INITIAL_VISIBLE)
  const [flipLeftKey, setFlipLeftKey] = useState<string | null>(null)
  const [highlightedSlide, setHighlightedSlide] = useState<LiveSpotlightSlide | null>(null)
  const [lazyEpgByChannelId, setLazyEpgByChannelId] = useState<Record<string, EpgRowDTO>>({})
  const [programMetaMap, setProgramMetaMap] = useState<Record<string, LiveProgramMetaDTO>>({})
  const lazyEpgFetchedRef = useRef<Set<string>>(new Set())
  const programMetaRequestedRef = useRef<Set<string>>(new Set())
  const FIXED_CYCLES = 1
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const tvRowRef = useRef<HTMLDivElement | null>(null)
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
  const mergedEpgInput = useMemo<EpgRowDTO[]>(() => {
    const out = new Map<string, EpgRowDTO>()
    for (const row of liveEpgRows) {
      if (row?.channel?.id) out.set(row.channel.id, row)
    }
    for (const [chId, row] of Object.entries(lazyEpgByChannelId)) {
      if (!out.has(chId) && row?.channel?.id) {
        out.set(chId, row)
      }
    }
    return Array.from(out.values())
  }, [liveEpgRows, lazyEpgByChannelId])

  const effectiveChannels = useMemo<LiveChannelDTO[]>(() => {
    if (Object.keys(lazyEpgByChannelId).length === 0) return liveChannels
    return liveChannels.map((ch) => {
      const lazyRow = lazyEpgByChannelId[ch.id]
      if (!lazyRow) return ch
      const lazyCh = lazyRow.channel
      const activeSlot = (lazyRow.slots ?? []).find((s) => s.isLiveNow) ?? (lazyRow.slots ?? [])[0]
      return {
        ...ch,
        hasLiveEpg: ch.hasLiveEpg || Boolean(lazyCh?.hasLiveEpg || activeSlot),
        nowPlaying: lazyCh?.nowPlaying || activeSlot?.title || ch.nowPlaying,
        nowDescription: lazyCh?.nowDescription || activeSlot?.description || ch.nowDescription,
        nowIcon: lazyCh?.nowIcon || activeSlot?.backdrop || ch.nowIcon,
        nowEnd: lazyCh?.nowEnd || activeSlot?.endTime || ch.nowEnd,
        nowProgressPct: lazyCh?.nowProgressPct ?? activeSlot?.progressPct ?? ch.nowProgressPct,
        nextUp: lazyCh?.nextUp || ch.nextUp,
      }
    })
  }, [liveChannels, lazyEpgByChannelId])

  const openStation = (
    channelId: string,
    channelName: string,
    programTitle?: string,
    backdrop?: string,
    fallback?: {
      streamUrl?: string
      sourceType?: string
      logoUrl?: string
    },
  ) => {
    const matched = effectiveChannels.find((c) => c.id === channelId)
    const rawMirrors =
      matched?.mirrors && matched.mirrors.length > 0
        ? matched.mirrors.map((m) => ({ url: m.streamUrl, label: m.label, height: m.height })).filter((m) => Boolean(m.url))
        : (matched?.streamUrl || fallback?.streamUrl)
          ? [{ url: (matched?.streamUrl || fallback?.streamUrl)!, label: 'Live' }]
          : []
    const orderedMirrors = orderMirrorsForQualityPreference(
      rawMirrors,
      loadPreferredStreamQuality(),
      getNavigatorDownlinkMbps(),
    )
    const chMirrors = orderedMirrors.map((m) => m.url)
    const chLabels = orderedMirrors.map((m) => m.label)
    const streamUrl = chMirrors[0] || matched?.streamUrl || fallback?.streamUrl
    const fbSourceType =
      fallback?.sourceType === 'iframe' ||
      fallback?.sourceType === 'hls' ||
      fallback?.sourceType === 'direct_url' ||
      fallback?.sourceType === 'video'
        ? fallback.sourceType
        : undefined
    const sourceType = matched?.sourceType ?? fbSourceType ?? (streamUrl ? 'hls' : undefined)
    const artBackdrop = backdrop || matched?.nowIcon || matched?.logoUrl || fallback?.logoUrl || ''
    onPlay({
      title: channelName,
      subtitle: programTitle || matched?.nowPlaying || 'Live Broadcast',
      backdrop: artBackdrop,
      progress: matched?.nowProgressPct ?? 100,
      timeText: 'LIVE',
      channelId,
      streamUrl,
      sourceType,
      mirrors: chMirrors && chMirrors.length > 0 ? chMirrors : streamUrl ? [streamUrl] : undefined,
      mirrorLabels: chLabels && chLabels.length > 0 ? chLabels : undefined,
    })
  }

  // Merge XMLTV + lazy-loaded EPG rows with pinned-priority & local-first 10-channel selection
  const combinedGuideRows = useMemo<EpgRowDTO[]>(() => {
    const rowByChId = new Map<string, EpgRowDTO>()
    for (const row of mergedEpgInput) {
      if (row?.channel?.id) rowByChId.set(row.channel.id, row)
    }
    const buildFallbackRow = (ch: LiveChannelDTO): EpgRowDTO => {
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
      return { channel: ch, slots: [syntheticSlot] }
    }

    const recentSet = useMemo(() => {
      if (activeTab !== 'recent') return null
      return new Set(selectRecentChannels(effectiveChannels, profile.topChannels, pinnedChannelIds).map((c) => c.id))
    }, [activeTab, effectiveChannels, profile.topChannels, pinnedChannelIds])

    const pinnedSet = useMemo(() => new Set(pinnedChannelIds), [pinnedChannelIds])

    const filteredCandidates = effectiveChannels.filter((ch) => {
      if (activeTab === 'all') return true
      if (activeTab === 'favourites') return pinnedSet.has(ch.id)
      if (activeTab === 'recent') return Boolean(recentSet?.has(ch.id))
      return classifyLiveChannelTabCategory(ch) === activeTab
    })

    const selected = prioritizeViuChannels(
      selectEpgChannelsWithPinnedPriority(
        filteredCandidates,
        pinnedChannelIds,
        profile.topChannels,
        DEFAULT_EPG_CHANNEL_COUNT,
      ),
      pinnedChannelIds,
    )
    return selected.map((ch) => {
      const existing = rowByChId.get(ch.id)
      if (existing && existing.slots && existing.slots.length > 0) {
        return { ...existing, channel: { ...existing.channel, ...ch } }
      }
      return buildFallbackRow(ch)
    })
  }, [mergedEpgInput, effectiveChannels, activeTab, pinnedChannelIds, profile.topChannels, windowStartMs])

  const epgRows = combinedGuideRows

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
      category: slot?.category || ch.category || 'Entertainment',
      progressPct: slot?.progressPct ?? ch.nowProgressPct ?? 35,
      backdrop: art.url,
      posterUrl: art.isLogoOnly ? '' : art.url,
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
    const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
    const localSchedule = formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
    return {
      id: `fx-${fx.id}`,
      timeWindowLabel: fx.isLive ? `ON NOW • ${fx.statusText}` : `UPCOMING • ${localSchedule}`,
      title: label,
      metaLine: `${fx.competition} • ${localSchedule}`,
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
      launch: () => {
        const mc = fx.matchedChannels?.[0]
        if (mc?.streamUrl) {
          onPlay({
            title: label,
            subtitle: `${fx.competition} • ${mc.channelName || localSchedule}`,
            backdrop: coverArt || mc.logoUrl || '',
            progress: 0,
            timeText: fx.isLive ? 'LIVE' : localClock,
            channelId: mc.channelId,
            league: fx.competition,
            streamUrl: mc.streamUrl,
            sourceType: (mc.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
            mirrors: mc.mirrors?.map((m) => m.streamUrl).filter(Boolean),
            mirrorLabels: mc.mirrors?.map((m) => m.label).filter(Boolean),
          })
          return
        }
        onPlay({
          title: label,
          subtitle: `${fx.competition} • ${localSchedule}`,
          backdrop: coverArt,
          progress: 0,
          timeText: fx.isLive ? 'LIVE' : localClock,
          league: fx.competition,
          sportsReplayMirrors: (fx.mirrors ?? []).map((m) => ({
            label: m.label,
            url: m.url,
            embedUrl: m.embedUrl,
          })),
        })
      },
    }
  }

  // Featured Live Spotlight slides (matches Home Page unboxed backdrop hero; 1 representative per station family)
  const spotlightSlides = useMemo<LiveSpotlightSlide[]>(() => {
    const slides: LiveSpotlightSlide[] = []
    const seenIds = new Set<string>()
    const seenFamilies = new Set<string>()

    activeFixtures.slice(0, 4).forEach((fx, idx) => {
      if (seenIds.has(fx.id)) return
      seenIds.add(fx.id)
      slides.push(buildFixtureSpotlightSlide(fx, idx))
    })

    const fallbackSlides: LiveSpotlightSlide[] = []
    for (const row of combinedGuideRows) {
      const ch = row.channel
      const slot = (row.slots ?? []).find((s) => s.isLiveNow) ?? (row.slots ?? [])[0]
      if (!ch || !slot) continue
      const isGeneric = slot.title === `${ch.name} Live` && !ch.nowPlaying
      if (isGeneric && slides.length >= 2) continue
      if (seenIds.has(ch.id)) continue
      const fam = classifyLiveChannelFamily(ch.name ?? ch.id)
      if (fam && seenFamilies.has(fam)) continue
      seenIds.add(ch.id)
      if (fam) seenFamilies.add(fam)
      const slide = buildChannelSpotlightSlide(ch, slot)
      if (isNonEnglishBroadcastChannel({ name: ch.name, category: ch.category, title: slot.title })) {
        fallbackSlides.push(slide)
        continue
      }
      slides.push(slide)
      if (slides.length >= 8) break
    }
    if (slides.length === 0 && fallbackSlides.length > 0) {
      return fallbackSlides.slice(0, 4)
    }
    return slides
  }, [activeFixtures, combinedGuideRows])

  const heroSpotlight = useRotatingSpotlight(spotlightSlides, 8000)
  const activeSlide = heroSpotlight.activeItem ?? spotlightSlides[0] ?? null
  const baseDisplaySlide = highlightedSlide ?? activeSlide
  const resolvedDisplaySlide = useMemo<LiveSpotlightSlide | null>(() => {
    if (!baseDisplaySlide) return null
    const key = baseDisplaySlide.title.trim().toLowerCase()
    const meta = key ? programMetaMap[key] : undefined
    if (!meta) return baseDisplaySlide
    const nextBackdrop =
      meta.backdropUrl?.trim() ||
      meta.posterUrl?.trim() ||
      baseDisplaySlide.backdrop
    const nextPoster =
      meta.posterUrl?.trim() ||
      baseDisplaySlide.posterUrl ||
      (!baseDisplaySlide.isLogoBackdrop ? baseDisplaySlide.backdrop : '')
    const hasResolvedCover = Boolean(meta.backdropUrl?.trim() || meta.posterUrl?.trim())
    const nextDesc =
      !isGenericLiveDescription(meta.description, baseDisplaySlide.channelName) &&
      (isGenericLiveDescription(baseDisplaySlide.description, baseDisplaySlide.channelName) || !baseDisplaySlide.description)
        ? meta.description!.trim()
        : baseDisplaySlide.description
    return {
      ...baseDisplaySlide,
      backdrop: hasResolvedCover ? nextBackdrop : baseDisplaySlide.backdrop,
      posterUrl: nextPoster || '',
      isLogoBackdrop: hasResolvedCover ? false : baseDisplaySlide.isLogoBackdrop,
      description: nextDesc,
    }
  }, [baseDisplaySlide, programMetaMap])
  const displaySlide = resolvedDisplaySlide

  useEffect(() => {
    const target = baseDisplaySlide
    if (!target) return
    const rawTitle = target.title.trim()
    const key = rawTitle.toLowerCase()
    if (!key || rawTitle.toLowerCase() === `${target.channelName.trim().toLowerCase()} live`) return
    const needsArt = !target.backdrop || Boolean(target.isLogoBackdrop) || !target.posterUrl
    const needsDesc = isGenericLiveDescription(target.description, target.channelName)
    if ((!needsArt && !needsDesc) || programMetaRequestedRef.current.has(key)) return

    let cancelled = false
    const timer = window.setTimeout(() => {
      programMetaRequestedRef.current.add(key)
      void ApiClient.getLiveProgramMeta(rawTitle, target.category || '')
        .then((res) => {
          if (cancelled || !res?.ok) return
          if (res.posterUrl || res.backdropUrl || res.description) {
            setProgramMetaMap((prev) => (prev[key] ? prev : { ...prev, [key]: res }))
          }
        })
        .catch(() => {})
    }, 110)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [baseDisplaySlide?.id, baseDisplaySlide?.title])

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

  const channelById = useMemo(() => new Map(effectiveChannels.map((c) => [c.id, c])), [effectiveChannels])
  const matchedChannelIdSet = useMemo(() => new Set(effectiveChannels.map((c) => c.id)), [effectiveChannels])

  const hasViuLive = useMemo(() => effectiveChannels.some((ch) => isViuChannel(ch)), [effectiveChannels])

  const allCombinedFixtures = useMemo(() => {
    const seen = new Set<string>()
    const out: MatchFixtureDTO[] = []
    for (const fx of [...matchFixtures, ...upcomingFixtures]) {
      if (fx?.id && !seen.has(fx.id)) {
        seen.add(fx.id)
        out.push(fx)
      }
    }
    return out
  }, [matchFixtures, upcomingFixtures])

  const reminderIdSet = useMemo(() => new Set(matchReminders.map((r) => r.fixtureId)), [matchReminders])

  const matchedSearchChannels = useMemo(
    () =>
      findMatchingChannelsForQuery(
        liveSearchQuery,
        prioritizeViuChannels(effectiveChannels, pinnedChannelIds),
        mergedEpgInput,
        allCombinedFixtures,
      ),
    [liveSearchQuery, effectiveChannels, pinnedChannelIds, mergedEpgInput, allCombinedFixtures],
  )

  const filteredPopularUpcoming = useMemo(() => {
    const valid = popularUpcomingItems.filter((item) => item.channelId && matchedChannelIdSet.has(item.channelId))
    const recentIds = activeTab === 'recent' ? new Set(selectRecentChannels(effectiveChannels, profile.topChannels, pinnedChannelIds).map((c) => c.id)) : null
    const favIds = activeTab === 'favourites' ? new Set(pinnedChannelIds) : null
    const tabFiltered = valid.filter((item) => {
      if (activeTab === 'all') return true
      if (activeTab === 'favourites') return Boolean(favIds?.has(item.channelId))
      if (activeTab === 'recent') return Boolean(item.isLiveNow || recentIds?.has(item.channelId))
      const ch = channelById.get(item.channelId)
      const itemCat = classifyLiveChannelTabCategory({
        name: item.channelName,
        category: ch?.category || item.category,
        trackGroup: ch?.trackGroup,
      })
      return itemCat === activeTab
    })
    const sortedViuFirst = [...tabFiltered].sort((a, b) => {
      const viuA = a.provider === 'viu' || a.channelId.startsWith('viu_') ? 1 : 0
      const viuB = b.provider === 'viu' || b.channelId.startsWith('viu_') ? 1 : 0
      if (viuA !== viuB) return viuB - viuA
      return 0
    })
    return dedupeLiveHighlightsByFamily(sortedViuFirst, channelById)
  }, [popularUpcomingItems, matchedChannelIdSet, activeTab, channelById, effectiveChannels, profile.topChannels, pinnedChannelIds])

  const popularHighlightFamilies = useMemo(() => {
    const fams = new Set<string>()
    for (const item of filteredPopularUpcoming) {
      const ch = channelById.get(item.channelId)
      const fam = classifyLiveChannelFamily(ch?.name || item.channelName || '')
      if (fam) fams.add(fam)
    }
    return fams
  }, [filteredPopularUpcoming, channelById])

  const primarySportsCards = useMemo(() => {
    if (activeTab !== 'all' && activeTab !== 'Sports') return []
    const liveSports = [...effectiveChannels]
      .filter((c) => classifyLiveChannelTabCategory(c) === 'Sports')
      .sort((a, b) => scoreChannelFamilyRepresentative(b) - scoreChannelFamilyRepresentative(a))
    return dedupeChannelsByFamily(liveSports, profile.topChannels)
      .filter((ch) => {
        const fam = classifyLiveChannelFamily(ch.name ?? ch.id)
        return !fam || !popularHighlightFamilies.has(fam)
      })
      .slice(0, 4)
  }, [effectiveChannels, profile.topChannels, popularHighlightFamilies, activeTab])

  const orderedPrograms = useMemo(() => {
    const usedFamilies = new Set<string>(popularHighlightFamilies)
    for (const ch of primarySportsCards) {
      const fam = classifyLiveChannelFamily(ch.name ?? ch.id)
      if (fam) usedFamilies.add(fam)
    }
    const recentIds = activeTab === 'recent' ? new Set(selectRecentChannels(effectiveChannels, profile.topChannels, pinnedChannelIds).map((c) => c.id)) : null
    const favIds = activeTab === 'favourites' ? new Set(pinnedChannelIds) : null
    const tabFiltered = rankProgramsByTaste(liveGuideFromEpg, profile).filter((p) => {
      if (activeTab === 'all') return true
      if (activeTab === 'favourites') return Boolean(favIds?.has(p.channelId))
      if (activeTab === 'recent') return Boolean(p.isLiveNow || recentIds?.has(p.channelId))
      const ch = channelById.get(p.channelId)
      const tabCat = classifyLiveChannelTabCategory({
        name: p.channelName,
        category: ch?.category || p.category,
        trackGroup: ch?.trackGroup,
      })
      return tabCat === activeTab
    })
    return dedupeLiveHighlightsByFamily(tabFiltered, channelById, usedFamilies).slice(0, isTvEnv ? 16 : 60)
  }, [popularHighlightFamilies, primarySportsCards, liveGuideFromEpg, profile, activeTab, isTvEnv, channelById, effectiveChannels, pinnedChannelIds])

  const directoryPool = useMemo(() => {
    if (activeTab === 'favourites') {
      const favSet = new Set(pinnedChannelIds)
      return rankDirectoryChannels(
        effectiveChannels.filter((c) => favSet.has(c.id)),
        pinnedChannelIds,
        profile.topChannels,
      ).slice(0, DIRECTORY_MAX_CHANNELS) as LiveChannelDTO[]
    }
    const dedupeKeepPinned = (list: LiveChannelDTO[]) => {
      const pinnedSet = new Set(pinnedChannelIds)
      const pinned = list.filter((c) => pinnedSet.has(c.id))
      const pinnedFamilies = new Set(
        pinned.map((c) => classifyLiveChannelFamily(c.name ?? c.id)).filter(Boolean),
      )
      const rest = dedupeChannelsByFamily(
        list.filter((c) => !pinnedSet.has(c.id)),
        profile.topChannels,
      ).filter((c) => {
        const fam = classifyLiveChannelFamily(c.name ?? c.id)
        return !fam || !pinnedFamilies.has(fam)
      })
      return [...pinned, ...rest]
    }
    if (activeTab === 'recent') {
      return dedupeKeepPinned(
        selectRecentChannels(effectiveChannels, profile.topChannels, pinnedChannelIds) as LiveChannelDTO[],
      ).slice(0, DIRECTORY_MAX_CHANNELS)
    }
    if (activeTab === 'all') {
      const ranked = rankAllChannelsWithPriority(effectiveChannels, pinnedChannelIds, profile.topChannels) as LiveChannelDTO[]
      return dedupeKeepPinned(
        hasViuLive ? prioritizeViuChannels(ranked, pinnedChannelIds) : ranked,
      ).slice(0, DIRECTORY_MAX_CHANNELS)
    }
    const filtered = effectiveChannels.filter((ch) => classifyLiveChannelTabCategory(ch) === activeTab)
    const ranked = rankDirectoryChannels(filtered, pinnedChannelIds, profile.topChannels) as LiveChannelDTO[]
    return dedupeKeepPinned(
      hasViuLive ? prioritizeViuChannels(ranked, pinnedChannelIds) : ranked,
    ).slice(0, DIRECTORY_MAX_CHANNELS)
  }, [effectiveChannels, activeTab, pinnedChannelIds, profile.topChannels, hasViuLive])

  const visibleEpgRows = epgRows
  const visibleChannels = directoryPool.slice(0, Math.min(visibleCount, DIRECTORY_MAX_CHANNELS))
  const hasMoreChannels = visibleChannels.length < directoryPool.length

  useEffect(() => {
    setVisibleCount(DIRECTORY_INITIAL_VISIBLE)
  }, [activeTab])

  // Lazy-fetch live EPG slots for any visible or scrolled-in directory channels (batches 1..10, 11..20, 21..30)
  useEffect(() => {
    const existingIds = new Set(mergedEpgInput.map((r) => r.channel?.id).filter(Boolean))
    const missing = visibleChannels
      .map((ch) => ch.id)
      .filter((id) => id && !existingIds.has(id) && !lazyEpgFetchedRef.current.has(id))
    if (missing.length === 0) return

    missing.forEach((id) => lazyEpgFetchedRef.current.add(id))
    const privateIds = missing.filter((id) => id.startsWith('iptv_ch_') || id.startsWith('viu_ch_'))
    const publicIds = missing.filter((id) => !id.startsWith('iptv_ch_') && !id.startsWith('viu_ch_'))

    let cancelled = false
    const mergeRows = (rows: EpgRowDTO[]) => {
      if (cancelled || !Array.isArray(rows) || rows.length === 0) return
      setLazyEpgByChannelId((prev) => {
        const next = { ...prev }
        for (const r of rows) {
          if (r?.channel?.id) next[r.channel.id] = r
        }
        return next
      })
    }

    if (publicIds.length > 0) {
      void ApiClient.getLiveEPGBatch(publicIds)
        .then((res) => {
          if (res?.ok && Array.isArray(res.rows)) mergeRows(res.rows)
        })
        .catch(() => {})
    }
    if (privateIds.length > 0) {
      void ApiClient.getUserIPTVEPG(privateIds)
        .then((res) => {
          if (res?.ok && Array.isArray(res.epgRows)) mergeRows(res.epgRows)
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
    }
  }, [visibleChannels, mergedEpgInput])

  const revealMoreDirectoryChannels = () => {
    setVisibleCount((prev) => {
      const next = Math.min(prev + DIRECTORY_INITIAL_VISIBLE, directoryPool.length, DIRECTORY_MAX_CHANNELS)
      return next > prev ? next : prev
    })
  }

  useEffect(() => {
    const sentinel = sentinelRef.current
    const chRoot = isTvEnv ? tvRowRef.current : chWallRef.current
    if (!hasMoreChannels || !sentinel || !chRoot || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          revealMoreDirectoryChannels()
        }
      },
      { root: chRoot, rootMargin: '0px 180px 0px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [isTvEnv, hasMoreChannels, directoryPool.length])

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
                src={upgradeHeroImageUrl(displaySlide.backdrop)}
                alt=""
                class={displaySlide.isLogoBackdrop ? 'is-station-logo-art' : ''}
                decoding="async"
                fetchPriority="high"
                onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, displaySlide.backdrop, true)}
              />
            </div>
          )}

          <div key={`hulu-copy-${displaySlide.id}`} class="hero-content hulu-live-hero-copy spotlight-fade-stage">
            <div class="hero-badge-row">
              <span class="badge-tag">{displaySlide.timeWindowLabel}</span>
              <div class="hulu-hero-network-pill">
                {displaySlide.channelLogo ? (
                  <img
                    src={sanitizeImageUrl(displaySlide.channelLogo)}
                    alt={displaySlide.channelName}
                    class="hulu-hero-network-logo"
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <span class="hulu-hero-network-text">{displaySlide.channelName}</span>
                )}
              </div>
            </div>
            <h1 class="hero-title hulu-hero-title">{displaySlide.title}</h1>
            <div class="hero-meta hulu-hero-meta">{displaySlide.metaLine}</div>
            <p class="hero-desc hulu-hero-desc">
              {!isPlaceholderDescription(displaySlide.description)
                ? displaySlide.description
                : `Live broadcast on ${displaySlide.channelName} — click Watch Live to tune in.`}
            </p>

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

              {!isTvEnvironment() && heroSpotlight.total > 1 && (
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

      {/* 2. Minimalist Live & Upcoming Discovery Shelves (Movies, Series & Primetime) */}
      {(() => {
        const discovery = buildLiveTvDiscoveryShelves({
          channels: effectiveChannels,
          epgRows: mergedEpgInput,
          popularUpcoming: popularUpcomingItems,
          maxPerRow: 20,
        })
        const renderDiscoveryRow = (title: string, eyebrow: string, cards: typeof discovery.onNowMoviesSeries) => {
          if (cards.length === 0) return null
          return (
            <section class="content-section">
              <div class="section-header">
                <div>
                  <div class="eyebrow-tag">{eyebrow}</div>
                  <h2 class="section-title">{title}</h2>
                </div>
              </div>
              <ScrollableRow label={title}>
                {cards.map((card, idx) => (
                  <MatchPosterCard
                    key={card.id}
                    title={card.title}
                    subtitle={`${card.channelName} • ${card.description}`}
                    statusText={card.badge}
                    statusTone={card.isLiveNow ? 'live' : 'upcoming'}
                    rightBadge={card.category.slice(0, 10).toUpperCase()}
                    coverUrl={card.backdrop && card.backdrop !== card.channelLogo ? card.backdrop : ''}
                    fallbackCoverUrl=""
                    channelLogo={card.channelLogo}
                    programCategory={card.category}
                    variantClass={['sport-cl', 'sport-nba', 'sport-pl', 'sport-f1'][idx % 4]}
                    onClick={() => openStation(card.channelId, card.channelName, card.title, card.backdrop)}
                  />
                ))}
              </ScrollableRow>
            </section>
          )
        }
        return (
          <>
            {renderDiscoveryRow('On Now — Movies & Series', 'AIRING RIGHT NOW', discovery.onNowMoviesSeries)}
            {renderDiscoveryRow('Starting Next (Next 2 Hours)', 'COMING UP SHORTLY', discovery.startingNext2h)}
            {renderDiscoveryRow("Tonight's Primetime", 'NEXT 2–8 HOURS', discovery.tonightPrimetime)}
          </>
        )
      })()}

      {/* 3. Hulu-Style Underline Category Tabs Bar + Timeline Pager */}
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
            <input
              type="search"
              class="livetv-search-input"
              aria-label="Search channels, shows, or teams"
              placeholder="Search team, show, or channel (e.g. Arsenal)…"
              value={liveSearchQuery}
              onInput={(e) => setLiveSearchQuery((e.target as HTMLInputElement).value)}
            />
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
            <button type="button" class="btn-secondary compact-btn pin-channels-action-btn" onClick={onManageChannels}>
              + Pin Channels ({sourceModeLabel}{pinnedChannelIds.length > 0 ? ` · ${pinnedChannelIds.length}` : ''})
            </button>
          </div>
        </div>

        {/* Inline Live TV Channel / Team / Match Search Matches */}
        {liveSearchQuery.trim() !== '' && (
          <div class="livetv-search-results-box">
            <div class="section-header" style="margin-bottom: 10px">
              <div>
                <div class="eyebrow-tag">MATCHING VIU, IPTV &amp; LIVE SCHEDULES</div>
                <h3 class="section-title" style="font-size: 1.05rem">
                  Channels Showing “{liveSearchQuery.trim()}” ({matchedSearchChannels.length})
                </h3>
              </div>
              <button
                type="button"
                class="btn-secondary compact-btn"
                onClick={() => setLiveSearchQuery('')}
              >
                Clear ✕
              </button>
            </div>
            {matchedSearchChannels.length === 0 ? (
              <div class="admin-user-sub">No active Viu, IPTV, or EPG channels matched “{liveSearchQuery.trim()}”.</div>
            ) : (
              <div class="channels-row">
                {matchedSearchChannels.slice(0, 24).map(({ channel, matchReason, isFixtureMatch }) => (
                  <button
                    key={`ltv-srch-${channel.id}`}
                    type="button"
                    tabIndex={0}
                    class="channel-tile"
                    onClick={() =>
                      openStation(channel.id, channel.name, matchReason || channel.nowPlaying, channel.nowIcon || channel.logoUrl)
                    }
                  >
                    <div class="channel-box">
                      <span class={`live-dot ${isViuChannel(channel) || isFixtureMatch ? '' : channel.dot === 'red' ? 'red' : ''}`} />
                      {channel.logoUrl ? (
                        <img
                          src={sanitizeImageUrl(channel.logoUrl)}
                          alt={channel.name}
                          class="ch-logo-img"
                          loading="lazy"
                          decoding="async"
                          onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                          onError={(e: Event) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      ) : (
                        <div class={`ch-logo ${channel.logoClass}`}>{channel.logoText}</div>
                      )}
                    </div>
                    <div class="ch-name">
                      {cleanChannelDisplayName(channel.name)}
                      {matchReason ? ` • ${matchReason}` : ''}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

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

                  {visibleEpgRows.map(({ channel, slots }) => {
                    const layoutSlots = computeTimelineLayoutSlots(
                      slots ?? [],
                      windowStartMs,
                      TOTAL_MINS,
                      PX_PER_MIN,
                    )
                    return (
                      <div key={channel.id} class="epg-track-row">
                        <div class="epg-now-needle hulu-now-needle" style={`left: ${nowNeedlePx}px`} aria-hidden="true" />
                        {layoutSlots.map(({ slot, geom }) => {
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
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 4. Live & Upcoming Today (BARB Top 50, Nielsen Top 10, TVMaze Networks + Football, Fights, Tennis, Boxing, F1 matched to Available Channels) */}
      {(filteredPopularUpcoming.length > 0 || activeFixtures.length > 0 || primarySportsCards.length > 0 || orderedPrograms.length > 0) && (
        <section class="content-section">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">ON NOW • LIVE MATCHES &amp; ACTIVE BROADCASTS</div>
              <h2 class="section-title">Live &amp; Upcoming Today</h2>
            </div>
          </div>
          <div class="row-carousel">
            <div ref={horizTrackRef} class="row-track">
              {filteredPopularUpcoming.map((item) => {
                const matchedCh = effectiveChannels.find((c) => c.id === item.channelId)
                const chLogo = item.channelLogoUrl || matchedCh?.logoUrl || ''
                const resolvedMeta = programMetaMap[item.title.trim().toLowerCase()]
                const isBlockedArtworkHost = (u?: string) => Boolean(u && /tvguide\.com/i.test(u))
                const bgArt =
                  (!isBlockedArtworkHost(item.backdrop) ? item.backdrop : '') ||
                  item.posterUrl ||
                  resolvedMeta?.backdropUrl ||
                  resolvedMeta?.posterUrl ||
                  matchedCh?.nowIcon ||
                  chLogo ||
                  item.backdrop ||
                  ''
                const showDesc =
                  (!isGenericLiveDescription(item.description, item.channelName) && item.description) ||
                  resolvedMeta?.description ||
                  ''
                const logoText = matchedCh?.logoText || item.channelName.slice(0, 3).toUpperCase()
                const logoClass = matchedCh?.logoClass || 'c-blue'
                return (
                  <button
                    key={`pop-up-${item.id}`}
                    type="button"
                    tabIndex={0}
                    class="guide-card live-merged-guide interactive-card"
                    onMouseEnter={() => {
                      if (matchedCh) {
                        highlightStation(
                          buildChannelSpotlightSlide(matchedCh, {
                            id: item.id,
                            title: item.title,
                            description: showDesc || item.description || item.subtitle,
                            category: item.category,
                            startOffsetMins: 0,
                            durationMins: 60,
                            startTime: item.startTime || new Date(windowStartMs).toISOString(),
                            endTime: item.endTime || new Date(windowStartMs + 60 * 60000).toISOString(),
                            progressPct: matchedCh.nowProgressPct ?? 35,
                            isLiveNow: item.isLiveNow,
                            backdrop: bgArt,
                            ambient: item.ambient || 'rgba(56, 102, 184, 0.28)',
                          }),
                        )
                      } else if (item.ambient) {
                        onHoverAmbient(item.ambient)
                      }
                    }}
                    onMouseLeave={() => {
                      onHoverAmbient('')
                      heroSpotlight.resume()
                    }}
                    onFocus={() => {
                      if (matchedCh) {
                        highlightStation(buildChannelSpotlightSlide(matchedCh, findPrimarySlotForChannel(matchedCh.id)))
                      }
                    }}
                    onClick={() =>
                      openStation(item.channelId, item.channelName, item.title, bgArt, {
                        streamUrl: item.streamUrl,
                        sourceType: item.sourceType,
                        logoUrl: chLogo,
                      })
                    }
                  >
                    <div class={`guide-card-bg${bgArt ? '' : ' no-art'}`}>
                      {bgArt && (
                        <img
                          src={sanitizeImageUrl(bgArt)}
                          alt={item.title}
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
                        <span class={`guide-time-pill${item.isLiveNow ? ' live' : ''}`}>
                          {item.isLiveNow ? '● ON NOW' : formatLocalScheduleLabel({ iso: item.startTime, isLive: false, fallback: item.timeLabel })}
                        </span>
                        <span class="guide-cat-pill">{item.sourceBadge}</span>
                      </div>
                      <div class="guide-card-bottom">
                        <div class="guide-station-row">
                          {chLogo ? (
                            <img
                              src={sanitizeImageUrl(chLogo)}
                              alt={item.channelName}
                              class="ch-logo mini-logo"
                              loading="lazy"
                              decoding="async"
                              style="object-fit:contain;background:rgba(8,14,26,0.72);padding:2px;"
                              onError={(e: Event) => {
                                ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                              }}
                            />
                          ) : (
                            <span class={`ch-logo mini-logo ${logoClass}`}>{logoText}</span>
                          )}
                          <span class="guide-station-name">{item.channelName}</span>
                        </div>
                        <div class="guide-program-title">{item.title}</div>
                        {showDesc && <div class="guide-program-desc">{showDesc}</div>}
                      </div>
                    </div>
                  </button>
                )
              })}
              {(activeTab === 'all' || activeTab === 'Sports') && activeFixtures.map((fx, idx) => {
                const matchedCh = fx.matchedChannels?.[0]
                const localClock = formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.timeLabel)
                const localStatus = fx.isLive
                  ? fx.statusText
                  : formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: localClock || fx.statusText })
                return (
                <MatchPosterCard
                  key={`fx-livetv-${fx.id}`}
                  wide={false}
                  title={fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title}
                  subtitle={`${fx.competition} • ${matchedCh ? matchedCh.channelName : localStatus}`}
                  statusText={localStatus}
                  statusTone={fx.isLive ? 'live' : 'upcoming'}
                  rightBadge={matchedCh ? matchedCh.channelName : fx.isEpl ? 'EPL' : fx.isUcl ? 'UCL' : localClock}
                  footerText={matchedCh ? `Watch on ${matchedCh.channelName}` : fx.isLive ? 'Stream Live Now • HD' : `Kickoff ${localClock}`}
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
                  onClick={() => {
                    if (matchedCh?.streamUrl) {
                      openStation(matchedCh.channelId, matchedCh.channelName, fx.title, fx.coverUrl || matchedCh.logoUrl, {
                        streamUrl: matchedCh.streamUrl,
                        sourceType: matchedCh.sourceType,
                        logoUrl: matchedCh.logoUrl,
                      })
                      return
                    }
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
                  }}
                />
                )
              })}
              {(activeTab === 'all' || activeTab === 'Sports') && upcomingFixtures.filter((fx) => !fx.isLive && !isFixtureLiveOrStartingSoon(fx)).slice(0, 6).map((fx) => {
                const matchedCh = fx.matchedChannels?.[0]
                const isReminded = reminderIdSet.has(fx.id)
                return (
                  <div key={`upfx-livetv-${fx.id}`} class="guide-card live-merged-guide interactive-card upcoming-livetv-card">
                    <div class={`guide-card-bg${fx.coverUrl || fx.homeLogo ? '' : ' no-art'}`}>
                      {(fx.coverUrl || fx.homeLogo) && (
                        <img
                          src={sanitizeImageUrl(fx.coverUrl || fx.homeLogo)}
                          alt={fx.title}
                          loading="lazy"
                          decoding="async"
                          onError={(e: Event) => {
                            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                          }}
                        />
                      )}
                      <div class="guide-card-scrim" />
                    </div>
                    <div class="guide-card-body">
                      <div class="guide-card-top">
                        <span class="guide-time-pill">
                          {formatLocalScheduleLabel({ iso: fx.kickoffIso, unixSec: fx.matchTime, isLive: fx.isLive, fallback: fx.statusText })}
                        </span>
                        {onToggleMatchReminder && (
                          <button
                            type="button"
                            class={`remind-bell-btn${isReminded ? ' active' : ''}`}
                            aria-label={isReminded ? `Cancel reminder for ${fx.title}` : `Remind me for ${fx.title}`}
                            title={isReminded ? 'Reminder set' : 'Remind me 15m before kickoff'}
                            onClick={(e) => {
                              e.stopPropagation()
                              onToggleMatchReminder({
                                fixtureId: fx.id,
                                matchTitle: fx.title,
                                competition: fx.competition,
                                homeTeam: fx.homeTeam,
                                awayTeam: fx.awayTeam,
                                channelId: matchedCh?.channelId,
                                channelName: matchedCh?.channelName || fx.broadcasters?.[0],
                                kickoffIso: fx.kickoffIso,
                              })
                            }}
                          >
                            {isReminded ? '🔔 Set' : '🔔 Remind'}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        class="guide-card-bottom upcoming-livetv-open"
                        onClick={() => {
                          if (matchedCh?.streamUrl) {
                            openStation(matchedCh.channelId, matchedCh.channelName, fx.title, matchedCh.logoUrl, {
                              streamUrl: matchedCh.streamUrl,
                              sourceType: matchedCh.sourceType,
                              logoUrl: matchedCh.logoUrl,
                            })
                            return
                          }
                          if (fx.mirrors && fx.mirrors.length > 0) {
                            onPlay({
                              title: fx.title,
                              subtitle: `${fx.competition} • ${fx.statusText}`,
                              backdrop: fx.coverUrl || fx.homeLogo || fx.competitionLogo || '',
                              progress: 0,
                              timeText: fx.timeLabel,
                              league: fx.competition,
                              sportsReplayMirrors: fx.mirrors.map((m) => ({
                                label: m.label,
                                url: m.url,
                                embedUrl: m.embedUrl,
                              })),
                            })
                            return
                          }
                          if (onToggleMatchReminder) {
                            onToggleMatchReminder({
                              fixtureId: fx.id,
                              matchTitle: fx.title,
                              competition: fx.competition,
                              homeTeam: fx.homeTeam,
                              awayTeam: fx.awayTeam,
                              channelName: fx.broadcasters?.[0],
                              kickoffIso: fx.kickoffIso,
                            })
                          }
                        }}
                      >
                        <div class="guide-station-row">
                          <span class="guide-station-name">
                            {matchedCh?.channelName || fx.broadcasters?.[0] || fx.competition}
                          </span>
                        </div>
                        <div class="guide-program-title">{fx.title}</div>
                        <div class="guide-program-desc">{fx.competition}</div>
                      </button>
                    </div>
                  </div>
                )
              })}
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
                        {prog.description && !isGenericLiveDescription(prog.description, prog.channelName) && (
                          <div class="guide-program-desc">{prog.description}</div>
                        )}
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

      {/* 5. All Channels Row (10 Visible Initially, Scrollable & Lazy-Loaded with EPG up to 30) */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              FAVOURITES &amp; LOCAL PRIORITY • SHOWING {visibleChannels.length} OF {directoryPool.length}
              {hasMoreChannels ? ' (SCROLL RIGHT FOR MORE)' : ''}
            </div>
            <h2 class="section-title">All Channels</h2>
          </div>
          {directoryPool.length > DIRECTORY_INITIAL_VISIBLE && !isTvEnv && (
            <div class="epg-scroll-controls">
              <button
                type="button"
                class="genre-cycle-btn"
                aria-label="Scroll channels left"
                onClick={() => chWallRef.current?.scrollBy({ left: -480, behavior: tvScrollBehavior() })}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <button
                type="button"
                class="genre-cycle-btn"
                aria-label="Scroll channels right"
                onClick={() => {
                  if (hasMoreChannels) revealMoreDirectoryChannels()
                  window.requestAnimationFrame(() => chWallRef.current?.scrollBy({ left: 480, behavior: tvScrollBehavior() }))
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            </div>
          )}
        </div>

        <div class="row-carousel">
          {isTvEnv ? (
            <div
              ref={tvRowRef}
              class="channels-row"
              onScroll={(e) => {
                const el = e.currentTarget as HTMLDivElement
                if (hasMoreChannels && el.scrollLeft + el.clientWidth >= el.scrollWidth - 180) {
                  revealMoreDirectoryChannels()
                }
              }}
            >
              {visibleChannels.map((ch) => {
                const isPinned = pinnedChannelIds.includes(ch.id)
                return (
                  <button
                    key={`ch-tv-${ch.id}`}
                    type="button"
                    tabIndex={0}
                    class="channel-tile"
                    onFocus={(e) => {
                      highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))
                      if (hasMoreChannels) {
                        const idx = visibleChannels.findIndex((x) => x.id === ch.id)
                        if (idx >= visibleChannels.length - 3) {
                          revealMoreDirectoryChannels()
                        }
                      }
                      void e
                    }}
                    onMouseEnter={() => highlightStation(buildChannelSpotlightSlide(ch, findPrimarySlotForChannel(ch.id)))}
                    onClick={() => openStation(ch.id, ch.name, ch.nowPlaying, ch.nowIcon || ch.logoUrl)}
                  >
                    <div class="channel-box">
                      <span class={`live-dot ${ch.dot === 'red' ? 'red' : ''}`} />
                      {isPinned && <span class="channel-pin-badge" aria-label="Pinned channel">★</span>}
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
                    <div class="ch-name">{cleanChannelDisplayName(ch.name)}</div>
                  </button>
                )
              })}
              {hasMoreChannels && <div ref={sentinelRef} class="horiz-sentinel" aria-hidden="true" />}
            </div>
          ) : (
            <div
              ref={chWallRef}
              class="channel-wall-track"
              onScroll={(e) => {
                const el = e.currentTarget as HTMLDivElement
                if (hasMoreChannels && el.scrollLeft + el.clientWidth >= el.scrollWidth - 180) {
                  revealMoreDirectoryChannels()
                }
              }}
            >
              {visibleChannels.map((ch) => {
                const tileKey = `ch-${ch.id}`
                const isFlipped = flipLeftKey === tileKey
                const isPinned = pinnedChannelIds.includes(ch.id)
                const isLocal = isLocalLiveChannel(ch)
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
                    {onTogglePinChannel && (
                      <button
                        type="button"
                        tabIndex={-1}
                        class={`channel-pin-btn${isPinned ? ' is-pinned' : ''}`}
                        title={isPinned ? `Unfavourite ${ch.name}` : `Favourite ${ch.name} (adds to EPG)`}
                        aria-label={isPinned ? `Unfavourite ${ch.name}` : `Favourite ${ch.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onTogglePinChannel(ch.id)
                        }}
                      >
                        {isPinned ? '★' : '☆'}
                      </button>
                    )}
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
                          <span class="channel-expand-title">{cleanChannelDisplayName(ch.name)}</span>
                          {ch.number && <span class="channel-expand-num">CH {ch.number}</span>}
                        </div>
                        <div class="channel-expand-now">
                          {ch.nowPlaying ? `Now: ${ch.nowPlaying}` : 'Live Broadcast'}
                        </div>
                        {ch.nextUp && <div class="channel-expand-next">Next: {ch.nextUp}</div>}
                        <div class="channel-expand-meta">
                          {isPinned && <span class="popular-tag">FAVOURITE</span>}
                          {isLocal && <span class="taste-tag">LOCAL</span>}
                          {!isPinned && ch.popular && <span class="popular-tag">POPULAR</span>}
                          {ch.category && <span class="channel-cat-badge">{ch.category}</span>}
                        </div>
                      </div>
                    </button>
                  </div>
                )
              })}
              {hasMoreChannels && <div ref={sentinelRef} class="horiz-sentinel" aria-hidden="true" />}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

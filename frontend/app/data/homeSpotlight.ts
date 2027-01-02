import type {
  ApiMediaItem,
  EpgRowDTO,
  LiveChannelDTO,
  LivePopularUpcomingItemDTO,
  MatchFixtureDTO,
  MatchedBroadcastChannelDTO,
} from './apiClient'
import type { TitleItem } from './catalog'
import type { TasteProfile } from './personalization'
import { isNonEnglishBroadcastChannel } from './mediaSeparation.ts'
import { cleanChannelDisplayName, isViuChannel, normalizeTeamKey } from './sportsSearch.ts'

const NON_EUROPEAN_OR_LOWER_COMP_RE =
  /\b(china|chinese|afc|asian|asia|caf|african|africa|concacaf|conmebol|ofc|oceania|arab|gulf|women|wsl|ladies|u17|u18|u19|u20|u21|u23|youth|reserve|academy|friendly|amateur|futsal|esport|virtual)\b/i

const TOP_FLIGHT_POPULAR_CLUB_KEYS = new Set<string>([
  'arsenal',
  'liverpool',
  'manchestercity',
  'chelsea',
  'manchesterunited',
  'tottenhamhotspur',
  'newcastleunited',
  'astonvilla',
  'westhamunited',
  'brighton',
  'crystalpalace',
  'everton',
  'nottinghamforest',
  'fulham',
  'brentford',
  'bournemouth',
  'wolverhampton',
  'wolves',
  'leicestercity',
  'realmadrid',
  'barcelona',
  'atleticomadrid',
  'sevilla',
  'athleticbilbao',
  'athleticclub',
  'villarreal',
  'realsociedad',
  'bayernmunich',
  'dortmund',
  'borussiadortmund',
  'bayerleverkusen',
  'rbleipzig',
  'parissaintgermain',
  'marseille',
  'olympiquedemarseille',
  'lyon',
  'olympiquelyonnais',
  'monaco',
  'asmonaco',
  'lille',
  'intermilan',
  'milan',
  'juventus',
  'napoli',
  'asroma',
  'roma',
  'lazio',
  'atalanta',
  'fiorentina',
])

const POPULAR_ENTERTAINMENT_CHANNEL_KEYS = new Set<string>([
  'bbcone',
  'bbctwo',
  'itv1',
  'channel4',
  'hbo',
  'fx',
  'amc',
  'showtime',
  'starz',
  'tnt',
  'tbs',
  'usanetwork',
  'skyatlantic',
  'skymax',
  'citizentv',
  'ntvkenya',
  'ktn',
  'maishamagic',
  'maishamagiceast',
  'mzansimagic',
  'sabc1',
  'sabc2',
  'africamagic',
  'disneychannel',
  'cartoonnetwork',
])

function normalizeChannelLookup(name: string): string {
  return name
    .toLowerCase()
    .replace(/^(uk|us|usa|za|ke|sa|fr|es|de)\s*[:|-]\s*/i, '')
    .replace(/\|.*$/, '')
    .replace(/[^a-z0-9]/g, '')
}

function normalizeTitleMatchKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:s\d{1,2}e\d{1,2}|season\s*\d+|episode\s*\d+|ep\s*\d+|live|repeat|hd|4k)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function isGenericSlotTitle(title?: string, channelName?: string): boolean {
  const t = (title ?? '').trim().toLowerCase()
  if (!t || t.length < 3) return true
  if (t === (channelName ?? '').trim().toLowerCase()) return true
  return (
    t === 'live' ||
    t === 'live broadcast' ||
    t === 'no information' ||
    t === 'to be announced' ||
    t.endsWith(' live')
  )
}

export function isTopFlightMatchdayFixture(fx: MatchFixtureDTO, nowMs = Date.now()): boolean {
  const compLow = (fx.competition ?? '').trim().toLowerCase()
  if (NON_EUROPEAN_OR_LOWER_COMP_RE.test(compLow)) return false

  const isMajorComp =
    Boolean(fx.isEpl || fx.isUcl) ||
    compLow === 'premier league' ||
    compLow === 'english premier league' ||
    compLow === 'la liga' ||
    compLow === 'spanish la liga' ||
    compLow === 'bundesliga' ||
    compLow === 'german bundesliga' ||
    compLow === 'serie a' ||
    compLow === 'italian serie a' ||
    compLow === 'ligue 1' ||
    compLow === 'french ligue 1' ||
    compLow.includes('uefa champions league') ||
    compLow.includes('uefa europa league') ||
    compLow === 'fa cup' ||
    compLow === 'carabao cup' ||
    compLow === 'copa del rey' ||
    compLow === 'coppa italia' ||
    compLow === 'dfb-pokal' ||
    compLow === 'coupe de france'
  if (!isMajorComp) return false

  const hKey = normalizeTeamKey(fx.homeTeam)
  const aKey = normalizeTeamKey(fx.awayTeam)
  const hasTopClub = TOP_FLIGHT_POPULAR_CLUB_KEYS.has(hKey) || TOP_FLIGHT_POPULAR_CLUB_KEYS.has(aKey)
  if (!hasTopClub) return false

  if (fx.isLive) return true
  const kickoffMs = fx.kickoffIso ? Date.parse(fx.kickoffIso) : fx.matchTime ? fx.matchTime * 1000 : 0
  if (!kickoffMs || Number.isNaN(kickoffMs)) return false
  const diffHrs = (kickoffMs - nowMs) / 3600000
  const sameUtcDay = new Date(kickoffMs).toISOString().slice(0, 10) === new Date(nowMs).toISOString().slice(0, 10)
  return sameUtcDay || (diffHrs >= -2 && diffHrs <= 18)
}

export type HomeSpotlightSlide =
  | { kind: 'vod'; id: string; item: ApiMediaItem }
  | {
      kind: 'live_match'
      id: string
      fixture: MatchFixtureDTO
      matchedChannel?: MatchedBroadcastChannelDTO
      title: string
      subtitle: string
      badge: string
      timeText: string
      backdrop: string
    }
  | {
      kind: 'mylist_live_tv'
      id: string
      item: TitleItem
      channel: LiveChannelDTO
      slotTitle: string
      isLiveNow: boolean
      timeLabel: string
      badge: string
      backdrop: string
    }

/**
 * Builds the adaptive Homepage Hero spotlight:
 * - Expands beyond 7 slides (up to 10-11) on EPL/UCL top-flight matchdays with top-club games
 * - Adds up to 2 slides when a title from My List / Favorites is currently airing or upcoming on Live TV
 */
export function buildAdaptiveHomeSpotlight(opts: {
  baseVodItems: readonly ApiMediaItem[]
  fixtures: readonly MatchFixtureDTO[]
  upcomingFixtures?: readonly MatchFixtureDTO[]
  savedItems: readonly TitleItem[]
  liveChannels: readonly LiveChannelDTO[]
  epgRows?: readonly EpgRowDTO[]
  nowMs?: number
}): HomeSpotlightSlide[] {
  const nowMs = opts.nowMs ?? Date.now()
  const baseVod = opts.baseVodItems.slice(0, 7)

  const seenFx = new Set<string>()
  const combinedFixtures: MatchFixtureDTO[] = []
  for (const fx of [...opts.fixtures, ...(opts.upcomingFixtures ?? [])]) {
    if (!fx?.id || seenFx.has(fx.id)) continue
    seenFx.add(fx.id)
    const playable = (fx.matchedChannels?.length ?? 0) > 0 || (fx.mirrors?.length ?? 0) > 0
    if (playable && isTopFlightMatchdayFixture(fx, nowMs)) {
      combinedFixtures.push(fx)
    }
  }
  combinedFixtures.sort((a, b) => {
    if (a.isLive !== b.isLive) return a.isLive ? -1 : 1
    if (Boolean(a.matchedChannels?.length) !== Boolean(b.matchedChannels?.length)) {
      return a.matchedChannels?.length ? -1 : 1
    }
    return (b.priorityScore ?? 0) - (a.priorityScore ?? 0)
  })
  const matchSlides: HomeSpotlightSlide[] = combinedFixtures.slice(0, 3).map((fx) => {
    const ch = fx.matchedChannels?.[0]
    const chLabel = ch?.channelName || fx.broadcasters?.[0]
    return {
      kind: 'live_match',
      id: `spot-match-${fx.id}`,
      fixture: fx,
      matchedChannel: ch,
      title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
      subtitle: chLabel ? `${fx.competition} • Live on ${chLabel}` : `${fx.competition} • ${fx.statusText}`,
      badge: fx.isLive
        ? `● LIVE ${fx.isEpl ? 'PREMIER LEAGUE' : fx.isUcl ? 'CHAMPIONS LEAGUE' : fx.competition.toUpperCase()}`
        : `⚽ TODAY • ${fx.isEpl ? 'PREMIER LEAGUE' : fx.isUcl ? 'CHAMPIONS LEAGUE' : fx.competition.toUpperCase()}`,
      timeText: fx.isLive ? 'LIVE' : fx.timeLabel,
      backdrop: fx.coverUrl || fx.homeLogo || ch?.logoUrl || fx.competitionLogo || '/static/football-poster.jpg',
    }
  })

  // Cross-match My List / Favorites against live & upcoming 6h TV station schedules
  const channelById = new Map<string, LiveChannelDTO>(opts.liveChannels.map((c) => [c.id, c]))
  const epgByChannelId = new Map<string, EpgRowDTO['slots']>()
  for (const row of opts.epgRows ?? []) {
    if (row?.channel?.id && Array.isArray(row.slots)) {
      epgByChannelId.set(row.channel.id, row.slots)
    }
  }

  const savedLookup = opts.savedItems
    .map((it) => ({ item: it, key: normalizeTitleMatchKey(it.title) }))
    .filter((x) => x.key.length >= 4)

  const myListLiveSlides: HomeSpotlightSlide[] = []
  const usedSavedIds = new Set<string>()
  const horizonMs = nowMs + 6 * 3600000

  for (const saved of savedLookup) {
    if (myListLiveSlides.length >= 2) break
    if (usedSavedIds.has(saved.item.id)) continue
    let matchedSlide: HomeSpotlightSlide | null = null

    for (const ch of opts.liveChannels) {
      if (!ch.streamUrl) continue
      const slots = [...(ch.epgSlots ?? []), ...(epgByChannelId.get(ch.id) ?? [])]
      for (const sl of slots) {
        if (isGenericSlotTitle(sl.title, ch.name)) continue
        const slKey = normalizeTitleMatchKey(sl.title)
        if (!slKey || (slKey !== saved.key && !slKey.includes(saved.key) && !saved.key.includes(slKey))) {
          continue
        }
        const stMs = sl.startTime ? Date.parse(sl.startTime) : nowMs
        if (!sl.isLiveNow && (Number.isNaN(stMs) || stMs > horizonMs)) continue
        const fullCh = channelById.get(ch.id) ?? ch
        const timeLabel = sl.isLiveNow
          ? 'ON NOW'
          : sl.startTime
            ? `AT ${formatLocalClockTime(sl.startTime, 'UPCOMING')}`
            : 'UPCOMING'
        matchedSlide = {
          kind: 'mylist_live_tv',
          id: `spot-mylist-${saved.item.id}-${fullCh.id}`,
          item: saved.item,
          channel: fullCh,
          slotTitle: sl.title,
          isLiveNow: Boolean(sl.isLiveNow),
          timeLabel,
          badge: `FROM YOUR LIST • ${sl.isLiveNow ? 'ON NOW' : timeLabel} ON ${fullCh.name.toUpperCase()}`,
          backdrop: saved.item.backdrop || saved.item.poster || sl.backdrop || fullCh.nowIcon || fullCh.logoUrl || '',
        }
        break
      }
      if (!matchedSlide && ch.nowPlaying && !isGenericSlotTitle(ch.nowPlaying, ch.name)) {
        const nowKey = normalizeTitleMatchKey(ch.nowPlaying)
        if (nowKey && (nowKey === saved.key || nowKey.includes(saved.key) || saved.key.includes(nowKey))) {
          matchedSlide = {
            kind: 'mylist_live_tv',
            id: `spot-mylist-${saved.item.id}-${ch.id}`,
            item: saved.item,
            channel: ch,
            slotTitle: ch.nowPlaying,
            isLiveNow: true,
            timeLabel: 'ON NOW',
            badge: `FROM YOUR LIST • ON NOW ON ${ch.name.toUpperCase()}`,
            backdrop: saved.item.backdrop || saved.item.poster || ch.nowIcon || ch.logoUrl || '',
          }
        }
      }
      if (matchedSlide) break
    }
    if (matchedSlide) {
      usedSavedIds.add(saved.item.id)
      myListLiveSlides.push(matchedSlide)
    }
  }

  const extras: HomeSpotlightSlide[] = []
  const maxExtras = Math.max(matchSlides.length, myListLiveSlides.length)
  for (let i = 0; i < maxExtras; i++) {
    if (i < matchSlides.length) extras.push(matchSlides[i])
    if (i < myListLiveSlides.length) extras.push(myListLiveSlides[i])
  }

  const out: HomeSpotlightSlide[] = []
  const totalSlots = Math.min(11, baseVod.length + extras.length)
  let vodIdx = 0
  let extIdx = 0

  while (out.length < totalSlots && (vodIdx < baseVod.length || extIdx < extras.length)) {
    if (vodIdx < baseVod.length) {
      const it = baseVod[vodIdx++]
      out.push({ kind: 'vod', id: `spot-vod-${it.id}`, item: it })
    }
    if (out.length < totalSlots && extIdx < extras.length) {
      out.push(extras[extIdx++])
    }
  }
  return out
}

export interface HomeOnNowItem {
  id: string
  kind: 'fixture' | 'channel'
  channelId?: string
  channelName: string
  title: string
  backdrop: string
  ambient: string
  isLiveNow: boolean
  timeSlot: string
  endLabel?: string
  progressPct: number
  streamUrl?: string
  sourceType?: 'hls' | 'iframe' | 'direct_url' | 'video'
  mirrors?: string[]
  mirrorLabels?: string[]
  fixture?: MatchFixtureDTO
}

export function formatLocalClockTime(isoOrUnix?: string | number, fallback = ''): string {
  let ms = NaN
  if (typeof isoOrUnix === 'number' && Number.isFinite(isoOrUnix) && isoOrUnix > 0) {
    ms = isoOrUnix > 1e12 ? isoOrUnix : isoOrUnix * 1000
  } else if (typeof isoOrUnix === 'string' && isoOrUnix.trim()) {
    const trimmed = isoOrUnix.trim()
    if (/^\d{10,13}$/.test(trimmed)) {
      const n = Number(trimmed)
      ms = n > 1e12 ? n : n * 1000
    } else {
      ms = Date.parse(trimmed)
    }
  }
  if (!Number.isFinite(ms)) return fallback
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function formatLocalScheduleLabel(opts: {
  iso?: string
  unixSec?: number
  isLive?: boolean
  fallback?: string
  nowMs?: number
}): string {
  if (opts.isLive) return 'ON NOW'
  const rawTime = opts.iso || opts.unixSec
  let ms = NaN
  if (typeof rawTime === 'number' && Number.isFinite(rawTime) && rawTime > 0) {
    ms = rawTime > 1e12 ? rawTime : rawTime * 1000
  } else if (typeof rawTime === 'string' && rawTime.trim()) {
    ms = /^\d{10,13}$/.test(rawTime.trim())
      ? Number(rawTime.trim()) * (rawTime.trim().length <= 10 ? 1000 : 1)
      : Date.parse(rawTime.trim())
  }
  if (!Number.isFinite(ms)) return opts.fallback || 'UPCOMING'

  const d = new Date(ms)
  const localClock = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const now = new Date(opts.nowMs ?? Date.now())
  const diffMins = Math.round((ms - now.getTime()) / 60000)

  if (diffMins >= 0 && diffMins <= 90) {
    return diffMins <= 2 ? `Starting • ${localClock}` : `In ${diffMins}m • ${localClock}`
  }

  const sameLocalDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameLocalDay) {
    return `Today • ${localClock}`
  }

  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate()
  if (isTomorrow) {
    return `Tomorrow • ${localClock}`
  }

  const dayStr = d.toLocaleDateString([], { weekday: 'short' })
  return `${dayStr} • ${localClock}`
}

/**
 * Builds a concise scrollable "On Now" strip for My Channels & Live TV (up to 8 normalized items):
 * - Prioritizes top European live football when active
 * - Fills with popular entertainment channels airing verified live/upcoming mainstream international & local shows
 */
export function buildHomeOnNowStrip(opts: {
  liveFixtures: readonly MatchFixtureDTO[]
  popularUpcoming: readonly LivePopularUpcomingItemDTO[]
  epgRows: readonly EpgRowDTO[]
  channels: readonly LiveChannelDTO[]
  maxItems?: number
}): HomeOnNowItem[] {
  const maxItems = Math.max(1, Math.min(12, opts.maxItems ?? 8))
  const channelById = new Map(opts.channels.map((c) => [c.id, c]))
  const out: HomeOnNowItem[] = []
  const seenKeys = new Set<string>()

  const activeFootball = [...opts.liveFixtures]
    .filter((fx) => fx.isLive || fx.statusText.toLowerCase().includes('min') || fx.statusText.toLowerCase().includes('starting'))
    .sort((a, b) => Number(b.isLive) - Number(a.isLive) || (b.priorityScore ?? 0) - (a.priorityScore ?? 0))

  const footballLimit = activeFootball.length > 0 ? Math.min(3, activeFootball.length) : 0
  for (let i = 0; i < footballLimit && out.length < maxItems; i++) {
    const fx = activeFootball[i]
    const ch = fx.matchedChannels?.[0]
    seenKeys.add(`fx:${fx.title.toLowerCase()}`)
    out.push({
      id: `onnow-fx-${fx.id}`,
      kind: 'fixture',
      channelId: ch?.channelId,
      channelName: cleanChannelDisplayName(ch?.channelName || fx.competition),
      title: fx.scoreText ? `${fx.title} (${fx.scoreText})` : fx.title,
      backdrop: fx.coverUrl || fx.homeLogo || ch?.logoUrl || '',
      ambient: 'rgba(16, 135, 92, 0.3)',
      isLiveNow: fx.isLive,
      timeSlot: fx.isLive ? 'LIVE' : formatLocalClockTime(fx.kickoffIso || fx.matchTime, fx.statusText),
      progressPct: 100,
      streamUrl: ch?.streamUrl,
      sourceType: (ch?.sourceType as 'hls' | 'direct_url' | 'iframe' | undefined) ?? 'hls',
      mirrors: ch?.mirrors?.map((m) => m.streamUrl),
      mirrorLabels: ch?.mirrors?.map((m) => m.label),
      fixture: fx,
    })
  }

  type Candidate = { item: HomeOnNowItem; score: number }
  const entCandidates: Candidate[] = []

  for (const pop of opts.popularUpcoming) {
    if (!pop.channelId || isGenericSlotTitle(pop.title, pop.channelName)) continue
    if (pop.sourceKind === 'sports' || pop.category.toLowerCase() === 'sports') continue
    if (isNonEnglishBroadcastChannel({ name: pop.channelName, category: pop.category, title: pop.title })) continue
    const ch = channelById.get(pop.channelId)
    if (!ch?.streamUrl) continue
    if (isNonEnglishBroadcastChannel({ name: ch.name, category: ch.category, title: pop.title })) continue
    const cleanChName = cleanChannelDisplayName(ch.name || pop.channelName)
    const normCh = normalizeChannelLookup(cleanChName)
    let score = pop.popularity ?? 90
    if (pop.isLiveNow) score += 45
    if (pop.provider === 'viu' || isViuChannel(ch)) score += 35
    if (POPULAR_ENTERTAINMENT_CHANNEL_KEYS.has(normCh)) score += 30
    if (pop.category.toLowerCase() === 'entertainment' || pop.category.toLowerCase() === 'movies') score += 20
    entCandidates.push({
      score,
      item: {
        id: `onnow-pop-${pop.id}`,
        kind: 'channel',
        channelId: ch.id,
        channelName: cleanChName,
        title: pop.title,
        backdrop: pop.backdrop || pop.posterUrl || ch.nowIcon || ch.logoUrl || '',
        ambient: pop.ambient || 'rgba(56, 102, 184, 0.28)',
        isLiveNow: pop.isLiveNow,
        timeSlot: pop.isLiveNow ? 'ON NOW' : formatLocalClockTime(pop.startTime, pop.timeLabel || 'UPCOMING'),
        endLabel: formatLocalClockTime(pop.endTime),
        progressPct: ch.nowProgressPct ?? 40,
        streamUrl: ch.streamUrl,
        sourceType: ch.sourceType ?? 'hls',
        mirrors: ch.mirrors?.map((m) => m.streamUrl),
        mirrorLabels: ch.mirrors?.map((m) => m.label),
      },
    })
  }

  for (const row of opts.epgRows) {
    const ch = channelById.get(row.channel.id) ?? row.channel
    if (!ch?.streamUrl || (ch.category ?? '').toLowerCase() === 'sports') continue
    const slot = row.slots?.find((s) => s.isLiveNow) ?? row.slots?.[0]
    const progTitle = slot?.title || ch.nowPlaying || ''
    if (isNonEnglishBroadcastChannel({ name: ch.name, category: ch.category, title: progTitle })) continue
    const cleanChName = cleanChannelDisplayName(ch.name)
    if (isGenericSlotTitle(progTitle, cleanChName)) continue
    const normCh = normalizeChannelLookup(cleanChName)
    let score = ch.popularityScore ?? 60
    if (slot?.isLiveNow || ch.hasLiveEpg) score += 35
    if (isViuChannel(ch)) score += 35
    if (POPULAR_ENTERTAINMENT_CHANNEL_KEYS.has(normCh)) score += 28
    if ((ch.category ?? '').toLowerCase() === 'entertainment') score += 18
    entCandidates.push({
      score,
      item: {
        id: `onnow-epg-${ch.id}`,
        kind: 'channel',
        channelId: ch.id,
        channelName: cleanChName,
        title: progTitle,
        backdrop: slot?.backdrop || ch.nowIcon || ch.logoUrl || '',
        ambient: slot?.ambient || 'rgba(56, 102, 184, 0.28)',
        isLiveNow: Boolean(slot?.isLiveNow ?? true),
        timeSlot: slot?.isLiveNow ? 'ON NOW' : formatLocalClockTime(slot?.startTime, 'UPCOMING'),
        endLabel: formatLocalClockTime(slot?.endTime),
        progressPct: slot?.progressPct ?? ch.nowProgressPct ?? 35,
        streamUrl: ch.streamUrl,
        sourceType: ch.sourceType ?? 'hls',
        mirrors: ch.mirrors?.map((m) => m.streamUrl),
        mirrorLabels: ch.mirrors?.map((m) => m.label),
      },
    })
  }

  for (const ch of opts.channels) {
    if (!ch?.streamUrl) continue
    const cleanChName = cleanChannelDisplayName(ch.name)
    const progTitle = ch.nowPlaying || ''
    if (!progTitle || isGenericSlotTitle(progTitle, cleanChName)) continue
    if (isNonEnglishBroadcastChannel({ name: ch.name, category: ch.category, title: progTitle })) continue
    const normCh = normalizeChannelLookup(cleanChName)
    let score = (ch.popularityScore ?? 45) + (isViuChannel(ch) ? 25 : 0)
    if (POPULAR_ENTERTAINMENT_CHANNEL_KEYS.has(normCh)) score += 24
    if ((ch.category ?? '').toLowerCase() === 'sports') score -= 10
    entCandidates.push({
      score,
      item: {
        id: `onnow-ch-${ch.id}`,
        kind: 'channel',
        channelId: ch.id,
        channelName: cleanChName,
        title: progTitle,
        backdrop: ch.nowIcon || ch.logoUrl || '',
        ambient: 'rgba(56, 102, 184, 0.28)',
        isLiveNow: true,
        timeSlot: 'ON NOW',
        endLabel: formatLocalClockTime(ch.nowEnd),
        progressPct: ch.nowProgressPct ?? 35,
        streamUrl: ch.streamUrl,
        sourceType: ch.sourceType ?? 'hls',
        mirrors: ch.mirrors?.map((m) => m.streamUrl),
        mirrorLabels: ch.mirrors?.map((m) => m.label),
      },
    })
  }

  entCandidates.sort((a, b) => b.score - a.score)
  for (const cand of entCandidates) {
    if (out.length >= maxItems) break
    const fam = normalizeChannelLookup(cand.item.channelName)
    const tKey = normalizeTitleMatchKey(cand.item.title)
    if (seenKeys.has(`ch:${fam}`) || (tKey && seenKeys.has(`title:${tKey}`))) continue
    seenKeys.add(`ch:${fam}`)
    if (tKey) seenKeys.add(`title:${tKey}`)
    out.push(cand.item)
  }

  return out
}

export type HomeFeedCard =
  | { kind: 'fixture'; id: string; fixture: MatchFixtureDTO }
  | { kind: 'live_show'; id: string; item: LivePopularUpcomingItemDTO; channel?: LiveChannelDTO }
  | { kind: 'football_replay'; id: string; entry: { kind: 'replay' | 'highlight'; id: string; item: unknown } }

/**
 * Option A: Single balanced interleaved row combining live/today football + upcoming/live TV shows/movies + freshest football replays/highlights.
 * - Matchdays: ~50% Football / ~50% Live & Upcoming TV Shows/Movies (max 14 cards)
 * - Non-Matchdays: ~65% Live & Upcoming TV Shows/Movies / ~35% Freshest Football Replays & Highlights (max 14 cards)
 */
export function buildBalancedLiveTvAndFootballRow<T extends { kind: 'replay' | 'highlight'; id: string; item: unknown }>(opts: {
  liveFixtures: readonly MatchFixtureDTO[]
  upcomingFixtures: readonly MatchFixtureDTO[]
  popularUpcoming: readonly LivePopularUpcomingItemDTO[]
  channels: readonly LiveChannelDTO[]
  footballReplaysAndHighlights: readonly T[]
  tasteProfile?: TasteProfile
  savedIds?: ReadonlySet<string>
  maxCards?: number
  nowMs?: number
}): HomeFeedCard[] {
  const maxCards = opts.maxCards ?? 14
  const nowMs = opts.nowMs ?? Date.now()
  const channelById = new Map(opts.channels.map((c) => [c.id, c]))

  // 1. Live or today's top football fixtures
  const seenFx = new Set<string>()
  const todayFootball: MatchFixtureDTO[] = []
  for (const fx of [...opts.liveFixtures, ...opts.upcomingFixtures]) {
    if (!fx?.id || seenFx.has(fx.id)) continue
    seenFx.add(fx.id)
    const kickMs = fx.kickoffIso ? Date.parse(fx.kickoffIso) : fx.matchTime ? fx.matchTime * 1000 : 0
    const within24h = fx.isLive || (kickMs > 0 && kickMs - nowMs <= 24 * 3600000 && kickMs - nowMs >= -2 * 3600000)
    if (within24h) todayFootball.push(fx)
  }
  todayFootball.sort((a, b) => Number(b.isLive) - Number(a.isLive) || (b.priorityScore ?? 0) - (a.priorityScore ?? 0))

  // 2. Popular live & upcoming non-sports TV programmes (series, movies, entertainment, kids, news)
  const seenShowFam = new Set<string>()
  const rankedShows = opts.popularUpcoming
    .filter(
      (it) =>
        it.sourceKind !== 'sports' &&
        it.category.toLowerCase() !== 'sports' &&
        !isGenericSlotTitle(it.title, it.channelName) &&
        !isNonEnglishBroadcastChannel({ name: it.channelName, category: it.category, title: it.title }),
    )
    .map((it) => {
      let score = it.popularity ?? 90
      if (it.provider === 'viu' || it.channelId.startsWith('viu_')) score += 30
      if (!it.isLiveNow) score += 12 // surface fresh upcoming live TV airings alongside On Now
      const tLow = it.title.toLowerCase()
      for (const kw of opts.tasteProfile?.topGenres ?? []) {
        if (it.category.toLowerCase().includes(kw.toLowerCase()) || tLow.includes(kw.toLowerCase())) {
          score += 18
        }
      }
      return { item: it, score }
    })
    .sort((a, b) => b.score - a.score)

  const liveShowCards: HomeFeedCard[] = []
  for (const entry of rankedShows) {
    const fam = normalizeChannelLookup(entry.item.channelName)
    const tKey = normalizeTitleMatchKey(entry.item.title)
    if (seenShowFam.has(fam) || (tKey && seenShowFam.has(`t:${tKey}`))) continue
    seenShowFam.add(fam)
    if (tKey) seenShowFam.add(`t:${tKey}`)
    liveShowCards.push({
      kind: 'live_show',
      id: `tvshow-${entry.item.id}`,
      item: entry.item,
      channel: channelById.get(entry.item.channelId),
    })
  }

  const footballCards: HomeFeedCard[] = [
    ...todayFootball.slice(0, 6).map((fx): HomeFeedCard => ({ kind: 'fixture', id: `fxcard-${fx.id}`, fixture: fx })),
    ...opts.footballReplaysAndHighlights.slice(0, 8).map((entry): HomeFeedCard => ({
      kind: 'football_replay',
      id: `hlcard-${entry.id}`,
      entry,
    })),
  ]

  const isMatchday = todayFootball.length > 0
  const maxFootball = isMatchday ? Math.ceil(maxCards * 0.5) : Math.max(4, Math.floor(maxCards * 0.35))
  const maxShows = maxCards - Math.min(footballCards.length, maxFootball)

  const fbSlice = footballCards.slice(0, maxFootball)
  const showSlice = liveShowCards.slice(0, Math.max(maxShows, maxCards - fbSlice.length))

  const out: HomeFeedCard[] = []
  let fi = 0
  let si = 0
  const cadence = isMatchday ? ['fb', 'fb', 'tv', 'tv'] : ['tv', 'tv', 'fb', 'tv']
  let step = 0
  while (out.length < maxCards && (fi < fbSlice.length || si < showSlice.length)) {
    const pick = cadence[step % cadence.length]
    step++
    if (pick === 'fb') {
      if (fi < fbSlice.length) {
        out.push(fbSlice[fi++])
      } else if (si < showSlice.length) {
        out.push(showSlice[si++])
      }
    } else {
      if (si < showSlice.length) {
        out.push(showSlice[si++])
      } else if (fi < fbSlice.length) {
        out.push(fbSlice[fi++])
      }
    }
  }
  return out
}

import type {
  ApiMediaItem,
  EpgRowDTO,
  LiveChannelDTO,
  LivePopularUpcomingItemDTO,
} from './apiClient.ts'
import {
  classifyLiveChannelFamily,
  interleaveAllSources,
  isAfricanSpotlightItem,
  isNonEnglishBroadcastChannel,
  isPrivateAccountItem,
  matchesGenreKeywords,
  scorePopularLiveChannel,
} from './mediaSeparation.ts'
import { computePersonalTasteBonus, type TasteProfile } from './personalization.ts'
import { isPlaceholderDescription } from './playerMeta.ts'
import { cleanChannelDisplayName } from './sportsSearch.ts'

export interface HomeSectionPrefs {
  showAnimeOnHome: boolean
}

export const HOME_SECTIONS_STORAGE_KEY = 'streamos_home_sections_v1'
export const HOME_SECTIONS_EVENT = 'streamos:home-sections-changed'

const DEFAULT_HOME_SECTION_PREFS: HomeSectionPrefs = {
  showAnimeOnHome: false,
}

export function loadHomeSectionPrefs(): HomeSectionPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_HOME_SECTION_PREFS }
  try {
    const raw = window.localStorage.getItem(HOME_SECTIONS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_HOME_SECTION_PREFS }
    const parsed = JSON.parse(raw) as Partial<HomeSectionPrefs> | null
    return {
      showAnimeOnHome: Boolean(parsed?.showAnimeOnHome),
    }
  } catch {
    return { ...DEFAULT_HOME_SECTION_PREFS }
  }
}

export function saveHomeSectionPrefs(next: HomeSectionPrefs): void {
  if (typeof window === 'undefined') return
  const normalized: HomeSectionPrefs = {
    showAnimeOnHome: Boolean(next.showAnimeOnHome),
  }
  try {
    window.localStorage.setItem(HOME_SECTIONS_STORAGE_KEY, JSON.stringify(normalized))
  } catch {
    // ignore storage quota errors
  }
  try {
    window.dispatchEvent(new CustomEvent<HomeSectionPrefs>(HOME_SECTIONS_EVENT, { detail: normalized }))
  } catch {
    // ignore non-DOM environments
  }
}

export function normalizeShelfTitleKey(item: { id?: string; title?: string; format?: string }): string {
  const fmt = (item.format ?? '').toLowerCase() === 'series' ? 'series' : 'movie'
  const cleaned = (item.title ?? '')
    .toLowerCase()
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, ' ')
    .replace(/\s*\[(?:4k|uhd|fhd|hd|1080p|720p|sub|dub|multi)[^\]]*\]\s*/gi, ' ')
    .replace(/\b(?:4k|uhd|fhd|hd|1080p|720p|hdr|sub|dub)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  if (cleaned) return `${fmt}:${cleaned}`
  return `${fmt}:id:${(item.id ?? '').trim()}`
}

export function takeUniqueShelfItems<T extends { id?: string; title?: string; format?: string }>(
  candidates: readonly T[],
  seen: Set<string>,
  limit = 20,
): T[] {
  const out: T[] = []
  for (const item of candidates) {
    if (out.length >= limit) break
    const key = normalizeShelfTitleKey(item)
    const idKey = item.id ? `id:${item.id}` : ''
    if (seen.has(key) || (idKey && seen.has(idKey))) continue
    seen.add(key)
    if (idKey) seen.add(idKey)
    out.push(item)
  }
  return out
}

export interface CuratedShelf<T> {
  key: string
  title: string
  eyebrow: string
  items: T[]
}

const GENERIC_VIU_BADGES = new Set([
  'iptv',
  'my iptv',
  'viu',
  'skycast',
  'movie',
  'movies',
  'series',
  'vod',
  'live',
  'hd',
  'new',
  'trending',
  'real',
  'anime',
  'series & shows',
  'private library',
])

const VIU_HEADER_PRIORITY: Array<{ match: RegExp; weight: number }> = [
  { match: /noteworthy/i, weight: 100 },
  { match: /new\s*releases?|new\s*arrivals?/i, weight: 92 },
  { match: /recently\s*added/i, weight: 88 },
  { match: /4k|ultra\s*hd|uhd/i, weight: 84 },
  { match: /trending|popular/i, weight: 80 },
  { match: /critically|acclaimed|top\s*rated|award/i, weight: 76 },
  { match: /recent\s*episodes?|new\s*episodes?/i, weight: 74 },
]

function isViuOrPrivateItem(item: ApiMediaItem): boolean {
  const studio = (item.studio ?? '').trim().toLowerCase()
  const prov = (item.provider ?? '').trim().toLowerCase()
  return prov === 'iptv' || studio === 'viu' || studio === 'skycast' || (item.id ?? '').startsWith('viu_')
}

function scoreViuHeader(header: string): number {
  for (const rule of VIU_HEADER_PRIORITY) {
    if (rule.match.test(header)) return rule.weight
  }
  return 10
}

function normalizeHeaderKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function prettifyHeaderTitle(header: string): string {
  const trimmed = header.replace(/\s+/g, ' ').trim()
  if (!trimmed) return 'Curated Collection'
  if (trimmed === trimmed.toUpperCase() && trimmed.length > 4) {
    return trimmed
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .replace(/\b4k\b/gi, '4K')
      .replace(/\bUhd\b/g, 'UHD')
      .replace(/\bTv\b/g, 'TV')
  }
  return trimmed
}

export function buildViuCuratedShelves<T extends ApiMediaItem>(
  items: readonly T[],
  seen: Set<string>,
  opts?: { maxShelves?: number; maxItems?: number; minItems?: number; skipKeys?: ReadonlySet<string> },
): CuratedShelf<T>[] {
  const maxShelves = opts?.maxShelves ?? 4
  const maxItems = opts?.maxItems ?? 20
  const minItems = opts?.minItems ?? 4
  const skipKeys = opts?.skipKeys

  const groups = new Map<string, { label: string; items: T[] }>()
  for (const item of items) {
    if (!isViuOrPrivateItem(item)) continue
    const rawBadge = (item.badge ?? '').trim()
    if (!rawBadge) continue
    const lower = rawBadge.toLowerCase()
    if (GENERIC_VIU_BADGES.has(lower)) continue
    const key = normalizeHeaderKey(rawBadge)
    if (!key || (skipKeys && skipKeys.has(key))) continue
    const bucket = groups.get(key)
    if (bucket) {
      bucket.items.push(item)
    } else {
      groups.set(key, { label: prettifyHeaderTitle(rawBadge), items: [item] })
    }
  }

  const ordered = Array.from(groups.entries()).sort((a, b) => {
    const scoreDiff = scoreViuHeader(b[1].label) - scoreViuHeader(a[1].label)
    if (scoreDiff !== 0) return scoreDiff
    return b[1].items.length - a[1].items.length
  })

  const shelves: CuratedShelf<T>[] = []
  for (const [key, bucket] of ordered) {
    if (shelves.length >= maxShelves) break
    const picked = takeUniqueShelfItems(bucket.items, seen, maxItems)
    if (picked.length < minItems) {
      // Unmark items from skipped tiny shelf so later genre rows can still surface them
      for (const it of picked) {
        seen.delete(normalizeShelfTitleKey(it))
        if (it.id) seen.delete(`id:${it.id}`)
      }
      continue
    }
    shelves.push({
      key: `viu-${key}`,
      title: bucket.label,
      eyebrow: 'FROM VIU',
      items: picked,
    })
  }
  return shelves
}

export function selectViuSpotlightRow<T extends ApiMediaItem>(
  items: readonly T[],
  seen: Set<string>,
  limit = 20,
): CuratedShelf<T> | null {
  const shelves = buildViuCuratedShelves(items, seen, {
    maxShelves: 1,
    maxItems: limit,
    minItems: 3,
  })
  if (shelves.length === 0) return null
  const first = shelves[0]
  return {
    ...first,
    title: /noteworthy/i.test(first.title) ? 'Viu Spotlight • Noteworthy' : `Viu Spotlight • ${first.title}`,
    eyebrow: 'VIU SPOTLIGHT',
  }
}

export interface GenreShelfSpec {
  key: string
  title: string
  eyebrow: string
  keywords: readonly string[]
}

export const MOVIE_GENRE_SHELVES: readonly GenreShelfSpec[] = [
  { key: 'mv-action', title: 'Action & Adventure', eyebrow: 'HIGH OCTANE', keywords: ['action', 'adventure', 'martial'] },
  { key: 'mv-thriller', title: 'Thriller & Crime', eyebrow: 'SUSPENSE', keywords: ['thriller', 'crime', 'mystery', 'horror'] },
  { key: 'mv-comedy', title: 'Comedy', eyebrow: 'FEEL GOOD', keywords: ['comedy'] },
  { key: 'mv-scifi', title: 'Sci-Fi & Fantasy', eyebrow: 'OTHERWORLDS', keywords: ['sci-fi', 'science fiction', 'fantasy'] },
  { key: 'mv-drama', title: 'Drama', eyebrow: 'CHARACTER STORIES', keywords: ['drama', 'romance', 'biography', 'history'] },
  { key: 'mv-family', title: 'Family & Animation', eyebrow: 'ALL AGES', keywords: ['family', 'animation', 'kids'] },
  { key: 'mv-docs', title: 'Documentaries', eyebrow: 'NON-FICTION', keywords: ['documentary', 'docuseries'] },
]

export const SERIES_GENRE_SHELVES: readonly GenreShelfSpec[] = [
  { key: 'sr-drama', title: 'Drama', eyebrow: 'PRESTIGE TV', keywords: ['drama', 'romance'] },
  { key: 'sr-crime', title: 'Crime & Thriller', eyebrow: 'SUSPENSE & MYSTERY', keywords: ['crime', 'thriller', 'mystery', 'legal'] },
  { key: 'sr-scifi', title: 'Sci-Fi & Fantasy', eyebrow: 'IMAGINATIVE WORLDS', keywords: ['sci-fi', 'science fiction', 'fantasy', 'supernatural'] },
  { key: 'sr-comedy', title: 'Comedy', eyebrow: 'LAUGHS & SITCOMS', keywords: ['comedy', 'sitcom'] },
  { key: 'sr-reality', title: 'Reality & Docuseries', eyebrow: 'UNSCRIPTED & DOCS', keywords: ['reality', 'documentary', 'docuseries', 'history'] },
  { key: 'sr-kdrama', title: 'K-Drama & Asian Drama', eyebrow: 'GLOBAL DRAMA', keywords: ['korean', 'k-drama', 'kdrama', 'asian', 'chinese', 'japanese'] },
]

export const ANIME_GENRE_SHELVES: readonly GenreShelfSpec[] = [
  { key: 'an-action', title: 'Action & Cultivation', eyebrow: 'BATTLES & MARTIAL ARTS', keywords: ['action', 'cultivation', 'xianxia', 'wuxia', 'martial', 'shonen'] },
  { key: 'an-fantasy', title: 'Fantasy & Adventure', eyebrow: 'EPIC QUESTS', keywords: ['fantasy', 'adventure', 'isekai', 'magic', 'supernatural'] },
  { key: 'an-scifi', title: 'Sci-Fi & Mecha', eyebrow: 'CYBER & FUTURE', keywords: ['sci-fi', 'mecha', 'cyber', 'thriller', 'mystery'] },
  { key: 'an-movies', title: 'Anime Movies & Specials', eyebrow: 'FEATURES & OVAS', keywords: ['movie', 'film', 'special', 'ova'] },
]

export const HOME_GENRE_SHELVES: readonly GenreShelfSpec[] = [
  { key: 'hm-action', title: 'Action & Adventure', eyebrow: 'EXPLORE BY GENRE', keywords: ['action', 'adventure', 'martial', 'fantasy', 'dark fantasy', 'supernatural', 'magic', 'isekai', 'cultivation', 'superhero'] },
  { key: 'hm-thriller', title: 'Thriller & Crime', eyebrow: 'EXPLORE BY GENRE', keywords: ['thriller', 'crime', 'mystery', 'horror', 'suspense', 'psychological', 'cyberpunk'] },
  { key: 'hm-comedy', title: 'Comedy', eyebrow: 'EXPLORE BY GENRE', keywords: ['comedy', 'sitcom', 'family', 'stand-up'] },
  { key: 'hm-scifi', title: 'Sci-Fi & Fantasy', eyebrow: 'EXPLORE BY GENRE', keywords: ['sci-fi', 'science fiction', 'scifi', 'fantasy', 'dark fantasy', 'cyberpunk', 'supernatural', 'magic', 'isekai'] },
  { key: 'hm-drama', title: 'Drama', eyebrow: 'EXPLORE BY GENRE', keywords: ['drama', 'romance', 'romantic', 'k-drama', 'kdrama', 'j-drama', 'c-drama', 'slice of life', 'melodrama'] },
  { key: 'hm-animation', title: 'Top Rated Animation', eyebrow: 'EXPLORE BY GENRE', keywords: ['animation', 'animated', 'anime', 'donghua'] },
  { key: 'hm-docs', title: 'Documentaries', eyebrow: 'EXPLORE BY GENRE', keywords: ['documentary', 'docuseries', 'true crime', 'history', 'biography'] },
]

function itemMatchesKeywords(item: ApiMediaItem, keywords: readonly string[]): boolean {
  const hay = `${(item.genres ?? []).join(' ')} ${item.badge ?? ''} ${item.type ?? ''} ${item.format ?? ''} ${item.desc ?? ''}`.toLowerCase()
  return keywords.some((kw) => hay.includes(kw))
}

export function buildUniqueGenreShelves<T extends ApiMediaItem>(
  items: readonly T[],
  specs: readonly GenreShelfSpec[],
  seen: Set<string>,
  opts?: { maxItems?: number; minItems?: number; maxShelves?: number; preferredGenres?: readonly string[] },
): CuratedShelf<T>[] {
  const maxItems = opts?.maxItems ?? 20
  const minItems = opts?.minItems ?? 4
  const maxShelves = opts?.maxShelves ?? specs.length
  const prefList = (opts?.preferredGenres ?? []).map((g) => g.trim().toLowerCase()).filter(Boolean)

  let orderedSpecs: readonly GenreShelfSpec[] = specs
  if (prefList.length > 0) {
    const scored = specs
      .map((spec, idx) => {
        let bestRank = Number.MAX_SAFE_INTEGER
        let matchCount = 0
        prefList.forEach((pg, pIdx) => {
          const hit = spec.keywords.some((kw) => kw.includes(pg) || pg.includes(kw)) ||
            spec.title.toLowerCase().includes(pg)
          if (hit) {
            matchCount += 1
            if (pIdx < bestRank) bestRank = pIdx
          }
        })
        return { spec, matchCount, bestRank, idx }
      })
      .filter((entry) => entry.matchCount > 0)
    if (scored.length > 0) {
      scored.sort((a, b) =>
        b.matchCount !== a.matchCount
          ? b.matchCount - a.matchCount
          : a.bestRank !== b.bestRank
            ? a.bestRank - b.bestRank
            : a.idx - b.idx,
      )
      orderedSpecs = scored.map((e) => e.spec)
    }
  }

  const shelves: CuratedShelf<T>[] = []

  for (const spec of orderedSpecs) {
    if (shelves.length >= maxShelves) break
    const matched = items.filter((it) => itemMatchesKeywords(it, spec.keywords))
    const picked = takeUniqueShelfItems(matched, seen, maxItems)
    if (picked.length < minItems) {
      for (const it of picked) {
        seen.delete(normalizeShelfTitleKey(it))
        if (it.id) seen.delete(`id:${it.id}`)
      }
      continue
    }
    shelves.push({
      key: spec.key,
      title: spec.title,
      eyebrow: spec.eyebrow,
      items: picked,
    })
  }
  return shelves
}

function parseNumericRating(raw?: string): number {
  const m = String(raw ?? '').match(/(\d+(?:\.\d+)?)/)
  if (!m) return 0
  const n = Number.parseFloat(m[1])
  return Number.isFinite(n) && n <= 10 ? n : 0
}

export function selectCriticallyAcclaimed<T extends ApiMediaItem>(
  items: readonly T[],
  seen: Set<string>,
  limit = 20,
  profile?: TasteProfile | null,
): T[] {
  const scored = [...items].sort((a, b) => {
    const aAcc = /acclaim|award|top|oscar|emmy|classic/i.test(`${a.badge ?? ''} ${(a.priorityTags ?? []).join(' ')}`) ? 1 : 0
    const bAcc = /acclaim|award|top|oscar|emmy|classic/i.test(`${b.badge ?? ''} ${(b.priorityTags ?? []).join(' ')}`) ? 1 : 0
    if (aAcc !== bAcc) return bAcc - aAcc
    const aScore = parseNumericRating(a.rating) * 14 + (profile ? computePersonalTasteBonus(a, profile) * 0.14 : 0) + (a.trendingScore ?? 0) * 0.12
    const bScore = parseNumericRating(b.rating) * 14 + (profile ? computePersonalTasteBonus(b, profile) * 0.14 : 0) + (b.trendingScore ?? 0) * 0.12
    return bScore - aScore
  })
  return takeUniqueShelfItems(scored, seen, limit)
}

export function selectNewMovieArrivals<T extends ApiMediaItem>(
  movies: readonly T[],
  seen: Set<string>,
  limit = 20,
  profile?: TasteProfile | null,
): T[] {
  const currentYear = new Date().getUTCFullYear()
  const ranked = [...movies].sort((a, b) => {
    const aFresh = (a.year >= currentYear - 1 ? 2 : 0) + (/new|latest|arrival/i.test(`${a.badge ?? ''} ${(a.priorityTags ?? []).join(' ')}`) ? 1 : 0)
    const bFresh = (b.year >= currentYear - 1 ? 2 : 0) + (/new|latest|arrival/i.test(`${b.badge ?? ''} ${(b.priorityTags ?? []).join(' ')}`) ? 1 : 0)
    if (aFresh !== bFresh) return bFresh - aFresh
    const aScore = (a.year ?? 0) * 2 + (profile ? computePersonalTasteBonus(a, profile) * 0.15 : 0) + (a.trendingScore ?? 0) * 0.1
    const bScore = (b.year ?? 0) * 2 + (profile ? computePersonalTasteBonus(b, profile) * 0.15 : 0) + (b.trendingScore ?? 0) * 0.1
    return bScore - aScore
  })
  return takeUniqueShelfItems(ranked, seen, limit)
}

export function selectRecentlyAddedMovies<T extends ApiMediaItem>(
  movies: readonly T[],
  seen: Set<string>,
  limit = 20,
  profile?: TasteProfile | null,
): T[] {
  const ranked = [...movies].sort((a, b) => {
    const aRecentBadge = /recent|added|new|viu/i.test(`${a.badge ?? ''} ${a.studio ?? ''}`) ? 1 : 0
    const bRecentBadge = /recent|added|new|viu/i.test(`${b.badge ?? ''} ${b.studio ?? ''}`) ? 1 : 0
    if (aRecentBadge !== bRecentBadge) return bRecentBadge - aRecentBadge
    if (isViuOrPrivateItem(a) !== isViuOrPrivateItem(b)) return isViuOrPrivateItem(b) ? 1 : -1
    const aScore = (a.year ?? 0) * 2 + (profile ? computePersonalTasteBonus(a, profile) * 0.15 : 0) + (a.trendingScore ?? 0) * 0.1
    const bScore = (b.year ?? 0) * 2 + (profile ? computePersonalTasteBonus(b, profile) * 0.15 : 0) + (b.trendingScore ?? 0) * 0.1
    return bScore - aScore
  })
  return takeUniqueShelfItems(ranked, seen, limit)
}

export function selectRecentEpisodesSeries<T extends ApiMediaItem>(
  series: readonly T[],
  seen: Set<string>,
  limit = 20,
  profile?: TasteProfile | null,
): T[] {
  const ranked = [...series].sort((a, b) => {
    const aNewEp = /new\s*ep|latest|airing|recent/i.test(`${a.badge ?? ''} ${(a.priorityTags ?? []).join(' ')}`) ? 2 : 0
    const bNewEp = /new\s*ep|latest|airing|recent/i.test(`${b.badge ?? ''} ${(b.priorityTags ?? []).join(' ')}`) ? 2 : 0
    if (aNewEp !== bNewEp) return bNewEp - aNewEp
    const aScore = (a.year ?? 0) * 2 + (profile ? computePersonalTasteBonus(a, profile) * 0.15 : 0) + Math.min(20, (a.episodesCount ?? 0) * 0.2) + (a.trendingScore ?? 0) * 0.1
    const bScore = (b.year ?? 0) * 2 + (profile ? computePersonalTasteBonus(b, profile) * 0.15 : 0) + Math.min(20, (b.episodesCount ?? 0) * 0.2) + (b.trendingScore ?? 0) * 0.1
    return bScore - aScore
  })
  return takeUniqueShelfItems(ranked, seen, limit)
}

export interface LiveDiscoveryCard {
  id: string
  title: string
  channelId: string
  channelName: string
  channelLogo?: string
  category: string
  description: string
  backdrop?: string
  startTime?: string
  endTime?: string
  progressPct: number
  minutesLeft?: number
  startsInMinutes?: number
  isLiveNow: boolean
  badge: string
}

const PPV_CHANNEL_RE = /\b(ppv|pay[\s-]*per[\s-]*view|ufc|boxing|dazn|f1|formula\s*1|tennis|wwe|live\s*event|event\s*\d+)\b/i
const SPORTS_CAT_RE = /\b(sports?|football|soccer|premier|nba|nfl|mlb|nhl|cricket|rugby|golf|ufc|boxing|tennis|f1|formula|espn|sky sports|supersport|bein|tnt sports|peacock|tudn|deport(?:e|es|ivo))\b/i

function formatClockFromMs(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  } catch {
    return ''
  }
}

function formatLeadMinutes(mins: number): string {
  if (mins >= 60) {
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return m > 0 ? `IN ${h}H ${m}M` : `IN ${h}H`
  }
  return `IN ${mins}M`
}

function normalizeShowKey(channelId: string, title: string): string {
  return `${channelId}:${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`
}

function isSportsBroadcast(category: string, channelName: string, title: string): boolean {
  return SPORTS_CAT_RE.test(`${category} ${channelName} ${title}`)
}

export function isPpvOrEventChannel(ch: LiveChannelDTO): boolean {
  if ((ch.sportCategory ?? '').toLowerCase().includes('ppv')) return true
  return PPV_CHANNEL_RE.test(`${ch.name} ${ch.tags ?? ''} ${ch.nowPlaying ?? ''}`)
}

export function buildLiveTvDiscoveryShelves(opts: {
  channels: readonly LiveChannelDTO[]
  epgRows: readonly EpgRowDTO[]
  popularUpcoming: readonly LivePopularUpcomingItemDTO[]
  nowMs?: number
  maxPerRow?: number
}): {
  onNowMoviesSeries: LiveDiscoveryCard[]
  startingNext2h: LiveDiscoveryCard[]
  tonightPrimetime: LiveDiscoveryCard[]
  ppvChannels: LiveChannelDTO[]
  liveSportsOnNow: LiveDiscoveryCard[]
  upcomingSports24h: LiveDiscoveryCard[]
} {
  const nowMs = opts.nowMs ?? Date.now()
  const maxPerRow = opts.maxPerRow ?? 20
  const twoHoursMs = nowMs + 2 * 60 * 60 * 1000
  const eightHoursMs = nowMs + 8 * 60 * 60 * 1000
  const twentyFourHoursMs = nowMs + 24 * 60 * 60 * 1000

  const channelById = new Map<string, LiveChannelDTO>()
  for (const ch of opts.channels) {
    if (ch.id) channelById.set(ch.id, ch)
  }

  const bestByShowKey = new Map<string, { card: LiveDiscoveryCard; rank: number; order: number }>()
  let pushSeq = 0

  const isGenericCardTitle = (title: string, chName: string): boolean => {
    const tLow = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const cLow = chName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    return !tLow || tLow === 'live' || tLow === cLow || tLow === `${cLow} live`
  }

  const pushCard = (card: LiveDiscoveryCard) => {
    if (!card.title.trim()) return
    const ch = channelById.get(card.channelId)
    const titleNorm = card.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const dedupeKey = isGenericCardTitle(card.title, card.channelName)
      ? `fam:${classifyLiveChannelFamily(card.channelName) || card.channelId}`
      : `show:${titleNorm}:${card.isLiveNow ? 'live' : 'up'}`
    const nonEng = isNonEnglishBroadcastChannel({ name: card.channelName, category: card.category, title: card.title })
    const prov = (ch?.provider ?? '').toLowerCase()
    const privBonus = prov === 'viu' || card.channelId.startsWith('viu_') ? 500 : prov === 'xtream' || prov === 'm3u' || prov === 'iptv' || card.channelId.startsWith('iptv_') ? 400 : 0
    const artBonus = card.backdrop && card.backdrop !== card.channelLogo ? 80 : 0
    const popRank = ch ? scorePopularLiveChannel(ch) : 0
    const rank = (nonEng ? -1000 : 1000) + privBonus + artBonus + popRank
    const prev = bestByShowKey.get(dedupeKey)
    if (!prev) {
      bestByShowKey.set(dedupeKey, { card, rank, order: pushSeq++ })
    } else if (rank > prev.rank) {
      bestByShowKey.set(dedupeKey, { card, rank, order: prev.order })
    }
  }

  for (const row of opts.epgRows) {
    const ch = channelById.get(row.channel.id) ?? row.channel
    const chName = cleanChannelDisplayName(ch.name)
    for (const slot of row.slots ?? []) {
      const startMs = slot.startTime ? Date.parse(slot.startTime) : Number.NaN
      const endMs = slot.endTime ? Date.parse(slot.endTime) : Number.NaN
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= nowMs) continue
      if (startMs > twentyFourHoursMs) continue
      const isLiveNow = Boolean(slot.isLiveNow || (startMs <= nowMs && endMs > nowMs))
      const minutesLeft = isLiveNow ? Math.max(1, Math.round((endMs - nowMs) / 60000)) : undefined
      const startsInMinutes = !isLiveNow ? Math.max(1, Math.round((startMs - nowMs) / 60000)) : undefined
      const badge = isLiveNow
        ? (minutesLeft ? `● ON NOW • ${minutesLeft}m left` : '● ON NOW')
        : (startsInMinutes && startsInMinutes <= 120 ? formatLeadMinutes(startsInMinutes) : formatClockFromMs(startMs) || 'UPCOMING')
      const desc = !isPlaceholderDescription(slot.description)
        ? (slot.description ?? '').trim()
        : (isLiveNow ? `Airing live on ${chName}.` : `Coming up on ${chName}.`)
      pushCard({
        id: `epg-${row.channel.id}-${slot.id}`,
        title: slot.title,
        channelId: ch.id,
        channelName: chName,
        channelLogo: ch.logoUrl,
        category: slot.category || ch.category || 'Entertainment',
        description: desc,
        backdrop: slot.backdrop || ch.nowIcon || ch.logoUrl,
        startTime: slot.startTime,
        endTime: slot.endTime,
        progressPct: isLiveNow ? Math.max(4, Math.min(98, slot.progressPct || Math.round(((nowMs - startMs) / Math.max(1, endMs - startMs)) * 100))) : 0,
        minutesLeft,
        startsInMinutes,
        isLiveNow,
        badge,
      })
    }
  }

  for (const pop of opts.popularUpcoming) {
    if (!pop.channelId) continue
    const ch = channelById.get(pop.channelId)
    const chName = cleanChannelDisplayName(pop.channelName || ch?.name || 'Live TV')
    const startMs = pop.startTime ? Date.parse(pop.startTime) : Number.NaN
    const endMs = pop.endTime ? Date.parse(pop.endTime) : Number.NaN
    if (Number.isFinite(endMs) && endMs <= nowMs) continue
    const isLiveNow = Boolean(pop.isLiveNow || (Number.isFinite(startMs) && startMs <= nowMs && (!Number.isFinite(endMs) || endMs > nowMs)))
    const minutesLeft = isLiveNow && Number.isFinite(endMs) ? Math.max(1, Math.round((endMs - nowMs) / 60000)) : undefined
    const startsInMinutes = !isLiveNow && Number.isFinite(startMs) && startMs > nowMs ? Math.max(1, Math.round((startMs - nowMs) / 60000)) : undefined
    const badge = isLiveNow
      ? (minutesLeft ? `● ON NOW • ${minutesLeft}m left` : '● ON NOW')
      : (startsInMinutes && startsInMinutes <= 120
          ? formatLeadMinutes(startsInMinutes)
          : (Number.isFinite(startMs) ? formatClockFromMs(startMs) : '') || pop.timeLabel || 'UPCOMING')
    const desc = !isPlaceholderDescription(pop.description)
      ? (pop.description ?? '').trim()
      : `Streaming on ${chName}.`
    pushCard({
      id: `pop-${pop.id}`,
      title: pop.title,
      channelId: pop.channelId,
      channelName: chName,
      channelLogo: ch?.logoUrl,
      category: pop.category || ch?.category || 'Entertainment',
      description: desc,
      backdrop: pop.backdrop || pop.posterUrl || ch?.nowIcon || ch?.logoUrl,
      startTime: pop.startTime,
      endTime: pop.endTime,
      progressPct: isLiveNow
        ? (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
            ? Math.max(5, Math.min(98, Math.round(((nowMs - startMs) / (endMs - startMs)) * 100)))
            : 35)
        : 0,
      minutesLeft,
      startsInMinutes,
      isLiveNow,
      badge,
    })
  }

  for (const ch of opts.channels) {
    if (!ch.nowPlaying || ch.nowPlaying.trim() === '') continue
    const chName = cleanChannelDisplayName(ch.name)
    const endMs = ch.nowEnd ? Date.parse(ch.nowEnd) : Number.NaN
    const minutesLeft = Number.isFinite(endMs) && endMs > nowMs ? Math.max(1, Math.round((endMs - nowMs) / 60000)) : undefined
    pushCard({
      id: `now-${ch.id}`,
      title: ch.nowPlaying.trim(),
      channelId: ch.id,
      channelName: chName,
      channelLogo: ch.logoUrl,
      category: ch.category || 'Entertainment',
      description: !isPlaceholderDescription(ch.nowDescription) ? (ch.nowDescription ?? '').trim() : `Live now on ${chName}.`,
      backdrop: ch.nowIcon || ch.logoUrl,
      endTime: ch.nowEnd,
      progressPct: ch.nowProgressPct ?? 30,
      minutesLeft,
      isLiveNow: true,
      badge: minutesLeft ? `● ON NOW • ${minutesLeft}m left` : '● ON NOW',
    })
  }

  const onNowMoviesSeries: LiveDiscoveryCard[] = []
  const startingNext2h: LiveDiscoveryCard[] = []
  const tonightPrimetime: LiveDiscoveryCard[] = []
  const liveSportsOnNow: LiveDiscoveryCard[] = []
  const upcomingSports24h: LiveDiscoveryCard[] = []

  const allSlots = Array.from(bestByShowKey.values())
    .sort((a, b) => a.order - b.order)
    .map((x) => x.card)

  const sortedUpcoming = [...allSlots].sort((a, b) => {
    const aNonEng = isNonEnglishBroadcastChannel({ name: a.channelName, category: a.category, title: a.title }) ? 1 : 0
    const bNonEng = isNonEnglishBroadcastChannel({ name: b.channelName, category: b.category, title: b.title }) ? 1 : 0
    if (aNonEng !== bNonEng) return aNonEng - bNonEng
    const aMs = a.startTime ? Date.parse(a.startTime) : Number.MAX_SAFE_INTEGER
    const bMs = b.startTime ? Date.parse(b.startTime) : Number.MAX_SAFE_INTEGER
    return aMs - bMs
  })

  for (const card of sortedUpcoming) {
    const sports = isSportsBroadcast(card.category, card.channelName, card.title)
    const startMs = card.startTime ? Date.parse(card.startTime) : Number.NaN
    if (card.isLiveNow) {
      if (sports) {
        if (liveSportsOnNow.length < maxPerRow) liveSportsOnNow.push(card)
      } else if (onNowMoviesSeries.length < maxPerRow) {
        onNowMoviesSeries.push(card)
      }
      continue
    }
    if (sports) {
      if (upcomingSports24h.length < maxPerRow) upcomingSports24h.push(card)
      continue
    }
    if (Number.isFinite(startMs) && startMs <= twoHoursMs) {
      if (startingNext2h.length < maxPerRow) startingNext2h.push(card)
    } else if (!Number.isFinite(startMs) || startMs <= eightHoursMs) {
      if (tonightPrimetime.length < maxPerRow) tonightPrimetime.push(card)
    }
  }

  const seenPpvFam = new Set<string>()
  const ppvChannels: LiveChannelDTO[] = []
  for (const ch of opts.channels) {
    if (!isPpvOrEventChannel(ch)) continue
    const fam = classifyLiveChannelFamily(ch.name) || ch.id
    if (seenPpvFam.has(fam)) continue
    seenPpvFam.add(fam)
    ppvChannels.push(ch)
    if (ppvChannels.length >= maxPerRow) break
  }

  return {
    onNowMoviesSeries,
    startingNext2h,
    tonightPrimetime,
    ppvChannels,
    liveSportsOnNow,
    upcomingSports24h,
  }
}

export function buildMyListUpcomingOnLiveTv(opts: {
  savedItems: readonly ApiMediaItem[]
  pinnedChannelIds: readonly string[]
  channels: readonly LiveChannelDTO[]
  epgRows: readonly EpgRowDTO[]
  popularUpcoming: readonly LivePopularUpcomingItemDTO[]
  nowMs?: number
  limit?: number
}): LiveDiscoveryCard[] {
  const nowMs = opts.nowMs ?? Date.now()
  const limit = opts.limit ?? 20
  const savedTitleTokens = new Set<string>(
    opts.savedItems
      .map((it) => normalizeShelfTitleKey({ title: it.title, format: 'movie' }).replace(/^movie:/, '').trim())
      .filter((t) => t.length >= 3),
  )
  const pinnedSet = new Set(opts.pinnedChannelIds)
  if (savedTitleTokens.size === 0 && pinnedSet.size === 0) return []

  const shelves = buildLiveTvDiscoveryShelves({
    channels: opts.channels,
    epgRows: opts.epgRows,
    popularUpcoming: opts.popularUpcoming,
    nowMs,
    maxPerRow: 200,
  })
  const combined = [
    ...shelves.onNowMoviesSeries,
    ...shelves.liveSportsOnNow,
    ...shelves.startingNext2h,
    ...shelves.tonightPrimetime,
    ...shelves.upcomingSports24h,
  ]

  const matched = combined.filter((card) => {
    if (pinnedSet.has(card.channelId)) return true
    const normTitle = normalizeShelfTitleKey({ title: card.title, format: 'movie' }).replace(/^movie:/, '').trim()
    if (!normTitle) return false
    if (savedTitleTokens.has(normTitle)) return true
    for (const tok of savedTitleTokens) {
      if (tok.length >= 5 && (normTitle.includes(tok) || tok.includes(normTitle))) return true
    }
    return false
  })

  matched.sort((a, b) => {
    if (a.isLiveNow !== b.isLiveNow) return a.isLiveNow ? -1 : 1
    const aMs = a.startTime ? Date.parse(a.startTime) : Number.MAX_SAFE_INTEGER
    const bMs = b.startTime ? Date.parse(b.startTime) : Number.MAX_SAFE_INTEGER
    return aMs - bMs
  })

  const out: LiveDiscoveryCard[] = []
  const seen = new Set<string>()
  for (const card of matched) {
    if (out.length >= limit) break
    const titleNorm = card.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const key = titleNorm || normalizeShowKey(card.channelId, card.title)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(card)
  }
  return out
}

export interface HomeExploreGenreBucket<T extends ApiMediaItem> {
  label: string
  keywords: readonly string[]
  items: T[]
}

function rotateSliceLocal<T>(items: readonly T[], windowIndex: number, pinFirst = 2, step = 3, windowCap = 30): T[] {
  if (items.length <= 1) return [...items]
  const safePin = Math.max(0, Math.min(pinFirst, items.length))
  const safeCap = Math.max(safePin, Math.min(windowCap, items.length))
  const head = items.slice(0, safePin)
  const pool = items.slice(safePin, safeCap)
  const tail = items.slice(safeCap)
  if (pool.length <= 1) return [...items]
  const offset = (((windowIndex * step) % pool.length) + pool.length) % pool.length
  if (offset === 0) return [...head, ...pool, ...tail]
  return [...head, ...pool.slice(offset), ...pool.slice(0, offset), ...tail]
}

export function buildHomeExploreGenreBuckets<T extends ApiMediaItem>(opts: {
  items: readonly T[]
  preferredGenres?: readonly string[]
  includeLocal?: boolean
  effectiveRegion?: string
  showAnime?: boolean
  rotationEpoch?: number
  limit?: number
  isLocalItem?: (item: T) => boolean
}): HomeExploreGenreBucket<T>[] {
  const {
    items,
    preferredGenres = [],
    includeLocal = false,
    effectiveRegion = 'global',
    showAnime = false,
    rotationEpoch = 0,
    limit = 20,
    isLocalItem,
  } = opts

  const prefLow = preferredGenres.map((g) => g.trim().toLowerCase()).filter(Boolean)
  const includeAnimation = showAnime || prefLow.some((g) => g.includes('anim') || g.includes('donghua'))

  const candidateSpecs: Array<{
    label: string
    keywords: string[]
    match: (i: T) => boolean
  }> = [
    ...(includeLocal && effectiveRegion && effectiveRegion !== 'global'
      ? [
          {
            label: 'Trending Near You',
            keywords: [] as string[],
            match: (i: T) =>
              (isLocalItem ? isLocalItem(i) : false) ||
              (effectiveRegion === 'ke_ea' && isAfricanSpotlightItem(i)),
          },
        ]
      : []),
    {
      label: 'Dark Fantasy & Action',
      keywords: ['dark fantasy', 'fantasy', 'action', 'adventure', 'cultivation', 'xianxia', 'wuxia', 'magic', 'supernatural', 'isekai', 'martial', 'superhero'],
      match: (i: T) => matchesGenreKeywords(i, ['dark fantasy', 'fantasy', 'action', 'adventure', 'cultivation', 'xianxia', 'wuxia', 'magic', 'supernatural', 'isekai', 'martial', 'superhero']),
    },
    {
      label: 'Sci-Fi & Thriller',
      keywords: ['sci-fi', 'science fiction', 'scifi', 'thriller', 'mystery', 'crime', 'suspense', 'cyberpunk', 'horror', 'psychological'],
      match: (i: T) => matchesGenreKeywords(i, ['sci-fi', 'science fiction', 'scifi', 'thriller', 'mystery', 'crime', 'suspense', 'cyberpunk', 'horror', 'psychological']),
    },
    {
      label: 'Romance & Drama',
      keywords: ['romance', 'romantic', 'drama', 'k-drama', 'kdrama', 'j-drama', 'c-drama', 'slice of life', 'melodrama', 'biography', 'history'],
      match: (i: T) => matchesGenreKeywords(i, ['romance', 'romantic', 'drama', 'k-drama', 'kdrama', 'j-drama', 'c-drama', 'slice of life', 'melodrama', 'biography', 'history']),
    },
    {
      label: 'Comedy & Feel-Good',
      keywords: ['comedy', 'sitcom', 'family', 'stand-up'],
      match: (i: T) => matchesGenreKeywords(i, ['comedy', 'sitcom', 'family', 'stand-up']),
    },
    ...(includeAnimation
      ? [
          {
            label: 'Top Rated Animation',
            keywords: ['animation', 'animated', 'anime', 'donghua'],
            match: (i: T) =>
              i.origin === 'anime' ||
              i.category === 'anime' ||
              matchesGenreKeywords(i, ['animation', 'animated', 'anime', 'donghua']),
          },
        ]
      : []),
    {
      label: 'Documentaries & True Stories',
      keywords: ['documentary', 'docuseries', 'true crime', 'history', 'biography'],
      match: (i: T) => matchesGenreKeywords(i, ['documentary', 'docuseries', 'true crime', 'history', 'biography']),
    },
    {
      label: 'Critically Acclaimed',
      keywords: [],
      match: (i: T) => parseNumericRating(i.rating) >= 7.5 || i.year >= 2023,
    },
    {
      label: 'All Sources Featured',
      keywords: [],
      match: () => true,
    },
  ]

  const orderedSpecs = (() => {
    if (prefLow.length === 0) return candidateSpecs
    const matched = candidateSpecs.filter((b) =>
      b.keywords.some((kw) => prefLow.some((pg) => kw.includes(pg) || pg.includes(kw))),
    )
    if (matched.length === 0) return candidateSpecs
    const seenLabels = new Set(matched.map((b) => b.label))
    const extras = candidateSpecs.filter(
      (b) => !seenLabels.has(b.label) && (b.label === 'Trending Near You' || b.label === 'All Sources Featured'),
    )
    return [...matched, ...extras]
  })()

  const buckets: HomeExploreGenreBucket<T>[] = []
  for (const spec of orderedSpecs) {
    const matched = items.filter((it) => spec.match(it))
    if (matched.length === 0) continue
    const privateItems = matched.filter((it) => isPrivateAccountItem(it))
    const otherItems = matched.filter((it) => !isPrivateAccountItem(it))
    const ordered =
      privateItems.length > 0 && otherItems.length > 0
        ? [...privateItems.slice(0, Math.min(8, privateItems.length)), ...interleaveAllSources([...privateItems.slice(Math.min(8, privateItems.length)), ...otherItems])]
        : interleaveAllSources(matched)
    const rotated = rotateSliceLocal(ordered, rotationEpoch, 2, 3, Math.max(30, limit)).slice(0, limit)
    if (rotated.length === 0) continue
    buckets.push({
      label: spec.label,
      keywords: spec.keywords,
      items: rotated,
    })
  }
  return buckets
}

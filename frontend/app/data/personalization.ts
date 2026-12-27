import type { ChannelItem, ContinueWatchingItem, TitleItem, TvGuideProgram } from './catalog'

export interface WatchPrefs {
  genreCounts: Record<string, number>
  channelCounts: Record<string, number>
  leagueCounts: Record<string, number>
  originCounts: Record<string, number>
  animeProviderCounts?: { ah?: number; ld?: number }
}

export interface TasteProfile {
  topGenres: string[]
  topChannels: string[]
  topLeagues: string[]
  preferredOrigin: 'anime' | 'real' | null
  signalStrength?: number
  donghuaAffinity?: number | null
  genreWeights?: Record<string, number>
}

const STORAGE_KEY = 'streamos:watch-prefs:v1'

export function emptyWatchPrefs(): WatchPrefs {
  return {
    genreCounts: {},
    channelCounts: {},
    leagueCounts: {},
    originCounts: {},
    animeProviderCounts: { ah: 0, ld: 0 },
  }
}

export function loadWatchPrefs(): WatchPrefs {
  if (typeof window === 'undefined') return emptyWatchPrefs()
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyWatchPrefs()
    const parsed = JSON.parse(raw) as Partial<WatchPrefs>
    return {
      genreCounts: parsed.genreCounts ?? {},
      channelCounts: parsed.channelCounts ?? {},
      leagueCounts: parsed.leagueCounts ?? {},
      originCounts: parsed.originCounts ?? {},
      animeProviderCounts: {
        ah: parsed.animeProviderCounts?.ah ?? 0,
        ld: parsed.animeProviderCounts?.ld ?? 0,
      },
    }
  } catch {
    return emptyWatchPrefs()
  }
}

export function saveWatchPrefs(prefs: WatchPrefs): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function recordTitleWatch(prefs: WatchPrefs, item: TitleItem): WatchPrefs {
  const nextAnimeCounts = {
    ah: prefs.animeProviderCounts?.ah ?? 0,
    ld: prefs.animeProviderCounts?.ld ?? 0,
  }
  const bucket = resolveAnimeProviderBucket(item as { provider?: string; studio?: string })
  if (bucket === 'ah') nextAnimeCounts.ah += 1
  else if (bucket === 'ld') nextAnimeCounts.ld += 1

  const next: WatchPrefs = {
    genreCounts: { ...prefs.genreCounts },
    channelCounts: { ...prefs.channelCounts },
    leagueCounts: { ...prefs.leagueCounts },
    originCounts: { ...prefs.originCounts },
    animeProviderCounts: nextAnimeCounts,
  }
  for (const g of item.genres ?? []) {
    next.genreCounts[g] = (next.genreCounts[g] ?? 0) + 1
  }
  next.originCounts[item.origin] = (next.originCounts[item.origin] ?? 0) + 1
  return next
}

export function recordChannelWatch(prefs: WatchPrefs, channelId: string): WatchPrefs {
  return {
    ...prefs,
    channelCounts: {
      ...prefs.channelCounts,
      [channelId]: (prefs.channelCounts[channelId] ?? 0) + 1,
    },
  }
}

export function recordLeagueWatch(prefs: WatchPrefs, league: string): WatchPrefs {
  return {
    ...prefs,
    leagueCounts: {
      ...prefs.leagueCounts,
      [league]: (prefs.leagueCounts[league] ?? 0) + 1,
    },
  }
}

export function computeTasteProfile(
  catalog: TitleItem[],
  prefs: WatchPrefs,
  continueWatching: ContinueWatchingItem[],
  myList: string[],
  favorites: string[],
): TasteProfile {
  const genreScores: Record<string, number> = { ...prefs.genreCounts }
  const originScores: Record<string, number> = { ...prefs.originCounts }
  let ahCount = prefs.animeProviderCounts?.ah ?? 0
  let ldCount = prefs.animeProviderCounts?.ld ?? 0

  const seedIds = new Set([...continueWatching.map((c) => c.id), ...myList, ...favorites])
  for (const id of seedIds) {
    const item = catalog.find((t) => t.id === id)
    if (!item) continue
    const weight = continueWatching.some((c) => c.id === id) ? 2 : 1
    for (const g of item.genres ?? []) {
      genreScores[g] = (genreScores[g] ?? 0) + weight
    }
    originScores[item.origin] = (originScores[item.origin] ?? 0) + weight
    const bucket = resolveAnimeProviderBucket(item as { provider?: string; studio?: string })
    if (bucket === 'ah') ahCount += weight
    else if (bucket === 'ld') ldCount += weight
  }

  const topGenres = Object.entries(genreScores)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([g]) => g)

  const topChannels = Object.entries(prefs.channelCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)

  const topLeagues = Object.entries(prefs.leagueCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([l]) => l)

  const animeScore = originScores.anime ?? 0
  const realScore = originScores.real ?? 0
  const preferredOrigin = animeScore === realScore ? null : animeScore > realScore ? 'anime' : 'real'
  const totalAnimeSignals = ahCount + ldCount
  const donghuaAffinity = totalAnimeSignals >= 5 ? ldCount / totalAnimeSignals : null
  const signalStrength =
    Object.values(originScores).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0)

  return {
    topGenres,
    topChannels,
    topLeagues,
    preferredOrigin,
    signalStrength,
    donghuaAffinity,
    genreWeights: genreScores,
  }
}

export type ScorableTitle = TitleItem & {
  provider?: string
  trendingScore?: number
  priorityTags?: string[]
  latestEpisode?: number
}

const CADENCE_90_10: ReadonlyArray<'ah' | 'ld'> = ['ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ld']
const CADENCE_75_25: ReadonlyArray<'ah' | 'ld'> = ['ah', 'ah', 'ah', 'ld']
const CADENCE_50_50: ReadonlyArray<'ah' | 'ld'> = ['ah', 'ld']
const CADENCE_25_75: ReadonlyArray<'ah' | 'ld'> = ['ld', 'ld', 'ld', 'ah']

/**
 * Selects an AnimeHeaven/LuciferDonghua slot pattern based on learned user Donghua affinity,
 * keeping cold-start users on a balanced 75/25 split and adapting after >=5 anime/donghua plays.
 */
export function resolveAdaptiveAnimeCadence(donghuaAffinity?: number | null): ReadonlyArray<'ah' | 'ld'> {
  if (typeof donghuaAffinity !== 'number' || !Number.isFinite(donghuaAffinity)) {
    return CADENCE_75_25
  }
  if (donghuaAffinity < 0.15) return CADENCE_90_10
  if (donghuaAffinity <= 0.4) return CADENCE_75_25
  if (donghuaAffinity <= 0.7) return CADENCE_50_50
  return CADENCE_25_75
}

export function resolveAnimeProviderBucket(item: { provider?: string; studio?: string }): 'ah' | 'ld' | null {
  const p = (item.provider ?? '').trim().toLowerCase()
  if (p === 'ah' || p === 'ha') return 'ah'
  if (p === 'ld' || p === 'ax') return 'ld'
  const studio = (item.studio ?? '').trim().toLowerCase()
  if (studio === 'animeheaven' || studio === 'hianime') return 'ah'
  if (studio === 'luciferdonghua' || studio === 'animexin') return 'ld'
  return null
}

/**
 * Interleaves AnimeHeaven ('ah') and LuciferDonghua ('ld') titles using an adaptive cadence
 * (default 75/25 on cold start, adapting smoothly to learned Donghua vs Anime history)
 * while preserving each provider's internal ranking and keeping non-anime titles in place.
 */
export function balanceAnimeProviders<T extends { provider?: string; studio?: string }>(
  items: readonly T[],
  donghuaAffinity?: number | null,
): T[] {
  if (items.length <= 1) return [...items]
  const ahQueue: T[] = []
  const ldQueue: T[] = []
  for (const item of items) {
    const bucket = resolveAnimeProviderBucket(item)
    if (bucket === 'ah') ahQueue.push(item)
    else if (bucket === 'ld') ldQueue.push(item)
  }
  if (ahQueue.length === 0 || ldQueue.length === 0) {
    return [...items]
  }

  const cadence = resolveAdaptiveAnimeCadence(donghuaAffinity)
  let ahIdx = 0
  let ldIdx = 0
  let cadenceIdx = 0
  return items.map((item) => {
    if (resolveAnimeProviderBucket(item) === null) {
      return item
    }
    const want = cadence[cadenceIdx % cadence.length]
    cadenceIdx++
    if (want === 'ah') {
      if (ahIdx < ahQueue.length) return ahQueue[ahIdx++]
      return ldQueue[ldIdx++]
    }
    if (ldIdx < ldQueue.length) return ldQueue[ldIdx++]
    return ahQueue[ahIdx++]
  })
}

/**
 * Returns 0 on cold start (<3 watch signals) and ramps smoothly up to 1.0 as history grows,
 * shifting connected & preview selections progressively toward what the user actually watches.
 */
export function computeAdaptiveTasteWeight(profile?: TasteProfile | null): number {
  if (!profile) return 0
  const signals =
    profile.signalStrength ??
    (profile.topGenres.length * 2 + (profile.preferredOrigin ? 1 : 0))
  if (signals < 3) return 0
  return Math.min(1, (signals - 2) / 14)
}

/**
 * Computes pure user-taste affinity on a 0..420 scale (genres, origin, freshness) so it can
 * blend cleanly with 0..1000 external/reference popularity scores.
 */
export function computePersonalTasteBonus(item: ScorableTitle, profile?: TasteProfile | null): number {
  const weight = computeAdaptiveTasteWeight(profile)
  if (!profile || weight <= 0) return 0

  let affinity = 0
  for (let i = 0; i < profile.topGenres.length; i++) {
    if ((item.genres ?? []).includes(profile.topGenres[i])) {
      affinity += (6 - i * 2) * 30 // +180 / +120 / +60
    }
  }
  if (profile.genreWeights) {
    for (const g of item.genres ?? []) {
      const cnt = profile.genreWeights[g] ?? 0
      if (cnt > 0 && !profile.topGenres.includes(g)) {
        affinity += Math.min(24, cnt * 8)
      }
    }
  }
  if (profile.preferredOrigin && item.origin === profile.preferredOrigin) {
    affinity += 75
  }
  const tags = item.priorityTags ?? []
  if (tags.includes('popular_today')) affinity += 20
  if (tags.includes('latest_release')) affinity += 15
  return Math.round(affinity * weight)
}

export function scoreTitleForTaste(item: ScorableTitle, profile: TasteProfile, currentYear = new Date().getUTCFullYear()): number {
  let score = 0
  const adaptiveMult = 1 + computeAdaptiveTasteWeight(profile) * 0.65
  for (let i = 0; i < profile.topGenres.length; i++) {
    if ((item.genres ?? []).includes(profile.topGenres[i])) {
      score += (6 - i * 2) * adaptiveMult
    }
  }
  if (profile.preferredOrigin && item.origin === profile.preferredOrigin) {
    score += 2.5 * adaptiveMult
  }
  if (typeof item.trendingScore === 'number' && item.trendingScore > 0) {
    score += Math.min(18, (item.trendingScore / 152) * 18)
  }
  const tags = item.priorityTags ?? []
  if (tags.includes('popular_today')) score += 5
  if (tags.includes('latest_release')) score += 4
  if (tags.includes('new_series')) score += 2
  if (item.format === 'movie' && item.year > 1900) {
    const ageYears = Math.max(1, currentYear - item.year)
    if (ageYears <= 1) {
      score += 0.5
    } else {
      score -= Math.min(7, 1.5 * Math.log2(ageYears))
    }
  } else if (item.year >= currentYear - 1) {
    score += 0.5
  }
  return score
}

export function rankTitlesByTaste<T extends ScorableTitle>(items: T[], profile: TasteProfile): T[] {
  const sorted = [...items].sort((a, b) => scoreTitleForTaste(b, profile) - scoreTitleForTaste(a, profile))
  return balanceAnimeProviders(sorted, profile.donghuaAffinity)
}

const GENERIC_DETAIL_GENRES = new Set([
  'iptv',
  'viu',
  'skycast',
  'series',
  'movie',
  'movies',
  'vod',
  'live',
  'hd',
  'fhd',
  'uhd',
  '4k',
  'uk',
  'us',
  'en',
  'eng',
  'viu movies',
  'viu series',
  'private iptv',
  'my iptv',
])

function extractGenreTokens(item: Pick<TitleItem, 'genres' | 'badge'>): Set<string> {
  const tokens = new Set<string>()
  const add = (raw?: string) => {
    if (!raw) return
    for (const part of raw.split(/[,•|/\-&]/)) {
      const tok = part.trim().toLowerCase()
      if (tok.length >= 2 && !GENERIC_DETAIL_GENRES.has(tok)) {
        tokens.add(tok)
      }
    }
  }
  for (const g of item.genres ?? []) add(g)
  add(item.badge)
  return tokens
}

/**
 * Ranks "More Like This" candidates for a target title by combining structural similarity
 * (shared meaningful genres, format, origin, optional Trakt server priority) with the
 * homepage user-taste scoring algorithm (`computePersonalTasteBonus` + `scoreTitleForTaste`).
 */
export function rankSimilarDetailTitles<T extends ScorableTitle>(
  target: ScorableTitle,
  candidates: readonly T[],
  profile?: TasteProfile | null,
  pinnedPriorityIds: readonly string[] = [],
): T[] {
  if (candidates.length <= 1) return [...candidates]
  const targetTokens = extractGenreTokens(target)
  const pinnedRank = new Map<string, number>()
  pinnedPriorityIds.forEach((id, idx) => pinnedRank.set(id, idx))

  const scored = candidates.map((cand) => {
    let score = 0
    const pinIdx = pinnedRank.get(cand.id)
    if (pinIdx !== undefined) {
      score += 400 - pinIdx * 12
    }
    const candTokens = extractGenreTokens(cand)
    let genreOverlap = 0
    for (const tok of candTokens) {
      if (targetTokens.has(tok)) genreOverlap += 1
    }
    score += genreOverlap * 95
    if (target.format && cand.format === target.format) score += 45
    if (target.origin && cand.origin === target.origin) score += 40
    else if (target.origin === 'anime' && cand.origin !== 'anime') score -= 60

    if (profile) {
      score += computePersonalTasteBonus(cand, profile) * 0.45
      score += scoreTitleForTaste(cand, profile) * 4
    } else if (typeof cand.trendingScore === 'number' && cand.trendingScore > 0) {
      score += Math.min(25, cand.trendingScore * 0.16)
    }
    return { cand, score }
  })

  scored.sort((a, b) => b.score - a.score)
  return balanceAnimeProviders(
    scored.map((s) => s.cand),
    profile?.donghuaAffinity,
  )
}

export function rankChannelsByPopularityAndTaste(channels: ChannelItem[], profile: TasteProfile): ChannelItem[] {
  return [...channels].sort((a, b) => {
    const aWatched = profile.topChannels.indexOf(a.id)
    const bWatched = profile.topChannels.indexOf(b.id)
    const aScore = (aWatched !== -1 ? 100 - aWatched : 0) + (a.popular ? 20 : 0) + (a.active ? 5 : 0)
    const bScore = (bWatched !== -1 ? 100 - bWatched : 0) + (b.popular ? 20 : 0) + (b.active ? 5 : 0)
    return bScore - aScore
  })
}

export function rankProgramsByTaste(programs: TvGuideProgram[], profile: TasteProfile): TvGuideProgram[] {
  return [...programs].sort((a, b) => {
    const aLive = a.isLiveNow ? 10 : 0
    const bLive = b.isLiveNow ? 10 : 0
    const aPref = profile.preferredOrigin === 'anime' && a.category === 'Anime' ? 3 : 0
    const bPref = profile.preferredOrigin === 'anime' && b.category === 'Anime' ? 3 : 0
    return bLive + bPref - (aLive + aPref)
  })
}

/**
 * Scores a title by release recency and current popularity signals without discarding library classics.
 */
export function computeLatestPopularScore(
  item: ScorableTitle,
  currentYear = new Date().getUTCFullYear(),
): number {
  let score = 0
  const tags = item.priorityTags ?? []
  if (tags.includes('popular_today')) score += 42
  if (tags.includes('latest_release')) score += 36
  if (tags.includes('new_series')) score += 22
  if (item.badgeType === 'new') score += 16
  if (typeof item.trendingScore === 'number' && item.trendingScore > 0) {
    score += Math.min(60, (item.trendingScore / 152) * 56)
  }
  if (item.year >= currentYear) score += 30
  else if (item.year === currentYear - 1) score += 22
  else if (item.year >= currentYear - 3) score += 10
  else if (item.year > 1900) {
    score -= Math.min(18, 2.2 * Math.log2(Math.max(1, currentYear - item.year)))
  }
  return score
}

/**
 * Ranks titles strictly by Latest & Popular metrics (newest releases, popular_today, trendingScore),
 * with adaptive Anime/Donghua provider balancing preserved.
 */
export function rankLatestAndPopular<T extends ScorableTitle>(
  items: readonly T[],
  profile?: TasteProfile | null,
  currentYear = new Date().getUTCFullYear(),
): T[] {
  const sorted = [...items].sort((a, b) => computeLatestPopularScore(b, currentYear) - computeLatestPopularScore(a, currentYear))
  return balanceAnimeProviders(sorted, profile?.donghuaAffinity)
}

/**
 * Blends Latest & Popular ranking with learned preference signals from watch history, likes/favorites,
 * and My List additions so "Picked For You" surfaces more preferred genres without burying new releases.
 */
export function rankAdaptiveForYouTitles<T extends ScorableTitle>(
  items: readonly T[],
  profile: TasteProfile,
  likedAndListedIds: ReadonlySet<string> = new Set(),
  currentYear = new Date().getUTCFullYear(),
): T[] {
  const weight = computeAdaptiveTasteWeight(profile)
  const scored = items.map((item) => {
    const baseFresh = computeLatestPopularScore(item, currentYear)
    let prefBonus = 0
    for (let i = 0; i < profile.topGenres.length; i++) {
      if ((item.genres ?? []).includes(profile.topGenres[i])) {
        prefBonus += 34 - i * 9
      }
    }
    if (profile.genreWeights) {
      for (const g of item.genres ?? []) {
        const w = profile.genreWeights[g] ?? 0
        if (w > 0 && !profile.topGenres.includes(g)) {
          prefBonus += Math.min(16, w * 4)
        }
      }
    }
    if (profile.preferredOrigin && item.origin === profile.preferredOrigin) {
      prefBonus += 14
    }
    // Slight nudge for fresh/unadded discoveries in preferred genres over stale repeats
    const alreadySaved = likedAndListedIds.has(item.id)
    const discoveryOffset = alreadySaved ? -6 : 6
    const total = baseFresh + prefBonus * (0.35 + weight * 0.65) + discoveryOffset
    return { item, total }
  })
  scored.sort((a, b) => b.total - a.total)
  return balanceAnimeProviders(
    scored.map((s) => s.item),
    profile.donghuaAffinity,
  )
}

/**
 * Orders genre containers automatically so genres matching the user's watched, liked, and My List
 * preferences appear earlier while keeping every curated genre accessible.
 */
export function orderGenreBucketsByPreference<T extends { label: string; keywords?: readonly string[] }>(
  buckets: readonly T[],
  profile?: TasteProfile | null,
): T[] {
  if (!profile || (profile.topGenres.length === 0 && !profile.genreWeights)) {
    return [...buckets]
  }
  const scored = buckets.map((bucket, idx) => {
    const hay = `${bucket.label} ${(bucket.keywords ?? []).join(' ')}`.toLowerCase()
    let affinity = 0
    for (let i = 0; i < profile.topGenres.length; i++) {
      const gLow = profile.topGenres[i].toLowerCase()
      if (hay.includes(gLow)) {
        affinity += 30 - i * 8
      }
    }
    if (profile.genreWeights) {
      for (const [g, count] of Object.entries(profile.genreWeights)) {
        if (count > 0 && hay.includes(g.toLowerCase())) {
          affinity += Math.min(18, count * 3)
        }
      }
    }
    return { bucket, idx, affinity }
  })
  scored.sort((a, b) => {
    if (b.affinity !== a.affinity) return b.affinity - a.affinity
    return a.idx - b.idx
  })
  return scored.map((s) => s.bucket)
}

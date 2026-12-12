import type { ChannelItem, ContinueWatchingItem, TitleItem, TvGuideProgram } from './catalog'

export interface WatchPrefs {
  genreCounts: Record<string, number>
  channelCounts: Record<string, number>
  leagueCounts: Record<string, number>
  originCounts: Record<string, number>
}

export interface TasteProfile {
  topGenres: string[]
  topChannels: string[]
  topLeagues: string[]
  preferredOrigin: 'anime' | 'real' | null
}

const STORAGE_KEY = 'streamos:watch-prefs:v1'

export function emptyWatchPrefs(): WatchPrefs {
  return {
    genreCounts: {},
    channelCounts: {},
    leagueCounts: {},
    originCounts: {},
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
  const next: WatchPrefs = {
    genreCounts: { ...prefs.genreCounts },
    channelCounts: { ...prefs.channelCounts },
    leagueCounts: { ...prefs.leagueCounts },
    originCounts: { ...prefs.originCounts },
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

  const seedIds = new Set([...continueWatching.map((c) => c.id), ...myList, ...favorites])
  for (const id of seedIds) {
    const item = catalog.find((t) => t.id === id)
    if (!item) continue
    const weight = continueWatching.some((c) => c.id === id) ? 2 : 1
    for (const g of item.genres ?? []) {
      genreScores[g] = (genreScores[g] ?? 0) + weight
    }
    originScores[item.origin] = (originScores[item.origin] ?? 0) + weight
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

  return { topGenres, topChannels, topLeagues, preferredOrigin }
}

export type ScorableTitle = TitleItem & {
  provider?: string
  trendingScore?: number
  priorityTags?: string[]
  latestEpisode?: number
}

const ANIME_BALANCE_CADENCE: ReadonlyArray<'ah' | 'ld'> = ['ah', 'ah', 'ld', 'ah', 'ld']

export function resolveAnimeProviderBucket(item: { provider?: string; studio?: string }): 'ah' | 'ld' | null {
  const p = (item.provider ?? '').trim().toLowerCase()
  if (p === 'ah' || p === 'ha') return 'ah'
  if (p === 'ld') return 'ld'
  const studio = (item.studio ?? '').trim().toLowerCase()
  if (studio === 'animeheaven' || studio === 'hianime') return 'ah'
  if (studio === 'luciferdonghua') return 'ld'
  return null
}

/**
 * Interleaves AnimeHeaven ('ah') and LuciferDonghua ('ld') titles at a 60/40 ratio (3:2 cadence)
 * while preserving each provider's internal ranking and keeping non-anime titles in place.
 */
export function balanceAnimeProviders<T extends { provider?: string; studio?: string }>(items: readonly T[]): T[] {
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

  let ahIdx = 0
  let ldIdx = 0
  let cadenceIdx = 0
  return items.map((item) => {
    if (resolveAnimeProviderBucket(item) === null) {
      return item
    }
    const want = ANIME_BALANCE_CADENCE[cadenceIdx % ANIME_BALANCE_CADENCE.length]
    cadenceIdx++
    if (want === 'ah') {
      if (ahIdx < ahQueue.length) return ahQueue[ahIdx++]
      return ldQueue[ldIdx++]
    }
    if (ldIdx < ldQueue.length) return ldQueue[ldIdx++]
    return ahQueue[ahIdx++]
  })
}

export function scoreTitleForTaste(item: ScorableTitle, profile: TasteProfile): number {
  let score = 0
  for (let i = 0; i < profile.topGenres.length; i++) {
    if ((item.genres ?? []).includes(profile.topGenres[i])) {
      score += 3 - i
    }
  }
  if (profile.preferredOrigin && item.origin === profile.preferredOrigin) {
    score += 1.5
  }
  if (typeof item.trendingScore === 'number' && item.trendingScore > 0) {
    score += item.trendingScore * 0.12
  }
  const tags = item.priorityTags ?? []
  if (tags.includes('popular_today')) score += 6
  if (tags.includes('latest_release')) score += 5
  if (tags.includes('new_series')) score += 2
  if (item.format === 'movie' && item.year > 0 && item.year < 2023) {
    score -= 5
  } else if (item.year >= 2024) {
    score += 0.5
  }
  return score
}

export function rankTitlesByTaste<T extends ScorableTitle>(items: T[], profile: TasteProfile): T[] {
  const sorted = [...items].sort((a, b) => scoreTitleForTaste(b, profile) - scoreTitleForTaste(a, profile))
  return balanceAnimeProviders(sorted)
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

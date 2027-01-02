import type { TitleItem } from './catalog.ts'
import type { BrowseNavTab } from './browseProps.ts'
import { resolveAnimeProviderBucket, type WatchPrefs } from './personalization.ts'
import { saveHomeSectionPrefs } from './shelfBuilder.ts'

export type ConfigurablePageKey = 'movies' | 'series' | 'anime' | 'channels' | 'sports'

export const ALL_CONFIGURABLE_PAGES: readonly ConfigurablePageKey[] = [
  'movies',
  'series',
  'anime',
  'channels',
  'sports',
] as const

export interface UserOnboardingPreferences {
  onboardingCompleted: boolean
  onboardingSkipped: boolean
  enabledPages: ConfigurablePageKey[]
  preferredGenres: string[]
  likedTitleIds: string[]
  preferredSports: string[]
  preferredLeagues: string[]
  favoriteTeams: string[]
  pinnedChannelIds: string[]
  showAnimeOnHome: boolean
}

export const USER_PREFS_STORAGE_PREFIX = 'streamos:user-prefs:v1'
export const USER_PREFS_EVENT = 'streamos:user-prefs-changed'
const PINNED_CHANNELS_STORAGE_KEY = 'streamos_pinned_channels_v1'

export interface OnboardingPageOption {
  key: ConfigurablePageKey
  label: string
  subtitle: string
}

export const ONBOARDING_PAGE_OPTIONS: readonly OnboardingPageOption[] = [
  { key: 'movies', label: 'Movies', subtitle: 'Blockbusters, cinema & 4K films' },
  { key: 'series', label: 'Series', subtitle: 'Dramas, comedies & binge-worthy shows' },
  { key: 'anime', label: 'Anime & Donghua', subtitle: 'Japanese anime & Chinese donghua' },
  { key: 'channels', label: 'Live TV', subtitle: '24/7 news, entertainment & EPG guide' },
  { key: 'sports', label: 'Sports', subtitle: 'Live football, F1, NBA, boxing & PPV' },
] as const

export const ONBOARDING_GENRES_BY_CATEGORY: Record<'movies' | 'series' | 'anime', readonly string[]> = {
  movies: ['Action', 'Sci-Fi', 'Thriller', 'Drama', 'Comedy', 'Horror', 'Romance', 'Crime', 'Adventure', 'Documentary'],
  series: ['Drama', 'Crime', 'Sci-Fi', 'Comedy', 'Mystery', 'Thriller', 'Action', 'Fantasy', 'Reality', 'History'],
  anime: ['Action', 'Fantasy', 'Adventure', 'Martial Arts', 'Cultivation', 'Shounen', 'Sci-Fi', 'Romance', 'Mystery', 'Slice of Life'],
}

export const ONBOARDING_SPORTS_OPTIONS: readonly string[] = [
  'Football',
  'Basketball',
  'Formula 1',
  'Boxing',
  'MMA / UFC',
  'Tennis',
  'Rugby',
  'Cricket',
] as const

export const ONBOARDING_LEAGUE_OPTIONS: readonly string[] = [
  'Premier League',
  'UEFA Champions League',
  'La Liga',
  'Serie A',
  'Bundesliga',
  'Europa League',
  'NBA',
  'Formula 1',
  'UFC',
] as const

export const ONBOARDING_POPULAR_TEAMS: readonly string[] = [
  'Arsenal',
  'Liverpool',
  'Manchester City',
  'Manchester United',
  'Chelsea',
  'Tottenham Hotspur',
  'Real Madrid',
  'Barcelona',
  'Bayern Munich',
  'PSG',
  'Inter Milan',
  'AC Milan',
  'Juventus',
  'Borussia Dortmund',
] as const

export function defaultUserPreferences(): UserOnboardingPreferences {
  return {
    onboardingCompleted: false,
    onboardingSkipped: false,
    enabledPages: [...ALL_CONFIGURABLE_PAGES],
    preferredGenres: [],
    likedTitleIds: [],
    preferredSports: [],
    preferredLeagues: [],
    favoriteTeams: [],
    pinnedChannelIds: [],
    showAnimeOnHome: false,
  }
}

function normalizeStringList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const val = item.trim()
    if (!val) continue
    const key = val.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(val)
    if (out.length >= max) break
  }
  return out
}

export function normalizeUserPreferences(raw: Partial<UserOnboardingPreferences> | null | undefined): UserOnboardingPreferences {
  const base = defaultUserPreferences()
  if (!raw) return base
  const allowed = new Set<string>(ALL_CONFIGURABLE_PAGES)
  const pages = normalizeStringList(raw.enabledPages, ALL_CONFIGURABLE_PAGES.length)
    .map((p) => p.toLowerCase())
    .filter((p): p is ConfigurablePageKey => allowed.has(p))
  return {
    onboardingCompleted: Boolean(raw.onboardingCompleted),
    onboardingSkipped: Boolean(raw.onboardingSkipped),
    enabledPages: pages.length > 0 ? pages : [...ALL_CONFIGURABLE_PAGES],
    preferredGenres: normalizeStringList(raw.preferredGenres, 24),
    likedTitleIds: normalizeStringList(raw.likedTitleIds, 30),
    preferredSports: normalizeStringList(raw.preferredSports, 12),
    preferredLeagues: normalizeStringList(raw.preferredLeagues, 16),
    favoriteTeams: normalizeStringList(raw.favoriteTeams, 20),
    pinnedChannelIds: normalizeStringList(raw.pinnedChannelIds, 30),
    showAnimeOnHome: Boolean(raw.showAnimeOnHome),
  }
}

function storageKeyForUser(userId?: string): string {
  const clean = (userId ?? '').trim()
  return clean ? `${USER_PREFS_STORAGE_PREFIX}:${clean}` : USER_PREFS_STORAGE_PREFIX
}

export function loadLocalUserPreferences(userId?: string): UserOnboardingPreferences | null {
  if (typeof window === 'undefined') return null
  try {
    const raw =
      window.localStorage.getItem(storageKeyForUser(userId)) ??
      (userId ? window.localStorage.getItem(USER_PREFS_STORAGE_PREFIX) : null)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<UserOnboardingPreferences>
    return normalizeUserPreferences(parsed)
  } catch {
    return null
  }
}

export function saveLocalUserPreferences(
  prefs: UserOnboardingPreferences,
  userId?: string,
): UserOnboardingPreferences {
  const normalized = normalizeUserPreferences(prefs)
  if (typeof window === 'undefined') return normalized
  try {
    const json = JSON.stringify(normalized)
    window.localStorage.setItem(storageKeyForUser(userId), json)
    window.localStorage.setItem(USER_PREFS_STORAGE_PREFIX, json)
    if (normalized.pinnedChannelIds.length > 0) {
      window.localStorage.setItem(PINNED_CHANNELS_STORAGE_KEY, JSON.stringify(normalized.pinnedChannelIds))
    }
  } catch {
    // Ignore storage quota or privacy mode errors
  }
  saveHomeSectionPrefs({ showAnimeOnHome: normalized.showAnimeOnHome })
  try {
    window.dispatchEvent(new CustomEvent<UserOnboardingPreferences>(USER_PREFS_EVENT, { detail: normalized }))
  } catch {
    // Ignore non-DOM environments
  }
  return normalized
}

export function shouldShowOnboardingWizard(
  user: { status?: string } | null | undefined,
  prefs: UserOnboardingPreferences | null | undefined,
): boolean {
  if (!user || user.status !== 'approved') return false
  if (!prefs) return false
  return !prefs.onboardingCompleted && !prefs.onboardingSkipped
}

export function isConfigurablePageEnabled(
  page: ConfigurablePageKey,
  enabledPages: readonly ConfigurablePageKey[] | null | undefined,
): boolean {
  if (!enabledPages || enabledPages.length === 0) return true
  return enabledPages.includes(page)
}

export function filterVisibleNavTabs<T extends readonly [BrowseNavTab, string]>(
  tabs: readonly T[],
  enabledPages: readonly ConfigurablePageKey[] | null | undefined,
): T[] {
  if (!enabledPages || enabledPages.length === 0) return [...tabs]
  const allowed = new Set<string>(enabledPages)
  return tabs.filter(([key]) => {
    if (key === 'all' || key === 'mylist' || key === 'account') return true
    return allowed.has(key)
  })
}

/**
 * Seeds WatchPrefs with strong initial weights from the user's onboarding choices
 * so personalization kicks in immediately across Home, Movies, Series, Anime, Live TV,
 * Sports, My List, and Detail "More Like This" without waiting for cold-start watch counts.
 */
export function applyOnboardingToWatchPrefs(
  base: WatchPrefs,
  prefs: UserOnboardingPreferences | null | undefined,
  catalog: readonly TitleItem[],
): WatchPrefs {
  if (!prefs) return base
  const hasAnySignal =
    prefs.preferredGenres.length > 0 ||
    prefs.likedTitleIds.length > 0 ||
    prefs.preferredSports.length > 0 ||
    prefs.preferredLeagues.length > 0 ||
    prefs.pinnedChannelIds.length > 0 ||
    (prefs.enabledPages.length > 0 && prefs.enabledPages.length < ALL_CONFIGURABLE_PAGES.length)
  if (!hasAnySignal) return base

  const next: WatchPrefs = {
    genreCounts: { ...base.genreCounts },
    channelCounts: { ...base.channelCounts },
    leagueCounts: { ...base.leagueCounts },
    originCounts: { ...base.originCounts },
    animeProviderCounts: {
      ah: base.animeProviderCounts?.ah ?? 0,
      ld: base.animeProviderCounts?.ld ?? 0,
    },
  }

  for (const g of prefs.preferredGenres) {
    const clean = g.trim()
    if (clean) next.genreCounts[clean] = (next.genreCounts[clean] ?? 0) + 4
  }

  const byId = new Map<string, TitleItem>()
  for (const item of catalog) {
    if (item?.id) byId.set(item.id, item)
  }

  for (const id of prefs.likedTitleIds) {
    const item = byId.get(id)
    if (!item) continue
    for (const g of item.genres ?? []) {
      next.genreCounts[g] = (next.genreCounts[g] ?? 0) + 3
    }
    next.originCounts[item.origin] = (next.originCounts[item.origin] ?? 0) + 3
    const bucket = resolveAnimeProviderBucket(item as { provider?: string; studio?: string })
    if (bucket === 'ah') {
      next.animeProviderCounts = { ah: (next.animeProviderCounts?.ah ?? 0) + 3, ld: next.animeProviderCounts?.ld ?? 0 }
    } else if (bucket === 'ld') {
      next.animeProviderCounts = { ah: next.animeProviderCounts?.ah ?? 0, ld: (next.animeProviderCounts?.ld ?? 0) + 3 }
    }
  }

  const hasAnime = prefs.enabledPages.includes('anime')
  const hasRealVod = prefs.enabledPages.includes('movies') || prefs.enabledPages.includes('series')
  if (hasAnime && !hasRealVod) {
    next.originCounts.anime = (next.originCounts.anime ?? 0) + 4
  } else if (hasRealVod && !hasAnime) {
    next.originCounts.real = (next.originCounts.real ?? 0) + 4
  }

  for (const league of [...prefs.preferredLeagues, ...prefs.preferredSports]) {
    const clean = league.trim()
    if (clean) next.leagueCounts[clean] = (next.leagueCounts[clean] ?? 0) + 4
  }

  for (const chId of prefs.pinnedChannelIds) {
    const clean = chId.trim()
    if (clean) next.channelCounts[clean] = (next.channelCounts[clean] ?? 0) + 4
  }

  return next
}

export function getAvailableGenresForPages(enabledPages: readonly ConfigurablePageKey[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const key of ['movies', 'series', 'anime'] as const) {
    if (!enabledPages.includes(key)) continue
    for (const g of ONBOARDING_GENRES_BY_CATEGORY[key]) {
      const k = g.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push(g)
    }
  }
  return out
}

export function pickOnboardingSeedTitles<T extends TitleItem>(
  catalog: readonly T[],
  enabledPages: readonly ConfigurablePageKey[],
  preferredGenres: readonly string[],
  limit = 16,
): T[] {
  const wantMovies = enabledPages.includes('movies')
  const wantSeries = enabledPages.includes('series')
  const wantAnime = enabledPages.includes('anime')
  if (!wantMovies && !wantSeries && !wantAnime) return []

  const genreSet = new Set(preferredGenres.map((g) => g.toLowerCase()))
  const filtered = catalog.filter((item) => {
    if (!item?.id || !item.title || !(item.poster || item.backdrop)) return false
    if (item.origin === 'anime') return wantAnime
    if (item.format === 'movie') return wantMovies
    if (item.format === 'series') return wantSeries
    return wantMovies || wantSeries
  })

  const scored = filtered.map((item) => {
    let score = 0
    for (const g of item.genres ?? []) {
      if (genreSet.has(g.toLowerCase())) score += 4
    }
    const ts = (item as { trendingScore?: number }).trendingScore
    if (typeof ts === 'number' && ts > 0) score += Math.min(10, ts / 15)
    if (item.year >= 2023) score += 2
    return { item, score }
  })
  scored.sort((a, b) => b.score - a.score)

  // Interleave movies, series, and anime buckets so every chosen category gets visible picks.
  const movies: T[] = []
  const series: T[] = []
  const anime: T[] = []
  const seenTitle = new Set<string>()
  for (const { item } of scored) {
    const tk = item.title.trim().toLowerCase()
    if (seenTitle.has(tk)) continue
    seenTitle.add(tk)
    if (item.origin === 'anime') anime.push(item)
    else if (item.format === 'movie') movies.push(item)
    else series.push(item)
  }

  const buckets = [movies, series, anime].filter((b) => b.length > 0)
  const out: T[] = []
  let idx = 0
  while (out.length < limit) {
    let added = false
    for (const b of buckets) {
      if (idx < b.length && out.length < limit) {
        out.push(b[idx])
        added = true
      }
    }
    if (!added) break
    idx += 1
  }
  return out
}

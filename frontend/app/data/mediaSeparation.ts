import type { ApiMediaItem } from './apiClient'
import type { BrowseNavTab } from './browseProps'
import type { TitleItem } from './catalog'
import type { TasteProfile } from './personalization.ts'
import { computePersonalTasteBonus } from './personalization.ts'
import { isPlaceholderDescription } from './playerMeta.ts'

type CatalogItemLike = TitleItem & {
  provider?: string
  trendingScore?: number
}

export function isAnimeItem(item: TitleItem): boolean {
  const prov = ((item as CatalogItemLike).provider ?? '').toLowerCase()
  return item.origin === 'anime' || prov === 'ah' || prov === 'ha' || prov === 'ld' || prov === 'ax'
}

export function isPrivateAccountItem(item: TitleItem): boolean {
  const prov = ((item as CatalogItemLike).provider ?? '').toLowerCase()
  return prov === 'iptv' || item.id.startsWith('iptv_') || item.id.startsWith('viu_')
}

export function normalizeCatalogTitle(title = ''): string {
  let s = (title || '').toLowerCase().trim()
  let prev = ''
  while (s !== prev) {
    prev = s
    s = s.replace(/^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top|ke|za|sa|ng|gh|af|nollywood|showmax)\s*[-|:]\s*/i, '').trim()
  }
  s = s
    .replace(/[\[(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|multi-?sub|eng|us|uk|en|19\d{2}|20\d{2})[^\]\)]*[\])]/gi, ' ')
    .replace(/\b(?:s\d{1,2}e\d{1,3}|s\d{1,2}|e\d{1,3}|4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|hevc|x265|x264|bluray|webrip|cam|ts|extended|unrated|remastered|multi-?sub|multi)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(?:19\d{2}|20\d{2})\s*$/g, '')
    .replace(/^the\s+(?=\S)/i, '')
    .trim()
    .replace(/[^a-z0-9]+/g, '')
  return s
}

export interface SearchablePrivateVodCandidate {
  id: string
  name: string
  format?: string
}

/**
 * Picks the best matching playable private VOD item for a Trakt/TMDB discovery title
 * (handles punctuation and leading "The " differences while rejecting unrelated hits).
 */
export function findBestPlayableSearchMatch<T extends SearchablePrivateVodCandidate>(
  targetTitle: string,
  targetFormat: string | undefined,
  candidates: readonly T[],
): T | undefined {
  const targetNorm = normalizeCatalogTitle(targetTitle)
  if (!targetNorm || candidates.length === 0) return undefined
  const wantFmt = (targetFormat ?? '').toLowerCase().trim()
  const ranked = candidates
    .map((cand) => {
      const candNorm = normalizeCatalogTitle(cand.name)
      if (!candNorm || candNorm !== targetNorm) return null
      const candFmt = (cand.format ?? '').toLowerCase().trim()
      if (wantFmt && candFmt && candFmt !== wantFmt) return null
      const fmtScore = wantFmt && candFmt === wantFmt ? 10 : 0
      return { cand, score: 100 + fmtScore }
    })
    .filter((x): x is { cand: T; score: number } => x !== null)
    .sort((a, b) => b.score - a.score)
  return ranked[0]?.cand
}

export function cleanDisplayTitle(title = ''): string {
  const safe = title || ''
  const cleaned = safe
    .replace(/^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top|ke|za|sa|ng|gh|af|nollywood|showmax)\s*[-|:]\s*/i, '')
    .replace(/[\[(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|eng|us|uk|en)[^\]\)]*[\])]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || safe.trim()
}

function catalogProviderPriority(item: ApiMediaItem): number {
  if (isPrivateAccountItem(item)) return 3
  const prov = (item.provider ?? '').toLowerCase()
  if (prov === 'trakt_preview') return 0
  if (prov === 'cinehd') return 1
  return 2
}

export function deduplicateCatalogItems<T extends ApiMediaItem>(items: readonly T[]): T[] {
  const indexByKey = new Map<string, number>()
  const out: T[] = []
  for (const item of items) {
    const keyPart = normalizeCatalogTitle(item.title)
    const key = keyPart ? `${item.format || 'movie'}:${keyPart}` : item.id
    const existingIdx = indexByKey.get(key)
    if (existingIdx !== undefined) {
      const existing = out[existingIdx]
      const incomingWins = catalogProviderPriority(item) > catalogProviderPriority(existing)
      const primary = incomingWins ? item : existing
      const secondary = incomingWins ? existing : item
      const mergedSources = [...(primary.sources ?? [])]
      for (const s of secondary.sources ?? []) {
        if (!mergedSources.some((m) => m.url === s.url)) {
          mergedSources.push(s)
        }
      }
      out[existingIdx] = {
        ...primary,
        poster: primary.poster || secondary.poster,
        backdrop: primary.backdrop || secondary.backdrop,
        desc: primary.desc || secondary.desc,
        genres: (primary.genres && primary.genres.length > 0 ? primary.genres : secondary.genres) ?? [],
        trendingScore: Math.max(primary.trendingScore ?? 0, secondary.trendingScore ?? 0),
        isAfrican: Boolean(primary.isAfrican || secondary.isAfrican),
        isLocalOrigin: Boolean(primary.isLocalOrigin || secondary.isLocalOrigin),
        originCountry: primary.originCountry || secondary.originCountry,
        isNetflix: Boolean(primary.isNetflix || secondary.isNetflix),
        isNetflixTopRated: Boolean(primary.isNetflixTopRated || secondary.isNetflixTopRated),
        sources: mergedSources,
      }
      continue
    }
    indexByKey.set(key, out.length)
    out.push({
      ...item,
      sources: item.sources ? [...item.sources] : undefined,
    })
  }
  return out
}

function normalizeLooseCatalogKey(normKey: string): string {
  if (normKey.startsWith('the') && normKey.length > 6) {
    return normKey.slice(3)
  }
  return normKey
}

interface ReferenceScoreEntry {
  score: number
  refItem: TitleItem
}

interface ReferenceScoreLookup {
  exact: Map<string, ReferenceScoreEntry>
  loose: Map<string, ReferenceScoreEntry>
}

function buildReferenceScoreLookup(refItems: readonly TitleItem[]): ReferenceScoreLookup {
  const exact = new Map<string, ReferenceScoreEntry>()
  const loose = new Map<string, ReferenceScoreEntry>()
  refItems.forEach((t, idx) => {
    const key = normalizeCatalogTitle(t.title)
    if (!key) return
    const api = t as ApiMediaItem
    const rawTrending = api.trendingScore ?? 0
    // Normalize backend score (up to ~152) onto a 0..1000 scale so tag weights stay calibrated.
    const normalizedBase =
      rawTrending > 0 ? Math.min(1000, Math.round((rawTrending / 152) * 1000)) : Math.max(0, 120 - idx)
    const popTag = api.priorityTags?.includes('popular_today') ? 150 : 0
    const localTag = isAfricanSpotlightItem(t) ? 120 : 0
    const latestTag = api.priorityTags?.includes('latest_release') ? 80 : 0
    const posTiebreak = Math.max(0, 40 - idx)
    const score = normalizedBase + popTag + localTag + latestTag + posTiebreak

    const prevExact = exact.get(key)
    if (!prevExact || score > prevExact.score) {
      exact.set(key, { score, refItem: t })
    } else if (!prevExact.refItem.desc && t.desc) {
      exact.set(key, { score: prevExact.score, refItem: { ...prevExact.refItem, desc: t.desc } })
    }
    const looseKey = normalizeLooseCatalogKey(key)
    if (looseKey && looseKey !== key) {
      const prevLoose = loose.get(looseKey)
      if (!prevLoose || score > prevLoose.score) {
        loose.set(looseKey, { score, refItem: t })
      } else if (!prevLoose.refItem.desc && t.desc) {
        loose.set(looseKey, { score: prevLoose.score, refItem: { ...prevLoose.refItem, desc: t.desc } })
      }
    }
  })
  return { exact, loose }
}

function lookupReferenceMatch(title: string, lookup: ReferenceScoreLookup): { score: number; refItem?: TitleItem } {
  const key = normalizeCatalogTitle(title)
  if (!key) return { score: -1 }
  const exactEntry = lookup.exact.get(key)
  if (exactEntry) return exactEntry
  const looseKey = normalizeLooseCatalogKey(key)
  const looseEntry = lookup.loose.get(looseKey)
  return looseEntry ? { score: Math.max(0, looseEntry.score - 150), refItem: looseEntry.refItem } : { score: -1 }
}

const GENERIC_VOD_GENRES = new Set(['iptv', 'movie', 'movies', 'series', 'viu', 'viu movies', 'viu series', 'skycast', 'top movies'])

export function enrichItemWithReference<T extends TitleItem>(item: T, refItem?: TitleItem): T {
  if (!refItem || refItem.id === item.id) return item
  const cleanItemDesc = isPlaceholderDescription(item.desc) ? '' : (item.desc ?? '').trim()
  const cleanRefDesc = isPlaceholderDescription(refItem.desc) ? '' : (refItem.desc ?? '').trim()
  const hasRealGenres = (item.genres ?? []).some((g) => {
    const t = g.trim().toLowerCase()
    return t.length >= 2 && !GENERIC_VOD_GENRES.has(t)
  })
  const mergedDesc = cleanItemDesc || cleanRefDesc
  if (
    mergedDesc === (item.desc ?? '') &&
    (hasRealGenres || !(refItem.genres ?? []).length) &&
    Boolean(item.backdrop)
  ) {
    return item
  }
  const refApi = refItem as ApiMediaItem
  const curApi = item as ApiMediaItem
  return {
    ...item,
    desc: mergedDesc,
    backdrop: item.backdrop || refItem.backdrop || refItem.poster || '',
    poster: item.poster || refItem.poster || '',
    genres: hasRealGenres ? item.genres : refItem.genres?.length ? refItem.genres : item.genres,
    year: item.year > 1900 && item.year !== 2025 ? item.year : refItem.year > 1900 ? refItem.year : item.year,
    rating: item.rating && item.rating !== 'HD' ? item.rating : refItem.rating || item.rating,
    trendingScore: Math.max(curApi.trendingScore ?? 0, refApi.trendingScore ?? 0) || undefined,
    isAfrican: Boolean(curApi.isAfrican || refApi.isAfrican),
    isLocalOrigin: Boolean(curApi.isLocalOrigin || refApi.isLocalOrigin),
    originCountry: curApi.originCountry || refApi.originCountry,
    isNetflix: Boolean(curApi.isNetflix || refApi.isNetflix),
    isNetflixTopRated: Boolean(curApi.isNetflixTopRated || refApi.isNetflixTopRated),
  }
}

export function selectPopularConnectedForHome(
  realReferenceCatalog: TitleItem[],
  privateVod: TitleItem[],
  tasteProfile?: TasteProfile | null,
): { popularMovies: TitleItem[]; popularSeries: TitleItem[]; heroCandidate?: TitleItem } {
  const dedupedPrivate = deduplicateCatalogItems(privateVod as ApiMediaItem[])
  const traktRef = realReferenceCatalog.filter((item) => !isAnimeItem(item) && !isPrivateAccountItem(item))
  const scoreLookup = buildReferenceScoreLookup(traktRef)

  const scoreItem = (item: TitleItem) => {
    const match = lookupReferenceMatch(item.title, scoreLookup)
    const enriched = enrichItemWithReference(item, match.refItem)
    const tasteBonus = computePersonalTasteBonus(enriched, tasteProfile)
    if (match.score < 0) {
      return tasteBonus > 0
        ? { item: enriched, matched: false, refScore: -1, rankScore: tasteBonus }
        : { item: enriched, matched: false, refScore: -1, rankScore: -1 }
    }
    return { item: enriched, matched: true, refScore: match.score, rankScore: match.score + tasteBonus }
  }

  const rankByTraktPopularity = (items: TitleItem[]) => {
    const scored = items.map((item, idx) => ({
      idx,
      ...scoreItem(item),
    }))
    const matches = scored.filter((x) => x.matched).sort((a, b) => b.rankScore - a.rankScore)
    const unmatched = scored
      .filter((x) => !x.matched)
      .sort((a, b) => (b.rankScore !== a.rankScore ? b.rankScore - a.rankScore : a.idx - b.idx))
    const picked = matches.length >= 6 ? matches : [...matches, ...unmatched.slice(0, Math.max(0, 12 - matches.length))]
    return picked.map((x) => x.item)
  }

  const popularMovies = rankByTraktPopularity(dedupedPrivate.filter((i) => i.format === 'movie' && !isAnimeItem(i)))
  const popularSeries = rankByTraktPopularity(dedupedPrivate.filter((i) => i.format === 'series' && !isAnimeItem(i)))

  const combined = [...popularSeries, ...popularMovies]
    .map((item) => {
      const s = scoreItem(item)
      return {
        item: s.item,
        score: s.matched ? s.rankScore : -1,
        hasArt: Boolean(s.item.backdrop || s.item.poster) ? 1 : 0,
      }
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return b.hasArt - a.hasArt
    })

  return {
    popularMovies,
    popularSeries,
    heroCandidate: combined[0]?.item,
  }
}

export function prioritizePrivateItemsByTrakt(
  privateItems: TitleItem[],
  traktRef: TitleItem[],
  tasteProfile?: TasteProfile | null,
): TitleItem[] {
  const rankLookup = buildReferenceScoreLookup(traktRef)

  return privateItems
    .map((item, idx) => {
      const match = lookupReferenceMatch(item.title, rankLookup)
      const enriched = enrichItemWithReference(item, match.refItem)
      const tasteBonus = computePersonalTasteBonus(enriched, tasteProfile)
      return {
        item: enriched,
        idx,
        matched: match.score >= 0,
        score: (match.score >= 0 ? match.score : 0) + tasteBonus,
      }
    })
    .sort((a, b) => {
      if (a.matched !== b.matched) return a.matched ? -1 : 1
      if (b.score !== a.score) return b.score - a.score
      return a.idx - b.idx
    })
    .map((x) => x.item)
}

export interface RealMediaSelection {
  mode: 'connected' | 'trakt_preview'
  items: TitleItem[]
}

export function selectRealMoviesForView(
  catalog: TitleItem[],
  privateVod: TitleItem[],
  hasConnectedAccount: boolean,
  tasteProfile?: TasteProfile | null,
): RealMediaSelection {
  const traktRef = catalog.filter(
    (item) => item.format === 'movie' && !isAnimeItem(item) && !isPrivateAccountItem(item),
  )
  const privateMovies = privateVod.filter((item) => item.format === 'movie' && !isAnimeItem(item))
  if (hasConnectedAccount && privateMovies.length > 0) {
    return {
      mode: 'connected',
      items: prioritizePrivateItemsByTrakt(privateMovies, traktRef, tasteProfile),
    }
  }
  return {
    mode: 'trakt_preview',
    items: traktRef,
  }
}

export function selectRealSeriesForView(
  catalog: TitleItem[],
  privateVod: TitleItem[],
  hasConnectedAccount: boolean,
  tasteProfile?: TasteProfile | null,
): RealMediaSelection {
  const traktRef = catalog.filter(
    (item) => item.format === 'series' && !isAnimeItem(item) && !isPrivateAccountItem(item),
  )
  const privateSeries = privateVod.filter((item) => item.format === 'series' && !isAnimeItem(item))
  if (hasConnectedAccount && privateSeries.length > 0) {
    return {
      mode: 'connected',
      items: prioritizePrivateItemsByTrakt(privateSeries, traktRef, tasteProfile),
    }
  }
  return {
    mode: 'trakt_preview',
    items: traktRef,
  }
}

export function sourceBucketKey(item: TitleItem): string {
  const prov = ((item as ApiMediaItem).provider ?? '').toLowerCase()
  if (prov === 'iptv' || item.id.startsWith('iptv_') || item.id.startsWith('viu_')) return 'iptv'
  if (prov === 'ah') return 'ah'
  if (prov === 'ha') return 'ha'
  if (prov === 'ld' || prov === 'ax') return 'ld'
  if (!isAnimeItem(item)) return 'trakt_real'
  return prov || 'other'
}

export function interleaveAllSources<T extends TitleItem>(items: T[]): T[] {
  const buckets = new Map<string, T[]>()
  for (const item of items) {
    const key = sourceBucketKey(item)
    const list = buckets.get(key)
    if (list) list.push(item)
    else buckets.set(key, [item])
  }
  const order = Array.from(buckets.keys())
  const result: T[] = []
  let idx = 0
  while (result.length < items.length) {
    let added = false
    for (const key of order) {
      const list = buckets.get(key)
      if (list && idx < list.length) {
        result.push(list[idx])
        added = true
      }
    }
    if (!added) break
    idx++
  }
  return result
}

export function matchesGenreKeywords(item: TitleItem, keywords: string[]): boolean {
  const genresText = Array.isArray(item.genres) ? item.genres.join(' ') : ''
  const haystack = `${genresText} ${item.badge ?? ''} ${item.type ?? ''} ${item.desc ?? ''} ${item.studio ?? ''}`.toLowerCase()
  return keywords.some((kw) => haystack.includes(kw.toLowerCase()))
}

const AFRICAN_REGION_RE = /\b(?:african|africa|kenya|kenyan|south africa|mzansi|nollywood|nigeria|ghana|showmax)\b/i
const AFRICAN_COUNTRY_CODE_RE = /^(?:ke|za|ng|gh|ke\/za)$/i

/**
 * Identifies series/movies highlighted for Kenya, South Africa, and wider African audiences.
 */
export function isAfricanSpotlightItem(item: TitleItem): boolean {
  const apiItem = item as ApiMediaItem
  if (apiItem.isAfrican) return true
  if (apiItem.originCountry && AFRICAN_COUNTRY_CODE_RE.test(apiItem.originCountry.trim())) return true
  const genresText = Array.isArray(item.genres) ? item.genres.join(' ') : ''
  const combined = `${genresText} ${item.badge ?? ''} ${item.studio ?? ''} ${item.desc ?? ''}`
  return AFRICAN_REGION_RE.test(combined)
}

/**
 * Selects Kenyan, South African, and African trending/popular titles for Home & category filters:
 * enforces a 70% local-origin / 30% regional-watch mix, excludes global Top 5 titles from the watch
 * slice to avoid duplicate hero rows, and prefers connected playable matches & user taste.
 */
export function selectAfricanItemsForHome(
  catalog: TitleItem[],
  maxItems = 20,
  excludeGlobalTopKeys?: ReadonlySet<string>,
  tasteProfile?: TasteProfile | null,
): TitleItem[] {
  const matches = deduplicateCatalogItems(catalog.filter(isAfricanSpotlightItem) as ApiMediaItem[])
  const sortTier = (list: ApiMediaItem[]) =>
    [...list].sort((a, b) => {
      const aPlay = a.provider === 'trakt_preview' ? 0 : 1
      const bPlay = b.provider === 'trakt_preview' ? 0 : 1
      if (bPlay !== aPlay) return bPlay - aPlay
      const aScore = (a.trendingScore ?? 0) + computePersonalTasteBonus(a, tasteProfile) * 0.25
      const bScore = (b.trendingScore ?? 0) + computePersonalTasteBonus(b, tasteProfile) * 0.25
      return bScore - aScore
    })

  const isLocalOriginEntry = (item: ApiMediaItem): boolean => {
    if (typeof item.isLocalOrigin === 'boolean') return item.isLocalOrigin
    return Boolean(item.originCountry && AFRICAN_COUNTRY_CODE_RE.test(item.originCountry.trim())) ||
      AFRICAN_REGION_RE.test(`${(item.genres ?? []).join(' ')} ${item.desc ?? ''}`)
  }

  const originPool = sortTier(matches.filter(isLocalOriginEntry))
  const watchPool = sortTier(
    matches.filter((item) => {
      if (isLocalOriginEntry(item)) return false
      const normKey = normalizeCatalogTitle(item.title)
      return !(excludeGlobalTopKeys && normKey && excludeGlobalTopKeys.has(`${item.format || 'series'}:${normKey}`))
    }),
  )

  const originQuota = Math.ceil(maxItems * 0.7)
  const watchQuota = maxItems - originQuota
  const pickedOrigin = originPool.slice(0, originQuota)
  const pickedWatch = watchPool.slice(0, watchQuota)

  // Interleave ~70/30 (2 origin, 1 watch cadence) and backfill from whichever pool has leftovers.
  const result: ApiMediaItem[] = []
  let oIdx = 0
  let wIdx = 0
  while (result.length < maxItems && (oIdx < pickedOrigin.length || wIdx < pickedWatch.length)) {
    for (let k = 0; k < 2 && oIdx < pickedOrigin.length && result.length < maxItems; k++) {
      result.push(pickedOrigin[oIdx++])
    }
    if (wIdx < pickedWatch.length && result.length < maxItems) {
      result.push(pickedWatch[wIdx++])
    }
  }
  if (result.length < maxItems) {
    const usedIds = new Set(result.map((x) => x.id))
    for (const item of [...originPool.slice(oIdx), ...watchPool.slice(wIdx)]) {
      if (result.length >= maxItems) break
      if (!usedIds.has(item.id)) {
        result.push(item)
        usedIds.add(item.id)
      }
    }
  }
  return result.slice(0, maxItems)
}

const NETFLIX_TEXT_RE = /\bnetflix\b/i
const NETFLIX_ANIME_RE = /\b(?:anime|donghua)\b/i
const NETFLIX_ANIMATION_RE = /\banimation\b/i

function isPureAnimeForNetflix(item: ApiMediaItem): boolean {
  if (item.category === 'anime' || item.origin === 'anime') return true
  const text = `${item.type ?? ''} ${item.badge ?? ''} ${(item.genres ?? []).join(' ')}`
  return NETFLIX_ANIME_RE.test(text)
}

function isAnimationTitle(item: ApiMediaItem): boolean {
  const text = `${item.type ?? ''} ${item.badge ?? ''} ${(item.genres ?? []).join(' ')}`
  return NETFLIX_ANIMATION_RE.test(text)
}

function interleaveByRank<T>(
  first: readonly T[],
  second: readonly T[],
  rankOf: (item: T) => number,
): T[] {
  const startWithSecond = first.length > 0 && second.length > 0 && rankOf(second[0]) < rankOf(first[0])
  const a = startWithSecond ? second : first
  const b = startWithSecond ? first : second
  const out: T[] = []
  const maxLen = Math.max(a.length, b.length)
  for (let i = 0; i < maxLen; i++) {
    if (i < a.length) out.push(a[i])
    if (i < b.length) out.push(b[i])
  }
  return out
}

/**
 * Identifies top-rated Netflix titles and Netflix hits across metadata + connected VOD.
 * Prioritizes live-action movies & series (balanced) and excludes pure anime/donghua;
 * non-anime Animation is capped at ≤20% (max 3 of 20) after live-action VOD.
 */
export function selectNetflixTopRatedForHome(
  catalog: TitleItem[],
  maxItems = 20,
  tasteProfile?: TasteProfile | null,
): TitleItem[] {
  const deduped = deduplicateCatalogItems(catalog as ApiMediaItem[])
  const netflixKeys = new Map<string, boolean>()

  for (const item of deduped) {
    const badgeGenres = `${item.badge ?? ''} ${item.studio ?? ''} ${(item.genres ?? []).join(' ')}`
    const flagged = Boolean(item.isNetflixTopRated || item.isNetflix || NETFLIX_TEXT_RE.test(badgeGenres))
    if (!flagged) continue
    const key = normalizeCatalogTitle(item.title)
    if (!key) continue
    const prevTop = netflixKeys.get(key) ?? false
    netflixKeys.set(key, prevTop || Boolean(item.isNetflixTopRated))
  }

  const matched = deduped.filter((item) => {
    if (isPureAnimeForNetflix(item)) return false
    const badgeGenres = `${item.badge ?? ''} ${item.studio ?? ''} ${(item.genres ?? []).join(' ')}`
    if (item.isNetflixTopRated || item.isNetflix || NETFLIX_TEXT_RE.test(badgeGenres)) {
      return true
    }
    const key = normalizeCatalogTitle(item.title)
    return Boolean(key && netflixKeys.has(key))
  })

  const sorted = matched.sort((a, b) => {
    const aPlay = a.provider === 'trakt_preview' ? 0 : 1
    const bPlay = b.provider === 'trakt_preview' ? 0 : 1
    if (bPlay !== aPlay) return bPlay - aPlay

    const aTopRated = (a.isNetflixTopRated || netflixKeys.get(normalizeCatalogTitle(a.title))) ? 1 : 0
    const bTopRated = (b.isNetflixTopRated || netflixKeys.get(normalizeCatalogTitle(b.title))) ? 1 : 0
    if (bTopRated !== aTopRated) return bTopRated - aTopRated

    const aScore = (a.trendingScore ?? 0) + computePersonalTasteBonus(a, tasteProfile) * 0.25
    const bScore = (b.trendingScore ?? 0) + computePersonalTasteBonus(b, tasteProfile) * 0.25
    return bScore - aScore
  })

  const rankIndex = new Map<ApiMediaItem, number>()
  sorted.forEach((item, idx) => rankIndex.set(item, idx))
  const rankOf = (item: ApiMediaItem) => rankIndex.get(item) ?? Number.MAX_SAFE_INTEGER

  const playableLiveSeries: ApiMediaItem[] = []
  const playableLiveMovies: ApiMediaItem[] = []
  const previewLiveSeries: ApiMediaItem[] = []
  const previewLiveMovies: ApiMediaItem[] = []
  const animated: ApiMediaItem[] = []

  for (const item of sorted) {
    if (isAnimationTitle(item)) {
      animated.push(item)
      continue
    }
    const isPlayable = item.provider !== 'trakt_preview'
    const isSeries = item.format === 'series'
    if (isPlayable) {
      if (isSeries) playableLiveSeries.push(item)
      else playableLiveMovies.push(item)
    } else if (isSeries) {
      previewLiveSeries.push(item)
    } else {
      previewLiveMovies.push(item)
    }
  }

  const maxAnimated = Math.min(3, Math.max(1, Math.floor(maxItems * 0.2)))
  const ordered: ApiMediaItem[] = [
    ...interleaveByRank(playableLiveSeries, playableLiveMovies, rankOf),
    ...interleaveByRank(previewLiveSeries, previewLiveMovies, rankOf),
    ...animated.slice(0, maxAnimated),
  ]

  return ordered.slice(0, maxItems)
}

/**
 * Resolves user-pinned / favourited Live TV channels for the homepage shelf.
 * Returns an empty list when no channels are pinned so the section stays hidden,
 * and returns all pinned channels without truncation for horizontal scrolling.
 */
export function selectPinnedHomeChannels<T extends { id: string }>(
  channels: readonly T[],
  pinnedChannelIds: readonly string[],
): T[] {
  if (!pinnedChannelIds || pinnedChannelIds.length === 0 || channels.length === 0) {
    return []
  }
  const byId = new Map<string, T>()
  for (const ch of channels) {
    if (ch?.id && !byId.has(ch.id)) {
      byId.set(ch.id, ch)
    }
  }
  const pinned: T[] = []
  const seen = new Set<string>()
  for (const rawId of pinnedChannelIds) {
    const id = (rawId ?? '').trim()
    if (!id || seen.has(id)) continue
    const match = byId.get(id)
    if (match) {
      seen.add(id)
      pinned.push(match)
    }
  }
  return pinned
}

export interface LiveChannelLike {
  id: string
  name?: string
  category?: string
  popular?: boolean
  active?: boolean
  hasLiveEpg?: boolean
  popularityScore?: number
  nowPlaying?: string
  tracked?: boolean
}

const CHANNEL_FAMILY_CLEAN_RE = /\[[^\]]*\]|\([^\)]*\)/g
const CHANNEL_FAMILY_CALLSIGN_RE = /\b[wk][a-z]{3}\b/g
const CHANNEL_FAMILY_REGION_RE = /\b(?:us|usa|uk|gb|ca|au|de|es|it|fr|pt|br|nz|za|ke|en|eng|mx|mexico|latino|latam|espanol|vip|raw|hevc|50fps|60fps|backup|reserve|alt|east|west|pacific|central|mountain|hd|fhd|uhd|sd|4k|8k|tv)\b/g
const CHANNEL_FAMILY_STRIP_RE = /\b(?:uk|us|usa|gb|ca|au|za|ke|en|eng|mx|mexico|latino|latam|espanol|vip|raw|hevc|50fps|60fps|backup|reserve|alt|east|west|pacific|central|mountain|world|international|global|europe|asia|africa|americas|arabia|balkans|london|scotland|wales|northern|ireland|granada|midlands|hd|fhd|uhd|sd|4k|8k|live)\b/g
const CHANNEL_PREFIX_RE = /^(?:us|uk|ca|ke|za|ea|af|int|vip|raw|hd)\s*[:|\-]\s*/i
const CHANNEL_COUNTRY_PRE_RE = /^(us|usa|uk|gb|ca|au|nz|ke|za)\s*[:|\-]\s*/i
const CHANNEL_COUNTRY_TOK_RE = /(?:^|[\s\[\(\|:/-])(uk|gb|us|usa|ca|au|nz|ke|kenya|za)(?:$|[\s\]\)\|:/-])/gi
const CHANNEL_ENGLISH_TOK_RE = /(?:^|[\s\[\(\|:/-])(en|eng|english|uk|gb|us|usa|ca|au|nz|ie|ke|kenya|za|ng|gh)(?:$|[\s\]\)\|:/-])/i
const CHANNEL_NON_ENGLISH_TOK_RE = /(?:^|[\s\[\(\|:/-])(fr|french|de|german|es|spanish|espanol|español|latino|latam|mx|mexico|it|italian|pt|portuguese|br|brazil|ar|arabic|tr|turkish|pl|polish|nl|dutch|ro|gr|ru|hu|cz|bg|rs|hr|al|ir|farsi|pk|urdu|hindi|tamil|telugu|bangla)(?:$|[\s\]\)\|:/-])/i
const NON_ENGLISH_NETWORK_RE =
  /(?:^|[\s\[\(\|:/-])(?:tudn|deportes|telemundo|univision|unimas|universo|latino|latam|espanol|español|contacto\s+deportivo|canal\s*\+|movistar|rmc\s+sport|sport\s+tv|match\s+tv|trt\s+spor|ziggo\s+sport|polsat\s+sport|tyc\s+sports|dazn\s+(?:es|it|de|fr)|sky\s+(?:sport\s+)?(?:de|it)|bein\s+sports?\s*(?:ar|fr|es|tr|ñ))(?=$|[\s\]\)\|:/\-.,])/i
const EXPLICIT_ENGLISH_NETWORK_RE =
  /\b(?:english|eng|bbc|sky\s+sports\s+uk|tnt\s+sports|supersport|citizen|ntv|ktn|k24|tv47|france\s+24\s+english|al\s+jazeera\s+english|dw\s+english)\b/i

/**
 * Identifies non-English broadcast channels/shows so they can be excluded from
 * spotlights, Home On Now, and Play Next feeds.
 */
export function isNonEnglishBroadcastChannel(ch: { name?: string; category?: string; title?: string }): boolean {
  const name = (ch.name ?? '').trim()
  const title = (ch.title ?? '').trim()
  const combined = `${name} ${ch.category ?? ''} ${title}`.trim()
  if (!combined) return false
  if (NON_ENGLISH_NETWORK_RE.test(combined)) return true
  if (EXPLICIT_ENGLISH_NETWORK_RE.test(name)) return false
  if (CHANNEL_NON_ENGLISH_TOK_RE.test(combined) && !CHANNEL_ENGLISH_TOK_RE.test(name)) {
    return true
  }
  return false
}

const US_STATE_OR_CITY_RE = /\b(?:alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new\s*hampshire|new\s*jersey|new\s*mexico|new\s*york|north\s*carolina|north\s*dakota|ohio|oklahoma|oregon|pennsylvania|rhode\s*island|south\s*carolina|south\s*dakota|tennessee|texas|utah|vermont|virginia|washington|west\s*virginia|wisconsin|wyoming|miami|tampa|orlando|jacksonville|dallas|houston|austin|los\s*angeles|san\s*francisco|san\s*diego|chicago|boston|philadelphia|atlanta|seattle|phoenix|denver|detroit|minneapolis|cleveland|charlotte|portland|baltimore|nashville|las\s*vegas|new\s*orleans|anchorage|honolulu|wcbs|kcbs|wbbm|kyw|wbz|wfor|ktvt|kiro|wnbc|knbc|wmaq|wcau|wtvj|wxia|king|wabc|kabc|wls|wpvi|wcvb|wplg|wfaa|wsb|komo|wnyw|kttv|wfld|wtxf|wfxt|wsvn|kdfw|waga|kcpq|wttg)\b/i

function extractChannelCountryEdition(name: string): string {
  const s = name.trim()
  if (!s) return ''
  const pre = s.match(CHANNEL_COUNTRY_PRE_RE)
  const tok = pre ? pre[1] : Array.from(s.matchAll(CHANNEL_COUNTRY_TOK_RE)).pop()?.[1]
  if (!tok) return ''
  const up = tok.toUpperCase()
  if (up === 'US' || up === 'USA') return 'us'
  if (up === 'UK' || up === 'GB') return 'uk'
  if (up === 'KENYA') return 'ke'
  return up.toLowerCase()
}

function detectUsStateAffiliateFamily(cleaned: string): string {
  if (/\b(?:news|sport|business|reality|weather|soul|fs1|fs2|cnbc|msnbc)\b/i.test(cleaned)) {
    return ''
  }
  const hasGeo = US_STATE_OR_CITY_RE.test(cleaned)
  if (!hasGeo && !/^(?:cbs|nbc|abc|fox|the cw|cw|pbs)(?:\s+(?:us|usa|east|national|network|hd|fhd|4k|sd))?$/i.test(cleaned)) {
    return ''
  }
  if (/^(?:cbs|wcbs|kcbs|wbbm|wfor|ktvt|kiro)\b/i.test(cleaned)) return 'net:cbs:us'
  if (/^(?:nbc|wnbc|knbc|wmaq|wcau|wtvj|wxia|king)\b/i.test(cleaned)) return 'net:nbc:us'
  if (/^(?:abc|wabc|kabc|wls|wpvi|wcvb|wplg|wfaa|wsb|komo)\b/i.test(cleaned)) return 'net:abc:us'
  if (/^(?:fox|wnyw|kttv|wfld|wtxf|wfxt|wsvn|kdfw|waga|kcpq|wttg)\b/i.test(cleaned)) return 'net:fox:us'
  if (/^(?:the\s+cw|cw)\b/i.test(cleaned)) return 'net:cw:us'
  if (/^pbs\b/i.test(cleaned)) return 'net:pbs:us'
  return ''
}

export function classifyLiveChannelFamily(name: string): string {
  const withoutPrefix = name.trim().replace(CHANNEL_PREFIX_RE, '')
  const country = extractChannelCountryEdition(name)
  const countrySuffix = country === 'us' || country === 'uk' || country === 'ca' || country === 'au' ? `:${country}` : ''
  const cleaned = withoutPrefix
    .toLowerCase()
    .replace(CHANNEL_FAMILY_CLEAN_RE, ' ')
    .replace(/[-_|:/.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''

  const usAff = detectUsStateAffiliateFamily(cleaned)
  if (usAff) return usAff

  if (/\btudn\b/i.test(cleaned)) return 'sport:tudn'
  if (/\bespn\s+deportes\b/i.test(cleaned)) return 'sport:espndeportes'
  if (/\bfox\s+deportes\b/i.test(cleaned)) return 'sport:foxdeportes'
  if (/\btyc\s+sports?\b/i.test(cleaned)) return 'sport:tycsports'
  if (/\bgol\s*tv\b|^gol\b/i.test(cleaned)) return 'sport:gol'
  if (/\btelemundo\b/i.test(cleaned)) return 'net:telemundo'
  if (/\bunivision\b/i.test(cleaned)) return 'net:univision'
  if (/\bunimas\b/i.test(cleaned)) return 'net:unimas'

  const stripped = cleaned
    .replace(CHANNEL_FAMILY_CALLSIGN_RE, ' ')
    .replace(CHANNEL_FAMILY_REGION_RE, ' ')
    .replace(/\+1/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (cleaned.includes('bbc world news') || cleaned === 'bbc news' || cleaned.startsWith('bbc news ')) return `news:bbcnews${countrySuffix}`
  if (cleaned === 'sky news' || cleaned.startsWith('sky news ')) return `news:skynews${countrySuffix}`
  if ((cleaned === 'cnn' || cleaned.startsWith('cnn ')) && !cleaned.includes('news18') && !cleaned.includes('news 18')) return `news:cnn${countrySuffix}`
  if (cleaned.startsWith('fox news')) return 'news:foxnews'
  if (cleaned.startsWith('fox business')) return 'news:foxbusiness'
  if (cleaned === 'msnbc' || cleaned.startsWith('msnbc ')) return 'news:msnbc'
  if (cleaned === 'cnbc' || cleaned.startsWith('cnbc ')) return `news:cnbc${countrySuffix}`
  if (cleaned.startsWith('al jazeera')) return 'news:aljazeera'
  if (cleaned === 'bloomberg' || cleaned.startsWith('bloomberg ')) return `news:bloomberg${countrySuffix}`
  if (cleaned.startsWith('france 24')) return 'news:france24'
  if (cleaned.startsWith('euronews')) return 'news:euronews'
  if (cleaned === 'dw' || cleaned.startsWith('dw ') || cleaned.startsWith('deutsche welle')) return 'news:dw'
  if (cleaned.startsWith('abc news')) return 'net:abcnews'
  if (cleaned.startsWith('cbs news')) return 'net:cbsnews'
  if (cleaned.startsWith('nbc news')) return 'net:nbcnews'

  if (stripped === 'bbc one' || stripped.startsWith('bbc one ') || stripped === 'bbc 1' || stripped.startsWith('bbc 1 ')) return 'uk:bbcone'
  if (stripped === 'bbc two' || stripped.startsWith('bbc two ') || stripped === 'bbc 2' || stripped.startsWith('bbc 2 ')) return 'uk:bbctwo'
  if (stripped === 'bbc three' || stripped.startsWith('bbc three ') || stripped === 'bbc 3') return 'uk:bbcthree'
  if (stripped === 'bbc four' || stripped.startsWith('bbc four ') || stripped === 'bbc 4') return 'uk:bbcfour'
  if (stripped === 'itv' || stripped === 'itv1' || stripped === 'itv 1' || stripped.startsWith('itv1 ') || stripped.startsWith('itv 1 ')) return 'uk:itv1'
  if (stripped === 'itv2' || stripped === 'itv 2' || stripped.startsWith('itv2 ') || stripped.startsWith('itv 2 ')) return 'uk:itv2'
  if (stripped === 'itv3' || stripped === 'itv 3' || stripped.startsWith('itv3 ') || stripped.startsWith('itv 3 ')) return 'uk:itv3'
  if (stripped === 'itv4' || stripped === 'itv 4' || stripped.startsWith('itv4 ') || stripped.startsWith('itv 4 ')) return 'uk:itv4'
  if (stripped === 'channel 4' || stripped.startsWith('channel 4 ')) return 'uk:channel4'
  if (stripped === 'channel 5' || stripped.startsWith('channel 5 ')) return 'uk:channel5'

  if ((cleaned === 'abc' || cleaned.startsWith('abc ')) && !cleaned.includes('news')) return 'net:abc:us'
  if ((cleaned === 'nbc' || cleaned.startsWith('nbc ')) && !cleaned.includes('sport')) return 'net:nbc:us'
  if ((cleaned === 'cbs' || cleaned.startsWith('cbs ')) && !cleaned.includes('sport')) return 'net:cbs:us'
  if ((cleaned === 'fox' || cleaned.startsWith('fox ')) && !cleaned.includes('news') && !cleaned.includes('sport') && !cleaned.includes('business')) return 'net:fox:us'

  if (stripped === 'citizen' || stripped.startsWith('citizen ')) return 'af:citizentv'
  if (stripped.startsWith('ktn news')) return 'af:ktnnews'
  if (stripped.startsWith('ktn')) return 'af:ktnhome'
  if (stripped.startsWith('k24')) return 'af:k24'
  if (stripped.startsWith('tv47')) return 'af:tv47'
  if (stripped.startsWith('inooro')) return 'af:inooro'
  if ((stripped === 'ntv' || stripped.startsWith('ntv ')) && !cleaned.includes('uganda') && !cleaned.includes(' ug ')) return 'af:ntvke'

  if (stripped.startsWith('sky sports ')) {
    const sub = stripped.slice('sky sports '.length).replace(/\s+\d{1,2}$/, '').trim() || 'main'
    return `sport:skysports:${sub.replace(/\s+/g, '_')}`
  }

  for (const [key, match] of [
    ['aande', 'a&e'],
    ['hbo', 'hbo'],
    ['espn', 'espn'],
    ['discovery', 'discovery'],
    ['natgeo', 'national geographic'],
    ['natgeo', 'nat geo'],
    ['disney', 'disney channel'],
    ['cartoonnetwork', 'cartoon network'],
    ['nickelodeon', 'nickelodeon'],
    ['comedycentral', 'comedy central'],
  ] as const) {
    if (stripped === match || (match === 'espn' && stripped === 'espn2')) {
      return stripped === 'espn2' ? `flag:espn2${countrySuffix}` : `flag:${key}${countrySuffix}`
    }
    if (match !== 'espn' && match !== 'hbo' && stripped.startsWith(`${match} `)) {
      return `flag:${key}${countrySuffix}`
    }
  }

  const baseStripped = stripped.replace(CHANNEL_FAMILY_STRIP_RE, ' ').replace(/[^a-z0-9]/g, '')
  const root = baseStripped || cleaned.replace(/[^a-z0-9]/g, '')
  return root ? `${root}${countrySuffix}` : ''
}

/**
 * Scores how strongly a candidate represents its channel family nationally and internationally
 * (e.g. BBC News UK/World ahead of BBC News US/1/2; CNN US/International ahead of regional clones).
 */
export function scoreChannelFamilyRepresentative(
  ch: Pick<LiveChannelLike, 'name' | 'popularityScore' | 'popular' | 'hasLiveEpg' | 'nowPlaying' | 'tracked'>,
): number {
  const name = ch.name ?? ''
  const famKey = classifyLiveChannelFamily(name)
  let score = typeof ch.popularityScore === 'number' && ch.popularityScore > 0 ? ch.popularityScore : ch.popular ? 75 : 40
  if (ch.tracked) score += 40
  if (ch.hasLiveEpg || (ch.nowPlaying ?? '').trim()) score += 35

  const norm = ` ${name.toLowerCase().replace(/[:|\-_()]/g, ' ').replace(/\s+/g, ' ').trim()} `
  const hasAny = (tokens: readonly string[]) => tokens.some((t) => norm.includes(` ${t} `))

  if (famKey.startsWith('uk:') || famKey === 'news:bbcnews' || famKey === 'news:skynews' || famKey.startsWith('sport:skysports:')) {
    if (hasAny(['uk', 'gb', 'london']) || !hasAny(['us', 'usa', 'au', 'australia', 'ca', 'canada', 'asia', 'arabia', 'africa', 'world', 'international'])) {
      score += 35
    } else if (hasAny(['world', 'international', 'global'])) {
      score += 25
    }
  } else if (famKey.startsWith('net:') || famKey.startsWith('flag:') || ['news:cnn', 'news:foxnews', 'news:foxbusiness', 'news:msnbc', 'news:cnbc'].includes(famKey)) {
    if (hasAny(['us', 'usa', 'east']) || !hasAny(['uk', 'gb', 'au', 'australia', 'ca', 'canada', 'asia', 'europe', 'africa', 'world', 'international'])) {
      score += 35
    } else if (hasAny(['international', 'world', 'global', 'english'])) {
      score += 25
    }
  } else if (['news:aljazeera', 'news:bloomberg', 'news:france24', 'news:euronews', 'news:dw'].includes(famKey)) {
    score += hasAny(['english', 'world', 'international', 'global']) || !hasAny(['arabic', 'balkans', 'spanish', 'french', 'german', 'asia', 'europe']) ? 35 : 10
  } else if (famKey.startsWith('af:') || famKey.includes('supersport')) {
    if (hasAny(['ke', 'kenya', 'za']) || !hasAny(['uk', 'us'])) score += 35
  }

  if (famKey.startsWith('news:') && /\s+\d{1,2}$/.test(norm.replace(CHANNEL_FAMILY_STRIP_RE, ' ').trim())) {
    score -= 40
  }
  if (norm.includes('+1') || hasAny(['backup', 'reserve', 'alt', 'sd', 'scotland', 'wales', 'granada', 'midlands'])) {
    score -= 25
  }
  if (hasAny(['uhd', '4k', 'fhd', 'hd'])) {
    score += 6
  }
  return score
}

/**
 * Deduplicates channel lists by family while keeping the highest national/international popularity variant.
 */
export function dedupeChannelsByFamily<T extends LiveChannelLike>(
  channels: readonly T[],
  topChannels: readonly string[] = [],
): T[] {
  const bestByFamily = new Map<string, { item: T; score: number; order: number }>()
  const passthrough: Array<{ item: T; order: number }> = []

  channels.forEach((ch, idx) => {
    if (!ch?.id) return
    const fam = classifyLiveChannelFamily(ch.name ?? ch.id)
    const combinedScore = scorePopularLiveChannel(ch, topChannels) + scoreChannelFamilyRepresentative(ch)
    if (!fam) {
      passthrough.push({ item: ch, order: idx })
      return
    }
    const prev = bestByFamily.get(fam)
    if (!prev || combinedScore > prev.score) {
      bestByFamily.set(fam, { item: ch, score: combinedScore, order: prev ? prev.order : idx })
    }
  })

  return [...passthrough, ...Array.from(bestByFamily.values())]
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.item)
}

/**
 * Deduplicates Live TV highlight cards (Popular & Upcoming / On Now / Guide programs)
 * so similar station variants (e.g. BBC News US/UK/1/2) occupy at most one highlight slot,
 * retaining the highest-scoring broadcast from the most popular national/international feed.
 */
export function dedupeLiveHighlightsByFamily<
  T extends { channelId?: string; channelName?: string; title?: string; isLiveNow?: boolean; popularity?: number },
>(items: readonly T[], channelById?: ReadonlyMap<string, LiveChannelLike>, excludedFamilies?: ReadonlySet<string>): T[] {
  const bestByKey = new Map<string, { item: T; score: number; order: number }>()
  const outOrder: Array<{ key: string; passthrough?: T }> = []

  items.forEach((item, idx) => {
    const ch = item.channelId && channelById ? channelById.get(item.channelId) : undefined
    const nameForFamily = ch?.name || item.channelName || item.title || ''
    const fam = classifyLiveChannelFamily(nameForFamily) || (item.channelId ?? '')
    if (fam && excludedFamilies?.has(fam)) return
    const titleNorm = (item.title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const isGenericShow = !titleNorm || titleNorm === 'live' || titleNorm === (ch?.name ?? item.channelName ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' live'
    const dedupeKey = fam || (!isGenericShow ? `show:${titleNorm}` : '')
    if (!dedupeKey) {
      outOrder.push({ key: `__raw_${idx}`, passthrough: item })
      return
    }
    const repScore = ch
      ? scoreChannelFamilyRepresentative(ch)
      : scoreChannelFamilyRepresentative({ name: item.channelName ?? '', hasLiveEpg: item.isLiveNow, nowPlaying: item.title })
    const itemScore =
      (item.isLiveNow ? 10_000 : 0) +
      (isNonEnglishBroadcastChannel({ name: nameForFamily, title: item.title }) ? -5_000 : 0) +
      (typeof item.popularity === 'number' ? item.popularity * 10 : 0) +
      repScore

    const prevTitleKey = !isGenericShow ? `show:${titleNorm}` : ''
    const matchedKey = bestByKey.has(dedupeKey)
      ? dedupeKey
      : prevTitleKey && bestByKey.has(prevTitleKey)
        ? prevTitleKey
        : dedupeKey

    const prev = bestByKey.get(matchedKey)
    if (!prev) {
      bestByKey.set(matchedKey, { item, score: itemScore, order: idx })
      if (prevTitleKey && prevTitleKey !== matchedKey) {
        bestByKey.set(prevTitleKey, { item, score: itemScore, order: idx })
      }
      outOrder.push({ key: matchedKey })
    } else if (itemScore > prev.score) {
      bestByKey.set(matchedKey, { item, score: itemScore, order: prev.order })
      if (prevTitleKey && prevTitleKey !== matchedKey) {
        bestByKey.set(prevTitleKey, { item, score: itemScore, order: prev.order })
      }
    }
  })

  const emitted = new Set<T>()
  const out: T[] = []
  for (const slot of outOrder) {
    const val = slot.passthrough ? slot.passthrough : bestByKey.get(slot.key)?.item
    if (!val || emitted.has(val)) continue
    emitted.add(val)
    out.push(val)
  }
  return out
}

const LOCAL_CHANNEL_RE =
  /(?:^|\b)(?:ke|ken|kenya|kenyan|za|sa|south\s*africa|ea|af|africa|african|ug|tz|swahili|citizen\s*tv|ntv|ktn|k24|tv47|kbc|inooro|ramogi|kameme|kass|weru|maisha\s*magic|pearl\s*magic|mzansi|sabc|e\.?tv|africa\s*magic|supersport|azam|tbc|nbs|ubc|bukedde|trace\s*africa|channel\s*o)(?:\b|[:|\-┃])/i

/**
 * Returns true for Kenyan, East African, South African, and pan-African local channels.
 */
export function isLocalLiveChannel(ch: Pick<LiveChannelLike, 'name' | 'category' | 'nowPlaying'>): boolean {
  const combined = `${ch.name ?? ''} ${ch.category ?? ''}`.trim()
  return LOCAL_CHANNEL_RE.test(combined)
}

const CHANNEL_ENGLISH_BRAND_RE =
  /\b(?:supersport|sky\s*sports|sky\s*news|sky\s*cinema|tnt\s*sports|espn|bbc|itv|channel\s*4|channel\s*5|cnn|cnbc|msnbc|bloomberg|fox|nbc|cbs|abc|cartoon\s*network|nickelodeon|disney|boomerang|cbeebies|cbbc|discovery|nat\s*geo|national\s*geographic|history|animal\s*planet|hbo|showtime|starz|amc|fx|usa\s*network|comedy\s*central|mtv|vh1|citizen|ntv|ktn|k24|tv47|m-?net|africa\s*magic|maisha\s*magic|sabc|mzansi)\b/i

export function scoreEnglishChannelPriority(ch: Pick<LiveChannelLike, 'name' | 'category'>): number {
  const combined = `${ch.name ?? ''} ${ch.category ?? ''}`.trim()
  if (!combined) return 0
  if (CHANNEL_NON_ENGLISH_TOK_RE.test(combined) && !CHANNEL_ENGLISH_TOK_RE.test(combined)) {
    return -95
  }
  if (CHANNEL_ENGLISH_TOK_RE.test(combined) || CHANNEL_ENGLISH_BRAND_RE.test(combined)) {
    return 60
  }
  return 0
}

function scoreConnectedPrivateChannelBonus(ch: LiveChannelLike): number {
  const prov = ((ch as { provider?: string }).provider ?? '').toLowerCase()
  if (prov === 'viu' || ch.id.startsWith('viu_')) return 500
  if (prov === 'xtream' || prov === 'm3u' || prov === 'iptv' || ch.id.startsWith('iptv_')) return 450
  return 0
}

/**
 * Computes popularity ranking score for Live TV channels, prioritizing connected Viu/IPTV accounts
 * first, followed by English & local channels.
 */
export function scorePopularLiveChannel(ch: LiveChannelLike, topChannels: readonly string[] = []): number {
  const privateBonus = scoreConnectedPrivateChannelBonus(ch)
  const watchedIdx = topChannels.indexOf(ch.id)
  const localBonus = isLocalLiveChannel(ch) ? 200 : 0
  const englishBonus = scoreEnglishChannelPriority(ch)
  const watchedBonus = watchedIdx !== -1 ? 120 - watchedIdx : 0
  const popScore = typeof ch.popularityScore === 'number' && ch.popularityScore > 0
    ? ch.popularityScore
    : ch.popular
      ? 75
      : 40
  const liveBonus = ch.hasLiveEpg || (ch.nowPlaying ?? '').trim() ? 25 : 0
  const activeBonus = ch.active !== false ? 5 : 0
  return privateBonus + localBonus + englishBonus + watchedBonus + popScore + liveBonus + activeBonus
}

/**
 * Ranks Live TV directory channels with pinned/favourited channels first, followed by local then popular stations.
 */
export function rankDirectoryChannels<T extends LiveChannelLike>(
  channels: readonly T[],
  pinnedChannelIds: readonly string[],
  topChannels: readonly string[] = [],
): T[] {
  const pinned = selectPinnedHomeChannels(channels, pinnedChannelIds)
  const pinnedSet = new Set(pinned.map((c) => c.id))
  const rest = channels
    .filter((c) => c?.id && !pinnedSet.has(c.id))
    .sort((a, b) => scorePopularLiveChannel(b, topChannels) - scorePopularLiveChannel(a, topChannels))
  return [...pinned, ...rest]
}

/**
 * Selects Live TV EPG guide channels:
 * - If nothing is pinned/favourited, picks up to 10 popular channels prioritizing local stations first.
 * - For each pinned/favourited channel, places it first and replaces a default channel 1-for-1.
 */
export function selectEpgChannelsWithPinnedPriority<T extends LiveChannelLike>(
  channels: readonly T[],
  pinnedChannelIds: readonly string[],
  topChannels: readonly string[] = [],
  limit = 10,
): T[] {
  if (channels.length === 0 || limit <= 0) return []
  const pinned = selectPinnedHomeChannels(channels, pinnedChannelIds)
  const pinnedSet = new Set(pinned.map((c) => c.id))
  const pinnedFamilies = new Set(
    pinned.map((c) => classifyLiveChannelFamily(c.name ?? c.id)).filter(Boolean),
  )
  const defaults = dedupeChannelsByFamily(
    channels.filter((c) => c?.id && !pinnedSet.has(c.id)),
    topChannels,
  )
    .filter((c) => {
      const fam = classifyLiveChannelFamily(c.name ?? c.id)
      return !fam || !pinnedFamilies.has(fam)
    })
    .sort((a, b) => scorePopularLiveChannel(b, topChannels) - scorePopularLiveChannel(a, topChannels))

  if (pinned.length === 0) {
    return defaults.slice(0, limit)
  }
  const remainingDefaultSlots = Math.max(0, limit - pinned.length)
  return [...pinned, ...defaults.slice(0, remainingDefaultSlots)]
}

export type LiveTabCategory =
  | 'News'
  | 'Sports'
  | 'Kids'
  | 'Movies'
  | 'Entertainment'
  | 'Documentary'
  | 'Music'

/**
 * Classifies a Live TV channel into one of the canonical Live TV tabs accurately
 * using tracked group metadata, normalized category aliases, and station brand keywords.
 */
export function classifyLiveChannelTabCategory(ch: {
  name?: string
  category?: string
  trackGroup?: string
}): LiveTabCategory {
  const tg = (ch.trackGroup ?? '').trim()
  if (
    tg === 'English_Premier_League' ||
    tg === 'UEFA_Champions_League_And_Europe' ||
    tg === 'La_Liga_Serie_A_Bundesliga_Domestic' ||
    tg === 'Formula_1' ||
    tg === 'Boxing' ||
    tg === 'Wrestling_WWE_AEW'
  ) {
    return 'Sports'
  }
  if (tg === 'Global_News') return 'News'
  if (tg === 'Cartoons_And_Kids') return 'Kids'
  if (tg === 'Documentaries_And_Wildlife') return 'Documentary'
  if (tg === 'Music') return 'Music'

  const catLow = (ch.category ?? '').trim().toLowerCase()
  const nameLow = (ch.name ?? '').trim().toLowerCase()
  const isDiscoveryPlus = nameLow.includes('discovery+') || nameLow.includes('discovery plus')

  // Brand-level identity takes precedence over noisy upstream folder/group tags so News/Sports channels
  // (e.g. CNN, BBC News, Sky News, ESPN) never leak into Kids or unrelated tabs.
  if (
    isDiscoveryPlus ||
    /\b(espn|bein|dazn|supersport|tnt sport|bt sport|sky sport|fox sport|fs1|fs2|eurosport|optus|tsn|motorsport|f1|ufc|wwe)\b/.test(nameLow)
  ) {
    return 'Sports'
  }
  if (/\b(news|cnn|bbc world|bbc news|sky news|fox news|msnbc|cnbc|al jazeera|bloomberg|euronews|france 24|dw|cgtn|nhk world|gb news|newsmax)\b/.test(nameLow)) {
    return 'News'
  }
  if (/\b(mtv|vh1|trace|channel o|bet soul|kiss tv|kerrang|now 80s|now 90s|now 70s|clubland|music)\b/.test(nameLow)) {
    return 'Music'
  }
  if (/\b(cartoon|nickelodeon|nick jr|nicktoons|disney|cbeebies|cbbc|boomerang|babytv|baby tv|jimjam|akili|pbs kids|kids)\b/.test(nameLow)) {
    return 'Kids'
  }
  if (!isDiscoveryPlus && /\b(discovery|nat geo|national geographic|animal planet|history|curiosity|smithsonian|love nature|tlc|hgtv|investigation discovery)\b/.test(nameLow)) {
    return 'Documentary'
  }
  if (/\b(sky cinema|m-?net movies|mmovies|tcm|film4)\b/.test(nameLow)) {
    return 'Movies'
  }

  if (catLow === 'sports' || catLow.includes('sport') || catLow.includes('football') || catLow.includes('racing') || catLow.includes('boxing')) {
    return 'Sports'
  }
  if (catLow === 'music' || catLow.includes('music')) return 'Music'
  if (catLow === 'kids' || catLow.includes('kid') || catLow.includes('cartoon') || catLow.includes('child') || catLow.includes('anim')) {
    return 'Kids'
  }
  if (catLow === 'news' || catLow.includes('news') || catLow.includes('current affairs') || catLow.includes('business')) {
    return 'News'
  }
  if (catLow === 'movies' || catLow.includes('movie') || catLow.includes('cinema') || catLow.includes('film')) {
    return 'Movies'
  }
  if (catLow === 'documentary' || catLow.includes('doc') || catLow.includes('nature') || catLow.includes('wildlife') || catLow.includes('science') || catLow.includes('history')) {
    return 'Documentary'
  }
  if (catLow === 'entertainment' || catLow.includes('entertain') || catLow.includes('drama') || catLow.includes('series') || catLow.includes('comedy') || catLow.includes('reality') || catLow.includes('soap')) {
    return 'Entertainment'
  }
  if (/\b(hbo|showtime|starz|cinemax|movie)\b/.test(nameLow)) {
    return 'Movies'
  }
  return 'Entertainment'
}

/**
 * Selects channels for the Live TV "RECENT" tab: recently watched channels first,
 * followed by pinned favourites, then popular active stations with live EPG data.
 */
export function selectRecentChannels<T extends LiveChannelLike>(
  channels: readonly T[],
  topChannels: readonly string[] = [],
  pinnedChannelIds: readonly string[] = [],
): T[] {
  const byId = new Map(channels.filter((c) => c?.id).map((c) => [c.id, c]))
  const out: T[] = []
  const seen = new Set<string>()
  const push = (ch?: T) => {
    if (!ch || !ch.id || seen.has(ch.id)) return
    seen.add(ch.id)
    out.push(ch)
  }

  for (const id of topChannels) push(byId.get(id))
  for (const id of pinnedChannelIds) push(byId.get(id))

  const activeRest = channels
    .filter((c) => c?.id && !seen.has(c.id) && (c.hasLiveEpg || Boolean((c.nowPlaying ?? '').trim()) || c.popular))
    .sort((a, b) => scorePopularLiveChannel(b, topChannels) - scorePopularLiveChannel(a, topChannels))
  for (const ch of activeRest) push(ch)
  return out
}

/**
 * Ranks Live TV "ALL CHANNELS" with pinned stations first, then a balanced mix prioritizing
 * Entertainment (largest share), Sports, and a curated slice of News before filling remaining categories.
 */
export function rankAllChannelsWithPriority<T extends LiveChannelLike>(
  channels: readonly T[],
  pinnedChannelIds: readonly string[],
  topChannels: readonly string[] = [],
): T[] {
  const pinned = selectPinnedHomeChannels(channels, pinnedChannelIds)
  const pinnedSet = new Set(pinned.map((c) => c.id))

  const buckets: Record<'entertainment' | 'sports' | 'news' | 'other', T[]> = {
    entertainment: [],
    sports: [],
    news: [],
    other: [],
  }
  for (const ch of channels) {
    if (!ch?.id || pinnedSet.has(ch.id)) continue
    const tabCat = classifyLiveChannelTabCategory(ch)
    if (tabCat === 'Entertainment' || tabCat === 'Movies') {
      buckets.entertainment.push(ch)
    } else if (tabCat === 'Sports') {
      buckets.sports.push(ch)
    } else if (tabCat === 'News') {
      buckets.news.push(ch)
    } else {
      buckets.other.push(ch)
    }
  }
  for (const key of ['entertainment', 'sports', 'news', 'other'] as const) {
    buckets[key].sort((a, b) => scorePopularLiveChannel(b, topChannels) - scorePopularLiveChannel(a, topChannels))
  }

  // Weighted 20-slot repeating mix: 9 Entertainment (45%), 7 Sports (35%), 3 News (15%), 1 Other (5%)
  const cadence: Array<'entertainment' | 'sports' | 'news' | 'other'> = [
    'entertainment', 'sports', 'entertainment', 'news', 'entertainment',
    'sports', 'entertainment', 'sports', 'entertainment', 'other',
    'entertainment', 'sports', 'news', 'entertainment', 'sports',
    'entertainment', 'sports', 'entertainment', 'sports', 'news',
  ]
  const fallback: Array<'entertainment' | 'sports' | 'news' | 'other'> = ['entertainment', 'sports', 'news', 'other']
  const cursors = { entertainment: 0, sports: 0, news: 0, other: 0 }
  const take = (key: 'entertainment' | 'sports' | 'news' | 'other'): T | undefined => {
    const list = buckets[key]
    if (cursors[key] >= list.length) return undefined
    return list[cursors[key]++]
  }

  const orderedRest: T[] = []
  const totalRest = buckets.entertainment.length + buckets.sports.length + buckets.news.length + buckets.other.length
  for (let i = 0; orderedRest.length < totalRest; i++) {
    const target = cadence[i % cadence.length]
    let next = take(target)
    if (!next) {
      for (const fb of fallback) {
        next = take(fb)
        if (next) break
      }
    }
    if (!next) break
    orderedRest.push(next)
  }
  return [...pinned, ...orderedRest]
}

export interface NavSearchConfig {
  scope: 'all' | 'live' | 'vod'
  format: 'movie' | 'series' | undefined
  includeChannels: boolean
  includeAnimeApi: boolean
  includeFreeStreamsApi: boolean
  includeUserIptvVod: boolean
  placeholder: string
  emptyHeading: string
}

/**
 * Localizes search scope, remote API fan-out, and labels per active navigation tab
 * so Movies only searches movies, Series only searches series, Anime only searches
 * anime/donghua, and Live TV only searches channels.
 */
export function resolveNavSearchConfig(nav: BrowseNavTab): NavSearchConfig {
  switch (nav) {
    case 'movies':
      return {
        scope: 'vod',
        format: 'movie',
        includeChannels: false,
        includeAnimeApi: false,
        includeFreeStreamsApi: true,
        includeUserIptvVod: true,
        placeholder: 'Search movies…',
        emptyHeading: 'Type to search movies',
      }
    case 'series':
      return {
        scope: 'vod',
        format: 'series',
        includeChannels: false,
        includeAnimeApi: false,
        includeFreeStreamsApi: true,
        includeUserIptvVod: true,
        placeholder: 'Search series…',
        emptyHeading: 'Type to search series',
      }
    case 'anime':
      return {
        scope: 'vod',
        format: undefined,
        includeChannels: false,
        includeAnimeApi: true,
        includeFreeStreamsApi: false,
        includeUserIptvVod: false,
        placeholder: 'Search anime & donghua…',
        emptyHeading: 'Type to search anime & donghua',
      }
    case 'channels':
      return {
        scope: 'live',
        format: undefined,
        includeChannels: true,
        includeAnimeApi: false,
        includeFreeStreamsApi: false,
        includeUserIptvVod: false,
        placeholder: 'Search live channels…',
        emptyHeading: 'Type to search live channels',
      }
    default:
      return {
        scope: 'all',
        format: undefined,
        includeChannels: true,
        includeAnimeApi: true,
        includeFreeStreamsApi: true,
        includeUserIptvVod: true,
        placeholder: 'Search full catalog & channels…',
        emptyHeading: 'Type to search catalog & channels',
      }
  }
}

export function matchesNavSearchFilter(
  item: Pick<ApiMediaItem, 'format' | 'origin' | 'id' | 'type' | 'category' | 'title'> & { provider?: string },
  nav: BrowseNavTab,
): boolean {
  switch (nav) {
    case 'movies':
      return item.format === 'movie' && !isAnimeItem(item as TitleItem)
    case 'series':
      return item.format === 'series' && !isAnimeItem(item as TitleItem)
    case 'anime':
      return isAnimeItem(item as TitleItem)
    case 'channels':
      return false
    default:
      return true
  }
}

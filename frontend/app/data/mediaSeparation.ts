import type { ApiMediaItem } from './apiClient'
import type { TitleItem } from './catalog'

type CatalogItemLike = TitleItem & {
  provider?: string
  trendingScore?: number
}

export function isAnimeItem(item: TitleItem): boolean {
  const prov = ((item as CatalogItemLike).provider ?? '').toLowerCase()
  return item.origin === 'anime' || prov === 'ah' || prov === 'ha' || prov === 'ld'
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
    s = s.replace(/^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top)\s*[-|:]\s*/i, '').trim()
  }
  s = s
    .replace(/[\[(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|eng|us|uk|en|19\d{2}|20\d{2})[^\]\)]*[\])]/gi, ' ')
    .replace(/\b(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|hevc|x265|x264|bluray|webrip|cam|ts|extended|unrated|remastered|multi)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(?:19\d{2}|20\d{2})\s*$/g, '')
    .replace(/[^a-z0-9]+/g, '')
  return s
}

export function cleanDisplayTitle(title = ''): string {
  const safe = title || ''
  const cleaned = safe
    .replace(/^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top)\s*[-|:]\s*/i, '')
    .replace(/[\[(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|eng|us|uk|en)[^\]\)]*[\])]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || safe.trim()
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
      const mergedSources = [...(existing.sources ?? [])]
      for (const s of item.sources ?? []) {
        if (!mergedSources.some((m) => m.url === s.url)) {
          mergedSources.push(s)
        }
      }
      out[existingIdx] = {
        ...existing,
        poster: existing.poster || item.poster,
        backdrop: existing.backdrop || item.backdrop,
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

export function selectPopularConnectedForHome(
  realReferenceCatalog: TitleItem[],
  privateVod: TitleItem[],
): { popularMovies: TitleItem[]; popularSeries: TitleItem[]; heroCandidate?: TitleItem } {
  const dedupedPrivate = deduplicateCatalogItems(privateVod as ApiMediaItem[])
  const traktRef = realReferenceCatalog.filter((item) => !isAnimeItem(item) && !isPrivateAccountItem(item))
  const scoreMap = new Map<string, number>()
  traktRef.forEach((t, idx) => {
    const key = normalizeCatalogTitle(t.title)
    if (!key) return
    const trendingBoost = Math.round(((t as CatalogItemLike).trendingScore ?? 0) * 10)
    const popTag = (t as ApiMediaItem).priorityTags?.includes('popular_today') ? 500 : 0
    const score = 10000 - idx + trendingBoost + popTag
    const prev = scoreMap.get(key)
    if (prev === undefined || score > prev) {
      scoreMap.set(key, score)
    }
  })

  const rankByTraktPopularity = (items: TitleItem[]) => {
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: scoreMap.get(normalizeCatalogTitle(item.title)) ?? -1,
    }))
    const matches = scored.filter((x) => x.score >= 0).sort((a, b) => b.score - a.score)
    const fallback = scored.filter((x) => x.score < 0).sort((a, b) => a.idx - b.idx)
    const picked = matches.length >= 6 ? matches : [...matches, ...fallback.slice(0, Math.max(0, 12 - matches.length))]
    return picked.map((x) => x.item)
  }

  const popularMovies = rankByTraktPopularity(dedupedPrivate.filter((i) => i.format === 'movie' && !isAnimeItem(i)))
  const popularSeries = rankByTraktPopularity(dedupedPrivate.filter((i) => i.format === 'series' && !isAnimeItem(i)))

  const combined = [...popularSeries, ...popularMovies]
    .map((item) => ({
      item,
      score: scoreMap.get(normalizeCatalogTitle(item.title)) ?? -1,
      hasArt: Boolean(item.backdrop || item.poster) ? 1 : 0,
    }))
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

export function prioritizePrivateItemsByTrakt(privateItems: TitleItem[], traktRef: TitleItem[]): TitleItem[] {
  const rankMap = new Map<string, number>()
  traktRef.forEach((t, idx) => {
    const key = normalizeCatalogTitle(t.title)
    if (!key) return
    const trendingBoost = Math.round(((t as CatalogItemLike).trendingScore ?? 0) * 10)
    const score = 10000 - idx + trendingBoost
    const prev = rankMap.get(key)
    if (prev === undefined || score > prev) {
      rankMap.set(key, score)
    }
  })

  return privateItems
    .map((item, idx) => ({
      item,
      idx,
      score: rankMap.get(normalizeCatalogTitle(item.title)) ?? -1,
    }))
    .sort((a, b) => {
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
): RealMediaSelection {
  const traktRef = catalog.filter(
    (item) => item.format === 'movie' && !isAnimeItem(item) && !isPrivateAccountItem(item),
  )
  const privateMovies = privateVod.filter((item) => item.format === 'movie' && !isAnimeItem(item))
  if (hasConnectedAccount && privateMovies.length > 0) {
    return {
      mode: 'connected',
      items: prioritizePrivateItemsByTrakt(privateMovies, traktRef),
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
): RealMediaSelection {
  const traktRef = catalog.filter(
    (item) => item.format === 'series' && !isAnimeItem(item) && !isPrivateAccountItem(item),
  )
  const privateSeries = privateVod.filter((item) => item.format === 'series' && !isAnimeItem(item))
  if (hasConnectedAccount && privateSeries.length > 0) {
    return {
      mode: 'connected',
      items: prioritizePrivateItemsByTrakt(privateSeries, traktRef),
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
  if (prov === 'ld') return 'ld'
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
  const haystack = `${genresText} ${item.badge ?? ''} ${item.desc ?? ''}`.toLowerCase()
  return keywords.some((kw) => haystack.includes(kw.toLowerCase()))
}

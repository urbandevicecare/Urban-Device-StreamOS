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

export function normalizeCatalogTitle(title: string): string {
  return title
    .replace(/^(?:4k-nf|4k-top|4k|uhd|hd|uk|us|en|vip)\s*[-|:]\s*/i, '')
    .replace(/\((?:19\d{2}|20\d{2}|us|uk|en|4k|dub|sub)\)/gi, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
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
  const haystack = `${item.genres.join(' ')} ${item.badge} ${item.desc}`.toLowerCase()
  return keywords.some((kw) => haystack.includes(kw.toLowerCase()))
}

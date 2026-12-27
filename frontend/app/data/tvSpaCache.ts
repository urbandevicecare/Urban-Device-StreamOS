import type {
  ApiMediaItem,
  EpgRowDTO,
  LiveChannelDTO,
  LivePopularUpcomingItemDTO,
  MatchFixtureDTO,
  MatchHighlightDTO,
  MatchReplayDTO,
} from './apiClient.ts'
import { slimCatalogItemForSsr } from './browseProps.ts'

export const TV_SPA_CACHE_KEY = 'streamos_tv_spa_cache_v1'
export const TV_SPA_CACHE_TTL_MS = 30 * 60 * 1000
const MAX_PRELOADED_ART_URLS = 160

export interface TvSpaCacheSnapshot {
  savedAt: number
  catalog: ApiMediaItem[]
  liveChannels: LiveChannelDTO[]
  liveEpgRows: EpgRowDTO[]
  livePopularUpcoming: LivePopularUpcomingItemDTO[]
  matchReplays: MatchReplayDTO[]
  matchHighlights: MatchHighlightDTO[]
  matchFixtures: MatchFixtureDTO[]
  replayLeagues: string[]
}

let memoryCache: TvSpaCacheSnapshot | null = null
const preloadedArtUrls = new Set<string>()
const preloadQueue: string[] = []
let activePreloads = 0

function emptySnapshot(nowMs = Date.now()): TvSpaCacheSnapshot {
  return {
    savedAt: nowMs,
    catalog: [],
    liveChannels: [],
    liveEpgRows: [],
    livePopularUpcoming: [],
    matchReplays: [],
    matchHighlights: [],
    matchFixtures: [],
    replayLeagues: [],
  }
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function resetTvSpaCacheForTest(): void {
  memoryCache = null
  preloadedArtUrls.clear()
  preloadQueue.length = 0
  activePreloads = 0
}

export function readTvSpaCache(nowMs = Date.now()): TvSpaCacheSnapshot | null {
  if (memoryCache) {
    if (nowMs - memoryCache.savedAt <= TV_SPA_CACHE_TTL_MS) {
      return memoryCache
    }
    memoryCache = null
  }
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(TV_SPA_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<TvSpaCacheSnapshot>
    if (!parsed || typeof parsed !== 'object' || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (nowMs - parsed.savedAt > TV_SPA_CACHE_TTL_MS) {
      storage.removeItem(TV_SPA_CACHE_KEY)
      return null
    }
    const snap: TvSpaCacheSnapshot = {
      savedAt: parsed.savedAt,
      catalog: Array.isArray(parsed.catalog) ? parsed.catalog : [],
      liveChannels: Array.isArray(parsed.liveChannels) ? parsed.liveChannels : [],
      liveEpgRows: Array.isArray(parsed.liveEpgRows) ? parsed.liveEpgRows : [],
      livePopularUpcoming: Array.isArray(parsed.livePopularUpcoming) ? parsed.livePopularUpcoming : [],
      matchReplays: Array.isArray(parsed.matchReplays) ? parsed.matchReplays : [],
      matchHighlights: Array.isArray(parsed.matchHighlights) ? parsed.matchHighlights : [],
      matchFixtures: Array.isArray(parsed.matchFixtures) ? parsed.matchFixtures : [],
      replayLeagues: Array.isArray(parsed.replayLeagues) ? parsed.replayLeagues : [],
    }
    memoryCache = snap
    return snap
  } catch {
    return null
  }
}

export function writeTvSpaCache(
  patch: Partial<Omit<TvSpaCacheSnapshot, 'savedAt'>>,
  nowMs = Date.now(),
): TvSpaCacheSnapshot {
  const prev = readTvSpaCache(nowMs) ?? emptySnapshot(nowMs)
  const next: TvSpaCacheSnapshot = {
    savedAt: nowMs,
    catalog: patch.catalog ? patch.catalog.slice(0, 400).map(slimCatalogItemForSsr) : prev.catalog,
    liveChannels: patch.liveChannels ? patch.liveChannels.slice(0, 140) : prev.liveChannels,
    liveEpgRows: patch.liveEpgRows ? patch.liveEpgRows.slice(0, 120) : prev.liveEpgRows,
    livePopularUpcoming: patch.livePopularUpcoming
      ? patch.livePopularUpcoming.slice(0, 80)
      : prev.livePopularUpcoming,
    matchReplays: patch.matchReplays ? patch.matchReplays.slice(0, 80) : prev.matchReplays,
    matchHighlights: patch.matchHighlights ? patch.matchHighlights.slice(0, 60) : prev.matchHighlights,
    matchFixtures: patch.matchFixtures ? patch.matchFixtures.slice(0, 80) : prev.matchFixtures,
    replayLeagues: patch.replayLeagues ? patch.replayLeagues.slice(0, 40) : prev.replayLeagues,
  }
  memoryCache = next
  const storage = getStorage()
  if (storage) {
    try {
      storage.setItem(TV_SPA_CACHE_KEY, JSON.stringify(next))
    } catch {
      // Ignore quota errors on low-storage TV boxes; in-memory cache still works.
    }
  }
  return next
}

function pumpPreloadQueue(maxConcurrent: number): void {
  if (typeof Image === 'undefined') return
  const limit = Math.max(1, maxConcurrent)
  while (activePreloads < limit && preloadQueue.length > 0) {
    const url = preloadQueue.shift()
    if (!url) continue
    activePreloads += 1
    try {
      const img = new Image()
      img.decoding = 'async'
      const done = () => {
        activePreloads = Math.max(0, activePreloads - 1)
        pumpPreloadQueue(limit)
      }
      img.onload = done
      img.onerror = done
      img.src = url
    } catch {
      activePreloads = Math.max(0, activePreloads - 1)
    }
  }
}

export function preloadTvArtwork(
  urls: readonly (string | undefined | null)[],
  maxConcurrent = 3,
): number {
  let queued = 0
  for (const raw of urls) {
    if (typeof raw !== 'string') continue
    const url = raw.trim()
    if (!url || (!url.startsWith('https://') && !url.startsWith('http://') && !url.startsWith('/'))) continue
    if (preloadedArtUrls.has(url)) continue
    if (preloadedArtUrls.size >= MAX_PRELOADED_ART_URLS) {
      const oldest = preloadedArtUrls.values().next().value
      if (oldest) preloadedArtUrls.delete(oldest)
    }
    preloadedArtUrls.add(url)
    preloadQueue.push(url)
    queued += 1
  }
  pumpPreloadQueue(maxConcurrent)
  return queued
}

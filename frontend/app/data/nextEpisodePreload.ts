import type { EpisodeResolveOutcome } from './episodeResolver'

export interface PreloadedEpisodeEntry {
  key: string
  outcome: EpisodeResolveOutcome
  preloadedAt: number
}

const MAX_PRELOAD_ENTRIES = 6
const PRELOAD_TTL_MS = 10 * 60 * 1000
const preloadMap = new Map<string, PreloadedEpisodeEntry>()

export function buildPreloadKey(mediaItemId: string, season: number, ep: number): string {
  return `${mediaItemId}:${Math.max(1, season)}:${Math.max(1, ep)}`
}

export function shouldTriggerNextPreload(currentTime: number, duration: number): boolean {
  if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration < 120 || currentTime <= 0) {
    return false
  }
  return currentTime / duration >= 0.75 || duration - currentTime <= 90
}

export function setPreloadedEpisode(
  mediaItemId: string,
  season: number,
  ep: number,
  outcome: EpisodeResolveOutcome,
  now = Date.now(),
): void {
  if (!mediaItemId || !outcome.ok || outcome.urls.length === 0) return
  const key = buildPreloadKey(mediaItemId, season, ep)
  if (preloadMap.has(key)) {
    preloadMap.delete(key)
  }
  preloadMap.set(key, { key, outcome, preloadedAt: now })
  while (preloadMap.size > MAX_PRELOAD_ENTRIES) {
    const oldestKey = preloadMap.keys().next().value
    if (oldestKey === undefined) break
    preloadMap.delete(oldestKey)
  }
}

export function hasPreloadedEpisode(mediaItemId: string, season: number, ep: number, now = Date.now()): boolean {
  const key = buildPreloadKey(mediaItemId, season, ep)
  const hit = preloadMap.get(key)
  if (!hit) return false
  if (now - hit.preloadedAt > PRELOAD_TTL_MS) {
    preloadMap.delete(key)
    return false
  }
  return true
}

export function consumePreloadedEpisode(
  mediaItemId: string,
  season: number,
  ep: number,
  now = Date.now(),
): EpisodeResolveOutcome | null {
  const key = buildPreloadKey(mediaItemId, season, ep)
  const hit = preloadMap.get(key)
  if (!hit) return null
  preloadMap.delete(key)
  if (now - hit.preloadedAt > PRELOAD_TTL_MS) {
    return null
  }
  return hit.outcome
}

export function clearPreloadedEpisodes(): void {
  preloadMap.clear()
}

import type { EpisodeProgressDTO } from './apiClient'
import type { ContinueWatchingItem } from './catalog'

export const WATCH_HISTORY_STORAGE_KEY = 'streamos_watch_history_v1'
export const RESUME_REWIND_SECONDS = 10
const MAX_STORED_SHOWS = 150
const SERVER_SYNC_THROTTLE_MS = 20000

export interface SavedEpisodeProgress {
  season: number
  episode: number
  progressSeconds: number
  durationSeconds: number
  progressPct: number
  completed: boolean
  updatedAt: number
}

export interface ShowWatchRecord {
  mediaItemId: string
  title?: string
  lastSeason: number
  lastEpisode: number
  updatedAt: number
  episodes: Record<string, SavedEpisodeProgress>
}

export type WatchHistoryStoreMap = Record<string, ShowWatchRecord>

export interface ShowProgressEntry {
  progressPct: number
  completed: boolean
  progressSeconds?: number
  durationSeconds?: number
  updatedAt?: number
}

const lastServerSyncByEp = new Map<string, number>()

export function formatTimestampShort(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0))
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function formatRemainingClock(progressSeconds: number, durationSeconds: number, progressPct: number): string {
  if (durationSeconds > 0 && progressSeconds >= 0 && progressSeconds < durationSeconds) {
    const left = Math.max(0, Math.floor(durationSeconds - progressSeconds))
    const mins = Math.ceil(left / 60)
    return `${mins}m left`
  }
  return `${Math.max(1, 100 - Math.min(99, Math.round(progressPct)))}% left`
}

/**
 * Computes the automatic resume timestamp, rewinding 10 seconds before where playback
 * paused/stopped so viewers regain context without re-watching from 0:00.
 */
export function computeResumeSeconds(
  progressSeconds: number,
  durationSeconds = 0,
  progressPct = 0,
  completed = false,
): number {
  if (completed || progressPct >= 95 || !Number.isFinite(progressSeconds) || progressSeconds <= 3) {
    return 0
  }
  if (durationSeconds > 60 && progressSeconds >= durationSeconds - 8) {
    return 0
  }
  return Math.max(0, Math.floor(progressSeconds) - RESUME_REWIND_SECONDS)
}

function getStorage(customStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (customStorage !== undefined) return customStorage
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readWatchHistoryMap(storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): WatchHistoryStoreMap {
  const storage = getStorage(storageArg)
  if (!storage) return {}
  try {
    const raw = storage.getItem(WATCH_HISTORY_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as WatchHistoryStoreMap
  } catch {
    return {}
  }
}

export function writeWatchHistoryMap(
  map: WatchHistoryStoreMap,
  storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const storage = getStorage(storageArg)
  if (!storage) return
  const entries = Object.values(map).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  const trimmed: WatchHistoryStoreMap = {}
  for (const rec of entries.slice(0, MAX_STORED_SHOWS)) {
    if (rec?.mediaItemId) {
      trimmed[rec.mediaItemId] = rec
    }
  }
  try {
    storage.setItem(WATCH_HISTORY_STORAGE_KEY, JSON.stringify(trimmed))
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function saveLocalEpisodeProgress(
  input: {
    mediaItemId: string
    title?: string
    season?: number
    episode?: number
    progressSeconds: number
    durationSeconds?: number
    progressPct?: number
    completed?: boolean
    action?: 'start' | 'pause' | 'stop'
  },
  storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): ShowWatchRecord | null {
  const mediaItemId = input.mediaItemId?.trim()
  if (!mediaItemId) return null
  const season = input.season && input.season > 0 ? Math.floor(input.season) : 1
  const episode = input.episode && input.episode > 0 ? Math.floor(input.episode) : 1
  const durationSeconds = Math.max(0, Math.floor(input.durationSeconds ?? 0))
  const incomingSec = Math.max(0, Math.floor(input.progressSeconds || 0))
  const key = `${season}-${episode}`

  const map = readWatchHistoryMap(storageArg)
  const existingShow = map[mediaItemId]
  const prevEp = existingShow?.episodes?.[key]

  // Never let an initial 'start' ping at 0..2s wipe a saved resume timestamp while metadata is still seeking.
  if (input.action === 'start' && incomingSec < 3 && prevEp && !prevEp.completed && prevEp.progressSeconds >= 12) {
    return existingShow
  }

  const pct =
    input.progressPct !== undefined
      ? Math.max(0, Math.min(100, Math.round(input.progressPct)))
      : durationSeconds > 0
        ? Math.max(1, Math.min(100, Math.round((incomingSec / durationSeconds) * 100)))
        : prevEp?.progressPct ?? 0

  const completed = input.completed ?? (pct >= 95 || input.action === 'stop')
  const storedSec = completed ? 0 : incomingSec
  const now = Date.now()

  const nextEp: SavedEpisodeProgress = {
    season,
    episode,
    progressSeconds: storedSec,
    durationSeconds: Math.max(durationSeconds, prevEp?.durationSeconds ?? 0),
    progressPct: completed ? 100 : Math.max(1, pct),
    completed,
    updatedAt: now,
  }

  const nextShow: ShowWatchRecord = {
    mediaItemId,
    title: input.title?.trim() || existingShow?.title,
    lastSeason: season,
    lastEpisode: episode,
    updatedAt: now,
    episodes: {
      ...(existingShow?.episodes ?? {}),
      [key]: nextEp,
    },
  }
  map[mediaItemId] = nextShow
  writeWatchHistoryMap(map, storageArg)
  return nextShow
}

export function getLocalShowRecord(
  mediaItemId: string,
  storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): ShowWatchRecord | null {
  if (!mediaItemId) return null
  const map = readWatchHistoryMap(storageArg)
  return map[mediaItemId] ?? null
}

export function mergeShowProgressMaps(
  localRecord: ShowWatchRecord | null,
  serverEpisodes: EpisodeProgressDTO[] = [],
): Record<string, ShowProgressEntry> {
  const out: Record<string, ShowProgressEntry> = {}
  if (localRecord?.episodes) {
    for (const [k, ep] of Object.entries(localRecord.episodes)) {
      out[k] = {
        progressPct: ep.progressPct,
        completed: ep.completed,
        progressSeconds: ep.progressSeconds,
        durationSeconds: ep.durationSeconds,
        updatedAt: ep.updatedAt,
      }
    }
  }
  for (const ep of serverEpisodes) {
    const k = `${ep.season || 1}-${ep.episode || 1}`
    const local = out[k]
    const srvSec = ep.progressSeconds ?? 0
    if (!local) {
      out[k] = {
        progressPct: ep.progressPct,
        completed: ep.completed,
        progressSeconds: srvSec,
        durationSeconds: ep.durationSeconds ?? 0,
      }
      continue
    }
    const localSec = local.progressSeconds ?? 0
    if ((ep.completed && !local.completed) || (srvSec > localSec && !local.completed)) {
      out[k] = {
        progressPct: Math.max(local.progressPct, ep.progressPct),
        completed: ep.completed || local.completed,
        progressSeconds: srvSec > 0 ? srvSec : localSec,
        durationSeconds: Math.max(local.durationSeconds ?? 0, ep.durationSeconds ?? 0),
        updatedAt: local.updatedAt,
      }
    }
  }
  return out
}

export function getSavedEpisodeResumeSeconds(
  mediaItemId: string,
  season: number,
  episode: number,
  progressMap?: Record<string, ShowProgressEntry>,
  storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): number {
  const s = season > 0 ? season : 1
  const e = episode > 0 ? episode : 1
  const key = `${s}-${e}`
  const fromMap = progressMap?.[key]
  const localEp = getLocalShowRecord(mediaItemId, storageArg)?.episodes?.[key]

  const best = fromMap && (fromMap.progressSeconds ?? 0) >= (localEp?.progressSeconds ?? 0) ? fromMap : localEp ?? fromMap
  if (!best) return 0
  return computeResumeSeconds(
    best.progressSeconds ?? 0,
    best.durationSeconds ?? 0,
    best.progressPct ?? 0,
    Boolean(best.completed),
  )
}

export function listLocalContinueWatching(
  storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): ContinueWatchingItem[] {
  const map = readWatchHistoryMap(storageArg)
  const sorted = Object.values(map).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  const out: ContinueWatchingItem[] = []
  for (const show of sorted) {
    const key = `${show.lastSeason || 1}-${show.lastEpisode || 1}`
    const ep = show.episodes?.[key] ?? Object.values(show.episodes ?? {}).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (!ep || ep.completed || ep.progressPct <= 0 || ep.progressPct >= 95) continue
    const title = show.title || show.mediaItemId
    const epTag = show.lastEpisode > 0 ? `S${ep.season} Ep ${ep.episode}` : ''
    out.push({
      id: show.mediaItemId,
      label: epTag ? `${title} • ${epTag}` : title,
      remaining: formatRemainingClock(ep.progressSeconds, ep.durationSeconds, ep.progressPct),
      progress: Math.max(1, Math.min(99, ep.progressPct)),
    })
    if (out.length >= 15) break
  }
  return out
}

export function mergeContinueWatchingLists(
  serverItems: ContinueWatchingItem[],
  localItems: ContinueWatchingItem[],
): ContinueWatchingItem[] {
  const seen = new Set<string>()
  const merged: ContinueWatchingItem[] = []
  for (const it of [...localItems, ...serverItems]) {
    if (!it.id || seen.has(it.id)) continue
    seen.add(it.id)
    merged.push(it)
    if (merged.length >= 15) break
  }
  return merged
}

export function removeLocalContinueWatching(
  mediaItemId: string,
  storageArg?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  if (!mediaItemId) return
  const map = readWatchHistoryMap(storageArg)
  if (map[mediaItemId]) {
    delete map[mediaItemId]
    writeWatchHistoryMap(map, storageArg)
  }
}

export interface WatchableEpisodeMeta {
  id: string
  format?: string
  episodesCount?: number
  latestEpisode?: number
}

/**
 * Returns true when an item has been fully watched (movie completed, or series/anime
 * watched through its latest known episode) and is not currently mid-episode.
 */
export function isFullyWatchedWithoutNewEpisodes(
  item: WatchableEpisodeMeta,
  historyMap: WatchHistoryStoreMap,
  inProgressIds?: ReadonlySet<string>,
): boolean {
  if (inProgressIds?.has(item.id)) return false
  const rec = historyMap[item.id]
  if (!rec || !rec.episodes) return false
  const completedEps = Object.values(rec.episodes).filter((ep) => ep.completed || ep.progressPct >= 95)
  if (completedEps.length === 0) return false
  if (item.format === 'movie') return true
  const knownLatest = Math.max(item.latestEpisode || 0, item.episodesCount || 0)
  if (knownLatest <= 0) return false
  const maxWatchedEp = Math.max(...completedEps.map((ep) => ep.episode || 0))
  return maxWatchedEp >= knownLatest
}

export function filterUnwatchedTimelineItems<T extends WatchableEpisodeMeta>(
  items: readonly T[],
  historyMap: WatchHistoryStoreMap,
  inProgressIds?: ReadonlySet<string>,
): T[] {
  return items.filter((item) => !isFullyWatchedWithoutNewEpisodes(item, historyMap, inProgressIds))
}

export interface ServerProgressPayload {
  mediaItemId: string
  season: number
  episode: number
  progressSeconds: number
  durationSeconds: number
  progressPct: number
  action?: 'start' | 'pause' | 'stop'
}

/**
 * Persists playback progress locally immediately (works without login) and forwards throttled/immediate
 * remote sync payloads when a syncRemote callback is supplied for authenticated sessions.
 */
export function persistPlaybackProgress(opts: {
  mediaItemId: string
  title?: string
  season?: number
  episode?: number
  currentTime: number
  duration: number
  progressPct: number
  action?: 'start' | 'pause' | 'stop'
  syncRemote?: (payload: ServerProgressPayload) => void
}): void {
  if (!opts.mediaItemId) return
  const season = opts.season && opts.season > 0 ? opts.season : 1
  const episode = opts.episode && opts.episode > 0 ? opts.episode : 1

  saveLocalEpisodeProgress({
    mediaItemId: opts.mediaItemId,
    title: opts.title,
    season,
    episode,
    progressSeconds: Math.floor(opts.currentTime),
    durationSeconds: Math.floor(opts.duration),
    progressPct: Math.max(1, Math.min(100, Math.round(opts.progressPct))),
    action: opts.action,
  })

  if (!opts.syncRemote) return
  const epKey = `${opts.mediaItemId}|${season}|${episode}`
  const now = Date.now()
  const lastSync = lastServerSyncByEp.get(epKey) ?? 0
  if (opts.action !== 'pause' && opts.action !== 'stop' && now - lastSync < SERVER_SYNC_THROTTLE_MS) {
    return
  }
  lastServerSyncByEp.set(epKey, now)

  opts.syncRemote({
    mediaItemId: opts.mediaItemId,
    season,
    episode,
    progressSeconds: Math.floor(opts.currentTime),
    durationSeconds: Math.floor(opts.duration),
    progressPct: Math.max(1, Math.min(100, Math.round(opts.progressPct))),
    action: opts.action,
  })
}

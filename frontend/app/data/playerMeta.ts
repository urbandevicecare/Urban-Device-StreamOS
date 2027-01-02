export interface PlayerNextUpInfo {
  label: string
  meta: string
  title: string
}

export interface PlayerHudMetadata {
  thumbnail?: string
  badge?: string
  badgeLive?: boolean
  title: string
  description?: string
  nextUp?: PlayerNextUpInfo | null
}

export interface EpisodeMetaResponseDTO {
  episodeTitle?: string
  episodeOverview?: string
  showOverview?: string
  stillUrl?: string
  airDate?: string
  nextSeason?: number
  nextEpisode?: number
  nextTitle?: string
}

export interface HudEpgSlotLike {
  title: string
  description?: string
  startTime?: string
  endTime?: string
  backdrop?: string
  isLiveNow?: boolean
}

export interface HudChannelLike {
  id: string
  name: string
  logoUrl?: string
  category?: string
  nowPlaying?: string
  nowIcon?: string
  nowDescription?: string
}

export interface HudEpisodeLike {
  season: number
  ep: number
  title: string
  description?: string
}

export interface HudMediaLike {
  id: string
  title: string
  format?: 'series' | 'movie' | string
  origin?: 'anime' | 'real' | string
  year?: number
  desc?: string
  poster?: string
  backdrop?: string
}

function normalizeText(value?: string): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function formatHudClockTime(isoTime?: string): string {
  const raw = (isoTime ?? '').trim()
  if (!raw) return ''
  const parsed = Date.parse(raw)
  if (!Number.isFinite(parsed)) return ''
  return new Date(parsed).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function formatMinutesLeftLabel(endIso?: string, nowMs: number = Date.now()): string {
  const raw = (endIso ?? '').trim()
  if (!raw) return ''
  const endMs = Date.parse(raw)
  if (!Number.isFinite(endMs) || endMs <= nowMs) return ''
  const mins = Math.max(1, Math.round((endMs - nowMs) / 60000))
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60)
    const rem = mins % 60
    return rem > 0 ? `${hrs} HR ${rem} MIN LEFT` : `${hrs} HR LEFT`
  }
  return `${mins} MIN LEFT`
}

export function formatLiveTimeWindowLabel(startIso?: string, endIso?: string, nowMs: number = Date.now()): string {
  const startLabel = formatHudClockTime(startIso)
  const endLabel = formatHudClockTime(endIso)
  const remLabel = formatMinutesLeftLabel(endIso, nowMs)
  if (startLabel && endLabel) {
    return remLabel ? `${startLabel} – ${endLabel} (${remLabel})` : `${startLabel} – ${endLabel}`
  }
  return remLabel ? `ON NOW • ${remLabel}` : 'ON NOW'
}

export function formatEpisodeBadge(season: number, episode: number): string {
  const s = season > 0 ? season : 1
  const e = episode > 0 ? episode : 1
  const epStr = e < 10 ? `0${e}` : String(e)
  return `S${s} E${epStr}`
}

export function isPlaceholderDescription(value?: string): boolean {
  const trimmed = (value ?? '').replace(/\s+/g, ' ').trim()
  if (!trimmed) return true
  const norm = trimmed.toLowerCase()
  if (
    norm === 'live broadcast' ||
    norm === 'no description available.' ||
    norm === 'full-length donghua movie available in hd.'
  ) {
    return true
  }
  return /—\s*private\s*library\s*$/i.test(trimmed)
}

function cleanDistinctEpisodeDesc(candidate?: string, blanketSeriesDesc?: string): string {
  const trimmed = (candidate ?? '').replace(/\s+/g, ' ').trim()
  if (!trimmed || isPlaceholderDescription(trimmed)) return ''
  const normCand = normalizeText(trimmed)
  const normSeries = isPlaceholderDescription(blanketSeriesDesc) ? '' : normalizeText(blanketSeriesDesc)
  if (normSeries && normCand === normSeries) {
    return ''
  }
  return trimmed
}

export function resolveLiveHudMetadata(params: {
  fallbackTitle: string
  fallbackBackdrop?: string
  channel?: HudChannelLike
  epgSlots?: HudEpgSlotLike[]
  nextChannel?: HudChannelLike
  nowMs?: number
}): PlayerHudMetadata {
  const { fallbackTitle, fallbackBackdrop, channel, epgSlots = [], nextChannel, nowMs = Date.now() } = params
  let curIdx = epgSlots.findIndex((slot) => {
    if (slot.isLiveNow) return true
    const st = slot.startTime ? Date.parse(slot.startTime) : NaN
    const et = slot.endTime ? Date.parse(slot.endTime) : NaN
    return Number.isFinite(st) && Number.isFinite(et) && nowMs >= st && nowMs < et
  })
  if (curIdx < 0 && epgSlots.length > 0) {
    curIdx = 0
  }
  const curSlot = curIdx >= 0 ? epgSlots[curIdx] : undefined
  const nextSlot = curIdx >= 0 && curIdx + 1 < epgSlots.length ? epgSlots[curIdx + 1] : undefined

  const title = curSlot?.title?.trim() || channel?.nowPlaying?.trim() || channel?.name?.trim() || fallbackTitle
  const rawDesc = curSlot?.description?.trim() || channel?.nowDescription?.trim() || ''
  const description = normalizeText(rawDesc) === 'live broadcast' ? '' : rawDesc
  const thumbnail = curSlot?.backdrop?.trim() || channel?.nowIcon?.trim() || channel?.logoUrl?.trim() || fallbackBackdrop || ''

  let nextUp: PlayerNextUpInfo | null = null
  if (nextSlot && nextSlot.title.trim()) {
    nextUp = {
      label: 'Coming up next',
      meta: formatHudClockTime(nextSlot.startTime) || 'Next Program',
      title: nextSlot.title.trim(),
    }
  } else if (nextChannel && nextChannel.name.trim()) {
    nextUp = {
      label: 'Coming up next',
      meta: 'Next Channel',
      title: nextChannel.name.trim(),
    }
  }

  return {
    thumbnail,
    badge: 'LIVE',
    badgeLive: true,
    title,
    description,
    nextUp,
  }
}

export function resolveVodHudMetadata(params: {
  item?: HudMediaLike
  fallbackTitle: string
  fallbackBackdrop?: string
  isSportsReplay?: boolean
  season?: number
  episodeNum?: number
  activeEpisode?: HudEpisodeLike
  nextEpisode?: HudEpisodeLike
  fetchedEpisodeMeta?: EpisodeMetaResponseDTO | null
  traktNextEpisode?: { season: number; episode: number; title?: string } | null
  nextSuggestedItem?: HudMediaLike | null
}): PlayerHudMetadata {
  const {
    item,
    fallbackTitle,
    fallbackBackdrop,
    isSportsReplay = false,
    season = 1,
    episodeNum = 1,
    activeEpisode,
    nextEpisode,
    fetchedEpisodeMeta,
    traktNextEpisode,
    nextSuggestedItem,
  } = params

  if (!item && isSportsReplay) {
    return {
      thumbnail: fallbackBackdrop || '',
      badge: 'REPLAY',
      badgeLive: false,
      title: fallbackTitle,
      description: '',
      nextUp: nextSuggestedItem
        ? {
            label: 'Coming up next',
            meta: 'Up Next',
            title: nextSuggestedItem.title,
          }
        : null,
    }
  }

  const isMovie = item?.format === 'movie'
  if (isMovie && item) {
    const rawDesc = isPlaceholderDescription(item.desc) ? '' : (item.desc ?? '').replace(/\s+/g, ' ').trim()
    const resolvedMovieDesc =
      rawDesc ||
      (!isPlaceholderDescription(fetchedEpisodeMeta?.episodeOverview)
        ? (fetchedEpisodeMeta?.episodeOverview ?? '').replace(/\s+/g, ' ').trim()
        : '') ||
      (!isPlaceholderDescription(fetchedEpisodeMeta?.showOverview)
        ? (fetchedEpisodeMeta?.showOverview ?? '').replace(/\s+/g, ' ').trim()
        : '')
    return {
      thumbnail: fetchedEpisodeMeta?.stillUrl?.trim() || item.poster || item.backdrop || fallbackBackdrop || '',
      badge: 'MOVIE',
      badgeLive: false,
      title: item.title,
      description: resolvedMovieDesc,
      nextUp: nextSuggestedItem
        ? {
            label: 'Coming up next',
            meta: nextSuggestedItem.year && nextSuggestedItem.year > 0 ? String(nextSuggestedItem.year) : 'Up Next',
            title: nextSuggestedItem.title,
          }
        : null,
    }
  }

  const showTitle = item?.title || fallbackTitle
  const resolvedEpTitle =
    fetchedEpisodeMeta?.episodeTitle?.trim() ||
    (activeEpisode?.title && !/^Episode \d+$/i.test(activeEpisode.title.trim()) ? activeEpisode.title.trim() : '')
  const displayTitle = resolvedEpTitle && normalizeText(resolvedEpTitle) !== normalizeText(showTitle)
    ? `${showTitle} · ${resolvedEpTitle}`
    : showTitle

  const epDesc =
    cleanDistinctEpisodeDesc(fetchedEpisodeMeta?.episodeOverview, item?.desc) ||
    cleanDistinctEpisodeDesc(activeEpisode?.description, item?.desc)

  const badge = formatEpisodeBadge(season, episodeNum)
  const thumbnail =
    fetchedEpisodeMeta?.stillUrl?.trim() ||
    item?.poster ||
    item?.backdrop ||
    fallbackBackdrop ||
    ''

  let nextUp: PlayerNextUpInfo | null = null
  if (nextEpisode) {
    nextUp = {
      label: 'Coming up next',
      meta: formatEpisodeBadge(nextEpisode.season || season, nextEpisode.ep),
      title: nextEpisode.title?.trim() || `Episode ${nextEpisode.ep}`,
    }
  } else if (fetchedEpisodeMeta?.nextEpisode && fetchedEpisodeMeta.nextEpisode > 0) {
    nextUp = {
      label: 'Coming up next',
      meta: formatEpisodeBadge(fetchedEpisodeMeta.nextSeason || season, fetchedEpisodeMeta.nextEpisode),
      title: fetchedEpisodeMeta.nextTitle?.trim() || `Episode ${fetchedEpisodeMeta.nextEpisode}`,
    }
  } else if (traktNextEpisode && traktNextEpisode.episode > 0) {
    nextUp = {
      label: 'Coming up next',
      meta: formatEpisodeBadge(traktNextEpisode.season || season, traktNextEpisode.episode),
      title: traktNextEpisode.title?.trim() || `Episode ${traktNextEpisode.episode}`,
    }
  } else if (nextSuggestedItem) {
    nextUp = {
      label: 'Coming up next',
      meta: 'Up Next',
      title: nextSuggestedItem.title,
    }
  }

  return {
    thumbnail,
    badge,
    badgeLive: false,
    title: displayTitle,
    description: epDesc,
    nextUp,
  }
}

/**
 * Resolves full-bleed backdrop artwork for a highlighted Live TV station/slot
 * while flagging station-logo-only URLs so they are framed cleanly instead of stretched.
 */
export function resolveLiveBackdropArt(params: {
  slotBackdrop?: string
  channelNowIcon?: string
  channelLogoUrl?: string
  channelCategory?: string
  fallbackPoster?: string
}): { url: string; isLogoOnly: boolean } {
  const logo = params.channelLogoUrl?.trim() || ''
  const slotArt = params.slotBackdrop?.trim() || ''
  const nowArt = params.channelNowIcon?.trim() || ''

  if (slotArt && slotArt !== logo) {
    return { url: slotArt, isLogoOnly: false }
  }
  if (nowArt && nowArt !== logo) {
    return { url: nowArt, isLogoOnly: false }
  }
  if (params.channelCategory?.trim().toLowerCase() === 'sports' && params.fallbackPoster?.trim()) {
    return { url: params.fallbackPoster.trim(), isLogoOnly: false }
  }
  if (slotArt) {
    return { url: slotArt, isLogoOnly: slotArt === logo }
  }
  if (logo) {
    return { url: logo, isLogoOnly: true }
  }
  if (params.fallbackPoster?.trim()) {
    return { url: params.fallbackPoster.trim(), isLogoOnly: false }
  }
  return { url: '', isLogoOnly: false }
}

export interface HudAutoHideCheckInput {
  menuBusy: boolean
  userPaused: boolean
  hasError: boolean
  loading: boolean
  ended: boolean
  sourceType?: string
  hasStreamUrl: boolean
  iframeTelemetryReady: boolean
  iframePaused: boolean
  iframeMountAgeMs: number
  nativePlaying: boolean
  videoPlaying: boolean
}

export type HudAutoHideAction = 'hide' | 'retry' | 'keep'

export function decideHudAutoHideAction(input: HudAutoHideCheckInput): HudAutoHideAction {
  if (input.menuBusy) return 'retry'
  if (input.hasError || input.ended || !input.hasStreamUrl || input.userPaused) {
    return 'keep'
  }
  const iframeLoadedOpaque =
    input.sourceType === 'iframe' &&
    !input.loading &&
    !input.iframeTelemetryReady &&
    input.iframeMountAgeMs >= 5500
  const iframePlaying =
    input.sourceType === 'iframe' &&
    input.iframeTelemetryReady &&
    !input.iframePaused
  if (iframePlaying || iframeLoadedOpaque || input.nativePlaying || input.videoPlaying) {
    return 'hide'
  }
  return 'retry'
}

export interface HeroDescriptionLike {
  title?: string
  desc?: string
  genres?: readonly string[]
  format?: string
  type?: string
  studio?: string
  year?: number
  seasonsCount?: number
  episodesCount?: number
  quality?: string
  rating?: string
}

/**
 * Truncates hero copy cleanly at a word boundary so TV hero slides never overflow
 * vertically or force the viewport to scroll past the top edge when Play is focused.
 */
export function truncateHeroDescription(text: string, maxChars = 155): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean || maxChars <= 0 || clean.length <= maxChars) return clean
  const slice = clean.slice(0, Math.max(1, maxChars - 1))
  const lastSpace = slice.lastIndexOf(' ')
  const cut = lastSpace >= Math.floor(maxChars * 0.55) ? slice.slice(0, lastSpace) : slice
  return `${cut.replace(/[.,;:!\-\u2013\u2014]+$/, '').trim()}…`
}

/**
 * Guarantees every hero carousel slide displays a readable description,
 * returning the real synopsis when present or a concise fallback summary.
 */
export function buildHeroDescription(item: HeroDescriptionLike, maxChars?: number): string {
  const finalize = (s: string) => (maxChars && maxChars > 0 ? truncateHeroDescription(s, maxChars) : s)
  if (!isPlaceholderDescription(item.desc)) {
    return finalize((item.desc ?? '').trim())
  }
  const title = (item.title ?? '').trim() || 'this title'
  const genres = (item.genres ?? [])
    .map((g) => g.trim())
    .filter((g) => g.length > 0 && !/^(iptv|real|vod|live|movie|series|movies|noteworthy)$/i.test(g))
    .slice(0, 2)
  const genrePhrase = genres.length > 0 ? `${genres.join(' & ')} ` : ''
  const quality = (item.quality ?? '').trim() || 'HD'
  const studio = (item.studio ?? '').trim()
  const studioPhrase = studio && !/^(my iptv|iptv|free)$/i.test(studio) ? ` from ${studio}` : ''
  const isSeries =
    (item.format ?? '').toLowerCase() === 'series' ||
    (item.type ?? '').toLowerCase() === 'series' ||
    (item.type ?? '').toLowerCase() === 'anime'
  if (isSeries) {
    const epCount = typeof item.episodesCount === 'number' && item.episodesCount > 1 ? ` (${item.episodesCount} episodes)` : ''
    return finalize(`Stream ${title} in ${quality} — ${genrePhrase}series${epCount}${studioPhrase} with instant episode playback.`)
  }
  const yearPhrase = typeof item.year === 'number' && item.year > 1900 ? ` (${item.year})` : ''
  return finalize(`Watch ${title}${yearPhrase} in ${quality} — ${genrePhrase}feature film${studioPhrase}, ready to stream on demand.`)
}

/**
 * Produces a short, neat card summary prioritizing real non-placeholder description copy
 * and falling back to compact metadata only when no description is available.
 */
export function formatCardSummary(opts: {
  desc?: string
  fallbackMeta?: string
  maxChars?: number
}): string {
  const maxChars = opts.maxChars ?? 92
  if (!isPlaceholderDescription(opts.desc)) {
    return truncateHeroDescription(opts.desc ?? '', maxChars)
  }
  return truncateHeroDescription(opts.fallbackMeta ?? '', maxChars)
}


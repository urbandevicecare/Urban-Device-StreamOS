import type {
  AnimeShowDetailsDTO,
  ApiMediaItem,
  HiddenEpisodeKeyDTO,
  SeasonGroupDTO,
} from './apiClient'
import type { Episode } from './catalog'

export interface SeasonEpisode extends Episode {
  seasonLabel?: string
  target?: string
  mediaItemId?: string
  provider?: string
  detailUrl?: string
}

export interface SeasonAccordionGroup {
  key: string
  seasonNumber: number
  partNumber: number
  label: string
  subtitle?: string
  showTitle?: string
  mediaItemId: string
  provider: string
  detailUrl?: string
  episodesCount: number
  minEp?: number
  maxEp?: number
  isCurrent: boolean
  episodes: SeasonEpisode[]
}

const SEASON_EXPLICIT_RE =
  /(?:\bseason\s*(\d+)|(\d+)(?:st|nd|rd|th)\s+season\b|\b(first|second|third|fourth|fifth|sixth)\s+season\b|\bs(\d{1,2})(?:e\d+|\b))/i
const SEASON_FINAL_RE = /\b(?:the\s+)?final\s+season\b/i
const SEASON_PART_RE = /\b(?:part|cour)\s*(iv|iii|ii|i|\d+)\b/i
const YEAR_PAREN_RE = /\s*\((\d{4})\)\s*/g
const BRACKET_RE = /\[.*?\]/g
const SEASON_SUBTITLE_RE =
  /(?:season\s*\d+(?:\s*&\s*\d+)?|(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|final)\s+season)(?:\s*[-–:]\s*part\s*(?:iv|iii|ii|i|\d+))?\s*[:\-–]\s*(.+)$/i

const WORD_ORDINALS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
}

function parseRomanOrInt(raw: string): number {
  const lower = raw.trim().toLowerCase()
  if (lower === 'i') return 1
  if (lower === 'ii') return 2
  if (lower === 'iii') return 3
  if (lower === 'iv') return 4
  const n = Number.parseInt(lower, 10)
  return Number.isFinite(n) ? n : 0
}

export function inferSeasonFromText(
  showTitle: string,
  epTitle = '',
  fallbackSeason = 1,
): { seasonNumber: number; partNumber: number; label: string; subtitle: string } {
  const safeFallback = fallbackSeason > 0 ? fallbackSeason : 1
  let seasonNumber = 0
  let isFinal = false

  for (const src of [epTitle, showTitle]) {
    const trimmed = src.trim()
    if (!trimmed) continue
    const m = SEASON_EXPLICIT_RE.exec(trimmed)
    if (m) {
      if (m[1]) seasonNumber = Number.parseInt(m[1], 10)
      else if (m[2]) seasonNumber = Number.parseInt(m[2], 10)
      else if (m[3]) seasonNumber = WORD_ORDINALS[m[3].toLowerCase()] ?? 0
      else if (m[4]) seasonNumber = Number.parseInt(m[4], 10)
      if (seasonNumber > 0) break
    }
    if (SEASON_FINAL_RE.test(trimmed)) {
      isFinal = true
      seasonNumber = 4
      break
    }
  }

  if (seasonNumber <= 0) {
    seasonNumber = safeFallback
  }

  const partMatch = SEASON_PART_RE.exec(showTitle)
  const partNumber = partMatch?.[1] ? parseRomanOrInt(partMatch[1]) : 0

  let subtitle = ''
  if (!/\bmovie\b|\bfilm\b/i.test(showTitle)) {
    const cleanTitle = showTitle.replace(YEAR_PAREN_RE, ' ').trim()
    const subMatch = SEASON_SUBTITLE_RE.exec(cleanTitle)
    if (subMatch?.[1]) {
      const cand = subMatch[1].replace(BRACKET_RE, '').trim()
      if (cand && !SEASON_PART_RE.test(cand)) {
        subtitle = cand
      }
    }
  }

  let label = isFinal ? 'Final Season' : `Season ${seasonNumber}`
  if (partNumber > 1) {
    label = `${label} • Part ${partNumber}`
  }
  return { seasonNumber, partNumber, label, subtitle }
}

export function isEpisodeHidden(
  season: number,
  ep: number,
  target: string | undefined,
  mediaItemId: string | undefined,
  hiddenList: HiddenEpisodeKeyDTO[],
): boolean {
  if (hiddenList.length === 0) return false
  return hiddenList.some((h) => {
    if (target && h.target && h.target === target) return true
    if (h.mediaItemId && mediaItemId && h.mediaItemId !== mediaItemId) return false
    return h.season === season && h.episode === ep
  })
}

export function mapAnimeDetailsToEpisodes(
  details: AnimeShowDetailsDTO,
  opts: {
    mediaItemId: string
    provider?: string
    detailUrl?: string
    fallbackSeason?: number
    minEp?: number
    maxEp?: number
    hiddenEpisodes?: HiddenEpisodeKeyDTO[]
  },
): SeasonEpisode[] {
  const hiddenList = opts.hiddenEpisodes ?? []
  const showInfo = inferSeasonFromText(details.title || '', '', opts.fallbackSeason ?? 1)
  const isCombinedS23 = /season\s*2\s*&\s*3/i.test(details.title || '')

  const out: SeasonEpisode[] = []
  const seen = new Set<string>()
  for (const e of details.episodes ?? []) {
    const epNum = e.numericNum || 1
    let season = e.season && e.season > 0 ? e.season : inferSeasonFromText(details.title || '', e.title || '', showInfo.seasonNumber).seasonNumber
    let seasonLabel = e.seasonLabel || showInfo.label
    if (isCombinedS23 && season === 2 && epNum > 26) {
      season = 3
      seasonLabel = 'Season 3'
    } else if (isCombinedS23 && season === 2 && epNum <= 26) {
      season = 2
      seasonLabel = 'Season 2'
    } else if (!isCombinedS23 && opts.fallbackSeason && opts.fallbackSeason > 1 && season <= 1 && inferSeasonFromText(details.title || '', e.title || '', 1).seasonNumber <= 1) {
      season = opts.fallbackSeason
      seasonLabel = `Season ${opts.fallbackSeason}`
    }

    if (opts.minEp && epNum < opts.minEp) continue
    if (opts.maxEp && epNum > opts.maxEp) continue
    if (isEpisodeHidden(season, epNum, e.target, opts.mediaItemId, hiddenList)) continue

    const key = `${season}:${epNum}`
    if (seen.has(key)) continue
    seen.add(key)

    out.push({
      season,
      seasonLabel,
      ep: epNum,
      title: e.title,
      duration: e.timeAgo || '24m',
      progress: 0,
      target: e.target,
      mediaItemId: opts.mediaItemId,
      provider: opts.provider ?? details.provider,
      detailUrl: opts.detailUrl ?? details.detailUrl,
    })
  }
  return out.sort((a, b) => b.season - a.season || b.ep - a.ep)
}

export function buildSeasonAccordionGroups(opts: {
  item: ApiMediaItem
  baseEpisodes: SeasonEpisode[]
  apiSeasons?: SeasonGroupDTO[]
  episodesByKey?: Record<string, SeasonEpisode[]>
  hiddenEpisodes?: HiddenEpisodeKeyDTO[]
}): SeasonAccordionGroup[] {
  const { item, baseEpisodes, apiSeasons = [], episodesByKey = {}, hiddenEpisodes = [] } = opts

  const groups: SeasonAccordionGroup[] = []

  if (apiSeasons.length > 0) {
    const fallbackSeasonInfo = inferSeasonFromText(item.title, '', 1)

    for (const s of apiSeasons) {
      const cached = episodesByKey[s.seasonKey]
      let eps: SeasonEpisode[] = []

      if (cached && cached.length > 0) {
        eps = cached.filter((e) => !isEpisodeHidden(e.season, e.ep, e.target, s.mediaItemId, hiddenEpisodes))
      } else if (s.mediaItemId === item.id && baseEpisodes.length > 0) {
        const matchingByRange = baseEpisodes.filter((e) => {
          if (s.minEp && e.ep < s.minEp) return false
          if (s.maxEp && e.ep > s.maxEp) return false
          if (e.season === s.seasonNumber) return true
          // If base episodes had default season=1 because title was Season N, allow matching current season
          return e.season === 1 && s.seasonNumber === fallbackSeasonInfo.seasonNumber
        })
        eps = (matchingByRange.length > 0 ? matchingByRange : []).map((e) => ({
          ...e,
          season: s.seasonNumber,
          seasonLabel: s.label,
          mediaItemId: s.mediaItemId,
          provider: s.provider,
          detailUrl: s.detailUrl,
        }))
      } else if (s.sources && s.sources.length > 0) {
        const seenEp = new Set<number>()
        for (const src of s.sources) {
          if (seenEp.has(src.episode)) continue
          const srcSeason = src.season || s.seasonNumber
          if (isEpisodeHidden(srcSeason, src.episode, src.url, s.mediaItemId, hiddenEpisodes)) continue
          seenEp.add(src.episode)
          eps.push({
            season: srcSeason,
            seasonLabel: s.label,
            ep: src.episode,
            title: src.episodeTitle || `Episode ${src.episode}`,
            description: src.description,
            duration: '24m',
            progress: 0,
            airDate: src.airDate,
            comingSoon: src.comingSoon,
            mediaItemId: s.mediaItemId,
            provider: s.provider,
            detailUrl: s.detailUrl,
          })
        }
      }

      // If baseEpisodes itself carries multiple static seasons (e.g. solo_leveling or aot seed items)
      const uniqueStaticSeasons = new Set(baseEpisodes.map((e) => e.season))
      if (apiSeasons.length === 1 && uniqueStaticSeasons.size > 1) {
        break
      }

      groups.push({
        key: s.seasonKey,
        seasonNumber: s.seasonNumber,
        partNumber: s.partNumber ?? 0,
        label: s.label,
        subtitle: s.subtitle,
        showTitle: s.showTitle,
        mediaItemId: s.mediaItemId,
        provider: s.provider,
        detailUrl: s.detailUrl,
        episodesCount: eps.length > 0 ? eps.length : s.episodesCount,
        minEp: s.minEp,
        maxEp: s.maxEp,
        isCurrent: s.isCurrent,
        episodes: eps,
      })
    }

    if (groups.length > 0) {
      return groups.sort((a, b) => a.seasonNumber - b.seasonNumber || a.partNumber - b.partNumber)
    }
  }

  // Fallback grouping directly from episodes array (static catalog or offline mode)
  const inferredShow = inferSeasonFromText(item.title, '', 1)
  const isCombinedS23 = /season\s*2\s*&\s*3/i.test(item.title)
  const mapBySeason = new Map<string, SeasonAccordionGroup>()

  for (const rawEp of baseEpisodes) {
    let seasonNumber = rawEp.season > 0 ? rawEp.season : inferredShow.seasonNumber
    let label = rawEp.seasonLabel || `Season ${seasonNumber}`
    if (seasonNumber === 1 && inferredShow.seasonNumber > 1 && baseEpisodes.every((x) => x.season <= 1)) {
      seasonNumber = inferredShow.seasonNumber
      label = inferredShow.label
    }
    if (isCombinedS23 && (seasonNumber === 2 || seasonNumber === 3)) {
      seasonNumber = rawEp.ep > 26 ? 3 : 2
      label = `Season ${seasonNumber}`
    }
    if (isEpisodeHidden(seasonNumber, rawEp.ep, rawEp.target, rawEp.mediaItemId ?? item.id, hiddenEpisodes)) {
      continue
    }

    const key = `s${seasonNumber}`
    let grp = mapBySeason.get(key)
    if (!grp) {
      grp = {
        key,
        seasonNumber,
        partNumber: inferredShow.partNumber,
        label,
        subtitle: seasonNumber === inferredShow.seasonNumber ? inferredShow.subtitle : undefined,
        mediaItemId: item.id,
        provider: item.provider ?? 'local',
        detailUrl: item.detailUrl,
        episodesCount: 0,
        isCurrent: true,
        episodes: [],
      }
      mapBySeason.set(key, grp)
    }
    grp.episodes.push({
      ...rawEp,
      season: seasonNumber,
      seasonLabel: label,
      mediaItemId: rawEp.mediaItemId ?? item.id,
      provider: rawEp.provider ?? item.provider,
      detailUrl: rawEp.detailUrl ?? item.detailUrl,
    })
    grp.episodesCount = grp.episodes.length
  }

  return Array.from(mapBySeason.values()).sort((a, b) => a.seasonNumber - b.seasonNumber)
}

export function filterSeasonEpisodes(episodes: SeasonEpisode[], query: string): SeasonEpisode[] {
  const q = query.trim().toLowerCase()
  if (!q) return episodes
  const normalizedNum = q.replace(/^(?:ep|e)\s*/i, '').trim()
  return episodes.filter(
    (ep) =>
      String(ep.ep) === normalizedNum ||
      `ep ${ep.ep}`.includes(q) ||
      `e${ep.ep}`.includes(q) ||
      ep.title.toLowerCase().includes(q),
  )
}

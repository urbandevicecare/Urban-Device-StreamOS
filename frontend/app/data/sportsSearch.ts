import type { EpgRowDTO, LiveChannelDTO, MatchFixtureDTO } from './apiClient'

const TEAM_KEY_ALIASES: Record<string, string> = {
  'man utd': 'manchesterunited',
  'man united': 'manchesterunited',
  'manchester united': 'manchesterunited',
  'man city': 'manchestercity',
  'manchester city': 'manchestercity',
  spurs: 'tottenhamhotspur',
  tottenham: 'tottenhamhotspur',
  'tottenham hotspur': 'tottenhamhotspur',
  wolves: 'wolverhamptonwanderers',
  wolverhampton: 'wolverhamptonwanderers',
  'nottm forest': 'nottinghamforest',
  'nottingham forest': 'nottinghamforest',
  psg: 'parissaintgermain',
  'paris sg': 'parissaintgermain',
  'paris saint germain': 'parissaintgermain',
  barca: 'barcelona',
  'fc barcelona': 'barcelona',
  atleti: 'atleticomadrid',
  atletico: 'atleticomadrid',
  'atletico madrid': 'atleticomadrid',
  bayern: 'bayernmunich',
  'bayern munich': 'bayernmunich',
  inter: 'intermilan',
  'inter milan': 'intermilan',
  internazionale: 'intermilan',
  'ac milan': 'milan',
  juve: 'juventus',
  newcastle: 'newcastleunited',
  'west ham': 'westhamunited',
  brighton: 'brightonhovealbion',
}

export function normalizeTeamKey(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/&amp;/g, ' and ')
    .replace(/[éèê]/g, 'e')
    .replace(/[áàä]/g, 'a')
    .replace(/[óòöø]/g, 'o')
    .replace(/[úùü]/g, 'u')
    .replace(/í/g, 'i')
    .replace(/ñ/g, 'n')
    .replace(/[-'.]/g, ' ')
  const words = cleaned
    .split(/\s+/)
    .filter((w) => w && w !== 'fc' && w !== 'cf' && w !== 'afc' && w !== 'sc' && w !== 'ac' && w !== 'fk' && w !== 'the' && w !== 'and')
  const spaced = words.join(' ')
  if (TEAM_KEY_ALIASES[spaced]) return TEAM_KEY_ALIASES[spaced]
  if (TEAM_KEY_ALIASES[cleaned.trim()]) return TEAM_KEY_ALIASES[cleaned.trim()]
  return spaced.replace(/[^a-z0-9]/g, '')
}

export function isViuChannel(ch: { id?: string; provider?: string }): boolean {
  if (ch.provider && ch.provider.toLowerCase() === 'viu') return true
  return Boolean(ch.id && ch.id.startsWith('viu_'))
}

function stripChannelStreamTags(rawName: string): { display: string; variantTag: string; edition: string } {
  const editionMatch =
    rawName.match(/^(UK|US|USA|GB|CA|AU|ZA|KE|NG|FR|DE|ES|IT)\s*[:|-]\s*/i) ||
    rawName.match(/(?:^|\s|\|)(UK|US|USA|GB|CA|AU|ZA|KE)(?:\s*$|\|)/i)
  const editionRaw = editionMatch?.[1]?.toUpperCase() ?? ''
  const edition = editionRaw === 'USA' ? 'US' : editionRaw === 'GB' ? 'UK' : editionRaw

  let variantTag = ''
  if (/\b60\s*fps\b/i.test(rawName)) variantTag = '60 FPS'
  else if (/\b50\s*fps\b/i.test(rawName)) variantTag = '50 FPS'
  else if (/\b(4k|uhd|2160p?)\b/i.test(rawName)) variantTag = '4K'
  else if (/\b(1080p?|fhd|full\s*hd)\b/i.test(rawName)) variantTag = '1080p'
  else if (/\b(720p?|hd)\b/i.test(rawName)) variantTag = 'HD'
  else if (/\b(340p?|360p?|480p?|sd|lq)\b/i.test(rawName)) variantTag = 'SD'
  else if (/\bhevc\b/i.test(rawName)) variantTag = 'HEVC'
  else if (/\bbackup\b/i.test(rawName)) variantTag = 'Backup'
  else if (edition) variantTag = edition

  let clean = rawName
    .replace(/^(UK|US|USA|GB|CA|AU|ZA|KE|NG|FR|DE|ES|IT)\s*[:|-]\s*/i, '')
    .trim()
  for (let i = 0; i < 4; i++) {
    const next = clean
      .replace(/(?:\||•|\/)\s*(?:uk|us|usa|gb|ca|au|nz|ke|za|ng|fr|de|es|it|pt|en|eng|(?:25|30|50|60)\s*fps|340p?|360p?|480p?|540p?|576p?|720p?|1080p?|2160p?|4k|8k|uhd|fhd|hd|sd|lq|raw|vip|hevc|h\.?265|x265|hdr|hlg|low\s*latency|backup|bak|reserve|alt|s[1-9]|server\s*[1-9])\s*$/i, '')
      .trim()
    if (next === clean) break
    clean = next
  }
  clean = clean
    .replace(/[\[(]\s*(?:340p?|360p?|480p?|540p?|720p?|1080p?|2160p?|4k|8k|uhd|fhd|hd|sd|hevc|(?:25|30|50|60)\s*fps|raw|vip|full\s*hd|backup|bak|s[1-9])\s*[\])]/gi, ' ')
    .replace(/\b(?:340p?|360p?|240p?|480p?|540p?|576p?|720p?|1080p?|2160p?|4k|8k|uhd|fhd|hd|sd|lq|hevc|h\.?265|x265|hdr|hlg|(?:25|30|50|60)\s*fps|raw|vip|low\s*latency|backup|bak|reserve|s[1-9]|full\s*hd)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-:|/• ]+|[-:|/• ]+$/g, '')
    .trim()

  return { display: clean || rawName.trim(), variantTag, edition }
}

function isSingleOriginBrand(norm: string): boolean {
  return /^(?:skysports|tntsports|btsport|premiersports|bbcone|bbctwo|bbcthree|bbcfour|itv\d|channel[45]|supersport|optussport|tsn|canalplus|movistar|usanetwork|peacock|cbssports|nbcsports|fs[12]|msnbc|citizentv|ntvkenya|ktn|k24|tv47|kbc|inooro)/.test(
    norm,
  )
}

/**
 * Safety-net frontend consolidation merging same-channel stream variants (e.g.
 * "Sky Sports Premier League | UK" and "Sky Sports Premier League | 50 FPS")
 * into a single channel entry with selectable server/quality mirrors.
 */
export function dedupeSameChannelVariants(channels: readonly LiveChannelDTO[]): LiveChannelDTO[] {
  if (channels.length <= 1) return [...channels]
  const out: LiveChannelDTO[] = []
  const byKey = new Map<string, number>()

  for (const ch of channels) {
    const { display, variantTag, edition } = stripChannelStreamTags(ch.name)
    const baseNorm = display.toLowerCase().replace(/[^a-z0-9]/g, '')
    const key =
      baseNorm && edition && !isSingleOriginBrand(baseNorm)
        ? `${baseNorm}:${edition.toLowerCase()}`
        : baseNorm || ch.id

    const sourceMirrors =
      ch.mirrors && ch.mirrors.length > 0
        ? ch.mirrors
        : ch.streamUrl
          ? [
              {
                label: variantTag ? `${isViuChannel(ch) ? 'Viu' : 'Live'} ${variantTag}` : isViuChannel(ch) ? 'Viu' : 'Live',
                streamUrl: ch.streamUrl,
                sourceType: ch.sourceType ?? 'hls',
                quality: variantTag || undefined,
                provider: ch.provider,
              },
            ]
          : []

    const existingIdx = byKey.get(key)
    if (existingIdx !== undefined) {
      const ex = out[existingIdx]
      const mergedMirrors = [...(ex.mirrors ?? [])]
      for (const m of sourceMirrors) {
        if (m.streamUrl && !mergedMirrors.some((em) => em.streamUrl === m.streamUrl)) {
          mergedMirrors.push(m)
        }
      }
      ex.mirrors = mergedMirrors
      if (!ex.streamUrl && mergedMirrors[0]?.streamUrl) {
        ex.streamUrl = mergedMirrors[0].streamUrl
      }
      if (!ex.nowPlaying && ch.nowPlaying) {
        ex.nowPlaying = ch.nowPlaying
        ex.hasLiveEpg = ch.hasLiveEpg
      }
      if (!ex.epgSlots?.length && ch.epgSlots?.length) {
        ex.epgSlots = ch.epgSlots
      }
      continue
    }

    byKey.set(key, out.length)
    out.push({
      ...ch,
      name: display,
      mirrors: sourceMirrors.length > 0 ? sourceMirrors : ch.mirrors,
    })
  }
  return out
}

function normalizeChannelLookupKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/^(uk|us|usa|za|ke|sa|fr|es|de)\s*[:|-]\s*/i, '')
    .replace(/\b(4k|uhd|fhd|hd|sd|1080p|720p|plus)\b/gi, (m) => (m.toLowerCase() === 'plus' ? 'plus' : ''))
    .replace(/[^a-z0-9]/g, '')
}

export function prioritizeViuChannels<
  T extends { id: string; provider?: string; hasLiveEpg?: boolean; nowPlaying?: string; popularityScore?: number },
>(channels: readonly T[], pinnedIds: readonly string[] = []): T[] {
  const pinnedRank = new Map<string, number>()
  pinnedIds.forEach((id, idx) => pinnedRank.set(id, idx))

  return [...channels].sort((a, b) => {
    const pinA = pinnedRank.get(a.id)
    const pinB = pinnedRank.get(b.id)
    if (pinA !== undefined || pinB !== undefined) {
      if (pinA !== undefined && pinB !== undefined) return pinA - pinB
      return pinA !== undefined ? -1 : 1
    }
    const viuA = isViuChannel(a) ? 1 : 0
    const viuB = isViuChannel(b) ? 1 : 0
    if (viuA !== viuB) return viuB - viuA
    const epgA = a.hasLiveEpg || Boolean(a.nowPlaying) ? 1 : 0
    const epgB = b.hasLiveEpg || Boolean(b.nowPlaying) ? 1 : 0
    if (epgA !== epgB) return epgB - epgA
    return (b.popularityScore ?? 0) - (a.popularityScore ?? 0)
  })
}

export interface ChannelSearchMatch {
  channel: LiveChannelDTO
  matchReason: string
  isFixtureMatch: boolean
  matchedFixture?: MatchFixtureDTO
}

/**
 * Matches channels by name, category, Viu tags/nowPlaying/epgSlots, XMLTV rows, AND
 * live/upcoming sports fixtures (so searching e.g. "Arsenal" surfaces every channel airing Arsenal).
 */
export function findMatchingChannelsForQuery(
  rawQuery: string,
  channels: readonly LiveChannelDTO[],
  epgRows: readonly EpgRowDTO[] = [],
  fixtures: readonly MatchFixtureDTO[] = [],
): ChannelSearchMatch[] {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return []
  const qTeamKey = normalizeTeamKey(rawQuery)

  const epgSlotsByChannel = new Map<string, EpgRowDTO['slots']>()
  for (const row of epgRows) {
    if (row?.channel?.id && Array.isArray(row.slots)) {
      epgSlotsByChannel.set(row.channel.id, row.slots)
    }
  }

  const channelById = new Map<string, LiveChannelDTO>()
  const channelByNorm = new Map<string, LiveChannelDTO[]>()
  for (const ch of channels) {
    channelById.set(ch.id, ch)
    const nk = normalizeChannelLookupKey(ch.name)
    if (nk) {
      const list = channelByNorm.get(nk) ?? []
      list.push(ch)
      channelByNorm.set(nk, list)
    }
  }

  const fixtureMatchesByChannelId = new Map<string, { reason: string; fixture: MatchFixtureDTO }>()
  for (const fx of fixtures) {
    const fxHay = `${fx.title} ${fx.homeTeam} ${fx.awayTeam} ${fx.competition} ${(fx.broadcasters ?? []).join(' ')}`.toLowerCase()
    const teamKeyHit =
      qTeamKey.length >= 3 &&
      (normalizeTeamKey(fx.homeTeam).includes(qTeamKey) || normalizeTeamKey(fx.awayTeam).includes(qTeamKey))
    if (!fxHay.includes(q) && !teamKeyHit) {
      continue
    }
    const reasonLabel = `${fx.title} • ${fx.isLive ? 'LIVE' : fx.statusText || fx.timeLabel}`
    for (const mc of fx.matchedChannels ?? []) {
      const directCh = channelById.get(mc.channelId)
      if (directCh && !fixtureMatchesByChannelId.has(directCh.id)) {
        fixtureMatchesByChannelId.set(directCh.id, { reason: reasonLabel, fixture: fx })
      }
    }
    // Also match via broadcasterKeys / broadcaster station names if matchedChannels wasn't populated yet
    const candKeys = [...(fx.broadcasterKeys ?? []), ...(fx.broadcasters ?? []).map(normalizeChannelLookupKey)]
    for (const k of candKeys) {
      const nk = normalizeChannelLookupKey(k)
      if (!nk || nk.length < 3) continue
      const exactList = channelByNorm.get(nk) ?? []
      for (const ch of exactList) {
        if (!fixtureMatchesByChannelId.has(ch.id)) {
          fixtureMatchesByChannelId.set(ch.id, { reason: reasonLabel, fixture: fx })
        }
      }
      if (exactList.length === 0) {
        for (const [candK, list] of channelByNorm.entries()) {
          if (candK.startsWith(nk) || nk.startsWith(candK)) {
            for (const ch of list) {
              if (!fixtureMatchesByChannelId.has(ch.id)) {
                fixtureMatchesByChannelId.set(ch.id, { reason: reasonLabel, fixture: fx })
              }
            }
          }
        }
      }
    }
  }

  const out: Array<ChannelSearchMatch & { score: number }> = []
  const seenIds = new Set<string>()

  for (const ch of channels) {
    if (seenIds.has(ch.id)) continue
    const fxHit = fixtureMatchesByChannelId.get(ch.id)
    const nameMatch =
      ch.name.toLowerCase().includes(q) ||
      (ch.category ?? '').toLowerCase().includes(q) ||
      (ch.tags ?? '').toLowerCase().includes(q)
    const nowMatch =
      (ch.nowPlaying ?? '').toLowerCase().includes(q) ||
      (ch.nowDescription ?? '').toLowerCase().includes(q)

    const mergedSlots = [
      ...(ch.epgSlots ?? []),
      ...(epgSlotsByChannel.get(ch.id) ?? []),
    ]
    const matchedSlot = mergedSlots.find(
      (sl) =>
        (sl.title ?? '').toLowerCase().includes(q) ||
        (sl.description ?? '').toLowerCase().includes(q),
    )

    if (!fxHit && !nameMatch && !nowMatch && !matchedSlot) {
      continue
    }
    seenIds.add(ch.id)

    let matchReason = ch.nowPlaying || ch.category || 'Live Broadcast'
    if (nowMatch && ch.nowPlaying) {
      matchReason = ch.nowPlaying
    } else if (fxHit) {
      matchReason = fxHit.reason
    } else if (matchedSlot) {
      matchReason = matchedSlot.isLiveNow
        ? matchedSlot.title
        : `${matchedSlot.title}${matchedSlot.startTime ? ` • ${matchedSlot.startTime.slice(11, 16)} UTC` : ''}`
    }

    let score = ch.popularityScore ?? 40
    if (isViuChannel(ch)) score += 60
    if (nowMatch || matchedSlot?.isLiveNow) score += 45
    if (fxHit) score += fxHit.fixture.isLive ? 55 : 40
    if (matchedSlot && !matchedSlot.isLiveNow) score += 25
    if (nameMatch) score += 30

    out.push({
      channel: ch,
      matchReason,
      isFixtureMatch: Boolean(fxHit),
      matchedFixture: fxHit?.fixture,
      score,
    })
  }

  out.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.channel.name.localeCompare(b.channel.name)
  })
  return out.map(({ score: _score, ...rest }) => rest)
}

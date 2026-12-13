import type { ChannelItem } from './catalog.ts'
import type { TasteProfile } from './personalization.ts'
import { rankChannelsByPopularityAndTaste } from './personalization.ts'

export interface EpgSlot {
  id: string
  title: string
  category: 'Sports' | 'News' | 'Anime' | 'Movie' | 'Series' | 'Documentary' | 'Kids'
  startOffsetMins: number // 0 = current 30-min block
  durationMins: number // 30, 60, 90, 120
  backdrop: string
  ambient: string
}

export interface ChannelTimelineRow {
  channel: ChannelItem
  slots: EpgSlot[]
}

const CHANNEL_SLOTS: Record<string, Omit<EpgSlot, 'id'>[]> = {
  ps1: [
    { title: 'Arsenal vs Liverpool (Live)', category: 'Sports', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(16, 135, 92, 0.32)' },
    { title: 'Matchday Extra & Analysis', category: 'Sports', startOffsetMins: 60, durationMins: 60, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(16, 135, 92, 0.26)' },
    { title: 'El Clásico: Extended Replay', category: 'Sports', startOffsetMins: 120, durationMins: 90, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(32, 74, 178, 0.28)' },
    { title: 'Premier League Review', category: 'Sports', startOffsetMins: 210, durationMins: 60, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(16, 135, 92, 0.24)' },
    { title: 'Champions League Build-Up', category: 'Sports', startOffsetMins: 270, durationMins: 90, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(32, 74, 178, 0.28)' },
  ],
  hbo: [
    { title: 'Dune: Part Two', category: 'Movie', startOffsetMins: 0, durationMins: 120, backdrop: '/static/assets/fav_dune.jpg', ambient: 'rgba(180, 128, 62, 0.3)' },
    { title: 'Oppenheimer (4K Broadcast)', category: 'Movie', startOffsetMins: 120, durationMins: 120, backdrop: '/static/assets/mov_oppenheimer.jpg', ambient: 'rgba(192, 86, 36, 0.3)' },
    { title: 'Blade Runner 2049', category: 'Movie', startOffsetMins: 240, durationMins: 120, backdrop: '/static/assets/mov_bladerunner.jpg', ambient: 'rgba(186, 94, 42, 0.3)' },
  ],
  animax: [
    { title: 'Solo Leveling S2 Marathon', category: 'Anime', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/poster_solo.jpg', ambient: 'rgba(56, 102, 184, 0.3)' },
    { title: 'Frieren: Beyond Journey’s End', category: 'Anime', startOffsetMins: 60, durationMins: 60, backdrop: '/static/assets/series_frieren.jpg', ambient: 'rgba(72, 134, 152, 0.3)' },
    { title: 'Berserk: The Eclipse Saga', category: 'Anime', startOffsetMins: 120, durationMins: 90, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(92, 108, 148, 0.28)' },
    { title: 'Vinland Saga: Farmland Arc', category: 'Anime', startOffsetMins: 210, durationMins: 60, backdrop: '/static/assets/poster_vinland.jpg', ambient: 'rgba(84, 118, 96, 0.28)' },
    { title: 'Bleach: TYBW Cour 3', category: 'Anime', startOffsetMins: 270, durationMins: 90, backdrop: '/static/assets/poster_bleach.jpg', ambient: 'rgba(174, 48, 78, 0.28)' },
  ],
  fx: [
    { title: 'Shōgun — Ep 01: Anjin', category: 'Series', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/series_shogun.jpg', ambient: 'rgba(148, 56, 48, 0.3)' },
    { title: 'Shōgun — Ep 02: Servants of Two Masters', category: 'Series', startOffsetMins: 60, durationMins: 60, backdrop: '/static/assets/series_shogun.jpg', ambient: 'rgba(148, 56, 48, 0.3)' },
    { title: 'The Last of Us: Director’s Cut', category: 'Series', startOffsetMins: 120, durationMins: 90, backdrop: '/static/assets/ser_tlou.jpg', ambient: 'rgba(98, 114, 72, 0.28)' },
    { title: 'Fallout: Wasteland Special', category: 'Series', startOffsetMins: 210, durationMins: 60, backdrop: '/static/assets/ser_fallout.jpg', ambient: 'rgba(128, 110, 56, 0.28)' },
    { title: 'Severance: Season 2 Premiere', category: 'Series', startOffsetMins: 270, durationMins: 90, backdrop: '/static/assets/series_severance.jpg', ambient: 'rgba(56, 112, 148, 0.3)' },
  ],
  crunchy: [
    { title: 'Jujutsu Kaisen: Shibuya Incident', category: 'Anime', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/poster_jjk.jpg', ambient: 'rgba(122, 62, 158, 0.3)' },
    { title: 'Demon Slayer: Hashira Training', category: 'Anime', startOffsetMins: 60, durationMins: 60, backdrop: '/static/assets/poster_ds.jpg', ambient: 'rgba(174, 48, 78, 0.3)' },
    { title: 'Chainsaw Man: Special', category: 'Anime', startOffsetMins: 120, durationMins: 60, backdrop: '/static/assets/poster_csm.jpg', ambient: 'rgba(156, 48, 48, 0.3)' },
    { title: 'Suzume (Sub & Dub)', category: 'Movie', startOffsetMins: 180, durationMins: 90, backdrop: '/static/assets/poster_suzume.jpg', ambient: 'rgba(64, 118, 178, 0.28)' },
    { title: 'Attack on Titan: Final Chapters', category: 'Anime', startOffsetMins: 270, durationMins: 90, backdrop: '/static/assets/poster_aot.jpg', ambient: 'rgba(148, 36, 48, 0.28)' },
  ],
  bbc: [
    { title: 'World News Tonight', category: 'News', startOffsetMins: 0, durationMins: 30, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.24)' },
    { title: 'Global Briefing', category: 'News', startOffsetMins: 30, durationMins: 60, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.24)' },
    { title: 'Tech & AI Horizon', category: 'Documentary', startOffsetMins: 90, durationMins: 60, backdrop: '/static/assets/mov_bladerunner.jpg', ambient: 'rgba(56, 112, 148, 0.26)' },
    { title: 'Newsnight', category: 'News', startOffsetMins: 150, durationMins: 90, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.24)' },
    { title: 'Asia Business Report', category: 'News', startOffsetMins: 240, durationMins: 120, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.24)' },
  ],
  disc: [
    { title: 'Planet Earth III: Oceans', category: 'Documentary', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/fav_frieren.jpg', ambient: 'rgba(46, 128, 118, 0.28)' },
    { title: 'Cosmic Horizons', category: 'Documentary', startOffsetMins: 60, durationMins: 90, backdrop: '/static/assets/fav_dune.jpg', ambient: 'rgba(56, 102, 184, 0.28)' },
    { title: 'Deep Sea Frontiers', category: 'Documentary', startOffsetMins: 150, durationMins: 90, backdrop: '/static/assets/fav_frieren.jpg', ambient: 'rgba(46, 128, 118, 0.28)' },
    { title: 'Expedition Unknown', category: 'Documentary', startOffsetMins: 240, durationMins: 120, backdrop: '/static/assets/fav_dune.jpg', ambient: 'rgba(56, 102, 184, 0.26)' },
  ],
  'sky-f1': [
    { title: 'Japan GP Track Walk', category: 'Sports', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.3)' },
    { title: 'Suzuka Qualifying Live', category: 'Sports', startOffsetMins: 60, durationMins: 90, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.32)' },
    { title: 'Paddock Uncut', category: 'Sports', startOffsetMins: 150, durationMins: 90, backdrop: '/static/assets/hero_berserk_clean.jpg', ambient: 'rgba(148, 36, 48, 0.26)' },
  ],
  'apple-tv-ch': [
    { title: 'Severance S2 • Ep 01', category: 'Series', startOffsetMins: 0, durationMins: 60, backdrop: '/static/assets/series_severance.jpg', ambient: 'rgba(56, 112, 148, 0.3)' },
    { title: 'Severance S2 • Ep 02', category: 'Series', startOffsetMins: 60, durationMins: 60, backdrop: '/static/assets/series_severance.jpg', ambient: 'rgba(56, 112, 148, 0.3)' },
    { title: 'Arcane: Act I Marathon', category: 'Series', startOffsetMins: 120, durationMins: 120, backdrop: '/static/assets/series_arcane.jpg', ambient: 'rgba(118, 64, 156, 0.3)' },
  ],
}

export function buildEpgRows(allChannels: ChannelItem[], profile: TasteProfile, limit = 7): ChannelTimelineRow[] {
  const ranked = rankChannelsByPopularityAndTaste(allChannels, profile).slice(0, limit)
  return ranked.map((channel) => {
    const raw = CHANNEL_SLOTS[channel.id] ?? [
      {
        title: channel.nowPlaying ?? 'Live Broadcast',
        category: (channel.category as EpgSlot['category']) ?? 'Series',
        startOffsetMins: 0,
        durationMins: 60,
        backdrop: '/static/assets/hero_berserk_clean.jpg',
        ambient: 'rgba(88, 108, 148, 0.28)',
      },
      {
        title: channel.nextUp ?? 'Upcoming Feature',
        category: (channel.category as EpgSlot['category']) ?? 'Series',
        startOffsetMins: 60,
        durationMins: 90,
        backdrop: '/static/assets/hero_berserk_clean.jpg',
        ambient: 'rgba(88, 108, 148, 0.24)',
      },
      {
        title: `${channel.name} Late Showcase`,
        category: (channel.category as EpgSlot['category']) ?? 'Series',
        startOffsetMins: 150,
        durationMins: 90,
        backdrop: '/static/assets/hero_berserk_clean.jpg',
        ambient: 'rgba(88, 108, 148, 0.24)',
      },
    ]
    return {
      channel,
      slots: raw.map((s, idx) => ({ ...s, id: `${channel.id}-slot-${idx}` })),
    }
  })
}

export function buildSingleChannelSixHourSlots(channel: {
  id: string
  name: string
  category?: string
  nowPlaying?: string
  nextUp?: string
}): EpgSlot[] {
  const preset = CHANNEL_SLOTS[channel.id]
  if (preset && preset.length > 0) {
    return preset.map((s, idx) => ({ ...s, id: `${channel.id}-slot-${idx}` }))
  }
  const cat = (channel.category as EpgSlot['category']) || 'Series'
  const raw: Omit<EpgSlot, 'id'>[] = [
    {
      title: channel.nowPlaying ?? `${channel.name} Live Broadcast`,
      category: cat,
      startOffsetMins: 0,
      durationMins: 60,
      backdrop: '/static/assets/hero_berserk_clean.jpg',
      ambient: 'rgba(56, 102, 184, 0.28)',
    },
    {
      title: channel.nextUp ?? 'Upcoming Feature',
      category: cat,
      startOffsetMins: 60,
      durationMins: 90,
      backdrop: '/static/assets/hero_berserk_clean.jpg',
      ambient: 'rgba(92, 108, 148, 0.26)',
    },
    {
      title: `${channel.name} Prime Showcase`,
      category: cat,
      startOffsetMins: 150,
      durationMins: 90,
      backdrop: '/static/assets/hero_berserk_clean.jpg',
      ambient: 'rgba(46, 128, 118, 0.26)',
    },
    {
      title: `${channel.name} Late Edition`,
      category: cat,
      startOffsetMins: 240,
      durationMins: 120,
      backdrop: '/static/assets/hero_berserk_clean.jpg',
      ambient: 'rgba(88, 108, 148, 0.24)',
    },
  ]
  return raw.map((s, idx) => ({ ...s, id: `${channel.id}-slot-${idx}` }))
}

export function formatIsoTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export interface TimelineSlotGeometry {
  leftPx: number
  widthPx: number
  durationMins: number
  startLabel: string
  endLabel: string
  progressPct: number
  isLiveNow: boolean
}

export function computeTimelineSlotGeometry(
  startTimeIso: string | undefined,
  endTimeIso: string | undefined,
  fallbackOffsetMins: number,
  fallbackDurationMins: number,
  windowStartMs: number,
  totalMins: number,
  pxPerMin: number,
): TimelineSlotGeometry | null {
  const windowEndMs = windowStartMs + totalMins * 60000
  const nowMs = Date.now()

  const parsedStart = startTimeIso ? Date.parse(startTimeIso) : Number.NaN
  const parsedEnd = endTimeIso ? Date.parse(endTimeIso) : Number.NaN

  const rawStartMs = Number.isFinite(parsedStart) ? parsedStart : windowStartMs + fallbackOffsetMins * 60000
  const rawEndMs = Number.isFinite(parsedEnd)
    ? parsedEnd
    : rawStartMs + Math.max(15, fallbackDurationMins) * 60000

  if (rawEndMs <= windowStartMs || rawStartMs >= windowEndMs) {
    return null
  }

  const visStartMs = Math.max(windowStartMs, rawStartMs)
  const visEndMs = Math.min(windowEndMs, rawEndMs)
  const startOffsetMins = Math.max(0, (visStartMs - windowStartMs) / 60000)
  const visDurationMins = Math.max(12, (visEndMs - visStartMs) / 60000)
  const totalDurMins = Math.max(1, Math.round((rawEndMs - rawStartMs) / 60000))

  const isLiveNow = rawStartMs <= nowMs && rawEndMs > nowMs
  let progressPct = 0
  if (isLiveNow && rawEndMs > rawStartMs) {
    progressPct = Math.min(100, Math.max(0, Math.round(((nowMs - rawStartMs) / (rawEndMs - rawStartMs)) * 100)))
  }

  const startLabel = new Date(rawStartMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const endLabel = new Date(rawEndMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  return {
    leftPx: Math.round(startOffsetMins * pxPerMin),
    widthPx: Math.max(96, Math.round(visDurationMins * pxPerMin) - 6),
    durationMins: totalDurMins,
    startLabel,
    endLabel,
    progressPct,
    isLiveNow,
  }
}

export interface TimelineSlotInput {
  id: string
  title: string
  category?: string
  description?: string
  backdrop?: string
  ambient?: string
  startTime?: string
  endTime?: string
  startOffsetMins?: number
  durationMins?: number
  isLiveNow?: boolean
}

export interface TimelineLayoutItem<T extends TimelineSlotInput> {
  slot: T
  geom: TimelineSlotGeometry
}

/**
 * Resolves visible EPG timeline slots strictly sequentially so adjacent program cards never overlap visually.
 */
export function computeTimelineLayoutSlots<T extends TimelineSlotInput>(
  slots: readonly T[],
  windowStartMs: number,
  totalMins: number,
  pxPerMin: number,
  nowMs = Date.now(),
): TimelineLayoutItem<T>[] {
  const windowEndMs = windowStartMs + totalMins * 60000
  interface ParsedItem<U> {
    slot: U
    rawStartMs: number
    rawEndMs: number
    visStartMs: number
    visEndMs: number
  }

  const parsed: ParsedItem<T>[] = []
  for (const slot of slots) {
    const pStart = slot.startTime ? Date.parse(slot.startTime) : Number.NaN
    const pEnd = slot.endTime ? Date.parse(slot.endTime) : Number.NaN
    const rawStartMs = Number.isFinite(pStart) ? pStart : windowStartMs + (slot.startOffsetMins ?? 0) * 60000
    const rawEndMs = Number.isFinite(pEnd)
      ? pEnd
      : rawStartMs + Math.max(15, slot.durationMins ?? 60) * 60000
    if (rawEndMs <= windowStartMs || rawStartMs >= windowEndMs || rawEndMs <= rawStartMs) continue
    const visStartMs = Math.max(windowStartMs, rawStartMs)
    const visEndMs = Math.min(windowEndMs, rawEndMs)
    if (visEndMs <= visStartMs) continue
    parsed.push({ slot, rawStartMs, rawEndMs, visStartMs, visEndMs })
  }

  parsed.sort((a, b) => {
    if (a.visStartMs !== b.visStartMs) return a.visStartMs - b.visStartMs
    const aRich = (a.slot.description ? 2 : 0) + (a.slot.backdrop ? 1 : 0)
    const bRich = (b.slot.description ? 2 : 0) + (b.slot.backdrop ? 1 : 0)
    if (aRich !== bRich) return bRich - aRich
    return b.visEndMs - a.visEndMs
  })

  const nonOverlapping: ParsedItem<T>[] = []
  for (const cur of parsed) {
    if (nonOverlapping.length === 0) {
      nonOverlapping.push(cur)
      continue
    }
    const prev = nonOverlapping[nonOverlapping.length - 1]
    if (cur.visStartMs >= prev.visEndMs) {
      nonOverlapping.push(cur)
      continue
    }
    if (cur.visStartMs - prev.visStartMs <= 120_000) {
      continue
    }
    prev.visEndMs = cur.visStartMs
    if (prev.visEndMs - prev.visStartMs < 60_000) {
      nonOverlapping[nonOverlapping.length - 1] = cur
    } else {
      nonOverlapping.push(cur)
    }
  }

  return nonOverlapping.map((item, idx) => {
    const startOffsetMins = Math.max(0, (item.visStartMs - windowStartMs) / 60000)
    const leftPx = Math.round(startOffsetMins * pxPerMin)
    const rawWidthPx = Math.max(24, Math.round(((item.visEndMs - item.visStartMs) / 60000) * pxPerMin) - 4)
    const maxNextLeftPx =
      idx + 1 < nonOverlapping.length
        ? Math.round(Math.max(0, (nonOverlapping[idx + 1].visStartMs - windowStartMs) / 60000) * pxPerMin)
        : Math.round(totalMins * pxPerMin)
    const availableGapPx = Math.max(24, maxNextLeftPx - leftPx - 4)
    const widthPx = Math.min(rawWidthPx, availableGapPx)
    const totalDurMins = Math.max(1, Math.round((item.rawEndMs - item.rawStartMs) / 60000))
    const isLiveNow = item.rawStartMs <= nowMs && item.rawEndMs > nowMs
    const progressPct =
      isLiveNow && item.rawEndMs > item.rawStartMs
        ? Math.min(100, Math.max(0, Math.round(((nowMs - item.rawStartMs) / (item.rawEndMs - item.rawStartMs)) * 100)))
        : 0

    return {
      slot: item.slot,
      geom: {
        leftPx,
        widthPx,
        durationMins: totalDurMins,
        startLabel: new Date(item.rawStartMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
        endLabel: new Date(item.rawEndMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
        progressPct,
        isLiveNow,
      },
    }
  })
}

export function formatSlotTime(baseDate: Date, offsetMins: number): string {
  const d = new Date(baseDate.getTime() + offsetMins * 60000)
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

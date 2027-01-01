export interface LiveChannelLike {
  id: string
  name: string
  streamUrl?: string
  quality?: string
}

const CHANNEL_TAG_STRIP_RE = /(?:\[[^\]]*\]|\([^)]*\)|\b(?:uhd|fhd|hd|sd|4k|1080p|720p|480p|backup|alt|mirror|server)\b|\s*#\d+$|\s+\d+$)/gi
const MULTI_SPACE_RE = /\s+/g

export function normalizeLiveChannelBaseName(name: string): string {
  return name
    .replace(CHANNEL_TAG_STRIP_RE, ' ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(MULTI_SPACE_RE, ' ')
    .trim()
    .toLowerCase()
}

const QUALITY_UHD_RE = /(?:\b(?:4k|uhd|2160p|8k)\b|ᵁᴴᴰ)/i
const QUALITY_HD_RE = /(?:\b(?:fhd|1080p|hd|720p)\b|ᴴᴰ)/i
const QUALITY_SD_RE = /\b(?:sd|480p|360p)\b/i

/**
 * Extracts a concise stream resolution tier (UHD / HD / SD) from a channel/mirror label or title.
 */
export function extractStreamQualityTag(text?: string): 'UHD' | 'HD' | 'SD' | null {
  const raw = text?.trim()
  if (!raw) return null
  if (QUALITY_UHD_RE.test(raw)) return 'UHD'
  if (QUALITY_HD_RE.test(raw)) return 'HD'
  if (QUALITY_SD_RE.test(raw)) return 'SD'
  return null
}

/**
 * Builds compact square/round chip labels (SD / HD / UHD when distinguishable, else S1 / S2 / S3)
 * for the TV bottom-right HUD server switcher.
 */
export function buildCompactServerChips(
  mirrors: readonly string[],
  mirrorLabels?: readonly string[],
  primaryTitle?: string,
): string[] {
  if (mirrors.length <= 1) return []
  const tags = mirrors.map(
    (_, idx) => extractStreamQualityTag(mirrorLabels?.[idx]) ?? (idx === 0 ? extractStreamQualityTag(primaryTitle) : null),
  )
  const counts = new Map<'SD' | 'HD' | 'UHD', number>()
  for (const t of tags) {
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  const hasUniqueTag = Array.from(counts.values()).some((c) => c === 1)
  if (!hasUniqueTag) {
    return mirrors.map((_, idx) => `S${idx + 1}`)
  }
  return tags.map((tag, idx) => (tag && counts.get(tag) === 1 ? tag : `S${idx + 1}`))
}

function getLiveChannelPrivateRank(ch: LiveChannelLike | undefined): number {
  if (!ch) return 0
  const prov = ((ch as { provider?: string }).provider ?? '').toLowerCase()
  const id = ch.id ?? ''
  if (prov === 'viu' || id.startsWith('viu_')) return 2
  if (prov === 'xtream' || prov === 'm3u' || prov === 'iptv' || id.startsWith('iptv_')) return 1
  return 0
}

/**
 * Discovers backup Live TV streams sharing the same network base name as the active station,
 * prioritizing connected Viu/IPTV streams ahead of free fallbacks and deduplicating by URL.
 */
export function buildLiveChannelMirrors(
  activeChannel: LiveChannelLike | undefined,
  allChannels: readonly LiveChannelLike[],
): { mirrors: string[]; labels: string[] } {
  const primaryUrl = activeChannel?.streamUrl?.trim() ?? ''
  if (!primaryUrl) {
    return { mirrors: [], labels: [] }
  }

  const base = normalizeLiveChannelBaseName(activeChannel?.name ?? '')
  const candidates: Array<{ url: string; label: string; rank: number; isActive: boolean }> = [
    {
      url: primaryUrl,
      label: activeChannel?.quality?.trim() || extractStreamQualityTag(activeChannel?.name) || 'Primary',
      rank: getLiveChannelPrivateRank(activeChannel),
      isActive: true,
    },
  ]

  if (base.length >= 3) {
    const seen = new Set<string>([primaryUrl])
    for (const ch of allChannels) {
      if (!ch.streamUrl || ch.id === activeChannel?.id) continue
      const u = ch.streamUrl.trim()
      if (!u || seen.has(u)) continue
      if (normalizeLiveChannelBaseName(ch.name) !== base) continue
      seen.add(u)
      const diffTag = ch.name.trim() !== activeChannel?.name.trim() ? ch.name.trim() : ch.quality || `Backup ${candidates.length + 1}`
      candidates.push({
        url: u,
        label: diffTag,
        rank: getLiveChannelPrivateRank(ch),
        isActive: false,
      })
      if (candidates.length >= 6) break
    }
  }

  candidates.sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1
    return 0
  })

  return {
    mirrors: candidates.map((c) => c.url),
    labels: candidates.map((c) => c.label),
  }
}

/**
 * Determines whether playback failure or heavy stall should advance to the next server.
 * When the viewer explicitly locks/pins a server, auto-switching is paused so they can wait out buffering.
 */
export function shouldAutoSwitchServer(opts: {
  locked: boolean
  activeIdx: number
  totalMirrors: number
}): boolean {
  if (opts.locked) return false
  return opts.activeIdx + 1 < opts.totalMirrors
}

/**
 * Computes updated server index and lock state after a manual server click.
 * Switching back to a server that auto-switch just abandoned automatically pins it so
 * auto-switch will not immediately yank the viewer away again.
 */
export function resolveManualServerSelection(
  clickedIdx: number,
  autoSwitchedFromIdx: number | null,
  currentLocked: boolean,
): { nextIdx: number; nextLocked: boolean; autoPinned: boolean } {
  if (autoSwitchedFromIdx !== null && clickedIdx === autoSwitchedFromIdx) {
    return { nextIdx: clickedIdx, nextLocked: true, autoPinned: true }
  }
  return { nextIdx: clickedIdx, nextLocked: currentLocked, autoPinned: false }
}

/**
 * Server pickers (S1/S2 menus and HUD chips) are shown only for Live TV and Sports feeds.
 * VOD (movies, series, anime, CineHD) relies on silent background failover across mirrors.
 */
export function shouldShowServerControls(opts: { isLive?: boolean; isSports?: boolean }): boolean {
  return Boolean(opts.isLive || opts.isSports)
}

export interface PlaybackWatchdogTimeouts {
  initialLoadMs: number
  stallSwitchMs: number
  stallProgressGraceMs: number
}

/**
 * Computes optimal buffering/startup timeouts before auto-switching sources so slow Wi-Fi
 * can finish downloading an HLS fragment (18s hls.js timeout) without premature server churn.
 */
export function resolvePlaybackWatchdogTimeouts(opts: {
  isLive: boolean
  serverLocked: boolean
}): PlaybackWatchdogTimeouts {
  return {
    initialLoadMs: opts.serverLocked || opts.isLive ? 30000 : 22000,
    stallSwitchMs: opts.isLive ? 18000 : 22000,
    stallProgressGraceMs: 12000,
  }
}

/**
 * Grants one extra grace window when a buffering stream is actively downloading data
 * (buffered end advanced by > 0.5s), indicating slow Wi-Fi rather than a dead source.
 */
export function shouldDeferStallSwitch(opts: {
  startBufferedEnd: number
  currentBufferedEnd: number
  graceUsed: boolean
}): boolean {
  if (opts.graceUsed) return false
  return opts.currentBufferedEnd > opts.startBufferedEnd + 0.5
}

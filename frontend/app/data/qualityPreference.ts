export type StreamQualityPreference = 'auto' | '4K' | '1080p' | '720p' | '480p' | '360p'

export const STREAM_QUALITY_STORAGE_KEY = 'streamos_preferred_quality_v1'

export const STREAM_QUALITY_OPTIONS: ReadonlyArray<{
  key: StreamQualityPreference
  label: string
  height: number
}> = [
  { key: 'auto', label: 'Auto (Network Speed)', height: 0 },
  { key: '4K', label: '4K UHD', height: 2160 },
  { key: '1080p', label: '1080p FHD', height: 1080 },
  { key: '720p', label: '720p HD', height: 720 },
  { key: '480p', label: '480p', height: 480 },
  { key: '360p', label: '360p / SD', height: 360 },
]

export function qualityPreferenceToHeight(pref: StreamQualityPreference): number {
  switch (pref) {
    case '4K':
      return 2160
    case '1080p':
      return 1080
    case '720p':
      return 720
    case '480p':
      return 480
    case '360p':
      return 360
    default:
      return 0
  }
}

export function normalizeStreamQualityPref(raw: string | null | undefined): StreamQualityPreference {
  const clean = (raw ?? '').trim().toLowerCase()
  switch (clean) {
    case '4k':
    case 'uhd':
    case '2160':
    case '2160p':
      return '4K'
    case '1080':
    case '1080p':
    case 'fhd':
      return '1080p'
    case '720':
    case '720p':
    case 'hd':
      return '720p'
    case '480':
    case '480p':
    case '540p':
      return '480p'
    case '360':
    case '360p':
    case '340p':
    case 'sd':
    case 'lq':
      return '360p'
    default:
      return 'auto'
  }
}

export function loadPreferredStreamQuality(): StreamQualityPreference {
  if (typeof window === 'undefined') return 'auto'
  try {
    return normalizeStreamQualityPref(window.localStorage.getItem(STREAM_QUALITY_STORAGE_KEY))
  } catch {
    return 'auto'
  }
}

export function savePreferredStreamQuality(pref: StreamQualityPreference): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STREAM_QUALITY_STORAGE_KEY, pref)
  } catch {
    // Ignore storage restriction errors
  }
}

export function inferMirrorQualityHeight(label?: string, url?: string, explicitHeight?: number): number {
  if (typeof explicitHeight === 'number' && Number.isFinite(explicitHeight) && explicitHeight > 0) {
    return explicitHeight
  }
  const combined = `${label ?? ''} ${url ?? ''}`.toLowerCase()
  if (/\b(?:4k|uhd|2160p?|8k)\b/.test(combined)) return 2160
  if (/\b(?:1080p?|fhd|full\s*hd)\b/.test(combined)) return 1080
  if (/\b720p?\b|\bhd\b/.test(combined)) return 720
  if (/\b(?:480p?|540p?|576p?)\b/.test(combined)) return 480
  if (/\b(?:340p?|360p?|240p?|sd|lq)\b/.test(combined)) return 360
  return 0
}

export function getNavigatorDownlinkMbps(): number | undefined {
  if (typeof navigator === 'undefined') return undefined
  const navWithConn = navigator as Navigator & {
    connection?: { downlink?: number; saveData?: boolean }
  }
  if (navWithConn.connection?.saveData) return 1.8
  const dl = navWithConn.connection?.downlink
  if (typeof dl === 'number' && Number.isFinite(dl) && dl > 0) {
    return dl
  }
  return undefined
}

export function resolveAutoTargetHeight(downlinkMbps?: number): number {
  if (typeof downlinkMbps !== 'number' || !Number.isFinite(downlinkMbps) || downlinkMbps <= 0) {
    return 1080
  }
  if (downlinkMbps < 2.5) return 360
  if (downlinkMbps < 6) return 720
  if (downlinkMbps >= 22) return 2160
  return 1080
}

export interface QualityOrderedMirror {
  url: string
  label: string
  height: number
}

/**
 * Orders channel/stream quality mirrors according to either the user's sticky quality selection
 * or current estimated network throughput (with progressive step-down failover order).
 */
export function orderMirrorsForQualityPreference(
  mirrors: ReadonlyArray<{ url: string; label?: string; height?: number }>,
  pref: StreamQualityPreference,
  downlinkMbps?: number,
): QualityOrderedMirror[] {
  const unique: QualityOrderedMirror[] = []
  const seen = new Set<string>()
  mirrors.forEach((m, idx) => {
    const u = (m.url ?? '').trim()
    if (!u || seen.has(u)) return
    seen.add(u)
    const label = (m.label ?? '').trim() || `Server ${idx + 1}`
    unique.push({
      url: u,
      label,
      height: inferMirrorQualityHeight(label, u, m.height),
    })
  })
  if (unique.length <= 1) return unique

  const target = pref === 'auto' ? resolveAutoTargetHeight(downlinkMbps) : qualityPreferenceToHeight(pref)

  const rankDist = (h: number): number => {
    if (h <= 0) return 5000
    if (h === target) return 0
    // Prefer stepping down below/equal target over jumping above user cap or slow bandwidth
    if (h < target) return (target - h) + 50
    return (h - target) + 1200
  }

  return unique
    .map((m, origIdx) => ({ m, origIdx, dist: rankDist(m.height) }))
    .sort((a, b) => {
      if (a.dist !== b.dist) return a.dist - b.dist
      return a.origIdx - b.origIdx
    })
    .map((entry) => entry.m)
}

/**
 * Maps a sticky stream quality preference onto hls.js level index (-1 = ABR auto).
 */
export function pickHlsLevelForPreference(
  levels: ReadonlyArray<{ height?: number; bitrate?: number }>,
  pref: StreamQualityPreference,
): number {
  if (pref === 'auto' || levels.length <= 1) return -1
  const target = qualityPreferenceToHeight(pref)
  if (target <= 0) return -1
  let bestIdx = -1
  let bestDist = Infinity
  levels.forEach((lvl, idx) => {
    const h = Number(lvl?.height || 0)
    if (h <= 0) return
    const dist = h === target ? 0 : h < target ? (target - h) + 20 : (h - target) + 500
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = idx
    }
  })
  return bestIdx
}

/**
 * Resolves a CineSrc `?quality=` query parameter so embeds cap segment bitrate cleanly on slow Wi-Fi
 * or respect explicit sticky quality tiers (4k, 1080p, 720p, 480p, 360p).
 */
export function resolveCineSrcQualityParam(
  pref: StreamQualityPreference,
  downlinkMbps?: number,
): string {
  switch (pref) {
    case '4K':
      return '4k'
    case '1080p':
      return '1080p'
    case '720p':
      return '720p'
    case '480p':
      return '480p'
    case '360p':
      return '360p'
    case 'auto':
    default:
      if (typeof downlinkMbps === 'number' && Number.isFinite(downlinkMbps) && downlinkMbps > 0) {
        if (downlinkMbps < 2.5) return '360p'
        if (downlinkMbps < 7) return '720p'
        return '1080p'
      }
      return '1080p'
  }
}

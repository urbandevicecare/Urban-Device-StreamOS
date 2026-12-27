import type { HlsConfig } from 'hls.js'

export interface HlsPlayerTuningOptions {
  isLive: boolean
  isTV: boolean
  isConstrainedTv?: boolean
}

export interface HlsRecoveryInput {
  errorType: string
  httpStatus?: number
  networkRecoveries: number
  mediaRecoveries: number
}

export interface HlsRecoveryDecision {
  action: 'retry_network' | 'recover_media' | 'swap_and_recover_media' | 'fail'
  delayMs: number
}

export interface HlsAudioTrackLike {
  name?: string
  lang?: string
  audioCodec?: string
  channels?: string | number
  characteristics?: string
  default?: boolean
  autoselect?: boolean
  bitrate?: number
}

const SURROUND_CODEC_RE = /(ec-3|ec\+3|eac3|ac-3|ac3|ac-4|dtsc|dtse|dtsx|dts|iamf|mlpa|mp4a\.40\.42)/i
const SURROUND_LABEL_RE = /\b(5\.1|7\.1|surround|dolby|atmos|ac-?3|e-?ac-?3)\b/i
const DESCRIPTIVE_TRACK_RE = /\b(audio\s*description|described|commentary|narration|accessibility)\b/i
const AAC_LC_CODEC_RE = /mp4a\.40\.0?2(?![0-9])/i
const HE_AAC_CODEC_RE = /mp4a\.40\.(?:5|29)(?![0-9])/i

function parseTrackChannelCount(channels?: string | number): number {
  if (typeof channels === 'number') return Number.isFinite(channels) ? channels : 0
  if (typeof channels !== 'string') return 0
  const trimmed = channels.trim().replace(/^["']|["']$/g, '')
  if (!trimmed) return 0
  if (/^\d+(?:\.\d+)*$/.test(trimmed)) {
    return trimmed.split('.').reduce((acc, n) => acc + parseInt(n, 10), 0)
  }
  const firstNum = parseInt(trimmed, 10)
  return Number.isFinite(firstNum) ? firstNum : 0
}

/**
 * Picks the cleanest stereo non-surround, non-descriptive audio track index from hls.audioTracks.
 * Returns -1 when only one track exists or no clean non-surround track is distinguishable.
 */
export function pickCleanStereoAudioTrack(tracks: ReadonlyArray<HlsAudioTrackLike>): number {
  if (!Array.isArray(tracks) || tracks.length <= 1) return -1
  let bestIdx = -1
  let bestScore = -1
  for (let i = 0; i < tracks.length; i += 1) {
    const t = tracks[i]
    if (!t || typeof t !== 'object') continue
    const codec = String(t.audioCodec || '').toLowerCase()
    const name = String(t.name || '').toLowerCase()
    const chars = String(t.characteristics || '').toLowerCase()
    const ch = parseTrackChannelCount(t.channels)
    const isSurround = SURROUND_CODEC_RE.test(codec) || SURROUND_LABEL_RE.test(name) || ch > 2
    const isDescriptive = chars.includes('describes-video') || DESCRIPTIVE_TRACK_RE.test(name)
    if (isSurround || isDescriptive) continue

    let score = 100
    if (AAC_LC_CODEC_RE.test(codec)) score += 200
    else if (!HE_AAC_CODEC_RE.test(codec) && codec) score += 60
    if (ch === 2 || /\bstereo\b/.test(name)) score += 80
    if (!HE_AAC_CODEC_RE.test(codec)) score += 40
    if (t.default) score += 30
    if (t.autoselect) score += 15
    if (typeof t.bitrate === 'number' && Number.isFinite(t.bitrate) && t.bitrate > 0) {
      score += Math.min(Math.round(t.bitrate / 10000), 25)
    }
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return bestIdx
}

/**
 * Builds client-side hls.js buffering, live-delay (22s sync target), and retry config
 * to absorb upstream HLS micro-stalls without incurring any extra server bandwidth.
 */
export function buildHlsPlayerConfig(opts: HlsPlayerTuningOptions): Partial<HlsConfig> {
  const constrained = Boolean(opts.isConstrainedTv)
  return {
    enableWorker: true,
    lowLatencyMode: false,
    capLevelToPlayerSize: true,
    liveSyncDuration: 22,
    liveMaxLatencyDuration: 36,
    liveDurationInfinity: true,
    maxBufferLength: constrained
      ? (opts.isLive ? 12 : 16)
      : opts.isTV
        ? (opts.isLive ? 18 : 24)
        : (opts.isLive ? 30 : 45),
    maxMaxBufferLength: constrained
      ? (opts.isLive ? 22 : 28)
      : opts.isTV
        ? (opts.isLive ? 30 : 40)
        : (opts.isLive ? 60 : 90),
    backBufferLength: constrained ? 6 : (opts.isTV ? 10 : 30),
    ...(constrained ? { maxBufferSize: 25 * 1000 * 1000 } : {}),
    maxBufferHole: opts.isTV ? 0.5 : 0.8,
    nudgeOffset: opts.isTV ? 0.1 : 0.2,
    nudgeMaxRetry: 5,
    startFragPrefetch: true,
    manifestLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 12000,
        maxLoadTimeMs: 12000,
        timeoutRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 16000 },
        errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 16000 },
      },
    },
    playlistLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 12000,
        maxLoadTimeMs: 12000,
        timeoutRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 16000 },
        errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 16000 },
      },
    },
    fragLoadPolicy: {
      default: {
        maxTimeToFirstByteMs: 18000,
        maxLoadTimeMs: 18000,
        timeoutRetry: { maxNumRetry: 5, retryDelayMs: 1000, maxRetryDelayMs: 20000 },
        errorRetry: { maxNumRetry: 5, retryDelayMs: 1000, maxRetryDelayMs: 20000 },
      },
    },
  }
}

const NON_RETRYABLE_HTTP_STATUS = new Set([401, 403, 404, 410, 451, 511])

/**
 * Chooses a bounded recovery action for fatal hls.js errors so transient drops
 * recover locally before escalating to server auto-switching or error reporting.
 */
export function decideHlsFatalRecovery(opts: HlsRecoveryInput): HlsRecoveryDecision {
  if (opts.errorType === 'networkError') {
    if (opts.httpStatus && NON_RETRYABLE_HTTP_STATUS.has(opts.httpStatus)) {
      return { action: 'fail', delayMs: 0 }
    }
    if (opts.networkRecoveries < 2) {
      return { action: 'retry_network', delayMs: 800 * (opts.networkRecoveries + 1) }
    }
    return { action: 'fail', delayMs: 0 }
  }

  if (opts.errorType === 'mediaError') {
    if (opts.mediaRecoveries === 0) {
      return { action: 'recover_media', delayMs: 0 }
    }
    if (opts.mediaRecoveries === 1) {
      return { action: 'swap_and_recover_media', delayMs: 0 }
    }
    return { action: 'fail', delayMs: 0 }
  }

  return { action: 'fail', delayMs: 0 }
}

/**
 * Filters out spurious HTMLVideoElement error events emitted during HLS teardown,
 * empty-src resets, or MSE blob attachment when hls.js already manages retries/errors.
 */
export function shouldIgnoreSpuriousMediaElementError(opts: {
  tearingDown: boolean
  hasSrc: boolean
  isHlsManaged: boolean
  mediaErrorCode?: number
}): boolean {
  if (opts.tearingDown) return true
  if (!opts.hasSrc) return true
  if (opts.isHlsManaged && !opts.mediaErrorCode) return true
  return false
}

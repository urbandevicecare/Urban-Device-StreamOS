import type { HlsConfig } from 'hls.js'

export interface HlsPlayerTuningOptions {
  isLive: boolean
  isTV: boolean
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

/**
 * Builds client-side hls.js buffering, live-delay (22s sync target), and retry config
 * to absorb upstream HLS micro-stalls without incurring any extra server bandwidth.
 */
export function buildHlsPlayerConfig(opts: HlsPlayerTuningOptions): Partial<HlsConfig> {
  return {
    enableWorker: true,
    lowLatencyMode: false,
    liveSyncDuration: 22,
    liveMaxLatencyDuration: 36,
    liveDurationInfinity: opts.isLive,
    capLevelOnFPSDrop: opts.isTV,
    maxBufferLength: opts.isLive ? 30 : 45,
    maxMaxBufferLength: opts.isLive ? 60 : 90,
    backBufferLength: opts.isTV ? 20 : 30,
    maxBufferHole: 0.8,
    nudgeOffset: 0.2,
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

// Before the first playlist, startLoad alone has no levels to resume.
export function retryPlaylist(player: {
  levels: readonly unknown[]
  loadSource: (url: string) => void
  startLoad: () => void
}, url: string): void {
  if (player.levels.length === 0) player.loadSource(url)
  else player.startLoad()
}

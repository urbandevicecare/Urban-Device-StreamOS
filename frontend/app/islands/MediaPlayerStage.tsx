import { useEffect, useRef, useState } from 'hono/jsx'
import type { ApiMediaItem } from '../data/apiClient'
import type { Episode } from '../data/catalog'
import {
  buildIframeCommandMessages,
  enhanceIframeEmbedUrl,
  formatMediaClock,
  parseIframeMessage,
  type IframeCommandType,
  type IframeTelemetry,
} from '../data/iframeBridge'
import { resolvePlayableVideoUrl } from '../data/streamProxy'

export interface ActivePlayerPayload {
  title: string
  subtitle: string
  backdrop: string
  progress: number
  timeText: string
  channelId?: string
  league?: string
  mediaItemId?: string
  streamUrl?: string
  sourceType?: 'iframe' | 'hls' | 'direct_url' | 'video'
  mirrors?: string[]
  mediaItem?: ApiMediaItem
  episodes?: Array<Episode & { target?: string }>
  activeEpNum?: number
}

interface MediaPlayerStageProps {
  playerData: ActivePlayerPayload | null
  isTV?: boolean
  loading?: boolean
  errorMsg?: string
  onPlaybackOk?: (url: string) => void
  onPlaybackFailed?: (reason: string, url?: string) => void
  onProgressUpdate?: (info: {
    action: 'start' | 'pause' | 'stop'
    currentTime: number
    duration: number
    progressPct: number
  }) => void
  actionLabel?: string
  onAction?: () => void
}

interface VideoPlaybackState {
  ready: boolean
  paused: boolean
  ended: boolean
  currentTime: number
  duration: number
  bufferedEnd: number
  muted: boolean
}

const INITIAL_VIDEO_STATE: VideoPlaybackState = {
  ready: false,
  paused: true,
  ended: false,
  currentTime: 0,
  duration: 0,
  bufferedEnd: 0,
  muted: false,
}

function mapMediaErrorCode(code?: number): string {
  switch (code) {
    case 1:
      return 'MEDIA_ERR_ABORTED'
    case 2:
      return 'MEDIA_ERR_NETWORK'
    case 3:
      return 'MEDIA_ERR_DECODE'
    case 4:
      return 'MEDIA_ERR_SRC_NOT_SUPPORTED'
    default:
      return 'media_element_error'
  }
}

export default function MediaPlayerStage({
  playerData,
  isTV = false,
  loading,
  errorMsg,
  onPlaybackOk,
  onPlaybackFailed,
  onProgressUpdate,
  actionLabel,
  onAction,
}: MediaPlayerStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const tvPlayBtnRef = useRef<HTMLButtonElement | null>(null)
  const tvShieldRef = useRef<HTMLDivElement | null>(null)
  const [streamErr, setStreamErr] = useState('')
  const [iframeTelemetry, setIframeTelemetry] = useState<IframeTelemetry | null>(null)
  const [videoState, setVideoState] = useState<VideoPlaybackState>(INITIAL_VIDEO_STATE)
  const [hudVisible, setHudVisible] = useState<boolean>(true)
  const [passthroughMode, setPassthroughMode] = useState<boolean>(false)

  const telemetryRef = useRef<IframeTelemetry | null>(null)
  const reportedRef = useRef<{ url: string; status: 'ok' | 'failed' } | null>(null)
  const watchdogRef = useRef<number | null>(null)
  const hudTimerRef = useRef<number | null>(null)
  const lastProgressPingRef = useRef<number>(0)
  const lastIframeScrobbleRef = useRef<{ ts: number; paused?: boolean; stopped?: boolean }>({ ts: 0 })
  const tapSentRef = useRef<boolean>(false)

  const tvMode =
    Boolean(isTV) ||
    (typeof window !== 'undefined' &&
      (Boolean(window.AndroidHub) || document.documentElement.classList.contains('tv-mode')))

  const clearWatchdog = () => {
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }
  }

  const bumpTvHud = (autoHide = true) => {
    setHudVisible(true)
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current)
      hudTimerRef.current = null
    }
    if (autoHide) {
      hudTimerRef.current = window.setTimeout(() => {
        const iframePlaying = Boolean(telemetryRef.current?.ready && !telemetryRef.current.paused)
        const v = videoRef.current
        const videoPlaying = Boolean(v && v.readyState >= 1 && !v.paused && !v.ended)
        if (iframePlaying || videoPlaying) {
          setHudVisible(false)
        }
      }, 4500)
    }
  }

  const syncVideoState = () => {
    const v = videoRef.current
    if (!v) return
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0
    const cur = Number.isFinite(v.currentTime) && v.currentTime >= 0 ? v.currentTime : 0
    let bufferedEnd = 0
    try {
      if (v.buffered && v.buffered.length > 0) {
        bufferedEnd = v.buffered.end(v.buffered.length - 1)
      }
    } catch {
      // Ignore buffered range read error
    }
    setVideoState({
      ready: v.readyState >= 1 || dur > 0 || cur > 0,
      paused: Boolean(v.paused),
      ended: Boolean(v.ended),
      currentTime: cur,
      duration: dur,
      bufferedEnd,
      muted: Boolean(v.muted),
    })
  }

  const emitProgress = (action: 'start' | 'pause' | 'stop', throttle = false) => {
    if (!onProgressUpdate) return
    const v = videoRef.current
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
    const now = Date.now()
    if (throttle && now - lastProgressPingRef.current < 30000) return
    lastProgressPingRef.current = now
    const progressPct = Math.max(0, Math.min(100, (v.currentTime / v.duration) * 100))
    onProgressUpdate({
      action,
      currentTime: v.currentTime,
      duration: v.duration,
      progressPct,
    })
  }

  const sendIframeCommand = (cmd: IframeCommandType, value?: number) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    const cur = telemetryRef.current?.currentTime ?? 0
    const useFallbacks = telemetryRef.current?.source !== 'webview-bridge'
    const messages = buildIframeCommandMessages(cmd, value, tvMode && !passthroughMode, cur, useFallbacks)
    for (const msg of messages) {
      try {
        win.postMessage(msg, '*')
      } catch {
        // Ignore cross-origin postMessage restrictions
      }
    }
  }

  const reportOkOnce = (url: string) => {
    clearWatchdog()
    if (reportedRef.current?.url === url && reportedRef.current.status === 'ok') return
    reportedRef.current = { url, status: 'ok' }
    onPlaybackOk?.(url)
  }

  const reportFailedOnce = (reason: string, url: string) => {
    clearWatchdog()
    if (reportedRef.current?.url === url && reportedRef.current.status === 'failed') return
    reportedRef.current = { url, status: 'failed' }
    onPlaybackFailed?.(reason, url)
  }

  // Synced Cross-Origin Iframe Telemetry Listener + Bridge Ping + Real Scrobbling
  useEffect(() => {
    setIframeTelemetry(null)
    telemetryRef.current = null
    setPassthroughMode(false)
    setHudVisible(true)
    tapSentRef.current = false
    lastIframeScrobbleRef.current = { ts: 0 }

    const url = playerData?.streamUrl
    const st = playerData?.sourceType
    if (!url || st !== 'iframe') return

    const onMessage = (ev: MessageEvent) => {
      const parsed = parseIframeMessage(ev.data)
      if (!parsed) return

      if (parsed.needTap && tvMode && !tapSentRef.current && window.AndroidHub?.tapPlayerCenter) {
        tapSentRef.current = true
        window.AndroidHub.tapPlayerCenter()
      }

      if (parsed.telemetry) {
        const patch = parsed.telemetry
        const prev = telemetryRef.current
        const next: IframeTelemetry = {
          ready: patch.ready ?? prev?.ready ?? true,
          paused: patch.paused ?? prev?.paused ?? false,
          ended: patch.ended ?? prev?.ended ?? false,
          currentTime: patch.currentTime ?? prev?.currentTime ?? 0,
          duration: patch.duration && patch.duration > 0 ? patch.duration : (prev?.duration ?? 0),
          bufferedEnd: patch.bufferedEnd ?? prev?.bufferedEnd ?? 0,
          muted: patch.muted ?? prev?.muted ?? false,
          volume: patch.volume ?? prev?.volume ?? 1,
          reqId: patch.reqId ?? prev?.reqId,
          ts: patch.ts ?? Date.now(),
          source: patch.source ?? prev?.source ?? 'webview-bridge',
        }
        telemetryRef.current = next
        setIframeTelemetry(next)
        reportOkOnce(url)

        // Feed real iframe telemetry into Postgres Watch History & Trakt scrobbling
        if (onProgressUpdate && next.duration > 0) {
          const pct = Math.max(0, Math.min(100, (next.currentTime / next.duration) * 100))
          const scrob = lastIframeScrobbleRef.current
          const now = Date.now()
          if ((next.ended || pct >= 95) && !scrob.stopped) {
            scrob.stopped = true
            scrob.paused = true
            scrob.ts = now
            onProgressUpdate({ action: 'stop', currentTime: next.currentTime, duration: next.duration, progressPct: pct })
          } else if (scrob.paused !== next.paused) {
            scrob.paused = next.paused
            scrob.ts = now
            onProgressUpdate({
              action: next.paused ? 'pause' : 'start',
              currentTime: next.currentTime,
              duration: next.duration,
              progressPct: pct,
            })
          } else if (!next.paused && now - scrob.ts >= 30000) {
            scrob.ts = now
            onProgressUpdate({ action: 'start', currentTime: next.currentTime, duration: next.duration, progressPct: pct })
          }
        }
      }
    }

    window.addEventListener('message', onMessage)
    const pingTimer = window.setInterval(() => {
      if (!telemetryRef.current?.ready) {
        sendIframeCommand('ping')
      }
    }, 1200)

    return () => {
      window.removeEventListener('message', onMessage)
      window.clearInterval(pingTimer)
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current)
        hudTimerRef.current = null
      }
    }
  }, [playerData?.streamUrl, playerData?.sourceType, tvMode])

  // Expose real transport controls to Android TV KeyHandler media keys (Play/Pause, Rewind, Fast-Forward)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const st = playerData?.sourceType
    if (!playerData?.streamUrl) return

    window.hubTogglePlayPause = () => {
      if (st === 'iframe') {
        if (tvMode) bumpTvHud(true)
        if (!telemetryRef.current?.ready && window.AndroidHub?.tapPlayerCenter) {
          window.AndroidHub.tapPlayerCenter()
        }
        sendIframeCommand('toggle')
        return
      }
      if (tvMode) bumpTvHud(true)
      const v = videoRef.current
      if (!v) return
      if (v.paused) {
        void v.play().catch(() => {})
      } else {
        v.pause()
      }
    }

    window.hubSeekRelative = (seconds: number) => {
      if (st === 'iframe') {
        if (tvMode) bumpTvHud(true)
        if (telemetryRef.current?.ready) {
          sendIframeCommand('seekRelative', seconds)
        }
        return
      }
      if (tvMode) bumpTvHud(true)
      const v = videoRef.current
      if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
      v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + seconds))
    }

    return () => {
      delete window.hubTogglePlayPause
      delete window.hubSeekRelative
    }
  }, [playerData?.streamUrl, playerData?.sourceType, tvMode, passthroughMode])

  // Auto-focus custom TV controls when a player stream mounts
  useEffect(() => {
    if (!tvMode || loading || !playerData?.streamUrl || passthroughMode) return
    const t = window.setTimeout(() => {
      const target = tvPlayBtnRef.current ?? tvShieldRef.current
      target?.focus()
    }, 120)
    return () => window.clearTimeout(t)
  }, [tvMode, loading, playerData?.streamUrl, playerData?.sourceType, passthroughMode])

  useEffect(() => {
    setStreamErr('')
    setVideoState(INITIAL_VIDEO_STATE)
    setHudVisible(true)
    clearWatchdog()
    const video = videoRef.current
    const url = playerData?.streamUrl
    const st = playerData?.sourceType
    if (!video || !url || st === 'iframe') return

    reportedRef.current = null
    let hlsInstance: { destroy: () => void } | null = null
    let cancelled = false

    watchdogRef.current = window.setTimeout(() => {
      if (cancelled) return
      const v = videoRef.current
      if (v && (v.readyState >= 3 || (!v.paused && v.currentTime > 0))) {
        return
      }
      setStreamErr('Stream timed out while loading.')
      reportFailedOnce('playback_timeout_12s', url)
    }, 12000)

    const setup = async () => {
      const playbackUrl = resolvePlayableVideoUrl(url)
      if (st === 'hls' || playbackUrl.toLowerCase().includes('.m3u8')) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = playbackUrl
          void video.play().catch(() => {})
          return
        }
        try {
          const mod = await import('hls.js')
          const Hls = mod.default
          if (!cancelled && Hls.isSupported()) {
            const hls = new Hls({ enableWorker: true })
            hls.loadSource(playbackUrl)
            hls.attachMedia(video)
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              void video.play().catch(() => {})
            })
            hls.on(Hls.Events.ERROR, (_ev: unknown, data: { fatal?: boolean; details?: string }) => {
              if (data?.fatal && !cancelled) {
                const detail = data.details || 'hls_fatal_error'
                setStreamErr(`Stream error (${detail}). Try switching mirror or channel.`)
                reportFailedOnce(detail, url)
              }
            })
            hlsInstance = hls
            return
          }
        } catch {
          // Fallback to native src
        }
      }
      video.src = playbackUrl
      void video.play().catch(() => {})
    }

    void setup()

    return () => {
      cancelled = true
      clearWatchdog()
      hlsInstance?.destroy()
      if (video) {
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
    }
  }, [playerData?.streamUrl, playerData?.sourceType])

  if (!playerData) return null

  if (loading) {
    return (
      <div class="player-stage player-stage-theater">
        {playerData.backdrop && <img src={playerData.backdrop} alt="" class="player-bg-dim" />}
        <div class="player-status-overlay">
          <div class="player-spinner" />
          <span>Resolving live stream…</span>
        </div>
      </div>
    )
  }

  const combinedErr = errorMsg || streamErr

  if (playerData.streamUrl && playerData.sourceType === 'iframe') {
    const rawIframeUrl = playerData.streamUrl
    const effectiveIframeUrl = enhanceIframeEmbedUrl(rawIframeUrl, tvMode)
    const bridgeReady = Boolean(iframeTelemetry?.ready)
    const curSec = iframeTelemetry?.currentTime ?? 0
    const durSec = iframeTelemetry?.duration ?? 0
    const fillPct = durSec > 0 ? Math.max(0, Math.min(100, (curSec / durSec) * 100)) : 0
    const bufPct = durSec > 0 ? Math.max(0, Math.min(100, ((iframeTelemetry?.bufferedEnd ?? 0) / durSec) * 100)) : 0
    const isPaused = iframeTelemetry ? iframeTelemetry.paused : true
    const isMuted = Boolean(iframeTelemetry?.muted)

    const handleScrubberClick = (e: MouseEvent) => {
      if (!bridgeReady || durSec <= 0) return
      const el = e.currentTarget as HTMLDivElement
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      bumpTvHud(true)
      sendIframeCommand('seekTo', ratio * durSec)
    }

    const handleTvKey = (e: KeyboardEvent) => {
      if (!tvMode || passthroughMode) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        bumpTvHud(true)
        if (bridgeReady) sendIframeCommand('seekRelative', -10)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        bumpTvHud(true)
        if (bridgeReady) sendIframeCommand('seekRelative', 10)
      } else if (e.key === ' ' || e.key === 'MediaPlayPause') {
        e.preventDefault()
        bumpTvHud(true)
        sendIframeCommand('toggle')
      } else if (e.key === 'Enter') {
        bumpTvHud(true)
        if (e.target === e.currentTarget) {
          e.preventDefault()
          if (!bridgeReady && window.AndroidHub?.tapPlayerCenter) {
            window.AndroidHub.tapPlayerCenter()
          }
          sendIframeCommand('toggle')
        }
      } else if (e.key === 'ArrowDown') {
        bumpTvHud(true)
        if (e.target === e.currentTarget && tvPlayBtnRef.current) {
          e.preventDefault()
          tvPlayBtnRef.current.focus()
        }
      } else if (e.key === 'ArrowUp') {
        bumpTvHud(true)
      }
    }

    return (
      <div
        class="player-stage player-stage-theater"
        onMouseMove={tvMode ? () => bumpTvHud(true) : undefined}
      >
        <iframe
          ref={iframeRef}
          src={effectiveIframeUrl}
          title={playerData.title}
          class="player-iframe"
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          onLoad={() => {
            reportOkOnce(rawIframeUrl)
            if (tvMode) {
              window.setTimeout(() => sendIframeCommand('ping'), 450)
              window.setTimeout(() => sendIframeCommand('play'), 900)
            }
          }}
          onError={() => reportFailedOnce('iframe_load_error', rawIframeUrl)}
        />

        {/* On Laptop/Desktop (!tvMode), let the iframe use its own native controls directly.
            On TV (tvMode), bind real cross-origin bridge controls with zero fake/placeholder state. */}
        {tvMode && !passthroughMode && (
          <>
            <div
              ref={tvShieldRef}
              class="player-tv-shield"
              tabIndex={0}
              aria-label="TV Remote Control Stage"
              onClick={() => {
                bumpTvHud(true)
                if (!bridgeReady && window.AndroidHub?.tapPlayerCenter) {
                  window.AndroidHub.tapPlayerCenter()
                }
                sendIframeCommand('toggle')
              }}
              onKeyDown={handleTvKey}
            />

            <div class={`player-tv-hud${hudVisible ? '' : ' is-hidden'}`} onKeyDown={handleTvKey}>
              <div class="player-tv-hud-top">
                <span class={`player-sync-pill${bridgeReady ? ' synced' : ''}`}>
                  {bridgeReady ? '● Controls Synced' : '◌ Syncing Embed Player…'}
                </span>
                <span class="player-tv-clock">
                  {bridgeReady
                    ? `${formatMediaClock(curSec)} / ${durSec > 0 ? formatMediaClock(durSec) : '--:--'}`
                    : 'Waiting for video stream'}
                </span>
              </div>

              <div
                class="player-tv-scrubber"
                role="slider"
                tabIndex={bridgeReady ? 0 : -1}
                aria-label="Seek timeline"
                aria-disabled={!bridgeReady || durSec <= 0}
                aria-valuemin={0}
                aria-valuemax={Math.round(durSec)}
                aria-valuenow={Math.round(curSec)}
                onClick={handleScrubberClick}
                onKeyDown={(e) => {
                  if (!bridgeReady) return
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault()
                    e.stopPropagation()
                    bumpTvHud(true)
                    sendIframeCommand('seekRelative', -10)
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault()
                    e.stopPropagation()
                    bumpTvHud(true)
                    sendIframeCommand('seekRelative', 10)
                  }
                }}
              >
                <div class="player-tv-scrubber-track">
                  <div class="player-tv-scrubber-buffered" style={`width: ${bufPct}%`} />
                  <div class="player-tv-scrubber-fill" style={`width: ${fillPct}%`} />
                </div>
              </div>

              <div class="player-tv-controls-row">
                <div class="player-tv-controls-group">
                  <button
                    type="button"
                    class="player-tv-btn"
                    disabled={!bridgeReady}
                    onClick={() => {
                      bumpTvHud(true)
                      sendIframeCommand('seekRelative', -10)
                    }}
                  >
                    ⏪ -10s
                  </button>
                  <button
                    ref={tvPlayBtnRef}
                    type="button"
                    class="player-tv-btn primary"
                    onClick={() => {
                      bumpTvHud(true)
                      if (!bridgeReady && window.AndroidHub?.tapPlayerCenter) {
                        window.AndroidHub.tapPlayerCenter()
                      }
                      sendIframeCommand('toggle')
                    }}
                  >
                    {isPaused ? '▶ Play' : '⏸ Pause'}
                  </button>
                  <button
                    type="button"
                    class="player-tv-btn"
                    disabled={!bridgeReady}
                    onClick={() => {
                      bumpTvHud(true)
                      sendIframeCommand('seekRelative', 10)
                    }}
                  >
                    +10s ⏩
                  </button>
                </div>

                <div class="player-tv-controls-group">
                  <button
                    type="button"
                    class="player-tv-btn"
                    disabled={!bridgeReady}
                    onClick={() => {
                      bumpTvHud(true)
                      sendIframeCommand('muteToggle')
                    }}
                  >
                    {isMuted ? '🔇 Unmute' : '🔊 Mute'}
                  </button>
                  <button
                    type="button"
                    class="player-tv-btn"
                    onClick={() => setPassthroughMode(true)}
                  >
                    Embed UI
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {tvMode && passthroughMode && (
          <button
            type="button"
            class="player-tv-btn primary player-passthrough-exit"
            onClick={() => {
              setPassthroughMode(false)
              bumpTvHud(true)
              sendIframeCommand('ping')
            }}
          >
            ← TV Remote Controls
          </button>
        )}
      </div>
    )
  }

  if (playerData.streamUrl) {
    const activeUrl = playerData.streamUrl
    const curSec = videoState.currentTime
    const durSec = videoState.duration
    const canSeek = Number.isFinite(durSec) && durSec > 0
    const fillPct = canSeek ? Math.max(0, Math.min(100, (curSec / durSec) * 100)) : 0
    const bufPct = canSeek ? Math.max(0, Math.min(100, (videoState.bufferedEnd / durSec) * 100)) : 0
    const isLiveStream = Boolean(playerData.channelId) || playerData.timeText === 'LIVE'

    const toggleVideoPlayPause = () => {
      const v = videoRef.current
      if (!v) return
      bumpTvHud(true)
      if (v.paused || v.ended) {
        void v.play().catch(() => {})
      } else {
        v.pause()
      }
    }

    const seekVideoRelative = (seconds: number) => {
      const v = videoRef.current
      if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
      bumpTvHud(true)
      v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + seconds))
      syncVideoState()
    }

    const seekVideoTo = (targetSec: number) => {
      const v = videoRef.current
      if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
      bumpTvHud(true)
      v.currentTime = Math.max(0, Math.min(v.duration, targetSec))
      syncVideoState()
    }

    const toggleVideoMute = () => {
      const v = videoRef.current
      if (!v) return
      bumpTvHud(true)
      v.muted = !v.muted
      syncVideoState()
    }

    const handleVideoScrubberClick = (e: MouseEvent) => {
      if (!canSeek) return
      const el = e.currentTarget as HTMLDivElement
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      seekVideoTo(ratio * durSec)
    }

    const handleVideoTvKey = (e: KeyboardEvent) => {
      if (!tvMode) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        seekVideoRelative(-10)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        seekVideoRelative(10)
      } else if (e.key === ' ' || e.key === 'MediaPlayPause') {
        e.preventDefault()
        toggleVideoPlayPause()
      } else if (e.key === 'Enter') {
        bumpTvHud(true)
        if (e.target === e.currentTarget) {
          e.preventDefault()
          toggleVideoPlayPause()
        }
      } else if (e.key === 'ArrowDown') {
        bumpTvHud(true)
        if (e.target === e.currentTarget && tvPlayBtnRef.current) {
          e.preventDefault()
          tvPlayBtnRef.current.focus()
        }
      } else if (e.key === 'ArrowUp') {
        bumpTvHud(true)
      }
    }

    return (
      <div
        class="player-stage player-stage-theater"
        onMouseMove={tvMode ? () => bumpTvHud(true) : undefined}
      >
        <video
          ref={videoRef}
          class="player-video"
          controls={!tvMode}
          autoPlay
          playsInline
          poster={playerData.backdrop || undefined}
          onLoadedMetadata={syncVideoState}
          onDurationChange={syncVideoState}
          onLoadedData={() => {
            clearWatchdog()
            syncVideoState()
          }}
          onCanPlay={() => {
            clearWatchdog()
            syncVideoState()
          }}
          onPlay={() => {
            syncVideoState()
            if (tvMode) bumpTvHud(true)
          }}
          onPlaying={() => {
            setStreamErr('')
            reportOkOnce(activeUrl)
            syncVideoState()
            if (tvMode) bumpTvHud(true)
            emitProgress('start')
          }}
          onPause={() => {
            syncVideoState()
            if (tvMode) bumpTvHud(false)
            emitProgress('pause')
          }}
          onEnded={() => {
            syncVideoState()
            if (tvMode) bumpTvHud(false)
            emitProgress('stop')
          }}
          onTimeUpdate={() => {
            syncVideoState()
            emitProgress('start', true)
          }}
          onProgress={syncVideoState}
          onVolumeChange={syncVideoState}
          onError={() => {
            const codeStr = mapMediaErrorCode(videoRef.current?.error?.code)
            setStreamErr(`Unable to load video stream (${codeStr}).`)
            reportFailedOnce(codeStr, activeUrl)
          }}
        />
        {tvMode && !combinedErr && (
          <>
            <div
              ref={tvShieldRef}
              class="player-tv-shield"
              tabIndex={0}
              aria-label="TV Remote Control Stage"
              onClick={toggleVideoPlayPause}
              onKeyDown={handleVideoTvKey}
            />

            <div class={`player-tv-hud${hudVisible ? '' : ' is-hidden'}`} onKeyDown={handleVideoTvKey}>
              <div class="player-tv-hud-top">
                <span class={`player-sync-pill${videoState.ready ? ' synced' : ''}`}>
                  {isLiveStream ? '● Live' : videoState.paused ? '❚❚ Paused' : '● Playing'}
                </span>
                <span class="player-tv-clock">
                  {canSeek
                    ? `${formatMediaClock(curSec)} / ${formatMediaClock(durSec)}`
                    : videoState.ready
                      ? isLiveStream
                        ? 'LIVE'
                        : formatMediaClock(curSec)
                      : 'Loading stream…'}
                </span>
              </div>

              <div
                class="player-tv-scrubber"
                role="slider"
                tabIndex={canSeek ? 0 : -1}
                aria-label="Seek timeline"
                aria-disabled={!canSeek}
                aria-valuemin={0}
                aria-valuemax={Math.round(durSec)}
                aria-valuenow={Math.round(curSec)}
                onClick={handleVideoScrubberClick}
                onKeyDown={(e) => {
                  if (!canSeek) return
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault()
                    e.stopPropagation()
                    seekVideoRelative(-10)
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault()
                    e.stopPropagation()
                    seekVideoRelative(10)
                  }
                }}
              >
                <div class="player-tv-scrubber-track">
                  <div class="player-tv-scrubber-buffered" style={`width: ${bufPct}%`} />
                  <div class="player-tv-scrubber-fill" style={`width: ${fillPct}%`} />
                </div>
              </div>

              <div class="player-tv-controls-row">
                <div class="player-tv-controls-group">
                  <button
                    type="button"
                    class="player-tv-btn"
                    disabled={!canSeek}
                    onClick={() => seekVideoRelative(-10)}
                  >
                    ⏪ -10s
                  </button>
                  <button
                    ref={tvPlayBtnRef}
                    type="button"
                    class="player-tv-btn primary"
                    onClick={toggleVideoPlayPause}
                  >
                    {videoState.paused ? '▶ Play' : '⏸ Pause'}
                  </button>
                  <button
                    type="button"
                    class="player-tv-btn"
                    disabled={!canSeek}
                    onClick={() => seekVideoRelative(10)}
                  >
                    +10s ⏩
                  </button>
                </div>

                <div class="player-tv-controls-group">
                  <button
                    type="button"
                    class="player-tv-btn"
                    onClick={toggleVideoMute}
                  >
                    {videoState.muted ? '🔇 Unmute' : '🔊 Mute'}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
        {combinedErr && (
          <div class="player-status-overlay">
            <span>{combinedErr}</span>
            {actionLabel && onAction && (
              <button type="button" class="btn-primary compact-btn player-next-ch-btn" onClick={onAction}>
                {actionLabel}
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div class="player-stage player-stage-theater">
      {playerData.backdrop && <img src={playerData.backdrop} alt="" class="player-bg-dim" />}
      <div class="player-status-overlay">
        <span>{combinedErr || 'No playable source attached to this title yet. Master Admin can add a stream URL in Account.'}</span>
        {actionLabel && onAction && (
          <button type="button" class="btn-primary compact-btn player-next-ch-btn" onClick={onAction}>
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  )
}
